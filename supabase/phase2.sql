-- 翻背面 第二階段：參與共編（確認、修正、略過、照片有問題）、排行榜、發布
-- 用法：先執行過 schema.sql，再把這份整份貼到 Supabase 的 SQL Editor 執行。可重複執行。
--
-- 規則：
--   - 每一筆上傳（submission）有一個「目前版本」的文字（transcriptions 裡 active = true 的那筆）
--   - 幫忙的人（必須 Google 登入）對每一筆上傳只能參與一次：確認一致／修正／略過／回報照片有問題
--   - 上傳者、寫過任何一個版本的人（包含站長轉文字）都不能再參與這一筆
--   - 目前版本有 3 個人確認一致 → approved；有人修正 → 產生新版本，票數重算
--   - 3 個人略過 → 照片視為看不清楚，退回（rejected），照片在下一次發布時刪除，等人重新上傳
--   - 有人回報照片有問題 → needs_review，站長處理
--   - 網站上已有的商品：上傳照片後，網站上現有的文字直接當第一個版本，跳過站長轉寫

-- ---------- 狀態多一個 published（已發布到網站） ----------
alter table public.submissions drop constraint if exists submissions_status_check;
alter table public.submissions add constraint submissions_status_check
  check (status in ('uploading', 'pending', 'confirming', 'approved', 'rejected', 'needs_review', 'published'));
alter table public.submissions add column if not exists unclear boolean not null default false; -- 三人略過
alter table public.submissions add column if not exists published_at timestamptz;

-- 上傳者只能把自己的 uploading 改成 pending；站長、系統函式、發布程式（service_role）不受限
create or replace function public.guard_submission_update() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if public.is_admin() or current_setting('flipside.sys', true) = '1'
     or coalesce(auth.jwt() ->> 'role', '') = 'service_role' then return new; end if;
  if old.status <> 'uploading' or new.status not in ('uploading', 'pending')
     or new.user_id is distinct from old.user_id or new.anonymous <> old.anonymous
     or new.admin_note is distinct from old.admin_note or new.unclear <> old.unclear then
    raise exception '不能修改這筆資料';
  end if;
  return new;
end $$;

-- ---------- 版本 ----------
alter table public.transcriptions add column if not exists source text not null default 'admin';
alter table public.transcriptions drop constraint if exists transcriptions_source_check;
alter table public.transcriptions add constraint transcriptions_source_check check (source in ('admin', 'site', 'edit'));
alter table public.transcriptions add column if not exists based_on uuid references public.transcriptions on delete set null;

-- ---------- 參與紀錄（沿用 confirmations） ----------
alter table public.confirmations add column if not exists submission_id uuid references public.submissions on delete cascade;
update public.confirmations c set submission_id = t.submission_id
  from public.transcriptions t where t.id = c.transcription_id and c.submission_id is null;
alter table public.confirmations drop constraint if exists confirmations_verdict_check;
alter table public.confirmations add constraint confirmations_verdict_check
  check (verdict in ('match', 'mismatch', 'edit', 'skip', 'problem'));
create unique index if not exists confirmations_once_per_submission on public.confirmations (submission_id, user_id);
create index if not exists confirmations_user_idx on public.confirmations (user_id, created_at);

-- 參與只能透過下面的函式，不能直接寫入
drop policy if exists "確認者新增" on public.confirmations;
revoke insert on public.confirmations from authenticated;
drop trigger if exists tally_confirmations on public.confirmations;

