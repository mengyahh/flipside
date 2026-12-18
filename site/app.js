// 翻背面：單頁應用（hash 路由，無建置步驟）
const $ = (s, el = document) => el.querySelector(s);
const main = $('#main');
const CFG = window.FLIPSIDE_CONFIG || {};

const STORES = { pxmart: '全聯', seven: '7-11', family: '全家' };
const ALLERGENS = {
  crustacean: '甲殼類', mango: '芒果', peanut: '花生', milk: '奶類', egg: '蛋',
  nuts: '堅果', sesame: '芝麻', gluten: '麩質穀物', soy: '大豆', fish: '魚類', sulfite: '亞硫酸鹽',
};
const DIETS = { vegan: '全素', 'ovo-lacto': '蛋奶素', lacto: '奶素', ovo: '蛋素', 'five-pungent': '植物五辛素', meat: '葷食' };
const NUTRIENTS = [
  ['kcal', '熱量', '大卡'], ['protein', '蛋白質', '公克'], ['fat', '脂肪', '公克'], ['satFat', '飽和脂肪', '公克', 1],
  ['transFat', '反式脂肪', '公克', 1], ['carb', '碳水化合物', '公克'], ['sugar', '糖', '公克', 1], ['sodium', '鈉', '毫克'],
  ['fiber', '膳食纖維', '公克'], ['cholesterol', '膽固醇', '毫克'],
];
const GMO = {
  'gmo-contains': '含基因改造原料', 'non-gmo-claimed': '標示使用非基因改造原料',
  'gmo-free-highly-processed': '含高層次加工基改原料（已不含基改 DNA）', unknown: '未標示',
};

