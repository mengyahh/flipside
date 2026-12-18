-- 翻背面：使用者上傳包裝照片、管理者轉文字、三人確認
-- 用法：在 Supabase 的 SQL Editor 整份貼上執行。可重複執行（會略過已存在的東西）。
--
-- 流程：
--   1. 使用者（Google 登入或匿名）建立一筆 submission（status = uploading），上傳 1–3 張照片，再改成 pending
--   2. 管理者把照片轉成文字，寫入 transcriptions，並把 submission 改成 confirming
--   3. 另外三個人（不能是上傳者，也不能是轉文字的人）各自確認；三人都「一致」→ approved；有人「不一致」→ needs_review
--   4. 每天由 GitHub Actions 把 approved 的資料匯出、重建網站
--
-- 安全原則：所有資料表都開 RLS，預設什麼都不能做，下面逐條開放。
-- 未登入的訪客（anon）什麼都不能讀寫；匿名登入的使用者屬於 authenticated，但有較嚴的次數限制。

-- ---------- 管理者 ----------
create table if not exists public.admins (
  user_id uuid primary key references auth.users on delete cascade
);
alter table public.admins enable row level security;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;

create or replace function public.is_anonymous_user() returns boolean
language sql stable as $$
  select coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false);
$$;

-- ---------- 上傳 ----------
create table if not exists public.submissions (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  -- 帳號刪除時保留資料、清掉關聯
  user_id uuid default auth.uid() references auth.users on delete set null,
  anonymous boolean not null default public.is_anonymous_user(),
  product_id text check (char_length(product_id) <= 80),
  barcode text check (barcode ~ '^[0-9]{8,14}$'),
  name_hint text check (char_length(name_hint) <= 100),
  note text check (char_length(note) <= 300),
  photos text[] not null default '{}',
  status text not null default 'uploading'
    check (status in ('uploading', 'pending', 'confirming', 'approved', 'rejected', 'needs_review')),
  admin_note text
);
alter table public.submissions enable row level security;
create index if not exists submissions_status_idx on public.submissions (status, created_at);
create index if not exists submissions_user_idx on public.submissions (user_id, created_at);

-- 次數限制：匿名每天 3 筆，Google 登入每天 20 筆
create or replace function public.limit_submissions() returns trigger
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if public.is_admin() then return new; end if;
  select count(*) into n from public.submissions
    where user_id = auth.uid() and created_at > now() - interval '1 day';
  if n >= (case when public.is_anonymous_user() then 3 else 20 end) then
    raise exception '今天上傳的次數已達上限，明天再來，謝謝你';
  end if;
  new.user_id := auth.uid();
  new.anonymous := public.is_anonymous_user();
  new.status := 'uploading';
  new.admin_note := null;
  return new;
end $$;
drop trigger if exists limit_submissions on public.submissions;
create trigger limit_submissions before insert on public.submissions
  for each row execute function public.limit_submissions();

-- 上傳者只能把自己的 uploading 改成 pending，不能改其他狀態
create or replace function public.guard_submission_update() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if public.is_admin() then return new; end if;
  if old.status <> 'uploading' or new.status not in ('uploading', 'pending')
     or new.user_id is distinct from old.user_id or new.anonymous <> old.anonymous
     or new.admin_note is distinct from old.admin_note then
    raise exception '不能修改這筆資料';
  end if;
  return new;
end $$;
drop trigger if exists guard_submission_update on public.submissions;
create trigger guard_submission_update before update on public.submissions
  for each row execute function public.guard_submission_update();

drop policy if exists "上傳者新增" on public.submissions;
create policy "上傳者新增" on public.submissions for insert to authenticated
  with check (user_id = auth.uid());
drop policy if exists "上傳者看自己的" on public.submissions;
create policy "上傳者看自己的" on public.submissions for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
drop policy if exists "上傳者完成上傳" on public.submissions;
create policy "上傳者完成上傳" on public.submissions for update to authenticated
  using (user_id = auth.uid() or public.is_admin())
  with check (user_id = auth.uid() or public.is_admin());