-- ---------- 能不能參與這一筆 ----------
create or replace function public.can_review(sid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and not public.is_anonymous_user()
    and exists (select 1 from public.submissions s where s.id = sid and s.status = 'confirming'
      and s.user_id is distinct from auth.uid())
    and not exists (select 1 from public.transcriptions t where t.submission_id = sid and t.created_by = auth.uid())
    and not exists (select 1 from public.confirmations c where c.submission_id = sid and c.user_id = auth.uid());
$$;
-- 舊的 can_confirm 改成同一套規則
create or replace function public.can_confirm(tid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.transcriptions t where t.id = tid and t.active and public.can_review(t.submission_id));
$$;

-- ---------- 待確認清單 ----------
drop function if exists public.confirm_tasks(int);
create or replace function public.confirm_tasks(max_rows int default 1)
returns table (transcription_id uuid, submission_id uuid, photos text[], product_id text, barcode text, name_hint text,
  product_name text, ingredients_raw text, nutrition jsonb, allergens_raw text, diet text, extra jsonb,
  source text, confirmed bigint, total bigint)
language sql stable security definer set search_path = public as $$
  with pool as (
    select t.*, s.photos, s.product_id, s.barcode, s.name_hint, s.created_at as s_created,
      (select count(*) from public.confirmations c where c.transcription_id = t.id and c.verdict = 'match') as ok
    from public.transcriptions t join public.submissions s on s.id = t.submission_id
    where t.active and s.status = 'confirming' and public.can_review(s.id)
  )
  select id, submission_id, photos, product_id, barcode, name_hint, product_name, ingredients_raw, nutrition, allergens_raw, diet,
    extra, source, ok, (select count(*) from pool)
  from pool
  order by ok desc, s_created  -- 差一點就完成的優先
  limit least(greatest(max_rows, 1), 10);
$$;
revoke execute on function public.confirm_tasks(int) from anon, public;
grant execute on function public.confirm_tasks(int) to authenticated;

-- 公開的待確認筆數（入口顯示用，不需登入）
create or replace function public.confirm_count() returns bigint
language sql stable security definer set search_path = public as $$
  select count(*) from public.submissions where status = 'confirming';
$$;
grant execute on function public.confirm_count() to anon, authenticated;

-- ---------- 參與：確認一致／略過／照片有問題 ----------
create or replace function public.review_act(tid uuid, act text, note text default null)
returns text language plpgsql security definer set search_path = public as $$
declare sid uuid; n int;
begin
  if act not in ('match', 'skip', 'problem') then raise exception '不支援的動作'; end if;
  select submission_id into sid from public.transcriptions where id = tid and active;
  if sid is null then raise exception '這筆資料已經更新了，請重新整理'; end if;
  if not public.can_review(sid) then raise exception '這筆你不能再確認了'; end if;
  if act = 'problem' and coalesce(trim(note), '') = '' then raise exception '請說明照片有什麼問題'; end if;
  insert into public.confirmations (transcription_id, submission_id, verdict, comment)
    values (tid, sid, act, left(note, 300));
  perform set_config('flipside.sys', '1', true);
  if act = 'match' then
    select count(*) into n from public.confirmations where transcription_id = tid and verdict = 'match';
    if n >= 3 then update public.submissions set status = 'approved' where id = sid and status = 'confirming'; return 'approved'; end if;
  elsif act = 'skip' then
    select count(*) into n from public.confirmations where submission_id = sid and verdict = 'skip';
    if n >= 3 then
      update public.submissions set status = 'rejected', unclear = true,
        admin_note = '三位幫手都看不清楚這組照片，照片已移除。歡迎重新拍一次上傳，謝謝你！'
        where id = sid and status = 'confirming';
      return 'unclear';
    end if;
  else
    update public.submissions set status = 'needs_review' where id = sid and status = 'confirming';
    return 'needs_review';
  end if;
  return 'ok';
end $$;
revoke execute on function public.review_act(uuid, text, text) from anon, public;
grant execute on function public.review_act(uuid, text, text) to authenticated;

-- ---------- 參與：修正（產生新版本） ----------
create or replace function public.review_edit(tid uuid, data jsonb, note text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare sid uuid; cur public.transcriptions; nid uuid;
begin
  select * into cur from public.transcriptions where id = tid and active;
  if cur.id is null then raise exception '這筆資料已經更新了，請重新整理'; end if;
  sid := cur.submission_id;
  if not public.can_review(sid) then raise exception '這筆你不能再修改了'; end if;
  if char_length(coalesce(data ->> 'product_name', '')) > 150 or char_length(coalesce(data ->> 'ingredients_raw', '')) > 4000
     or char_length(coalesce(data ->> 'allergens_raw', '')) > 1500 or char_length(coalesce(data ->> 'diet', '')) > 50
     or char_length(coalesce((data -> 'nutrition')::text, '')) > 3000
     or char_length(coalesce(data ->> 'origin', '')) > 200 or char_length(coalesce(data ->> 'other_notes', '')) > 1500 then
    raise exception '內容太長了';
  end if;
  update public.transcriptions set active = false where submission_id = sid and active;
  insert into public.transcriptions (submission_id, created_by, active, source, based_on,
      product_name, ingredients_raw, nutrition, allergens_raw, diet, extra)
    values (sid, auth.uid(), true, 'edit', tid,
      nullif(data ->> 'product_name', ''), nullif(data ->> 'ingredients_raw', ''),
      case when jsonb_typeof(data -> 'nutrition') = 'object' then data -> 'nutrition' end,
      nullif(data ->> 'allergens_raw', ''), nullif(data ->> 'diet', ''),
      -- 分類、品牌等站長填的欄位沿用，只更新產地和其他標示
      coalesce(cur.extra, '{}'::jsonb) || jsonb_build_object('origin', nullif(data ->> 'origin', ''), 'other_notes', nullif(data ->> 'other_notes', '')))
    returning id into nid;
  insert into public.confirmations (transcription_id, submission_id, verdict, comment)
    values (nid, sid, 'edit', left(note, 300));
  return nid;
end $$;
revoke execute on function public.review_edit(uuid, jsonb, text) from anon, public;
grant execute on function public.review_edit(uuid, jsonb, text) to authenticated;

-- ---------- 網站上已有的商品：上傳完直接用網站上的文字當第一個版本 ----------
create or replace function public.start_from_site(sid uuid, data jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.submissions where id = sid and user_id = auth.uid()
                 and status = 'pending' and product_id is not null) then
    raise exception '找不到這筆上傳';
  end if;
  if char_length(data::text) > 8000 then raise exception '內容太長了'; end if;
  insert into public.transcriptions (submission_id, created_by, active, source,
      product_name, ingredients_raw, nutrition, allergens_raw, diet, extra)
    values (sid, null, true, 'site',
      nullif(data ->> 'product_name', ''), nullif(data ->> 'ingredients_raw', ''),
      case when jsonb_typeof(data -> 'nutrition') = 'object' then data -> 'nutrition' end,
      nullif(data ->> 'allergens_raw', ''), nullif(data ->> 'diet', ''),
      jsonb_build_object('origin', nullif(data ->> 'origin', ''), 'other_notes', nullif(data ->> 'other_notes', '')));
  perform set_config('flipside.sys', '1', true);
  update public.submissions set status = 'confirming' where id = sid;
end $$;
revoke execute on function public.start_from_site(uuid, jsonb) from anon, public;
grant execute on function public.start_from_site(uuid, jsonb) to authenticated;

-- ---------- 我的參與次數 ----------
create or replace function public.my_review_count() returns bigint
language sql stable security definer set search_path = public as $$
  select count(*) from public.confirmations where user_id = auth.uid() and verdict in ('match', 'edit');
$$;
grant execute on function public.my_review_count() to authenticated;

-- ---------- 排行榜 ----------
-- 名字遮住中間：王明→王Ｏ、楊曉明→楊Ｏ明、歐陽曉明→歐陽Ｏ明、John Smith→J*** S****
create or replace function public.mask_name(n text) returns text
language plpgsql immutable as $$
declare s text := trim(coalesce(n, '')); len int; w text; out text := '';
begin
  if s = '' then return '匿名幫手'; end if;
  if s ~ '[一-鿿]' then
    s := regexp_replace(s, '\s', '', 'g'); len := char_length(s);
    if len <= 1 then return s; end if;
    if len = 2 then return left(s, 1) || 'Ｏ'; end if;
    if len = 3 then return left(s, 1) || 'Ｏ' || right(s, 1); end if;
    return left(s, 2) || repeat('Ｏ', len - 3) || right(s, 1);
  end if;
  foreach w in array regexp_split_to_array(s, '\s+') loop
    out := out || case when out = '' then '' else ' ' end || left(w, 1) || repeat('*', greatest(char_length(w) - 1, 0));
  end loop;
  return out;
end $$;

-- period：'month'（本月，台灣時間）或 'all'。分數：確認一致或修正各 1 分；修正的版本最後通過，再加 1 分
create or replace function public.leaderboard(period text default 'month')
returns table (rank bigint, name text, points bigint, is_me boolean)
language sql stable security definer set search_path = public as $$
  with since as (
    select case when period = 'all' then '-infinity'::timestamptz
      else (date_trunc('month', now() at time zone 'Asia/Taipei') at time zone 'Asia/Taipei') end as t
  ), pts as (
    select c.user_id, count(*) as p
    from public.confirmations c, since where c.verdict in ('match', 'edit') and c.created_at >= since.t
    group by c.user_id
    union all
    select c.user_id, count(*)
    from public.confirmations c join public.transcriptions t on t.id = c.transcription_id
      join public.submissions s on s.id = t.submission_id, since
    where c.verdict = 'edit' and t.active and s.status in ('approved', 'published') and c.created_at >= since.t
    group by c.user_id
  ), tot as (select user_id, sum(p)::bigint as p from pts group by user_id)
  select rank() over (order by tot.p desc),
    case when coalesce(u.raw_user_meta_data ->> 'hide_rank', '') = 'true' then '匿名幫手'
      else public.mask_name(coalesce(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name')) end,
    tot.p, tot.user_id = auth.uid()
  from tot join auth.users u on u.id = tot.user_id
  order by tot.p desc
  limit 200;
$$;
revoke execute on function public.leaderboard(text) from public;
grant execute on function public.leaderboard(text) to anon, authenticated;

-- ---------- 照片：確認中的資料，登入的人可以看 ----------
-- （沿用 schema.sql 的 can_view_photo，不需修改）