// ---------- 儲存（localStorage 可能不可用） ----------
const store = {
  get(k, d) { try { const v = localStorage.getItem('fs.' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('fs.' + k, JSON.stringify(v)); } catch {} },
};

// ---------- 資料 ----------
const DB = { products: [], byId: new Map(), byBarcode: new Map(), substances: new Map(), categories: [], brands: new Map(), labels: new Map(), meta: {} };

async function loadData() {
  const get = (f) => fetch(`data/${f}`).then((r) => { if (!r.ok) throw new Error(f); return r.json(); });
  const [p, s, c, b, l] = await Promise.all([get('products.json'), get('substances.json'), get('categories.json'), get('brands.json'), get('labels.json')]);
  DB.meta = p.meta || {};
  DB.products = p.products;
  for (const x of s) DB.substances.set(x.id, x);
  DB.categories = c;
  for (const x of b) DB.brands.set(x.id, x);
  for (const x of l) DB.labels.set(x.id, x);
  for (const x of DB.products) {
    DB.byId.set(x.id, x);
    for (const v of x.variants || []) for (const code of v.barcodes || []) DB.byBarcode.set(code, x);
    x._subs = new Set(collectSubs(x.ingredients?.items || []));
    // keywords：隱藏搜尋詞（俗稱、同義詞、子品牌），只用來搜尋，不顯示
    x._title = norm(`${brandName(x.brand)}${x.name}${x.flavor || ''}`);
    x._search = [x._title, ...[...(DB.brands.get(x.brand)?.aliases || []), catName(x.category), ...(x.keywords || [])].map(norm)].join('|');
  }
}
function collectSubs(items, out = []) {
  for (const it of items) { if (it.substance) out.push(it.substance); if (it.children) collectSubs(it.children, out); }
  return out;
}
const brandName = (id) => DB.brands.get(id)?.name || id || '';
function catName(id) {
  for (const c of DB.categories) { if (c.id === id) return c.name; for (const s of c.children || []) if (s.id === id) return s.name; }
  return '';
}
function catRoot(id) { return (id || '').split('.')[0]; }

// ---------- 尺寸與整包換算 ----------
// 單一容器的容量（箱購 330ml×24 → 330ml），回傳 { label, amount(ml 或 g), liquid }
function parseSize(str) {
  const m = (str || '').match(/^(\d+(?:\.\d+)?)(g|kg|ml|L)/); if (!m) return null;
  const k = { g: 1, kg: 1000, ml: 1, L: 1000 }[m[2]];
  return { label: m[1] + m[2], amount: +m[1] * k, liquid: m[2] === 'ml' || m[2] === 'L' };
}
function sizesOf(p) {
  if (p._sizes) return p._sizes;
  const seen = new Map();
  for (const v of p.variants || []) {
    const z = parseSize(v.size); if (!z) continue;
    if (!seen.has(z.label)) seen.set(z.label, { ...z, barcodes: [] });
    seen.get(z.label).barcodes.push(...(v.barcodes || []));
  }
  return (p._sizes = [...seen.values()].sort((a, b) => a.amount - b.amount));
}
function defaultSize(p, sizes) {
  const n = p.nutrition; if (!sizes.length) return null;
  const pack = n?.serving?.size ? n.serving.size * (n.servingsPerPack || 1) : null;
  if (!pack) return sizes[0];
  return sizes.reduce((a, b) => (Math.abs(b.amount - pack) < Math.abs(a.amount - pack) ? b : a));
}
const roundN = (k, v) => (v == null ? null : ['kcal', 'sodium', 'cholesterol'].includes(k) ? Math.round(v) : Math.round(v * 10) / 10);
// 整包數值：每100 × 容量/100；單位對不上（飲料卻標每100公克）時視為約略值
function packValues(p, size) {
  const n = p.nutrition; if (!n?.per100 || !size) return null;
  const approx = (n.basis === 'liquid') !== size.liquid;
  const vals = {}; for (const [k, v] of Object.entries(n.per100)) if (typeof v === 'number') vals[k] = roundN(k, v * size.amount / 100);
  return { vals, approx };
}
const packWord = (size) => (size?.liquid ? '整瓶' : '整包');

// ---------- 搜尋 ----------
function norm(s) {
  return (s || '')
    .normalize('NFKC').toLowerCase()
    .replace(/[臺]/g, '台').replace(/[\s·・\-_/()（）【】「」]/g, '');
}
function search(q, list = DB.products) {
  const nq = norm(q);
  if (!nq) return list;
  if (/^\d{8,14}$/.test(nq)) { const p = DB.byBarcode.get(nq); return p ? [p] : []; }
  const grams = new Set(); for (let i = 0; i < nq.length - 1; i++) grams.add(nq.slice(i, i + 2));
  const scored = [];
  for (const p of list) {
    let score = 0;
    if (p._search.includes(nq)) score += 100 + (p._title.includes(nq) ? 30 : 0) + (norm(p.name).startsWith(nq) ? 20 : 0);
    else if (nq.length > 1) { let hit = 0; for (const g of grams) if (p._search.includes(g)) hit++; if (hit / grams.size >= 0.6) score += hit * 10; }
    else if (p._search.includes(nq)) score += 50;
    if (score) scored.push([score, p]);
  }
  return scored.sort((a, b) => b[0] - a[0]).map((x) => x[1]);
}

// ---------- 篩選 ----------
const emptyFilter = () => ({ cats: [], origins: [], excludeSubs: [], excludeAllergens: [], labels: [], diets: [] });
const NO_ORIGIN = '未標示';
const originOf = (p) => p.origin?.country || NO_ORIGIN;
let filter = (() => { const f = { ...emptyFilter(), ...store.get('filter', {}) }; delete f.stores; return f; })();
// 所在通路：使用者已經在店裡，直接切換，不放在篩選裡
let here = STORES[store.get('here', '')] ? store.get('here', '') : '';
const setHere = (k) => { here = STORES[k] ? k : ''; store.set('here', here); };
function applyFilter(list, f = filter) {
  return list.filter((p) => {
    if (isHiddenByPrefs(p)) return false;
    if (f.cats.length && !f.cats.some((c) => p.category === c || catRoot(p.category) === c)) return false;
    if (here && p.stores?.[here]?.status !== 'yes') return false;
    if (f.origins.length && !f.origins.includes(originOf(p))) return false;
    if (f.excludeSubs.some((s) => p._subs.has(s))) return false;
    if (f.excludeAllergens.some((a) => p.allergens?.contains?.includes(a))) return false;
    if (f.labels.length && !f.labels.every((l) => p.labels?.some((x) => x.id === l))) return false;
    if (f.diets.length && !f.diets.includes(p.diet)) return false;
    return true;
  });
}
const filterCount = (f = filter) => f.origins.length + f.cats.length + f.excludeSubs.length + f.excludeAllergens.length + f.labels.length + f.diets.length;

// ---------- 偏好設定 ----------
// 順序依 docs/audience-priorities.md：熱量 > 糖 > 鈉 > 蛋白質
const FOCUS = [['kcal', '熱量', '控制體重'], ['sugar', '糖', '控糖、血糖'], ['sodium', '鈉', '血壓、腎臟'], ['protein', '蛋白質', '健身、增肌']];
const USER_DIETS = [['vegan', '全素'], ['ovo-lacto', '蛋奶素'], ['lacto', '奶素'], ['ovo', '蛋素'], ['five-pungent', '植物五辛素']];
// 使用者吃的素食類別 → 可以吃的商品標示
const DIET_OK = { vegan: ['vegan'], 'ovo-lacto': ['vegan', 'ovo-lacto', 'lacto', 'ovo'], lacto: ['vegan', 'lacto'], ovo: ['vegan', 'ovo'], 'five-pungent': ['vegan', 'five-pungent'] };
const SECTIONS = [['ingredients', '成分'], ['nutrition', '營養標示'], ['allergens', '過敏原'], ['gmo', '基改原料與產地'], ['labels', '認證標籤'], ['sources', '資料來源']];
const NUTCOLS = [['pack', '整包／整瓶'], ['unit', '一小包'], ['serving', '每份（包裝標示）'], ['per100', '每100（比較用）']];
const defaultPrefs = () => ({ focus: [], diet: '', allergens: [], avoidSubs: [], hideMismatch: false, listBasis: 'portion', sections: {}, nutCols: {}, onboarded: false });
let prefs = { ...defaultPrefs(), ...store.get('prefs', {}) };
const savePrefs = () => store.set('prefs', prefs);
const showSection = (k) => prefs.sections[k] !== false;
const showCol = (k) => prefs.nutCols[k] !== false;
// 跟偏好不符的地方；soft 是「不確定」，只在商品頁提醒
function mismatches(p) {
  const out = [];
  if (prefs.diet) {
    if (!p.diet) out.push({ soft: true, text: '包裝資料沒有素食標示' });
    else if (!DIET_OK[prefs.diet].includes(p.diet)) out.push({ text: p.diet === 'meat' ? '葷食' : `標示為${DIETS[p.diet]}`, short: '非' + USER_DIETS.find(([k]) => k === prefs.diet)[1] });
  }
  const has = prefs.allergens.filter((a) => p.allergens?.contains?.includes(a));
  if (has.length) out.push({ text: '含有' + has.map((a) => ALLERGENS[a]).join('、'), short: '含' + has.map((a) => ALLERGENS[a]).join('、') });
  const shared = prefs.allergens.filter((a) => !has.includes(a) && p.allergens?.sharedLine?.includes(a));
  if (shared.length) out.push({ soft: true, text: '同一產線也處理' + shared.map((a) => ALLERGENS[a]).join('、') });
  if (prefs.allergens.length && !p.allergens?.contains?.length && !p.allergens?.raw) out.push({ soft: true, text: '沒有過敏原資料' });
  const subs = prefs.avoidSubs.filter((x) => p._subs.has(x));
  if (subs.length) { const names = subs.map((x) => DB.substances.get(x)?.name || x).join('、'); out.push({ text: '含有' + names, short: '含' + names }); }
  return out;
}
const isHiddenByPrefs = (p) => prefs.hideMismatch && mismatches(p).some((m) => !m.soft);
function prefSummary() {
  const parts = [];
  if (prefs.diet) parts.push(USER_DIETS.find(([k]) => k === prefs.diet)[1]);
  if (prefs.allergens.length) parts.push('不含' + prefs.allergens.map((a) => ALLERGENS[a]).join('、'));
  if (prefs.avoidSubs.length) parts.push('不含' + prefs.avoidSubs.map((x) => DB.substances.get(x)?.name || x).join('、'));
  return parts.join('；');
}

// ---------- 收藏與最近 ----------
let favs = new Set(store.get('favs', []));
function toggleFav(id) {
  favs.has(id) ? favs.delete(id) : favs.add(id);
  store.set('favs', [...favs]);
  toast(favs.has(id) ? '已加入收藏' : '已移除收藏');
  return favs.has(id);
}
function pushRecent(id) {
  const r = store.get('recent', []).filter((x) => x !== id);
  r.unshift(id); store.set('recent', r.slice(0, 8));
}

// ---------- 共用 UI ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 1800); }
const icon = {
  search: '<svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>',
  x: '<svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" style="fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  filter: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 6h16M7 12h10M10 18h4"/></svg>',
  heart: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/></svg>',
  scan: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 8V5h3M17 5h3v3M20 16v3h-3M7 19H4v-3M7 9v6M10 9v6M13 9v6M16 9v6"/></svg>',
  share: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 15V3M8 7l4-4 4 4M5 13v7h14v-7"/></svg>',
  back: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>',
};
function storeChips(p) {
  return Object.entries(STORES).filter(([k]) => p.stores?.[k]?.status === 'yes').map(([, n]) => `<span class="chip static store">${n}</span>`).join('');
}
function labelChips(p) {
  return (p.labels || []).map((l) => `<span class="chip static good">${esc(DB.labels.get(l.id)?.short || l.id)}</span>`).join('');
}
// 列表的份量基準：飲料用最小容量；固體依序用一小包 > 包裝的每份（多份裝）> 整包；偏好選「每100」則一律每100
function portionOf(p) {
  const n = p.nutrition; if (!n) return null;
  const has = (o) => o && Object.keys(o).length;
  const per100 = has(n.per100) ? { label: `每100${n.basis === 'liquid' ? 'ml' : 'g'}`, vals: n.per100 } : null;
  if (prefs.listBasis === 'per100') return per100;
  const sizes = sizesOf(p); const z = sizes[0]; const pv = packValues(p, z);
  if (n.basis === 'liquid' || z?.liquid) return pv ? { label: `${esc(z.label)}${pv.approx ? ' 約' : ''}`, vals: pv.vals } : per100;
  if (p.unit?.grams && has(n.per100)) {
    const vals = {}; for (const [k, v] of Object.entries(n.per100)) if (typeof v === 'number') vals[k] = roundN(k, v * p.unit.grams / 100);
    return { label: `一小包 ${p.unit.grams}g`, vals };
  }
  if (n.servingsPerPack > 1 && has(n.perServing)) return { label: `每份${n.serving?.size ? ' ' + n.serving.size + 'g' : ''}`, vals: n.perServing };
  if (pv) return { label: `${sizes.length > 1 ? esc(z.label) + ' ' : ''}整包${pv.approx ? ' 約' : ''}`, vals: pv.vals };
  return per100;
}
const fmtNut = (k, v) => {
  if (v == null) return null;
  if (k === 'kcal') return `${Math.round(v)} 大卡`;
  const name = FOCUS.find(([x]) => x === k)?.[1] || k;
  return k === 'sodium' ? `${name} ${Math.round(v)}mg` : `${name} ${roundN(k, v)}g`;
};
function packKcalLine(p) {
  const por = portionOf(p); if (!por) return '';
  const keys = prefs.focus.length ? prefs.focus : ['kcal'];
  const vals = keys.map((k) => fmtNut(k, por.vals[k])).filter(Boolean);
  return vals.length ? `<div class="s kcal">${por.label} · ${vals.join(' · ')}</div>` : '';
}
function warnChips(p) {
  return mismatches(p).filter((m) => !m.soft).map((m) => `<span class="chip static warn">⚠ ${esc(m.short || m.text)}</span>`).join('');
}
function itemHTML(p) {
  const img = p.images?.[0]?.file;
  const size = sizesOf(p).map((z) => z.label).join('／');
  return `<li><a class="item" href="#/p/${encodeURIComponent(p.id)}">
    ${img ? `<img class="thumb" src="${esc(img)}" alt="" loading="lazy">` : '<div class="thumb" aria-hidden="true"></div>'}
    <div><div class="t">${esc(brandName(p.brand))} ${esc(p.name)}</div>
    <div class="s">${esc(catName(p.category))}${size ? ' · ' + esc(size) : ''}</div>${packKcalLine(p)}
    <div class="chips">${warnChips(p)}${storeChips(p)}${labelChips(p)}</div></div></a></li>`;
}
function listHTML(list, limit = 60) {
  if (!list.length) return '';
  const more = list.length > limit ? `<button class="btn block" data-more>再顯示 ${Math.min(limit, list.length - limit)} 項</button>` : '';
  return `<ul class="list">${list.slice(0, limit).map(itemHTML).join('')}</ul>${more}`;
}
function bindMore(list, limit = 60) {
  main.addEventListener('click', function onMore(e) {
    const b = e.target.closest('[data-more]'); if (!b) return;
    limit += 60; b.previousElementSibling.outerHTML = `<ul class="list">${list.slice(0, limit).map(itemHTML).join('')}</ul>`;
    if (limit >= list.length) b.remove(); else b.textContent = `再顯示 ${Math.min(60, list.length - limit)} 項`;
  });
}
function reportURL(p, extra = {}) {
  const r = CFG.report; if (!r) return '#';
  const u = new URL(r.url); u.searchParams.set('usp', 'pp_url');
  const set = (k, v) => v && r.fields[k] && u.searchParams.set(r.fields[k], v);
  if (p) { set('type', '資料有誤'); set('name', `${brandName(p.brand)} ${p.name}`); set('brand', brandName(p.brand)); set('productId', p.id); }
  for (const [k, v] of Object.entries(extra)) set(k, v);
  return u.toString();
}
function searchBox(q = '') {
  return `<form class="search" role="search" data-search>
    <label class="sr" for="q">搜尋商品</label>${icon.search}
    <input id="q" name="q" type="search" enterkeyhint="search" autocomplete="off" placeholder="搜尋品名、品牌或條碼" value="${esc(q)}">
    ${q ? `<button type="button" class="icon-btn clear" aria-label="清除搜尋" data-clear>${icon.x}</button>` : ''}
  </form>`;
}
function bindSearch(live) {
  const f = $('[data-search]'); if (!f) return;
  f.addEventListener('submit', (e) => { e.preventDefault(); const q = f.q.value.trim(); location.hash = q ? `#/search?q=${encodeURIComponent(q)}` : '#/browse'; });
  $('[data-clear]', f)?.addEventListener('click', () => { f.q.value = ''; f.q.focus(); live?.(''); });
  if (live) { let t; f.q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => live(f.q.value), 150); }); }
}