drop policy if exists "上傳者刪除未完成的" on public.submissions;
create policy "上傳者刪除未完成的" on public.submissions for delete to authenticated
  using ((user_id = auth.uid() and status in ('uploading', 'pending')) or public.is_admin());

-- ---------- 轉成文字（只有管理者能寫） ----------
create table if not exists public.transcriptions (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null references public.submissions on delete cascade,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid() references auth.users on delete set null,
  active boolean not null default true,
  product_name text,
  ingredients_raw text,
  nutrition jsonb,
  allergens_raw text,
  diet text,
  extra jsonb
);
alter table public.transcriptions enable row level security;
create index if not exists transcriptions_sub_idx on public.transcriptions (submission_id);

drop policy if exists "管理者全部" on public.transcriptions;
create policy "管理者全部" on public.transcriptions for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
-- 確認的人不直接讀 submissions／transcriptions，只透過 confirm_tasks() 拿到需要的欄位
-- （不會看到上傳者的帳號代號和備註）

-- ---------- 三人確認 ----------
create table if not exists public.confirmations (
  id uuid primary key default gen_random_uuid(),
  transcription_id uuid not null references public.transcriptions on delete cascade,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  created_at timestamptz not null default now(),
  verdict text not null check (verdict in ('match', 'mismatch')),
  comment text check (char_length(comment) <= 300),
  unique (transcription_id, user_id)
);
alter table public.confirmations enable row level security;

-- 能不能確認：資料在確認中、不是自己上傳的、不是自己轉的文字
create or replace function public.can_confirm(tid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.transcriptions t join public.submissions s on s.id = t.submission_id
    where t.id = tid and t.active and s.status = 'confirming'
      and s.user_id is distinct from auth.uid()
      and t.created_by is distinct from auth.uid());
$$;

-- 待確認清單：排除自己上傳的、自己轉的、已經確認過的
create or replace function public.confirm_tasks(max_rows int default 10)
returns table (transcription_id uuid, submission_id uuid, photos text[], product_id text, barcode text,
  product_name text, ingredients_raw text, nutrition jsonb, allergens_raw text, diet text, confirmed bigint)
language sql stable security definer set search_path = public as $$
  select t.id, s.id, s.photos, s.product_id, s.barcode, t.product_name, t.ingredients_raw, t.nutrition, t.allergens_raw, t.diet,
    (select count(*) from public.confirmations c where c.transcription_id = t.id and c.verdict = 'match')
  from public.transcriptions t join public.submissions s on s.id = t.submission_id
  where t.active and s.status = 'confirming'
    and auth.uid() is not null
    and s.user_id is distinct from auth.uid() and t.created_by is distinct from auth.uid()
    and not exists (select 1 from public.confirmations c where c.transcription_id = t.id and c.user_id = auth.uid())
  order by s.created_at
  limit least(greatest(max_rows, 1), 30);
$$;
revoke execute on function public.confirm_tasks(int) from anon, public;
grant execute on function public.confirm_tasks(int) to authenticated;

drop policy if exists "確認者新增" on public.confirmations;
create policy "確認者新增" on public.confirmations for insert to authenticated
  with check (user_id = auth.uid() and public.can_confirm(transcription_id));
drop policy if exists "看自己的確認" on public.confirmations;
create policy "看自己的確認" on public.confirmations for select to authenticated
  using (user_id = auth.uid() or public.is_admin());

-- 確認次數限制（每天 50 次），並在每次確認後更新狀態
create or replace function public.limit_confirmations() returns trigger
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  select count(*) into n from public.confirmations
    where user_id = auth.uid() and created_at > now() - interval '1 day';
  if n >= 50 then raise exception '今天確認的次數已達上限，謝謝你的幫忙'; end if;
  new.user_id := auth.uid();
  return new;
