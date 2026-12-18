// 把 .cache/raw/*.json 整理成網站資料 site/data/products.json 與審核清單 review/pending.json
// 會保留 data/overrides.json（人工審核結果）的修正
import { readdir } from 'node:fs/promises';
import { readJson, writeJson, CACHE_DIR } from './lib/fetch.mjs';
import { parseList, annotate, buildMatcher } from './lib/ingredients.mjs';
import { BRANDS } from './brands.mjs';
import { loadSupplements, nameKey, similarity, brandMatches } from './lib/supplement.mjs';
import { categorize, parseAllergens, dietOf } from './lib/rules.mjs';
import { applyCrowd } from './lib/crowd.mjs';

const ROOT = new URL('../', import.meta.url);
const today = new Date().toISOString().slice(0, 10);
const substances = await readJson(new URL('site/data/substances.json', ROOT), []);
const match = buildMatcher(substances);
const overrides = await readJson(new URL('data/overrides.json', ROOT), {});
const AKA = await readJson(new URL('data/aka.json', ROOT), {});
const akaRules = (AKA.rules || []).map((r) => ({ ...r, re: new RegExp(r.match, 'i') }));
// 隱藏搜尋詞（俗稱、同義詞、子品牌），只給搜尋用，網站不顯示
function keywordsOf(p, brand, prefixes = []) {
  const name = `${p.name} ${p.flavor || ''}`.normalize('NFKC');
  const full = [brand.name, ...prefixes, p.name].join(' ').normalize('NFKC');
  const out = [...prefixes];
  for (const group of AKA.synonyms || []) if (group.some((w) => name.includes(w))) out.push(...group);
  for (const r of akaRules) if ((!r.brand || r.brand === brand.id) && r.re.test(full)) out.push(...r.aka);
  out.push(...(AKA.categories?.[p.category] || []), ...(AKA.products?.[p.id] || []));
  const seen = new Set();
  return out.map((w) => w.trim()).filter((w) => w && w !== brand.name && !name.includes(w) && !seen.has(w) && seen.add(w));
}
const ignored = new Set(await readJson(new URL('data/ignored-terms.json', ROOT), []));

// ---------- 品名與容量 ----------
const SIZE_RE = /(\d+(?:\.\d+)?)\s*(公克|克|g|G|kg|KG|公斤|毫升|ml|mL|ML|cc|CC|公升|L)(?![a-z])/;
const PACK_RE = /[x×X*＊]\s*(\d+)\s*(入|包|罐|瓶|盒|袋|杯|支|條|片|組)?|(\d+)\s*(入|包入|罐入|瓶入|盒入|袋入|杯入|支入)/;
function splitTitle(title, brand) {
  let t = title.normalize('NFKC').replace(/※.*$/, '').replace(/[(（][^()（）]*(入|包|支|片|罐|瓶|\dg|公克|毫升|ml)[^()（）]*[)）]/gi, ' ').replace(/【[^】]*】|\[[^\]]*\]|（[^）]*箱[^）]*）|\([^)]*箱[^)]*\)/g, ' ').trim();
  const size = t.match(SIZE_RE);
  const pack = t.match(PACK_RE);
  let name = t;
  let prefix = null;
  for (const pre of [brand.name, ...brand.slugs, ...brand.aliases, ...brand.sub]) {
    if (name.startsWith(pre)) { name = name.slice(pre.length); prefix = pre; break; }
  }
  name = name
    .replace(new RegExp(SIZE_RE.source, 'g'), ' ')
    .replace(new RegExp(PACK_RE.source, 'g'), ' ')
    .replace(/(箱購|整箱|量販包|家庭號|超值|組合|特惠|限量|盒裝|BOX盒|BOX|箱裝|瓶裝|罐裝)/gi, ' ')
    .replace(/[\s\-_/|]+/g, ' ')
    .replace(/\s*\b(TP|PET|Pet|pet|can|CAN|Can|BIB|LL)\b\s*$/g, '')
    .replace(/\s*(鋁罐|寶特瓶|利樂包|易開罐|鐵罐|玻璃瓶)\s*$/g, '')
    .replace(/[(（]\s*[)）]/g, '')
    .replace(/^[×xX\s]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  const sizeStr = size ? `${size[1]}${normUnit(size[2])}` : null;
  const packN = pack ? +(pack[1] || pack[3]) : null;
  return { name: name || title, prefix, size: sizeStr ? (packN && packN > 1 ? `${sizeStr}×${packN}` : sizeStr) : null, unitSize: sizeStr };
}
function normUnit(u) {
  u = u.toLowerCase();
  return { '公克': 'g', '克': 'g', g: 'g', kg: 'kg', '公斤': 'kg', '毫升': 'ml', ml: 'ml', cc: 'ml', '公升': 'L', l: 'L' }[u] || u;
}