// ---------- 頁面 ----------
function viewHome() {
  const recent = store.get('recent', []).map((id) => DB.byId.get(id)).filter(Boolean);
  const counts = {}; for (const p of DB.products) counts[catRoot(p.category)] = (counts[catRoot(p.category)] || 0) + 1;
  main.innerHTML = `<div class="stack">
    <div><h1 class="sr">翻背面：查加工食品成分</h1>${searchBox()}</div>
    <a class="btn primary block" href="#/scan">${icon.scan}掃描條碼</a>
    <section><h2>分類</h2><div class="grid-cats">
      ${DB.categories.map((c) => `<a class="cat" href="#/browse?cat=${c.id}"><span class="emo" aria-hidden="true">${c.emoji || ''}</span><span class="nm">${esc(c.name)}</span><span class="n" aria-label="${counts[c.id] || 0} 項">${counts[c.id] || 0}</span></a>`).join('')}
    </div></section>
    <section><h2>我在哪家店</h2><div class="chips">
      ${Object.entries(STORES).map(([k, n]) => `<a class="chip" href="#/browse?store=${k}"${here === k ? ' aria-current="true"' : ''}>${n}</a>`).join('')}
    </div></section>
    ${recent.length ? `<section><h2>最近看過</h2>${listHTML(recent)}</section>` : ''}
    <footer class="site">收錄 ${DB.products.length} 項商品 · 資料更新 ${esc(DB.meta.updatedAt || '')}<br><a href="#/contribute">參與共編</a> · <a href="#/about">關於與隱私</a> · <a href="#/feedback">意見回饋</a></footer>
  </div>`;
  bindSearch();
}

function viewBrowse(params, mode = 'browse') {
  const q = params.get('q') || '';
  if (params.get('cat')) filter = { ...emptyFilter(), cats: [params.get('cat')] };
  if (params.get('store')) setHere(params.get('store'));
  if (params.get('cat') || params.get('store')) { store.set('filter', filter); history.replaceState(null, '', mode === 'search' ? `#/search?q=${encodeURIComponent(q)}` : '#/browse'); }
  const render = (qq) => {
    const list = applyFilter(search(qq));
    const hiddenN = prefs.hideMismatch ? search(qq).filter(isHiddenByPrefs).length : 0;
    $('#results').innerHTML = `<p class="muted small" aria-live="polite">${here ? STORES[here] + '有販售的 ' : ''}${list.length} 項商品${hiddenN ? `（已依偏好隱藏 ${hiddenN} 項，<a href="#/settings">調整</a>）` : ''}</p>` +
      (here ? '<p class="notice small">只列出已確認在這家店販售的商品。通路資料還在補，沒列出的不代表沒賣，可以切到「全部通路」找。</p>' : '') +
      (list.length ? listHTML(list) : `<div class="empty"><p>找不到符合的商品。</p>
        ${filterCount() ? '<p><button class="btn" data-reset>清除篩選</button></p>' : ''}
        <p class="small">找不到？手邊有這項商品的話，可以<a href="#/upload${/^\d{8,14}$/.test(qq) ? '?code=' + qq : ''}">拍照上傳</a>，或<a target="_blank" rel="noopener" href="${esc(reportURL(null, { type: '查無此商品', name: qq, barcode: /^\d{8,14}$/.test(qq) ? qq : '' }))}">回報缺少這項商品</a>。</p></div>`);
    bindMore(list);
  };
  const activeChips = () => {
    const chips = [];
    for (const c of filter.cats) chips.push(['cats', c, catName(c) || DB.categories.find((x) => x.id === c)?.name]);
    for (const o of filter.origins) chips.push(['origins', o, '產地：' + o]);
    for (const s of filter.excludeSubs) chips.push(['excludeSubs', s, '不含' + (DB.substances.get(s)?.name || s)]);
    for (const a of filter.excludeAllergens) chips.push(['excludeAllergens', a, '不含' + ALLERGENS[a]]);
    for (const l of filter.labels) chips.push(['labels', l, DB.labels.get(l)?.short || l]);
    for (const d of filter.diets) chips.push(['diets', d, DIETS[d]]);
    return chips.map(([g, v, n]) => `<button class="chip" aria-pressed="true" data-rm="${g}:${esc(v)}" aria-label="移除篩選：${esc(n)}">${esc(n)} ${icon.x}</button>`).join('');
  };
  const storeBar = `<div class="seg" role="group" aria-label="所在通路">${[['', '全部通路'], ...Object.entries(STORES)].map(([k, n]) =>
    `<button type="button" data-here="${k}" aria-pressed="${here === k}">${n}</button>`).join('')}</div>`;
  main.innerHTML = `${searchBox(q)}
    ${storeBar}
    <div class="toolbar"><button class="chip" data-open-filter aria-haspopup="dialog">${icon.filter.replace('<svg', '<svg width="18" height="18" style="fill:none;stroke:currentColor;stroke-width:2"')}篩選${filterCount() ? ' ' + filterCount() : ''}</button>${activeChips()}</div>
    <div id="results"></div>`;
  bindSearch(mode === 'search' ? null : render);
  render(q);
  main.onclick = (e) => {
    const rm = e.target.closest('[data-rm]');
    if (rm) { const [g, v] = rm.dataset.rm.split(':'); filter[g] = filter[g].filter((x) => x !== v); store.set('filter', filter); route(); }
    const h = e.target.closest('[data-here]');
    if (h) { setHere(h.dataset.here); route(); return; }
    if (e.target.closest('[data-reset]')) { filter = emptyFilter(); store.set('filter', filter); route(); }
    if (e.target.closest('[data-open-filter]')) openFilterSheet(() => route());
  };
}

