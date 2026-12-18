// 把網友確認通過的資料（data/crowd.json）套用到網站資料上
// 每晚發布（07-crowd.mjs）和本機重新建置（03-build.mjs）都用這個，網友的資料不會被覆蓋掉
import { parseList, annotate } from './ingredients.mjs';
import { categorize, parseAllergens, dietOf } from './rules.mjs';

const STORE_KEYS = ['pxmart', 'seven', 'family'];

const normUnit = (u, basis) => {
  const x = String(u || '').trim().toLowerCase();
  if (/^(g|公克|克)$/.test(x)) return 'g';
  if (/^(ml|毫升|cc)$/.test(x)) return 'ml';
  return basis === 'liquid' ? 'ml' : 'g';
};
// 營養數字：「<0.5」之類依法可標 0，當作 0；看不懂的略過
const num = (v) => {
  if (typeof v === 'number') return v;
  const s = String(v ?? '').trim();
  if (!s) return undefined;
  if (/^[<＜]/.test(s)) return 0;
  const m = s.match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : undefined;
};
const nums = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, num(v)]).filter(([, v]) => v !== undefined));

export function toNutrition(n) {
  if (!n) return null;
  const perServing = nums(n.per_serving), per100 = nums(n.per_100);
  if (!Object.keys(perServing).length && !Object.keys(per100).length) return null;
  const basis = n.basis === 'liquid' ? 'liquid' : 'solid';
  const out = { basis, serving: { size: num(n.serving_size) ?? null, unit: normUnit(n.serving_unit, basis) },
    servingsPerPack: num(n.servings_per_pack) ?? null, perServing, per100 };
  if (n.other && Object.keys(n.other).length) out.other = n.other;
  return out;
}

const hash = (s) => { let h = 0; for (const c of s) h = (h * 31 + c.codePointAt(0)) >>> 0; return h.toString(36); };

// products：網站商品陣列（會直接修改）；brands：[{id,name,aliases}]（會直接修改）
// 回傳 { applied: [entry key...], skipped: [{key, reason}] }
export function applyCrowd(products, brands, crowd, match, today) {
  const applied = [], skipped = [];
  const byId = new Map(products.map((p) => [p.id, p]));
  for (const [key, e] of Object.entries(crowd?.entries || {})) {
    const d = e.data || {};
    let p = byId.get(key);
    if (!p) {
      if (e.productId) { skipped.push({ key, reason: `找不到商品 ${e.productId}` }); continue; }
      // 網站上還沒有的新商品
      const brandName = (d.brand || '').trim();
      let brand = brands.find((b) => b.name === brandName || b.aliases?.includes(brandName))
        || brands.find((b) => d.product_name?.startsWith(b.name));
      if (!brand && brandName) { brand = { id: `b${hash(brandName)}`, name: brandName, aliases: [] }; brands.push(brand); }
      if (!brand) { skipped.push({ key, reason: '沒有品牌' }); continue; }
      const name = (d.product_name || '').replace(new RegExp(`^\\s*${brand.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*`), '').trim() || d.product_name;
      const cat = d.category || categorize(d.product_name || '', []);
      if (!cat || cat === 'EXCLUDE') { skipped.push({ key, reason: '無法判斷分類，請在管理頁選分類' }); continue; }
      const nut = toNutrition(d.nutrition);
      const size = nut?.serving?.size && nut.servingsPerPack ? `${Math.round(nut.serving.size * nut.servingsPerPack * 10) / 10}${nut.serving.unit}` : null;
      p = { id: key, name, brand: brand.id, category: cat,
        variants: [{ size, sku: null, barcodes: e.barcode ? [e.barcode] : [] }],
        ingredients: null, nutrition: null, allergens: null, gmo: { status: 'unknown', raw: null }, origin: null, diet: null, labels: [],
        stores: Object.fromEntries(STORE_KEYS.map((k) => [k, { status: 'unknown', verified: false }])),
        images: [], sources: [], review: { status: 'needs-review', issues: [] }, updatedAt: today };
      products.push(p); byId.set(key, p);
    }
    // 只用有內容的欄位覆蓋（照片沒拍到的部分，保留原本的資料）
    if (d.ingredients_raw) p.ingredients = { raw: d.ingredients_raw, items: annotate(parseList(d.ingredients_raw), match) };
    const nut = toNutrition(d.nutrition);
    if (nut) p.nutrition = nut;
    if (d.allergens_raw) p.allergens = parseAllergens([d.allergens_raw]);
    if (d.diet) p.diet = dietOf(d.diet) || p.diet;
    if (d.origin) p.origin = { country: d.origin };
    if (e.barcode && !p.variants.some((v) => v.barcodes?.includes(e.barcode))) (p.variants[0].barcodes ||= []).push(e.barcode);
    p.crowd = { date: e.approvedAt, by: e.confirmedBy || 3 };
    p.sources = [...(p.sources || []).filter((s) => s.type !== 'crowd'),
      { type: 'crowd', label: `網友上傳包裝照片・${e.confirmedBy || 3} 人確認`, fetchedAt: e.approvedAt }];
    p.updatedAt = e.approvedAt > (p.updatedAt || '') ? e.approvedAt : p.updatedAt;
    applied.push(key);
  }
  return { applied, skipped };
}