end $$;
drop trigger if exists limit_confirmations on public.confirmations;
create trigger limit_confirmations before insert on public.confirmations
  for each row execute function public.limit_confirmations();

create or replace function public.tally_confirmations() returns trigger
language plpgsql security definer set search_path = public as $$
declare sid uuid; ok int;
begin
  select submission_id into sid from public.transcriptions where id = new.transcription_id;
  if new.verdict = 'mismatch' then
    update public.submissions set status = 'needs_review' where id = sid and status = 'confirming';
  else
    select count(*) into ok from public.confirmations where transcription_id = new.transcription_id and verdict = 'match';
    if ok >= 3 then update public.submissions set status = 'approved' where id = sid and status = 'confirming'; end if;
  end if;
  return null;
end $$;
drop trigger if exists tally_confirmations on public.confirmations;
create trigger tally_confirmations after insert on public.confirmations
  for each row execute function public.tally_confirmations();

-- ---------- 「接下來要做什麼」投票 ----------
create table if not exists public.roadmap_votes (
  item_id text not null check (char_length(item_id) <= 40),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  created_at timestamptz not null default now(),
  primary key (item_id, user_id)
);
alter table public.roadmap_votes enable row level security;
drop policy if exists "投自己的票" on public.roadmap_votes;
create policy "投自己的票" on public.roadmap_votes for insert to authenticated with check (user_id = auth.uid());
drop policy if exists "看自己的票" on public.roadmap_votes;
create policy "看自己的票" on public.roadmap_votes for select to authenticated using (user_id = auth.uid());
drop policy if exists "收回自己的票" on public.roadmap_votes;
create policy "收回自己的票" on public.roadmap_votes for delete to authenticated using (user_id = auth.uid());

-- 只公開總票數，不公開誰投了什麼
create or replace function public.roadmap_tally() returns table (item_id text, votes bigint)
language sql stable security definer set search_path = public as $$
  select item_id, count(*) from public.roadmap_votes group by item_id;
$$;
grant execute on function public.roadmap_tally() to anon, authenticated;

-- ---------- 照片儲存（私人 bucket） ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('label-photos', 'label-photos', false, 1500000, array['image/jpeg', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = 1500000, allowed_mime_types = array['image/jpeg', 'image/webp'];

create or replace function public.can_view_photo(folder text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.submissions s
    where s.id::text = folder and (s.user_id = auth.uid() or s.status = 'confirming' or public.is_admin()));
$$;

-- 路徑固定為 {submission id}/{front|ingredients|nutrition}.jpg，每筆最多三張
drop policy if exists "上傳照片" on storage.objects;
create policy "上傳照片" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'label-photos'
    and name ~ '^[0-9a-f-]{36}/(front|ingredients|nutrition)\.(jpg|webp)$'
    and exists (select 1 from public.submissions s
      where s.id::text = (storage.foldername(name))[1] and s.user_id = auth.uid() and s.status = 'uploading'));
drop policy if exists "看照片" on storage.objects;
create policy "看照片" on storage.objects for select to authenticated
  using (bucket_id = 'label-photos' and public.can_view_photo((storage.foldername(name))[1]));
drop policy if exists "刪照片" on storage.objects;
create policy "刪照片" on storage.objects for delete to authenticated
  using (
    bucket_id = 'label-photos'
    and exists (select 1 from public.submissions s
      where s.id::text = (storage.foldername(name))[1]
        and ((s.user_id = auth.uid() and s.status in ('uploading', 'pending')) or public.is_admin())));

-- ---------- 資料表權限（不依賴專案的自動授權設定；實際能做什麼仍由上面的 RLS 規則決定） ----------
revoke all on public.admins, public.submissions, public.transcriptions, public.confirmations, public.roadmap_votes from anon;
grant select on public.admins to authenticated;
grant select, insert, update, delete on public.submissions to authenticated;
grant select, insert, update, delete on public.transcriptions to authenticated;
grant select, insert on public.confirmations to authenticated;
grant select, insert, delete on public.roadmap_votes to authenticated;