function openFilterSheet(onApply) {
  const draft = JSON.parse(JSON.stringify(filter));
  const oc = {}; for (const p of DB.products) oc[originOf(p)] = (oc[originOf(p)] || 0) + 1;
  const origins = Object.entries(oc).sort((a, b) => (a[0] === NO_ORIGIN) - (b[0] === NO_ORIGIN) || b[1] - a[1]).map(([o, n]) => [o, `${o} ${n}`]);
  const subs = [...DB.substances.values()].filter((s) => s.filterable).sort((a, b) => (b.common || 0) - (a.common || 0));
  const group = (key, entries, legend) => `<fieldset><legend>${legend}</legend><div class="chips">
    ${entries.map(([v, n]) => `<button type="button" class="chip" data-g="${key}" data-v="${esc(v)}" aria-pressed="${draft[key].includes(v)}">${esc(n)}</button>`).join('')}</div></fieldset>`;
  const wrap = document.createElement('div');
  wrap.innerHTML = `<div class="sheet-backdrop" data-close></div>
  <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheetTitle"><div class="grab" aria-hidden="true"></div>
    <h2 id="sheetTitle">篩選</h2>
    ${prefs.hideMismatch && prefSummary() ? `<p class="notice small">已依你的偏好隱藏不符合的商品（${esc(prefSummary())}）。<a href="#/settings" data-close>調整</a></p>` : ''}
    ${group('cats', DB.categories.map((c) => [c.id, c.name]), '分類')}
    ${group('origins', origins, '產地')}
    ${group('excludeSubs', subs.slice(0, 16).map((s) => [s.id, s.name]), '排除含有這些成分')}
    <label class="small muted" for="subFind">找其他成分</label>
    <input id="subFind" list="subList" placeholder="輸入成分名稱，例如：蔗糖素" style="width:100%;min-height:44px;margin:4px 0 16px;padding:8px 12px;border:1px solid var(--border);border-radius:10px;background:var(--surface)">
    <datalist id="subList">${subs.map((s) => `<option value="${esc(s.name)}">`).join('')}</datalist>
    ${group('excludeAllergens', Object.entries(ALLERGENS), '排除過敏原')}
    ${group('labels', [...DB.labels.values()].map((l) => [l.id, l.short]), '標籤（認證）')}
    ${group('diets', Object.entries(DIETS), '素食標示')}
    <div class="actions"><button class="btn" data-clear-all>全部清除</button><button class="btn primary" data-apply>套用</button></div>
  </div>`;
  document.body.appendChild(wrap);
  const prevFocus = document.activeElement;
  $('.sheet', wrap).querySelector('button.chip')?.focus();
  const close = () => { wrap.remove(); document.removeEventListener('keydown', onKey); prevFocus?.focus(); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  $('#subFind', wrap).addEventListener('change', (e) => {
    const s = subs.find((x) => x.name === e.target.value.trim()); if (!s) return;
    if (!draft.excludeSubs.includes(s.id)) draft.excludeSubs.push(s.id);
    e.target.value = ''; toast(`已加入：不含${s.name}`);
  });
  wrap.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) return close();
    const c = e.target.closest('[data-g]');
    if (c) { const arr = draft[c.dataset.g]; const i = arr.indexOf(c.dataset.v); i < 0 ? arr.push(c.dataset.v) : arr.splice(i, 1); c.setAttribute('aria-pressed', i < 0); }
    if (e.target.closest('[data-clear-all]')) { Object.assign(draft, emptyFilter()); wrap.querySelectorAll('[data-g]').forEach((b) => b.setAttribute('aria-pressed', 'false')); }
    if (e.target.closest('[data-apply]')) { filter = draft; store.set('filter', filter); close(); onApply(); }
  });
}

function ingredientHTML(items) {
  const render = (arr) => arr.map((it) => {
    const s = it.substance && DB.substances.get(it.substance);
    const label = esc(it.text);
    const inner = it.children?.length ? `${label}(${render(it.children)})` : label;
    if (s && s.kind === 'additive') return `<button class="add" data-sub="${esc(s.id)}" aria-label="${esc(it.text)}，添加物，查看說明">${inner}</button>`;
    return inner;
  }).join('、');
  return render(items);
}

function nutritionHTML(p, size, sizes) {
  const n = p.nutrition;
  const has = (o) => o && Object.keys(o).length;
  if (!n || !(has(n.per100) || has(n.perServing))) return '<h2>營養標示</h2><p class="muted">尚無營養標示資料。</p>';
  const pv = packValues(p, size);
  const servingAmt = n.serving?.size;
  // 每份和整包幾乎一樣時不重複顯示
  const near = (a, b) => a && b && Math.abs(a - b) / b < 0.03;
  const showServing = has(n.perServing) && !(pv && near(servingAmt, size.amount)) && !near(servingAmt, p.unit?.grams);
  const u = n.basis === 'liquid' ? '毫升' : '公克';
  const cols = [];
  if (pv) cols.push([size.liquid ? `${pv.approx ? '約 ' : ''}${esc(size.label)}` : `整包<br><span class="small">${pv.approx ? '約 ' : ''}${esc(size.label)}</span>`, pv.vals, true, 'pack']);
  if (p.unit?.grams && has(n.per100) && n.basis !== 'liquid') {
    const uv = {}; for (const [k, v] of Object.entries(n.per100)) if (typeof v === 'number') uv[k] = roundN(k, v * p.unit.grams / 100);
    cols.push([`一小包<br><span class="small">${p.unit.grams}公克</span>`, uv, false, 'unit']);
  }
  if (showServing) cols.push([`每份<br><span class="small">${servingAmt ? servingAmt + u : ''}</span>`, n.perServing, false, 'serving']);
  if (has(n.per100)) cols.push([`每100<br><span class="small">${u}</span>`, n.per100, false, 'per100']);
  // 偏好設定關掉的欄位（全部關掉時仍保留，免得表格消失）
  const kept = cols.filter((c) => showCol(c[3]));
  if (kept.length) cols.splice(0, cols.length, ...kept);
  const rows = NUTRIENTS.filter(([k]) => cols.some(([, v]) => v?.[k] != null)).map(([k, label, unit, sub]) =>
    `<tr class="${sub ? 'sub' : ''}${prefs.focus.includes(k) ? ' focus' : ''}"><th scope="row">${label}<span class="unit">${unit}</span></th>${cols.map(([, v, pk]) => `<td class="${pk ? 'pack' : ''}">${v?.[k] ?? '—'}</td>`).join('')}</tr>`).join('');
  const picker = sizes.length > 1 ? `<div class="chips sizes" role="group" aria-label="選擇容量">${sizes.map((z) => `<button type="button" class="chip" data-size="${esc(z.label)}" aria-pressed="${z.label === size?.label}">${esc(z.label)}</button>`).join('')}</div>` : '';
  const notes = [
    n.servingsPerPack && servingAmt ? `包裝標示：每份 ${servingAmt}${u}，本包裝含 ${n.servingsPerPack} 份。` : '',
    pv?.approx ? '原始標示的單位和容量單位不同，整包數值為約略換算。' : '',
    pv && sizes.length > 1 ? '各容量成分相同，整包數值依選的容量換算。' : '',
    p.unit?.grams && size && !size.liquid ? `這包約 ${Math.round(size.amount / p.unit.grams)} 小包${p.unit.verified ? '' : '（小包重量尚未人工核對）'}。` : '',
  ].filter(Boolean);
  return `<h2>營養標示</h2>${picker}
    <table class="nut"><thead><tr><th scope="col"><span class="sr">項目</span></th>${cols.map(([h, , pk]) => `<th scope="col" class="${pk ? 'pack' : ''}">${h}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table>
    ${notes.length ? `<p class="small muted">${notes.join('<br>')}</p>` : ''}`;
}

function viewProduct(id, params = new URLSearchParams()) {
  const p = DB.byId.get(id);
  if (!p) { main.innerHTML = `<div class="empty"><p>找不到這項商品。</p><a class="btn" href="#/">回首頁</a></div>`; return; }
  pushRecent(p.id);
  document.title = `${brandName(p.brand)} ${p.name}｜翻背面`;
  const sizes = sizesOf(p);
  const want = params.get('s'), code = params.get('code');
  let size = sizes.find((z) => z.label === want) || (code && sizes.find((z) => z.barcodes.includes(code))) || defaultSize(p, sizes);
  const allergen = p.allergens || {};
  const variants = sizes.map((z) => z.label);
  const mm = mismatches(p);
  const alert = mm.length ? `<div class="alert${mm.some((m) => !m.soft) ? '' : ' soft'}" role="note"><strong>${mm.some((m) => !m.soft) ? '⚠ 和你的偏好不符' : '請留意'}</strong><ul>${mm.map((m) => `<li>${esc(m.text)}</li>`).join('')}</ul><a class="small" href="#/settings">調整偏好設定</a></div>` : '';
  const reviewNote = p.crowd
    ? `<p class="verified small">✓ 這筆資料已由 ${p.crowd.by || 3} 位使用者對照包裝照片確認（${esc(p.crowd.date || '')}）。</p>`
    : `<div class="notice"><p><span class="badge st-needs_review">尚未確認</span> 這筆資料是從網路商店等來源整理的，還沒有人對照實際包裝確認過，請以包裝標示為準。</p>
      ${prefs.helpHints === false ? '' : `<p class="small">手上有這項商品嗎？<a href="#/upload?p=${encodeURIComponent(p.id)}">拍背面的成分表和營養標示</a>，就能請大家一起對照確認。</p>`}</div>`;
  const unv = p.crowd ? '' : ' <span class="badge st-needs_review">尚未確認</span>';
  main.innerHTML = `<article class="stack">
    <div class="toolbar" style="margin:0;justify-content:space-between">
      <button class="icon-btn" data-back aria-label="返回">${icon.back.replace('<svg', '<svg width="24" height="24" style="fill:none;stroke:currentColor;stroke-width:2"')}</button>
      <span><button class="icon-btn fav-btn" data-fav aria-pressed="${favs.has(p.id)}" aria-label="收藏">${icon.heart.replace('<svg', '<svg width="24" height="24" style="fill:none;stroke:currentColor;stroke-width:2"')}</button>
      <button class="icon-btn" data-share aria-label="分享">${icon.share.replace('<svg', '<svg width="24" height="24" style="fill:none;stroke:currentColor;stroke-width:2"')}</button></span>
    </div>
    ${p.images?.[0]?.file ? `<img class="hero-img" src="${esc(p.images[0].file)}" alt="${esc(p.name)} 包裝照片">` : ''}
    <header><h1>${esc(brandName(p.brand))} ${esc(p.name)}</h1>
      <p class="muted">${[catName(p.category), variants.join('／'), p.origin?.country].filter(Boolean).map(esc).join(' · ')}</p>
      <div class="chips">${storeChips(p)}${labelChips(p)}${p.diet ? `<span class="chip static">${DIETS[p.diet]}</span>` : ''}</div>
    </header>
    ${alert}
    ${reviewNote}
    ${showSection('ingredients') ? `<section class="card"><h2>成分${unv}</h2>
      ${p.ingredients?.items?.length ? `<p class="ing">${ingredientHTML(p.ingredients.items)}</p><p class="small muted">標色的是食品添加物，點一下可以看說明。</p>` : p.ingredients?.raw ? `<p class="ing">${esc(p.ingredients.raw)}</p>` : '<p class="muted">尚無成分資料。</p>'}
    </section>` : ''}
    ${showSection('nutrition') ? `<section class="card" id="nut">${nutritionHTML(p, size, sizes).replace('<h2>營養標示</h2>', `<h2>營養標示${unv}</h2>`)}</section>` : ''}
    ${showSection('allergens') ? `<section class="card"><h2>過敏原</h2>
      ${allergen.contains?.length ? `<p>含有：${allergen.contains.map((a) => ALLERGENS[a] || a).join('、')}</p>` : ''}
      ${allergen.sharedLine?.length ? `<p class="muted">同產線：${allergen.sharedLine.map((a) => ALLERGENS[a] || a).join('、')}</p>` : ''}
      ${allergen.raw ? `<p class="small muted">${esc(allergen.raw)}</p>` : ''}
      ${!allergen.contains?.length && !allergen.raw ? '<p class="muted">未標示或尚無資料。</p>' : ''}
    </section>` : ''}
    ${showSection('gmo') ? `<section class="card"><h2>基改原料與產地</h2>
      <p>基改原料：${esc(GMO[p.gmo?.status] || '未標示')}${p.gmo?.raw ? `<br><span class="small muted">${esc(p.gmo.raw)}</span>` : ''}</p>
      <p>產地：${esc(p.origin?.country || '未標示')}</p>
    </section>` : ''}
    ${p.labels?.length && showSection('labels') ? `<section class="card"><h2>認證標籤</h2><ul>${p.labels.map((l) => `<li>${esc(DB.labels.get(l.id)?.name || l.id)}${l.evidence ? `<br><span class="small muted">${esc(l.evidence)}</span>` : ''}</li>`).join('')}</ul></section>` : ''}
    <section class="small muted"${showSection('sources') ? '' : ' hidden'}>
      <p>資料來源：${(p.sources || []).map((s) => esc(s.label || s.type)).join('、')}${p.updatedAt ? `（${esc(p.updatedAt)}）` : ''}<br>
      ${p.images?.[0]?.credit ? `圖片來源：${esc(p.images[0].credit)}` : ''}</p>
    </section>
    ${helpHint(p)}
    <a class="btn block" target="_blank" rel="noopener" href="${esc(reportURL(p))}">回報資料有誤</a>
    <p class="small muted center">包裝和這裡寫的不一樣？<a href="#/upload?p=${encodeURIComponent(p.id)}">拍照上傳更新</a> · <a href="#/confirm">幫忙確認別人上傳的資料</a></p>
  </article>`;
  main.onclick = (e) => {
    const sz = e.target.closest('[data-size]');
    if (sz) {
      size = sizes.find((z) => z.label === sz.dataset.size) || size;
      $('#nut').innerHTML = nutritionHTML(p, size, sizes).replace('<h2>營養標示</h2>', `<h2>營養標示${unv}</h2>`);
      $(`#nut [data-size="${CSS.escape(size.label)}"]`)?.focus();
      history.replaceState(null, '', `#/p/${encodeURIComponent(p.id)}?s=${encodeURIComponent(size.label)}`);
      return;
    }
    if (e.target.closest('[data-back]')) history.length > 1 ? history.back() : (location.hash = '#/');
    const f = e.target.closest('[data-fav]'); if (f) f.setAttribute('aria-pressed', toggleFav(p.id));
    if (e.target.closest('[data-share]')) {
      const data = { title: document.title, url: location.href };
      if (navigator.share) navigator.share(data).catch(() => {});
      else navigator.clipboard?.writeText(location.href).then(() => toast('已複製連結'));
    }
    const s = e.target.closest('[data-sub]'); if (s) openSubstance(s.dataset.sub);
  };
  if (!prefs.onboarded) { const h = location.hash; setTimeout(() => { if (location.hash === h && !prefs.onboarded) openQuickSetup(); }, 400); }
}