function gmoOf(lines, ingredientText) {
  const all = [...lines, ingredientText || ''].join(' ');
  if (/高層次加工.*基因改造|基因改造.*高層次加工/.test(all)) return { status: 'gmo-free-highly-processed', raw: lines[0] || null };
  const NON = /非基因改造|非基改|(不含|無|未使用|未含)基因改造(原料|成分)?/g;
  if (/基因改造/.test(all.replace(NON, ''))) return { status: 'gmo-contains', raw: lines.find((l) => /基因改造/.test(l.replace(NON, ''))) || null };
  if (NON.test(all)) return { status: 'non-gmo-claimed', raw: (all.match(/[^、，。]*非基(因改造|改)[^、，。]*/) || [])[0] || null };
  return { status: 'unknown', raw: null };
}

function labelsOf(certLines, gmo) {
  const out = [];
  const t = certLines.join(' ');
  if (/CAS/.test(t) && /(認證|標章|產品)/.test(t) && !/^[^。]*CAS[^。]*(豬|雞|肉)為原料[^。]*$/.test(t)) out.push({ id: 'cas', evidence: certLines.find((l) => /CAS/.test(l)) });
  if (/產銷履歷/.test(t)) out.push({ id: 'tap', evidence: certLines.find((l) => /產銷履歷/.test(l)) });
  if (/有機/.test(t) && /(認證|標章|驗證)/.test(t)) out.push({ id: 'organic', evidence: certLines.find((l) => /有機/.test(l)) });
  if (/雨林聯盟|Rainforest/i.test(t)) out.push({ id: 'rainforest', evidence: certLines.find((l) => /雨林|Rainforest/i.test(l)) });
  if (/動物福利|人道飼養/.test(t)) out.push({ id: 'animal-welfare', evidence: certLines.find((l) => /動物福利|人道/.test(l)) });
  if (gmo.status === 'non-gmo-claimed') out.push({ id: 'non-gmo', evidence: gmo.raw });
  return out;
}

function pickNutrition(tables, issues, cat = '') {
  if (!tables.length) return null;
  for (const x of tables) if (!x.basis && !x.serving && /^(drink|dairy\.milk|dairy\.yogurt)/.test(cat)) x.basis = 'liquid';
  const t = tables[0];
  if (tables.length > 1) {
    const a = t.per100.kcal, others = tables.slice(1).map((x) => x.per100.kcal).filter((x) => x != null);
    if (a != null && others.some((b) => Math.abs(a - b) / Math.max(a, b) > 0.03)) {
      issues.push({ field: 'nutrition', type: 'conflict', note: `頁面上有 ${tables.length} 組營養標示，每100熱量不一致：${[a, ...others].join(' / ')}`, candidates: tables.map((x) => ({ per100: x.per100, perServing: x.perServing, serving: x.serving })) });
    }
  }
  if (t.assumedPer100) issues.push({ field: 'nutrition', type: 'verify', note: '營養標示沒有寫「每份」或「每100」，暫時當作每100，請對照包裝確認' });
  const n = { basis: t.basis || (t.serving?.unit === 'ml' ? 'liquid' : 'solid'), serving: t.serving, servingsPerPack: t.perPack, perServing: t.perServing, per100: { ...t.per100 } };
  // 只有每份時換算每100
  if (!Object.keys(n.per100).length && t.serving?.size) {
    for (const [k, v] of Object.entries(t.perServing)) n.per100[k] = Math.round((v / t.serving.size) * 1000) / 10;
    n.per100Computed = true;
  }
  return n;
}

