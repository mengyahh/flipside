// 每晚發布：把 Supabase 上三人確認通過（approved）的資料，寫進 data/crowd.json 並更新網站資料
// 用法（GitHub Actions 每天執行，也可以在本機手動跑）：
//   SUPABASE_URL=... SUPABASE_SERVICE_KEY=... node scripts/07-crowd.mjs apply   # 抓資料、更新檔案
//   SUPABASE_URL=... SUPABASE_SERVICE_KEY=... node scripts/07-crowd.mjs mark    # 推上 GitHub 之後：標成已發布、清理照片
// SUPABASE_SERVICE_KEY 是 service_role 金鑰，權限很大：只放在 GitHub Secrets，不要寫進任何檔案。
import { readJson, writeJson } from './lib/fetch.mjs';
import { buildMatcher } from './lib/ingredients.mjs';
import { applyCrowd } from './lib/crowd.mjs';

const ROOT = new URL('../', import.meta.url);
const BASE = process.env.SUPABASE_URL?.replace(/\/$/, '');
const KEY = process.env.SUPABASE_SERVICE_KEY;
if (!BASE || !KEY) { console.error('需要環境變數 SUPABASE_URL 和 SUPABASE_SERVICE_KEY'); process.exit(1); }
const BUCKET = 'label-photos';
const PENDING_FILE = new URL('.cache/crowd-pending.json', ROOT);
const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10); // 台灣日期

async function api(path, { method = 'GET', body, prefer } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', ...(prefer ? { Prefer: prefer } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}
const rest = (q, opts) => api(`/rest/v1/${q}`, opts);
const inList = (ids) => `(${ids.map((x) => `"${x}"`).join(',')})`;

async function apply() {
  const subs = await rest('submissions?status=eq.approved&select=id,product_id,barcode,name_hint,photos,created_at&order=created_at');
  console.log(`通過確認、等待發布：${subs.length} 筆`);
  const crowdUrl = new URL('data/crowd.json', ROOT);
  const crowd = await readJson(crowdUrl, { note: '網友上傳照片、三人確認通過的資料。由 scripts/07-crowd.mjs 每晚更新，請勿手動修改。', entries: {} });
  const ready = [];
  if (subs.length) {
    const trs = await rest(`transcriptions?active=eq.true&submission_id=in.${inList(subs.map((s) => s.id))}&select=*`);
    const trBy = new Map(trs.map((t) => [t.submission_id, t]));
    const oks = await rest(`confirmations?verdict=eq.match&transcription_id=in.${inList(trs.map((t) => t.id))}&select=transcription_id`);
    for (const s of subs) {
      const t = trBy.get(s.id); if (!t) { console.warn(`  ${s.id}：找不到目前版本，略過`); continue; }
      const key = s.product_id || `crowd-${s.barcode || s.id.slice(0, 8)}`;
      crowd.entries[key] = {
        productId: s.product_id || null, submission: s.id, barcode: s.barcode || null, approvedAt: today,
        confirmedBy: oks.filter((c) => c.transcription_id === t.id).length,
        data: { product_name: t.product_name, ingredients_raw: t.ingredients_raw, nutrition: t.nutrition, allergens_raw: t.allergens_raw,
          diet: t.diet, origin: t.extra?.origin || null, other_notes: t.extra?.other_notes || null,
          category: t.extra?.category || null, brand: t.extra?.brand || null },
      };
      ready.push({ key, sid: s.id });
    }
  }
  // 每次都整份重新套用，確保網站資料和 crowd.json 一致
  const site = await readJson(new URL('site/data/products.json', ROOT));
  const brands = await readJson(new URL('site/data/brands.json', ROOT), []);
  const substances = await readJson(new URL('site/data/substances.json', ROOT), []);
  const { applied, skipped } = applyCrowd(site.products, brands, crowd, buildMatcher(substances), today);
  for (const x of skipped) console.warn(`  ${x.key}：${x.reason}`);
  // 套用失敗的不要留在 crowd.json，下次修好再發布
  for (const x of skipped) if (ready.some((r) => r.key === x.key)) delete crowd.entries[x.key];
  site.products.sort((a, b) => a.brand.localeCompare(b.brand) || a.name.localeCompare(b.name, 'zh-Hant'));
  site.meta = { ...site.meta, count: site.products.length, crowdUpdatedAt: today };
  await writeJson(crowdUrl, crowd);
  await writeJson(new URL('site/data/products.json', ROOT), site);
  await writeJson(new URL('site/data/brands.json', ROOT), brands);
  const done = ready.filter((r) => applied.includes(r.key)).map((r) => r.sid);
  await writeJson(PENDING_FILE, { publish: done });
  console.log(`已套用 ${applied.length} 筆網友資料；這次新發布 ${done.length} 筆`);
}

async function removePhotos(rows, label) {
  for (const s of rows) {
    const paths = (s.photos || []).map((k) => `${s.id}/${k}.jpg`);
    if (paths.length) await api(`/storage/v1/object/${BUCKET}`, { method: 'DELETE', body: { prefixes: paths } });
    await rest(`submissions?id=eq.${s.id}`, { method: 'PATCH', body: { photos: [] } });
  }
  if (rows.length) console.log(`已刪除照片（${label}）：${rows.length} 筆`);
}

async function mark() {
  const { publish = [] } = await readJson(PENDING_FILE, {});
  if (publish.length) {
    await rest(`submissions?id=in.${inList(publish)}&status=eq.approved`, { method: 'PATCH', body: { status: 'published', published_at: new Date().toISOString() } });
    console.log(`已標成已發布：${publish.length} 筆`);
  }
  // 照片保存期限：三人都看不清楚 → 立刻刪；沒採用 → 30 天；已發布 → 180 天（文字資料保留）
  const day = (n) => new Date(Date.now() - n * 864e5).toISOString();
  const hasPhotos = 'photos=neq.{}';
  await removePhotos(await rest(`submissions?status=eq.rejected&unclear=eq.true&${hasPhotos}&select=id,photos`), '三人看不清楚');
  await removePhotos(await rest(`submissions?status=eq.rejected&created_at=lt.${day(30)}&${hasPhotos}&select=id,photos`), '未採用超過 30 天');
  await removePhotos(await rest(`submissions?status=eq.published&published_at=lt.${day(180)}&${hasPhotos}&select=id,photos`), '發布超過 180 天');
}

const cmd = process.argv[2];
if (cmd === 'apply') await apply();
else if (cmd === 'mark') await mark();
else { console.error('用法：node scripts/07-crowd.mjs apply|mark'); process.exit(1); }