// 資料有缺時，在商品頁底部淡淡提示可以幫忙（設定頁可關閉）
function helpHint(p) {
  if (prefs.helpHints === false || !p.crowd) return ''; // 尚未確認的商品，上方已經有邀請
  const miss = [];
  if (!p.ingredients?.raw && !p.ingredients?.items?.length) miss.push('成分');
  if (!p.nutrition || !Object.keys(p.nutrition.per100 || p.nutrition.perServing || {}).length) miss.push('營養標示');
  if (!miss.length) return '';
  return `<p class="hint small">這項商品還缺${miss.join('和')}。手邊有的話，可以<a href="#/upload?p=${encodeURIComponent(p.id)}">拍背面幫忙補</a>。</p>`;
}

// ---------- 偏好設定的共用元件 ----------
const chipGroup = (key, entries, cur, legend, extra = '') => `<fieldset${extra}><legend>${legend}</legend><div class="chips">${entries.map(([v, n, d]) =>
  `<button type="button" class="chip${d ? ' tall' : ''}" data-pf="${key}" data-v="${esc(v)}" aria-pressed="${Array.isArray(cur) ? cur.includes(v) : cur === v}">${esc(n)}${d ? `<span class="desc">${esc(d)}</span>` : ''}</button>`).join('')}</div></fieldset>`;