// ---------- 主流程 ----------
const files = (await readdir(new URL('raw/', CACHE_DIR))).filter((f) => f.endsWith('.json'));
const groups = new Map();
const stats = { raw: files.length, excluded: 0, uncategorized: 0, noIngredients: 0 };
const uncategorized = [];

for (const f of files) {
  const r = await readJson(new URL(`raw/${f}`, CACHE_DIR));
  const brand = BRANDS.find((b) => b.id === r.brandId);
  const cat = categorize(r.title, r.breadcrumb || []);
  if (cat === 'EXCLUDE') { stats.excluded++; continue; }
  if (!cat) { stats.uncategorized++; uncategorized.push(`${r.title} | ${(r.breadcrumb || []).join('>')}`); continue; }
  const { name, size, prefix } = splitTitle(r.title, brand);
  const key = `${brand.id}|${name.normalize('NFKC').replace(/\s/g, '').toLowerCase()}`;
  if (!groups.has(key)) groups.set(key, { raws: [], brand, name, cat, prefixes: new Set() });
  groups.get(key).raws.push({ ...r, size });
  if (prefix && prefix !== brand.name) groups.get(key).prefixes.add(prefix);
}

// ---------- 其他來源補資料 ----------
const supplements = await loadSupplements();
const brandWords = (b) => [b.name, ...b.aliases, ...b.sub, ...b.slugs];
for (const s of supplements) {
  s.brand = s.brandId ? BRANDS.find((b) => b.id === s.brandId) : BRANDS.find((b) => brandMatches(b, s.brandText) || brandMatches(b, s.title.slice(0, 6)));
  if (s.brand) s.key = nameKey(s.title, brandWords(s.brand));
}
const usable = supplements.filter((s) => s.brand && (s.ingredients.length || s.nutrition.length || s.barcode));
// 一對一配對：所有（商品, 來源）組合依相似度排序，貪婪配對；口味不同（字數差太多）不配
const assign = new Map();
{
  const pairs = [];
  for (const g of groups.values()) {
    const k = nameKey(g.name, brandWords(g.brand));
    for (const s of usable) {
      if (s.brand.id !== g.brand.id) continue;
      const sim = similarity(k, s.key);
      if (sim >= 0.8 && Math.abs(k.length - s.key.length) <= 2) pairs.push({ g, s, sim });
    }
  }
  pairs.sort((a, b) => b.sim - a.sim);
  const usedS = new Set();
  for (const p of pairs) if (!assign.has(p.g) && !usedS.has(p.s)) { assign.set(p.g, p); usedS.add(p.s); }
}
const bestSupplement = (g) => assign.get(g) || null;
// 只在其他來源出現、萬家福沒有的商品：也建立群組
const fromSupp = new Map();
for (const s of usable) {
  if (!s.ingredients.length) continue;
  const cat = categorize(s.title, []);
  if (!cat || cat === 'EXCLUDE') continue;
  const { name, size } = splitTitle(s.title, s.brand);
  const key = `${s.brand.id}|${name.normalize('NFKC').replace(/\s/g, '').toLowerCase()}`;
  if (groups.has(key) || fromSupp.has(key)) continue;
  fromSupp.set(key, { raws: [], brand: s.brand, name, cat, suppOnly: s, size });
}