const SIZE_NAMES = [['m', '標準'], ['l', '大'], ['xl', '特大']];
function setTextSize(v) { document.documentElement.dataset.size = v; store.set('size', v); }
// 點選偏好 chip：focus／allergens 多選，diet／size 單選（再點一次取消）
function onPrefChip(btn) {
  const k = btn.dataset.pf, v = btn.dataset.v, root = btn.closest('fieldset');
  if (k === 'focus' || k === 'allergens') {
    const arr = prefs[k]; const i = arr.indexOf(v);
    if (i >= 0) arr.splice(i, 1);
    else { if (k === 'focus' && arr.length >= 3) { toast('最多選 3 項'); return; } arr.push(v); }
    btn.setAttribute('aria-pressed', i < 0);
  } else if (k === 'diet') {
    prefs.diet = prefs.diet === v ? '' : v;
    root.querySelectorAll('[data-pf="diet"]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === prefs.diet));
  } else if (k === 'size') {
    setTextSize(v);
    root.querySelectorAll('[data-pf="size"]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === v));
  }
  savePrefs();
}

// 第一次進商品頁時跳出：只問最重要的幾項，其餘到偏好設定頁
function openQuickSetup() {
  if (prefs.onboarded || $('.sheet')) return;
  const wrap = document.createElement('div');
  const before = JSON.parse(JSON.stringify(prefs));
  const dietOpen = !!prefs.diet, alOpen = prefs.allergens.length > 0;
  wrap.innerHTML = `<div class="sheet-backdrop" data-skip></div>
  <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="qsTitle"><div class="grab" aria-hidden="true"></div>
    <h2 id="qsTitle">想優先看到什麼？</h2>
    <p class="small muted">選了之後，列表和營養表會優先標出這幾項。不選也沒關係，所有內容都看得到。</p>
    ${chipGroup('focus', FOCUS, prefs.focus, '你最在意的（可複選）')}
    <fieldset><legend>飲食限制</legend><div class="chips">
      <button type="button" class="chip" data-toggle="qsDiet" aria-expanded="${dietOpen}">我吃素</button>
      <button type="button" class="chip" data-toggle="qsAl" aria-expanded="${alOpen}">我有食物過敏</button></div></fieldset>
    ${chipGroup('diet', USER_DIETS, prefs.diet, '吃哪一種素？', ` id="qsDiet"${dietOpen ? '' : ' hidden'}`)}
    ${chipGroup('allergens', Object.entries(ALLERGENS), prefs.allergens, '對哪些過敏？', ` id="qsAl"${alOpen ? '' : ' hidden'}`)}
    ${chipGroup('size', SIZE_NAMES, document.documentElement.dataset.size || 'm', '字的大小')}
    <p class="small muted">不符合的商品會標出提醒，不會藏起來。之後可以在右上角「偏好設定」調整更多。</p>
    <div class="actions"><button class="btn" data-skip>先不用，全部顯示</button><button class="btn primary" data-done>完成</button></div>
  </div>`;
  document.body.appendChild(wrap);
  const prev = document.activeElement;
  $('[data-pf]', wrap).focus();
  const close = (done) => {
    prefs.onboarded = true; savePrefs();
    wrap.remove(); document.removeEventListener('keydown', onKey); prev?.focus?.();
    if (done) { toast('已儲存偏好'); route(); }
  };
  const onKey = (e) => { if (e.key === 'Escape') close(false); };
  document.addEventListener('keydown', onKey);
  wrap.addEventListener('click', (e) => {
    const c = e.target.closest('[data-pf]'); if (c) return onPrefChip(c);
    const t = e.target.closest('[data-toggle]');
    if (t) { const open = t.getAttribute('aria-expanded') !== 'true'; t.setAttribute('aria-expanded', open); $('#' + t.dataset.toggle, wrap).hidden = !open; return; }
    if (e.target.closest('[data-done]')) return close(true);
    if (e.target.closest('[data-skip]')) {
      // 「先不用」：不套用剛剛點的選項
      if (e.target.closest('.btn')) prefs = before;
      close(false);
    }
  });
}

// 完整的偏好設定頁
function viewSettings() {
  document.title = '偏好設定｜翻背面';
  const subs = [...DB.substances.values()].filter((x) => x.filterable).sort((a, b) => (b.common || 0) - (a.common || 0));
  const check = (key, entries, store) => `<div class="checks">${entries.map(([v, n]) => `<label><input type="checkbox" data-${key}="${v}" ${store[v] !== false ? 'checked' : ''}> ${esc(n)}</label>`).join('')}</div>`;
  const radio = (name, entries, cur) => `<div class="checks">${entries.map(([v, n]) => `<label><input type="radio" name="${name}" value="${v}" ${cur === v ? 'checked' : ''}> ${esc(n)}</label>`).join('')}</div>`;
  main.innerHTML = `<div class="stack settings"><h1>偏好設定</h1>
    <p class="muted small">只會改變顯示方式，不影響資料。設定存在這支手機的瀏覽器裡。</p>
    <section class="card">${chipGroup('focus', FOCUS, prefs.focus, '我在意的營養素（最多 3 項）')}
      <p class="small muted">列表會顯示這幾項的數值，營養表裡會標色。沒選的話列表只顯示熱量。</p></section>
    <section class="card">${chipGroup('diet', USER_DIETS, prefs.diet, '我吃素')}
      ${chipGroup('allergens', Object.entries(ALLERGENS), prefs.allergens, '我對這些過敏')}
      <fieldset><legend>不想吃的成分</legend>
        <div class="chips" id="avoidList">${prefs.avoidSubs.map((x) => `<button type="button" class="chip" aria-pressed="true" data-rmsub="${esc(x)}" aria-label="移除：${esc(DB.substances.get(x)?.name || x)}">${esc(DB.substances.get(x)?.name || x)} ${icon.x}</button>`).join('') || '<span class="small muted">還沒有設定</span>'}</div>
        <label class="small muted" for="avoidFind">加入成分</label>
        <input id="avoidFind" list="avoidSubsList" class="field" placeholder="例如：阿斯巴甜">
        <datalist id="avoidSubsList">${subs.map((x) => `<option value="${esc(x.name)}">`).join('')}</datalist></fieldset>
      <fieldset><legend>遇到不符合的商品</legend>${radio('hideMismatch', [['warn', '標出提醒（建議）'], ['hide', '直接從列表隱藏']], prefs.hideMismatch ? 'hide' : 'warn')}
        <p class="small muted">資料還沒全部人工核對，直接隱藏可能把其實能吃的也藏起來。</p></fieldset></section>
    <section class="card"><fieldset><legend>列表顯示的份量</legend>${radio('listBasis', [['portion', '一小包／每份／一瓶（建議）'], ['per100', '每100公克或毫升（方便比較不同商品）']], prefs.listBasis)}</fieldset></section>
    <section class="card"><fieldset><legend>商品頁顯示的區塊</legend>${check('sec', SECTIONS, prefs.sections)}</fieldset>
      <fieldset><legend>營養表的欄位</legend>${check('col', NUTCOLS, prefs.nutCols)}</fieldset></section>
    <section class="card">${chipGroup('size', SIZE_NAMES, document.documentElement.dataset.size || 'm', '字的大小')}</section>
    <section class="card"><div class="checks"><label><input type="checkbox" data-fab ${prefs.fab !== false ? 'checked' : ''}> 顯示右下角的「參與共編」按鈕</label><label><input type="checkbox" data-help ${prefs.helpHints !== false ? 'checked' : ''}> 在商品頁提示可以幫忙補資料或確認資料</label></div></section>
    <p class="small"><a href="#/contribute">參與共編</a> · <a href="#/about">關於與隱私</a> · <a href="#/feedback">意見回饋</a></p>
    <div class="toolbar"><button class="btn" data-rerun>重新做快速設定</button><button class="btn" data-reset>全部恢復預設</button></div>
  </div>`;
  const saved = () => { savePrefs(); toast('已儲存'); };
  main.onclick = (e) => {
    const c = e.target.closest('[data-pf]'); if (c) { onPrefChip(c); if (c.dataset.pf !== 'size') toast('已儲存'); return; }
    const rm = e.target.closest('[data-rmsub]'); if (rm) { prefs.avoidSubs = prefs.avoidSubs.filter((x) => x !== rm.dataset.rmsub); saved(); viewSettings(); return; }
    if (e.target.closest('[data-reset]')) { if (confirm('把所有偏好恢復成預設值？')) { prefs = { ...defaultPrefs(), onboarded: true }; setTextSize('m'); saved(); viewSettings(); } return; }
    if (e.target.closest('[data-rerun]')) { prefs.onboarded = false; savePrefs(); openQuickSetup(); }
  };
  main.onchange = (e) => {
    const t = e.target;
    if (t.id === 'avoidFind') {
      const x = subs.find((y) => y.name === t.value.trim()); if (!x) return;
      if (!prefs.avoidSubs.includes(x.id)) prefs.avoidSubs.push(x.id);
      saved(); viewSettings(); $('#avoidFind')?.focus(); return;
    }
    if (t.name === 'hideMismatch') prefs.hideMismatch = t.value === 'hide';
    else if (t.name === 'listBasis') prefs.listBasis = t.value;
    else if (t.dataset.sec) prefs.sections[t.dataset.sec] = t.checked;
    else if (t.dataset.col) prefs.nutCols[t.dataset.col] = t.checked;
    else if ('help' in t.dataset) prefs.helpHints = t.checked;
    else if ('fab' in t.dataset) prefs.fab = t.checked;
    else return;
    saved();
  };
}

function openSubstance(id) {
  const s = DB.substances.get(id); if (!s) return;
  const count = DB.products.filter((p) => p._subs.has(id)).length;
  const wrap = document.createElement('div');
  wrap.innerHTML = `<div class="sheet-backdrop" data-close></div>
  <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="subTitle"><div class="grab" aria-hidden="true"></div>
    <h2 id="subTitle">${esc(s.name)}</h2>
    <p class="muted">${[s.tfdaClass, s.eNumber].filter(Boolean).map(esc).join(' · ')}</p>
    ${s.desc ? `<p>${esc(s.desc)}</p>` : ''}
    ${s.aliases?.length ? `<p class="small muted">其他名稱：${s.aliases.map(esc).join('、')}</p>` : ''}
    <p class="small">本站有 ${count} 項商品含有此成分。</p>
    <div class="actions"><button class="btn" data-close>關閉</button><button class="btn primary" data-exclude>篩選不含此成分的商品</button></div>
  </div>`;
  document.body.appendChild(wrap);
  const prev = document.activeElement; $('[data-exclude]', wrap).focus();
  const close = () => { wrap.remove(); prev?.focus(); };
  wrap.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) close();
    if (e.target.closest('[data-exclude]')) { filter = { ...emptyFilter(), excludeSubs: [id] }; store.set('filter', filter); close(); location.hash = '#/browse'; }
  });
  wrap.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
}

function viewFav() {
  const list = [...favs].map((id) => DB.byId.get(id)).filter(Boolean);
  main.innerHTML = `<h1>收藏</h1>
    ${list.length ? listHTML(list, 999) : `<div class="empty"><p>還沒有收藏的商品。</p><p class="small">在商品頁按愛心就能收藏，方便下次購物時快速找到。</p><a class="btn" href="#/browse">去逛逛</a></div>`}
    <p class="small muted" style="margin-top:16px">收藏只存在這支手機的瀏覽器裡；換手機或清除瀏覽資料後會消失。</p>`;
}

let scanStop = null;
async function viewScan(params = new URLSearchParams()) {
  const forUpload = params.get('up') === '1';
  main.innerHTML = `<div class="stack"><h1>${forUpload ? '掃描要上傳的商品' : '掃描條碼'}</h1>
    <div class="scan-box"><video id="video" playsinline muted aria-label="相機畫面"></video><div class="frame" aria-hidden="true"></div></div>
    <p id="scanMsg" class="muted" aria-live="polite">將條碼放進框內。</p>
    <form data-manual class="search"><label class="sr" for="code">手動輸入條碼</label>${icon.search}
      <input id="code" inputmode="numeric" pattern="[0-9]*" placeholder="或手動輸入條碼數字" autocomplete="off"></form>
  </div>`;
  $('[data-manual]').addEventListener('submit', (e) => { e.preventDefault(); onCode($('#code').value.replace(/\D/g, '')); });
  const msg = (t) => { const m = $('#scanMsg'); if (m) m.textContent = t; };
  const onCode = (code) => {
    if (!code) return;
    scanStop?.();
    if (forUpload) { location.hash = `#/upload?code=${code}`; return; }
    const p = DB.byBarcode.get(code);
    if (p) { location.hash = `#/p/${encodeURIComponent(p.id)}?code=${code}`; return; }
    main.insertAdjacentHTML('beforeend', `<div class="card" style="margin-top:16px"><h2>找不到條碼 ${esc(code)}</h2>
      <p class="muted">這項商品還沒有收錄，或我們還沒有它的條碼。可以試試用品名搜尋。</p>
      <div class="toolbar"><a class="btn" href="#/browse">用品名搜尋</a>
      <a class="btn primary" href="#/upload?code=${code}">拍照上傳這項商品</a>
      <a class="btn" target="_blank" rel="noopener" href="${esc(reportURL(null, { type: '查無此商品', barcode: code }))}">只回報，不拍照</a></div></div>`);
  };
  startScanner($('#video'), onCode, msg);
}
// 相機掃條碼：掃到就呼叫 onCode。掃描頁和上傳頁共用；換頁時 route() 會呼叫 scanStop 關相機
async function startScanner(video, onCode, msg) {
  if (!navigator.mediaDevices?.getUserMedia) { msg('這個瀏覽器無法使用相機，請手動輸入條碼。'); return; }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    video.srcObject = stream; await video.play();
    let active = true;
    scanStop = () => { active = false; stream.getTracks().forEach((t) => t.stop()); scanStop = null; };
    const formats = ['ean_13', 'ean_8', 'upc_a', 'upc_e'];
    if ('BarcodeDetector' in window && (await BarcodeDetector.getSupportedFormats()).includes('ean_13')) {
      const det = new BarcodeDetector({ formats });
      const tick = async () => { if (!active) return; try { const r = await det.detect(video); if (r[0]) return onCode(r[0].rawValue); } catch {} requestAnimationFrame(tick); };
      tick();
    } else {
      msg('載入條碼辨識中…');
      await loadScript('https://cdn.jsdelivr.net/npm/@zxing/library@0.21.3/umd/index.min.js');
      if (!active) return;
      const Z = window.ZXing;
      const hints = new Map([[Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.EAN_8, Z.BarcodeFormat.UPC_A, Z.BarcodeFormat.UPC_E]]]);
      const reader = new Z.BrowserMultiFormatReader(hints);
      msg('將條碼放進框內。');
      const canvas = document.createElement('canvas');
      const loop = () => {
        if (!active) return;
        try {
          canvas.width = video.videoWidth; canvas.height = video.videoHeight;
          canvas.getContext('2d').drawImage(video, 0, 0);
          const r = reader.decodeFromCanvas ? reader.decodeFromCanvas(canvas) : null;
          if (r) return onCode(r.getText());
        } catch {}
        setTimeout(loop, 200);
      };
      loop();
    }
  } catch (e) {
    msg(e?.name === 'NotAllowedError' ? '沒有相機權限。請在瀏覽器設定允許使用相機，或手動輸入條碼。' : '無法開啟相機，請手動輸入條碼。');
  }
}
function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
}