const products = [];
const usedIds = new Set();
const pending = [];
const noData = [];
const usedSupp = new Set();
const richness = (x) => (x.ingredients.length ? 2 : 0) + (x.nutrition.length ? 2 : 0) + (x.allergens.length ? 1 : 0) - (x.ingredients.length > 1 ? 0.5 : 0);
for (const g of [...groups.values(), ...fromSupp.values()]) {
  let r;
  if (g.suppOnly) {
    const s = g.suppOnly;
    // 若已被某個萬家福商品用掉就略過
    if (usedSupp.has(s)) continue;
    r = { sku: (s.barcode || s.id || s.url).toString().replace(/\D/g, '').slice(-13) || String(products.length), url: s.url, title: s.title, image: null, breadcrumb: [], spec: {},
      ingredients: s.ingredients, nutrition: s.nutrition, allergens: s.allergens || [], diet: s.diet || null, origin: s.origin || null, gmoLines: [], certLines: [], size: g.size };
    g.raws = [r];
  } else {
    g.raws.sort((a, b) => richness(b) - richness(a) || a.sku.localeCompare(b.sku));
    r = { ...g.raws[0] };
  }
  const extraSources = [];
  const supIssues = [];
  let barcodes = [];
  let suppImage = null;
  const idPrefix = g.suppOnly && g.suppOnly.source !== g.brand.id ? `${g.brand.id}-${g.suppOnly.source}-` : `${g.brand.id}-`;
  const ovPre = overrides[`${idPrefix}${r.sku}`];
  const best = g.suppOnly ? { s: g.suppOnly, sim: 1 } : ovPre?.dropSupplement ? null : bestSupplement(g);
  if (best) {
    const { s, sim } = best;
    const filled = [];
    if (!r.ingredients.length && s.ingredients.length) { r.ingredients = s.ingredients; filled.push('成分'); }
    if (!r.nutrition.length && s.nutrition.length) { r.nutrition = s.nutrition; filled.push('營養標示'); }
    if (!r.allergens.length && s.allergens?.length) { r.allergens = s.allergens; filled.push('過敏原'); }
    if (!r.diet && s.diet) r.diet = s.diet;
    if (!r.origin && s.origin) r.origin = s.origin;
    if (s.barcode && sim >= 0.95) barcodes = [s.barcode];
    suppImage = s.image;
    r._allergenIds = s.allergenIds; r._sharedIds = s.sharedIds; r._stores = s.stores; r._storeLabel = s.label;
    if (filled.length || barcodes.length) {
      usedSupp.add(s);
      extraSources.push({ type: s.source, label: s.label, url: s.url, fetchedAt: today });
      if (!g.suppOnly) supIssues.push({ field: 'source', type: 'verify', note: `${filled.length ? filled.join('、') : '條碼'}來自${s.label}（品名相似度 ${sim.toFixed(2)}：「${s.title}」），請確認是同一商品` });
    }
  }
  if (!r.ingredients.length && !r.nutrition.length) {
    stats.noIngredients++;
    noData.push({ title: r.title, brand: g.brand.name, category: g.cat, url: r.url });
    continue;
  }
  let id = `${idPrefix}${r.sku}`;
  // 同一條碼被品牌官網用在不同商品上時（例如限定款），用來源頁編號區分
  if (usedIds.has(id)) id += `-${(r.url || '').match(/(\d+)\D*$/)?.[1] || usedIds.size}`;
  usedIds.add(id);
  const issues = [...supIssues];
  const ingRaw = r.ingredients[0] || null;
  if (r.ingredients.length > 1) issues.push({ field: 'ingredients', type: 'conflict', note: `頁面上有 ${r.ingredients.length} 份成分寫法`, candidates: r.ingredients });
  if (!ingRaw) issues.push({ field: 'ingredients', type: 'missing', note: '找不到成分' });
  const items = ingRaw ? annotate(parseList(ingRaw), match) : [];
  const unmatchedFunctions = [];
  (function walk(arr) { for (const it of arr) { if (it.function && it.children) for (const c of it.children) if (!c.substance && !c.children && !ignored.has(c.text.replace(/\s/g, ''))) unmatchedFunctions.push(`${it.function}：${c.text}`); if (it.children) walk(it.children); } })(items);
  if (unmatchedFunctions.length) issues.push({ field: 'substances', type: 'unmatched', note: '下列添加物沒有對應到成分資料庫', candidates: unmatchedFunctions });
  const nutrition = pickNutrition(r.nutrition, issues, g.cat);
  if (!nutrition) issues.push({ field: 'nutrition', type: 'missing', note: '找不到營養標示' });
  else {
    // 合理性檢查：熱量 ≈ 蛋白質×4 + 脂肪×9 + 碳水×4；每100數值不可超過物理上限
    const v = nutrition.per100 || {};
    const est = (v.protein ?? 0) * 4 + (v.fat ?? 0) * 9 + (v.carb ?? 0) * 4;
    const bad = [];
    if (v.kcal != null && est > 20 && Math.abs(v.kcal - est) / Math.max(v.kcal, est) > 0.25) bad.push(`熱量 ${v.kcal} 與三大營養素推算的 ${Math.round(est)} 差距大`);
    if ((v.kcal ?? 0) > 900) bad.push('每100熱量超過900大卡');
    if ((v.protein ?? 0) + (v.fat ?? 0) + (v.carb ?? 0) > 105) bad.push('每100的蛋白質＋脂肪＋碳水超過100公克');
    if ((v.sugar ?? 0) > (v.carb ?? Infinity) + 0.5) bad.push('糖大於碳水化合物');
    if ((v.satFat ?? 0) > (v.fat ?? Infinity) + 0.5) bad.push('飽和脂肪大於脂肪');
    if (bad.length) issues.push({ field: 'nutrition', type: 'verify', note: `營養標示可能判讀錯誤：${bad.join('；')}` });
  }
  const gmo = gmoOf(r.gmoLines, ingRaw);
  const labels = labelsOf(r.certLines, gmo);
  if (labels.length) issues.push({ field: 'labels', type: 'verify', note: '自動偵測到標籤，請確認是認證而非宣稱', candidates: labels.map((l) => `${l.id}：${l.evidence || ''}`) });
  let allergens = parseAllergens(r.allergens);
  if (!allergens && r._allergenIds?.length) allergens = { contains: r._allergenIds, sharedLine: r._sharedIds || [], raw: '' };
  const variants = g.raws.map((x) => ({ size: x.size, sku: x.sku, barcodes: [] }))
    .filter((v, i, a) => a.findIndex((y) => y.size === v.size) === i);
  if (barcodes.length) variants[0].barcodes = barcodes;
  const p = {
    id,
    name: g.name,
    brand: g.brand.id,
    category: g.cat,
    variants,
    ingredients: ingRaw ? { raw: ingRaw, items } : null,
    nutrition,
    allergens,
    gmo,
    origin: r.origin ? { country: r.origin.replace(/^中華民國$/, '台灣') } : null,
    diet: dietOf(r.diet),
    labels,
    stores: { pxmart: { status: 'unknown', verified: false }, seven: { status: 'unknown', verified: false }, family: { status: 'unknown', verified: false } },
    images: r.image ? [{ kind: 'front', file: `${r.image}?sw=480&sh=480`, sourceUrl: r.url, credit: '萬家福線上購物' }]
      : suppImage ? [{ kind: 'front', file: suppImage, sourceUrl: extraSources[0]?.url, credit: extraSources[0]?.label }] : [],
    sources: [...(g.suppOnly ? [] : g.raws.map((x) => ({ type: 'uni-prosperity', label: '萬家福線上購物', url: x.url, fetchedAt: today }))), ...extraSources],
    review: { status: 'needs-review', issues },
    updatedAt: today,
  };
  // 品牌官網列出的販售通路（未經人工確認）
  if (r._stores) for (const [k, yes] of Object.entries(r._stores)) if (yes) p.stores[k] = { status: 'yes', verified: false, source: r._storeLabel };
  // 套用人工審核結果
  const o = overrides[id];
  if (o?.hidden) continue;
  if (o) {
    if (o.stores) p.stores = { ...p.stores, ...o.stores };
    if (o.barcodes) p.variants[0].barcodes = o.barcodes;
    if (o.ingredients?.raw) {
      p.ingredients = { raw: o.ingredients.raw, items: annotate(parseList(o.ingredients.raw), match) };
      p.review.issues = p.review.issues.filter((i) => i.field !== 'ingredients');
    }
    if (o.nutrition) { p.nutrition = o.nutrition; p.review.issues = p.review.issues.filter((i) => i.field !== 'nutrition'); }
    if (o.labelsKeep) { p.labels = p.labels.filter((l) => o.labelsKeep.includes(l.id)); p.review.issues = p.review.issues.filter((i) => i.field !== 'labels'); }
    for (const k of ['name', 'category', 'diet', 'origin', 'allergens', 'gmo']) if (o[k] !== undefined) p[k] = o[k];
    if (o.supplementOk) p.review.issues = p.review.issues.filter((i) => i.field !== 'source');
    if (o.nutritionOk) p.review.issues = p.review.issues.filter((i) => !(i.field === 'nutrition' && i.type === 'verify'));
    if (o.nutritionBad && !o.nutrition) { p.nutrition = null; p.review.issues = p.review.issues.filter((i) => i.field !== 'nutrition'); p.review.issues.push({ field: 'nutrition', type: 'missing', note: '原本的營養標示經確認不正確，請補上' }); }
    const storesDone = Object.values(p.stores).every((s) => s.verified);
    if (storesDone && !p.review.issues.length) p.review.status = 'verified';
  }
  // 一小包幾公克（獨立包裝的零食）：與外包裝尺寸無關，家庭號只是多裝幾包。
  // 人工填寫優先；品名寫「N入／N小包」且包裝標示的份數也是 N 時自動帶入每份重量，標為待確認。
  if (o?.unit) { if (o.unit.grams) p.unit = { grams: o.unit.grams, verified: true }; }
  else if (p.nutrition?.basis !== 'liquid' && p.nutrition?.serving?.size) {
    const titles = [g.name, ...g.raws.map((x) => x.title || '')].join(' ').normalize('NFKC');
    const m = titles.match(/(\d+)\s*(?:入|小包|包入)/);
    if (m && +m[1] > 1 && +m[1] === p.nutrition.servingsPerPack) { p.unit = { grams: p.nutrition.serving.size, verified: false }; stats.unitAuto = (stats.unitAuto || 0) + 1; }
  }
  const kw = keywordsOf(p, g.brand, [...(g.prefixes || [])]);
  if (kw.length) p.keywords = kw;
  products.push(p);
  pending.push({ id, title: `${g.brand.name} ${g.name}`, category: g.cat, image: p.images[0]?.file, url: r.url, issues: p.review.issues });
}