function viewAbout() {
  document.title = '關於與隱私｜翻背面';
  const row = (what, who, why) => `<tr><th scope="row">${what}</th><td>${who}</td><td>${why}</td></tr>`;
  main.innerHTML = `<article class="stack about"><h1>關於與隱私</h1>
    <p>在超市拿起加工食品時，先在這裡查它的成分、營養標示和過敏原，再決定要不要買。這是個人經營的免費網站，沒有廣告，也不賣任何東西。</p>
    <nav class="chips" aria-label="本頁目錄"><a class="chip" href="#privacy" data-jump>收集哪些資料</a><a class="chip" href="#upload" data-jump>上傳與登入</a><a class="chip" href="#sources" data-jump>資料來源</a><a class="chip" href="#/feedback">意見回饋</a></nav>

    <section class="card" id="privacy"><h2>我們收集哪些資料、為什麼</h2>
      <p>我們盡量少收集。下面列出這個網站會經手的所有資料：</p>
      <div class="table-wrap"><table class="plain">
        <thead><tr><th scope="col">項目</th><th scope="col">收集什麼、誰看得到</th><th scope="col">用途</th></tr></thead>
        <tbody>
        ${row('瀏覽次數', '用 GoatCounter 統計看了哪一頁、從哪個網站連進來、瀏覽器種類、螢幕大小、大略國家。不用 cookie，不儲存 IP，無法辨識是誰。', '知道哪些功能有人用，決定先改進什麼')}
        ${row('網站主機', '網站放在 GitHub Pages。和所有網站一樣，主機會留下連線紀錄（含 IP），由 GitHub 依其隱私政策處理，我們看不到。', '提供網頁')}
        ${row('商品圖片', '圖片直接從萬家福線上購物、喜年來官網、Open Food Facts 載入，這些網站會看到你的 IP。', '顯示商品照片，方便辨認')}
        ${row('條碼掃描', '部分手機需要從 jsDelivr 下載條碼辨識程式。相機畫面只在你的手機上辨識，不會上傳。', '掃條碼找商品')}
        ${row('回報與回饋表單', '使用 Google 表單，不要求登入，不收集 email。你填的內容只有站長看得到。', '修正資料、收集建議')}
        ${row('上傳與登入', '只有使用「參與共編」或看排行榜時才會連到 Supabase（資料庫，主機在東京），並從 jsDelivr 下載它的程式。詳見下方「上傳照片與登入」。', '收照片、記錄處理進度')}
        ${row('存在你手機裡的', '收藏、最近看過、篩選條件、偏好設定、所在通路；有使用上傳的話，還有登入狀態。只存在這支手機的瀏覽器裡；清除瀏覽資料就會消失。', '記住你的設定')}
        </tbody></table></div>
      <p class="small muted">我們不放廣告追蹤、不使用第三方 cookie、不要求電話或地址，也不會把任何資料賣給別人。</p>
    </section>

    <section class="card" id="upload"><h2>上傳照片與登入</h2>
      <p>大家可以<a href="#/contribute">參與共編</a>：拍商品背面上傳，或幫忙對照照片確認文字。新商品的照片由站長轉成文字；網站上已有的商品，直接拿現有的文字對照新照片。每一筆都要另外三位使用者確認一致才會上線；確認的人發現打錯，可以直接修正，修正後的版本要再由另外三個人確認。</p>
      <h3>為什麼上傳要登入</h3>
      <ul>
        <li>避免有人大量上傳不相關或不當的照片。</li>
        <li>確認資料的三個人必須是不同的人，需要能分辨誰是誰。</li>
        <li>讓你可以看到自己上傳的照片處理到哪裡。</li>
      </ul>
      <h3>登入後會收集什麼</h3>
      <ul>
        <li>使用 Google 登入，只取得 email 和名稱，存在 Supabase（資料庫服務，主機在東京）。登入時 Google 的畫面會顯示「supabase.co」，那就是我們的資料庫。</li>
        <li>email 只用於登入和防止濫用，不會公開，也不會寄信給你。其他使用者只看得到照片和文字，看不到是誰上傳或確認的。</li>
        <li>確認排行榜會公開顯示 Google 帳號名稱的一部分（中間遮住，例如「楊Ｏ明」）和分數。不想顯示的話，可以在排行榜頁取消勾選，改顯示「匿名幫手」。</li>
        <li>照片保存期限：資料上線 180 天後刪除照片（文字保留）；沒有採用的照片 30 天後刪除；三位幫手都看不清楚的照片，在下一次更新時刪除。</li>
        <li>照片上傳前會先在你的手機上壓縮，同時去掉照片裡的拍攝地點和手機型號等資訊。請避免拍到人臉、手或發票。</li>
        <li>上傳的照片和轉出的文字會以 <a href="https://creativecommons.org/licenses/by-sa/4.0/deed.zh-hant" target="_blank" rel="noopener">CC BY-SA 4.0</a> 授權公開，讓這些資料可以一直被大家使用。</li>
      </ul>
      <h3>不想登入也可以</h3>
      <p>可以不登入直接上傳。系統會在你的手機產生一組隨機代號，不需要 email。為了防止濫用，每天最多上傳 5 次，而且一律由站長人工處理，速度會比較慢。</p>
      <p class="small muted">還沒處理的上傳，可以在「我的上傳」自己刪除。想刪除其他資料或帳號，請透過<a target="_blank" rel="noopener" href="${esc(reportURL(null, { type: '其他建議' }))}">回報表單</a>告訴我們。</p>
    </section>

    <section class="card" id="sources"><h2>資料來源</h2><ul>
      <li>萬家福線上購物商品頁</li><li>品牌官方網站</li><li>Open Food Facts（ODbL 授權）</li><li>使用者回報與實際包裝照片</li></ul>
      <p class="small muted">資料可能和實際包裝不同（例如配方更新），請以包裝標示為準。每筆資料都標有來源和更新日期。</p></section>
    <section class="card"><h2>標籤怎麼來的</h2><p>「有機」「雨林友善」「動物福利」「非基因改造」「CAS」「產銷履歷」只依包裝上的認證標章或法定標示判斷；包裝上「天然」「健康」等宣稱不採計。</p></section>
    <section class="card"><h2>圖片與權利</h2><p>商品圖片版權屬於各品牌或原拍攝者，本站僅用於辨識商品。如果權利人希望移除，請透過<a target="_blank" rel="noopener" href="${esc(reportURL(null, { type: '其他建議' }))}">回報表單</a>告知，我們會盡快處理。</p></section>
    <p class="small muted">本站不提供醫療或營養建議。有慢性病或過敏的人，請以包裝標示和醫師、營養師的建議為準。</p>
  </article>`;
  main.onclick = (e) => {
    const a = e.target.closest('[data-jump]'); if (!a) return;
    e.preventDefault(); document.querySelector(a.getAttribute('href'))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
}

// 意見回饋與規劃中的功能（順序依 docs/audience-priorities.md）
const ROADMAP = [
  ['nutrition-gaps', '補齊熱量、糖、鈉的資料', '目前還有一百多項商品缺營養標示'],
  ['veg-allergen', '素食與過敏原資料更完整', '讓吃素和有過敏的人提醒更準確'],
  ['upload', '拍背面上傳，一起補資料', '已開放：拍照上傳、幫忙確認文字、確認排行榜'],
  ['more-products', '收錄更多商品和品牌', '例如超商自有品牌、進口零食'],
  ['sort', '依熱量、糖、蛋白質排序', '在同一類裡找比較低糖或高蛋白的'],
  ['compare', '兩項商品並排比較', '貨架前比較兩個選擇'],
  ['additive-info', '添加物說明更詳細', '用途、法規限量、常見疑問'],
];
function viewFeedback() {
  document.title = '意見回饋｜翻背面';
  main.innerHTML = `<article class="stack"><h1>意見回饋</h1>
    <section class="card"><h2>給我們建議</h2>
      <p>哪裡不好用、想要什麼功能、發現資料有錯，都歡迎告訴我們。不需要登入，也不會收集 email。</p>
      <a class="btn primary block" target="_blank" rel="noopener" href="${esc(reportURL(null, { type: '其他建議' }))}">填寫回饋表單</a>
      <p class="small muted">單一商品的資料有錯，可以在該商品頁最下方按「回報資料有誤」，會自動帶入商品名稱。</p></section>
    <section class="card"><h2>接下來打算做的</h2>
      <p class="small muted">大致依照會用到的人數排序。之後會開放投票，讓大家一起決定先做哪個；在那之前，可以透過回饋表單告訴我們你最想要哪一項。</p>
      <ol class="roadmap">${ROADMAP.map(([, t, d]) => `<li><strong>${esc(t)}</strong><br><span class="small muted">${esc(d)}</span></li>`).join('')}</ol></section>
  </article>`;
}

// ---------- 共創（上傳、管理）：用到才載入 ----------
let contribMod = null;
const contrib = () => import('./contribute.js?v=4').then((m) => (contribMod = m));
const ctx = () => ({ main, $, esc, toast, icon, DB, CFG, brandName, NUTRIENTS, DIETS, route, startScanner, stopScanner: () => scanStop?.() });

// 懸浮的「參與共編」按鈕：只在查詢類頁面出現
function updateFab(seg) {
  const fab = document.getElementById('fab'); if (!fab) return;
  const show = prefs.fab !== false && ['', 'browse', 'search', 'p', 'fav'].includes(seg[0] || '');
  fab.hidden = !show;
  document.body.classList.toggle('has-fab', show);
}

// ---------- 路由 ----------
function route() {
  scanStop?.();
  contribMod?.cleanup();
  main.onclick = null; main.onchange = null;
  const [path, qs] = location.hash.slice(1).split('?');
  const params = new URLSearchParams(qs || '');
  const seg = (path || '/').split('/').filter(Boolean);
  document.title = '翻背面｜加工食品成分查詢';
  const tab = { '': 'home', browse: 'browse', search: 'browse', scan: 'scan', fav: 'fav', p: 'browse' }[seg[0] || ''];
  document.querySelectorAll('.tabbar a').forEach((a) => {
    if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  updateFab(seg);
  if (!seg.length) viewHome();
  else if (seg[0] === 'browse') viewBrowse(params);
  else if (seg[0] === 'search') viewBrowse(params, 'search');
  else if (seg[0] === 'p') viewProduct(decodeURIComponent(seg[1] || ''), params);
  else if (seg[0] === 'fav') viewFav();
  else if (seg[0] === 'scan') viewScan(params);
  else if (['contribute', 'upload', 'mine', 'admin', 'confirm', 'rank'].includes(seg[0])) contrib().then((m) => m.view(seg[0], params, ctx())).catch((e) => {
    console.error(e); main.innerHTML = '<div class="empty"><p>無法載入上傳功能，請檢查網路後重新整理。</p></div>';
  });
  else if (seg[0] === 'about') viewAbout();
  else if (seg[0] === 'settings') viewSettings();
  else if (seg[0] === 'feedback') viewFeedback();
  else viewHome();
  window.scrollTo(0, 0);
  if (window.goatcounter?.count) window.goatcounter.count({ path: location.pathname + location.hash });
}

// 字級
const SIZES = ['m', 'l', 'xl'];
document.documentElement.dataset.size = store.get('size', 'm');
$('#textSizeBtn').addEventListener('click', () => {
  const next = SIZES[(SIZES.indexOf(document.documentElement.dataset.size) + 1) % SIZES.length];
  setTextSize(next);
  toast({ m: '標準字級', l: '大字級', xl: '特大字級' }[next]);
});

window.addEventListener('hashchange', route);
loadData().then(async () => {
  // Google 登入回來（網址帶 ?code=），先完成登入再顯示頁面
  if (/[?&](code|error)=/.test(location.search)) await contrib().then((m) => m.finishLogin(ctx())).catch(console.error);
  route();
}).catch((e) => {
  console.error(e);
  main.innerHTML = '<div class="empty"><p>資料載入失敗，請檢查網路後重新整理。</p></div>';
});
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js');