// 套用網友上傳、三人確認通過的資料（data/crowd.json，由每晚發布程式維護）
const brandsOut = BRANDS.map(({ id, name, aliases }) => ({ id, name, aliases }));
const crowd = await readJson(new URL('data/crowd.json', ROOT), { entries: {} });
const crowdResult = applyCrowd(products, brandsOut, crowd, match, today);
stats.crowd = crowdResult.applied.length;
for (const x of crowdResult.skipped) console.warn(`網友資料 ${x.key}：${x.reason}`);
products.sort((a, b) => a.brand.localeCompare(b.brand) || a.name.localeCompare(b.name, 'zh-Hant'));
await writeJson(new URL('site/data/products.json', ROOT), { meta: { updatedAt: today, count: products.length }, products });
await writeJson(new URL('site/data/brands.json', ROOT), brandsOut);
await writeJson(new URL('review/pending.json', ROOT), { generatedAt: today, items: pending });
await writeJson(new URL('uncategorized.json', CACHE_DIR), uncategorized);
await writeJson(new URL('review/no-data.json', ROOT), { generatedAt: today, note: '萬家福與其他來源都找不到成分和營養標示的商品，需要拍包裝或人工查詢', items: noData });
stats.fromOtherSources = products.filter((p) => p.sources.some((s) => s.type !== 'uni-prosperity')).length;
stats.otherSourceOnly = products.filter((p) => !p.sources.some((s) => s.type === 'uni-prosperity')).length;
stats.withBarcode = products.filter((p) => p.variants.some((v) => v.barcodes.length)).length;

const byCat = {}; for (const p of products) byCat[p.category] = (byCat[p.category] || 0) + 1;
const issueCount = {}; for (const x of pending) for (const i of x.issues) issueCount[`${i.field}.${i.type}`] = (issueCount[`${i.field}.${i.type}`] || 0) + 1;
console.log(JSON.stringify({ ...stats, products: products.length, byCat, issueCount }, null, 1));
