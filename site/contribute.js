// 翻背面：參與共編（登入、上傳、確認、排行榜、我的上傳、管理頁）
// 只有進入這些頁面才會載入，一般查商品的人不會下載 Supabase 的程式
const SB_LIB = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.1/+esm';
const BUCKET = 'label-photos';
const SLOTS = [['ingredients', '成分表'], ['nutrition', '營養標示'], ['front', '包裝正面']];
const CHANGES = ['成分', '營養標示', '過敏原', '包裝改版', '其他'];
const STATUS = {
  uploading: ['上傳未完成', '照片沒有傳完，可以刪掉重新上傳。'],
  pending: ['等待處理', '站長會把照片轉成文字。'],
  confirming: ['確認中', '正在請其他人對照確認。'],
  approved: ['已通過', '會在下次更新時上線。'],
  rejected: ['未採用', ''],
  needs_review: ['需要再看一下', '有人回報照片有問題，站長會再檢查。'],
  published: ['已上線', '謝謝你！資料已經更新到網站上。'],
};

let C; // app.js 傳進來的共用工具
let sb = null;
let ac = null; // 每次換頁清掉上一頁綁在 main 上的事件
const on = (type, fn) => C.main.addEventListener(type, fn, { signal: ac.signal });
export function cleanup() { ac?.abort(); ac = null; }
const LOGIN_BACK = 'fs.loginBack';

async function client() {
  if (sb) return sb;
  const { createClient } = await import(SB_LIB);
  const cfg = C.CFG.supabase;
  sb = createClient(cfg.url, cfg.key, { auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
  return sb;
}
async function session() {
  const s = await client();
  const { data } = await s.auth.getSession();
  return data.session;
}
const isAnon = (ses) => !!ses?.user?.is_anonymous;

// Google 登入回來時網址帶 ?code=…，換成登入狀態後回到原本的頁面
export async function finishLogin(ctx) {
  C = ctx;
  const params = new URLSearchParams(location.search);
  let back = '#/upload';
  try { back = sessionStorage.getItem(LOGIN_BACK) || back; sessionStorage.removeItem(LOGIN_BACK); } catch {}
  try {
    await session();
    if (params.get('error')) C.toast('登入沒有完成：' + (params.get('error_description') || params.get('error')));
  } catch (e) { console.error(e); C.toast('登入失敗，請再試一次'); }
  history.replaceState(null, '', location.pathname + back);
}

export async function view(name, params, ctx) {
  C = ctx;
  cleanup(); ac = new AbortController();
  const hash = location.hash;
  C.main.innerHTML = '<p class="muted" aria-live="polite">載入中…</p>';
  try {
    await client();
  } catch (e) {
    console.error(e);
    C.main.innerHTML = '<div class="empty"><p>無法連線到上傳服務，請檢查網路後重新整理。</p></div>';
    return;
  }
  if (location.hash !== hash) return; // 載入期間使用者已經換頁
  const fn = { contribute: viewHub, upload: viewUpload, mine: viewMine, admin: viewAdmin, confirm: viewConfirm, rank: viewRank }[name];
  return fn(params);
}

// ---------- 登入 ----------
function loginCard(intro) {
  return `<section class="card stack-sm" id="login">
    ${intro ? `<p>${intro}</p>` : ''}
    <h2>為什麼要登入</h2>
    <ul class="tight">
      <li>避免有人大量上傳不相關或不當的照片。</li>
      <li>確認資料的人必須是不同的人，需要能分辨誰是誰。</li>
      <li>讓你可以看到自己上傳的照片處理到哪裡。</li>
    </ul>
    <button class="btn primary block" data-google>${GOOGLE_ICON}用 Google 登入</button>
    <p class="small muted">每天最多上傳 20 筆。只取得 email 和名稱，不會公開，也不會寄信給你。登入畫面會顯示「supabase.co」，那是我們的資料庫。</p>
    <button class="btn block" data-anon>不登入，直接上傳</button>
    <p class="small muted">每天最多 5 筆，由站長人工處理，速度比較慢。換手機或清除瀏覽資料後，就看不到自己的上傳紀錄。</p>
    <p class="small"><a href="#/about" data-about-upload>詳細說明：收集哪些資料</a></p>
  </section>`;
}
const GOOGLE_ICON = '<svg aria-hidden="true" viewBox="0 0 24 24" style="fill:currentColor;stroke:none"><path d="M21.6 12.2c0-.7-.1-1.4-.2-2H12v3.8h5.4a4.6 4.6 0 0 1-2 3v2.5h3.2c1.9-1.7 3-4.3 3-7.3z" opacity=".9"/><path d="M12 22c2.7 0 5-.9 6.6-2.4l-3.2-2.5c-.9.6-2 1-3.4 1-2.6 0-4.8-1.8-5.6-4.1H3.1v2.6A10 10 0 0 0 12 22z" opacity=".75"/><path d="M6.4 14c-.2-.6-.3-1.3-.3-2s.1-1.4.3-2V7.4H3.1A10 10 0 0 0 2 12c0 1.6.4 3.1 1.1 4.6L6.4 14z" opacity=".6"/><path d="M12 6c1.5 0 2.8.5 3.8 1.5l2.9-2.9A10 10 0 0 0 3.1 7.4L6.4 10C7.2 7.7 9.4 6 12 6z" opacity=".45"/></svg>';

async function googleLogin() {
  try { sessionStorage.setItem(LOGIN_BACK, location.hash || '#/upload'); } catch {}
  const s = await client();
  const { error } = await s.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin + location.pathname } });
  if (error) C.toast('無法開啟 Google 登入：' + error.message);
}
async function anonLogin() {
  const s = await client();
  const { error } = await s.auth.signInAnonymously();
  if (error) { C.toast('無法建立免登入身分：' + error.message); return false; }
  return true;
}
function bindLogin(after) {
  on('click', async (e) => {
    if (e.target.closest('[data-google]')) { e.preventDefault(); googleLogin(); }
    const a = e.target.closest('[data-anon]');
    if (a) { a.disabled = true; if (await anonLogin()) after(); else a.disabled = false; }
    const sw = e.target.closest('[data-switch-google]');
    if (sw) { e.preventDefault(); if (!sw.dataset.ok && !confirm('改用 Google 登入後，目前免登入身分上傳的紀錄不會出現在新帳號裡（照片仍會處理）。要繼續嗎？')) return; googleLogin(); }
    if (e.target.closest('[data-logout]')) {
      e.preventDefault();
      const ses = await session();
      if (isAnon(ses) && !confirm('登出後就看不到這個免登入身分的上傳紀錄了（照片仍會處理）。要登出嗎？')) return;
      await sb.auth.signOut(); C.toast('已登出'); C.route();
    }
  });
}
function accountBar(ses) {
  if (!ses) return '';
  if (isAnon(ses)) return `<p class="small muted account">免登入模式（每天 5 筆）· <a href="#" data-switch-google>改用 Google 登入</a> · <a href="#" data-logout>登出</a></p>`;
  return `<p class="small muted account">已登入：${C.esc(ses.user.email || 'Google 帳號')} · <a href="#" data-logout>登出</a></p>`;
}

// ---------- 入口頁 ----------
async function viewHub() {
  document.title = '參與共編｜翻背面';
  const ses = await session();
  let count = null;
  try { const { data } = await sb.rpc('confirm_count'); count = data; } catch {}
  C.main.innerHTML = `<div class="stack"><h1>參與共編</h1>
    <section class="card intro">
      <p>翻背面沒有廣告、不賣東西，也不靠這個網站賺錢，是由個人自己出時間維護的。</p>
      <p>老實說，架上的商品太多、包裝又常常改，只靠一個人整理不完，也一定會有看錯的地方。所以想請你一起幫忙：有人拍照、有人對照檢查，每一筆資料都要經過三個不同的人看過，才算確認。</p>
      <p class="small muted">有空再幫就好，幫一筆也很好。你的每一張照片、每一次確認，都會讓下一個翻背面的人看得更安心。謝謝你。</p>
    </section>
    <a class="card choice" href="#/upload"><strong>拍照上傳</strong>
      <span>手上有商品嗎？拍下背面的成分表和營養標示。網站上已經有的商品也歡迎拍，可以幫忙確認舊資料。</span></a>
    <a class="card choice" href="#/confirm"><strong>幫忙確認${count ? `<span class="badge st-confirming">${count} 筆等待確認</span>` : ''}</strong>
      <span>對照照片，檢查文字有沒有打錯；打錯了可以直接修正。需要 Google 登入。</span></a>
    <p class="center small"><a href="#/rank">確認排行榜</a> · <a href="#/mine">我的上傳</a> · <a href="#/about" data-about-upload>收集哪些資料</a></p>
    ${ses ? accountBar(ses) : ''}
  </div>`;
  bindLogin(() => C.route());
  bindAboutJump();
}
function bindAboutJump() {
  on('click', (e) => {
    if (e.target.closest('[data-about-upload]')) { e.preventDefault(); location.hash = '#/about'; setTimeout(() => document.getElementById('upload')?.scrollIntoView(), 60); }
  });
}

// ---------- 照片壓縮：長邊 1600px、JPEG，重新繪製會去掉拍攝地點等資訊 ----------
async function decode(file) {
  if ('createImageBitmap' in window) {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch {}
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode(); return img;
  } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}
async function compress(file) {
  const img = await decode(file);
  const w0 = img.width, h0 = img.height;
  let max = 1600, q = 0.82;
  for (let i = 0; i < 6; i++) {
    const k = Math.min(1, max / Math.max(w0, h0));
    const cv = document.createElement('canvas');
    cv.width = Math.round(w0 * k); cv.height = Math.round(h0 * k);
    const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(img, 0, 0, cv.width, cv.height);
    const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', q));
    if (blob && blob.size <= 1400000) return blob;
    if (q > 0.6) q -= 0.1; else max = Math.round(max * 0.8);
  }
  throw new Error('照片太大，請換一張');
}

// ---------- 上傳 ----------
const STORES = ['全聯', '7-11', '全家', '家樂福', '美廉社', '其他'];
const MAX_ITEMS = { anon: 5, user: 10 };

function itemHTML(n, { code = '', name = '', stores = [], other = '' } = {}) {
  return `<section class="card up-item" data-item="${n}">
    <div class="item-head"><h2>商品 <span data-num></span></h2><button type="button" class="link-btn small" data-del-item>移除這筆</button></div>
    <label for="upCode-${n}"><strong>條碼</strong> <span class="small muted">（包裝上的數字）</span></label>
    <div class="row"><input id="upCode-${n}" class="field" data-code inputmode="numeric" autocomplete="off" maxlength="14" placeholder="例如 4710000000000" value="${C.esc(code)}">
      <button type="button" class="btn" data-scan>${C.icon.scan}掃描</button></div>
    <div data-match aria-live="polite"></div>
    <label for="upName-${n}" class="mt"><strong>商品名稱</strong> <span class="small muted">（可不填）</span></label>
    <input id="upName-${n}" class="field" data-name maxlength="100" autocomplete="off" placeholder="例如 義美 小泡芙 巧克力" value="${C.esc(name)}">
    <fieldset class="mt" data-changes hidden><legend><strong>哪裡和網站上不一樣？</strong></legend>
      <div class="chips">${CHANGES.map((x) => `<label class="chip"><input type="checkbox" name="chg-${n}" value="${x}"> ${x}</label>`).join('')}</div>
    </fieldset>
    <fieldset class="mt"><legend><strong>在哪裡買的？</strong> <span class="small muted">（可複選，可不填）</span></legend>
      <div class="chips">${STORES.map((x) => `<label class="chip"><input type="checkbox" name="store-${n}" value="${x}" ${stores.includes(x) ? 'checked' : ''}> ${x}</label>`).join('')}</div>
      <input class="field mt" data-store-other maxlength="20" autocomplete="off" placeholder="哪一家？例如 好市多" aria-label="其他店家名稱" value="${C.esc(other)}" ${stores.includes('其他') ? '' : 'hidden'}>
    </fieldset>
    <h3 class="mt">照片 <span class="small muted">（成分表、營養標示至少一張）</span></h3>
    <div class="slots">${SLOTS.map(([k, nm], i) => `<div class="slot" data-slot="${k}">
      <input type="file" accept="image/*" id="ph-${k}-${n}" class="sr" data-file="${k}">
      <label for="ph-${k}-${n}" class="slot-btn"><span class="ph" aria-hidden="true">＋</span><span>${nm}${i === 2 ? '<br><span class="small muted">可不拍</span>' : ''}</span></label>
    </div>`).join('')}</div>
    <label for="upNote-${n}" class="mt"><strong>備註</strong> <span class="small muted">（可不填）</span></label>
    <textarea id="upNote-${n}" class="field" data-note rows="2" maxlength="200" placeholder="例如：這是新包裝"></textarea>
    <p class="small item-msg" data-msg role="status" aria-live="polite"></p>
  </section>`;
}

// 網站上現有的資料，轉成和轉寫相同的格式
function siteData(p) {
  const n = p.nutrition;
  return {
    product_name: `${C.brandName(p.brand)} ${p.name}${p.flavor ? ' ' + p.flavor : ''}`.trim(),
    ingredients_raw: p.ingredients?.raw || null,
    allergens_raw: p.allergens?.raw || null,
    diet: C.DIETS[p.diet] || p.diet || null,
    nutrition: n ? { basis: n.basis || 'solid', serving_size: n.serving?.size ?? null, serving_unit: n.serving?.unit ?? null,
      servings_per_pack: n.servingsPerPack ?? null, per_serving: n.perServing || {}, per_100: n.per100 || {} } : null,
    origin: p.origin?.country || null,
    other_notes: null,
  };
}

async function viewUpload(params) {
  document.title = '拍照上傳｜翻背面';
  const ses = await session();
  const prod = params.get('p') ? C.DB.byId.get(params.get('p')) : null;
  if (!ses) {
    C.main.innerHTML = `<div class="stack"><h1>拍照上傳</h1>${loginCard('上傳前請先選擇登入方式。')}</div>`;
    bindLogin(() => C.route()); bindAboutJump();
    return;
  }
  const max = isAnon(ses) ? MAX_ITEMS.anon : MAX_ITEMS.user;
  const code0 = params.get('code') || prod?.variants?.flatMap((v) => v.barcodes || [])[0] || '';
  C.main.innerHTML = `<form class="stack upload" novalidate>
    <h1>拍照上傳</h1>
    ${accountBar(ses)}
    <details class="more small"><summary>怎麼拍比較清楚</summary><ul class="tight">
      <li>把包裝攤平，整張表都要拍進去，字要對得到焦。</li>
      <li>避開燈光反光，可以稍微斜一點拍。</li>
      <li>請不要拍到人臉、手或發票。</li></ul></details>
    <div id="items" class="stack"></div>
    <button type="button" class="btn block" data-add>＋ 再加一項商品</button>
    <p class="small muted center" id="addNote"></p>
    <p class="small muted">送出即表示同意照片和轉出的文字以 CC BY-SA 4.0 授權公開。</p>
    <button class="btn primary block" type="submit" data-submit>送出</button>
    <p id="upMsg" class="small" role="status" aria-live="polite"></p>
  </form>`;
  bindLogin(() => C.route());
  const form = C.$('form.upload');
  const box = C.$('#items');
  const items = new Map(); // 編號 → { el, files, matched }
  let seq = 0;

  const renumber = () => {
    const els = [...box.querySelectorAll('.up-item')];
    els.forEach((el, i) => {
      el.querySelector('[data-num]').textContent = els.length > 1 ? `${i + 1}` : '';
      el.querySelector('[data-del-item]').hidden = els.length < 2;
    });
    const full = els.length >= max;
    C.$('[data-add]').hidden = full;
    C.$('#addNote').textContent = full ? `一次最多 ${max} 項${isAnon(ses) ? '（不登入每天最多 5 筆）' : ''}。` : '';
    C.$('[data-submit]').textContent = els.length > 1 ? `送出 ${els.length} 項` : '送出';
  };
  const addItem = (init = {}) => {
    const n = ++seq;
    box.insertAdjacentHTML('beforeend', itemHTML(n, init));
    const el = box.lastElementChild;
    const it = { el, files: {}, matched: n === 1 ? prod : null, prod: n === 1 ? prod : null };
    items.set(String(n), it);
    showMatch(it);
    renumber();
    return it;
  };
  const itemOf = (node) => items.get(node.closest('.up-item')?.dataset.item);

  function showMatch(it) {
    const el = it.el;
    const code = el.querySelector('[data-code]').value.replace(/\D/g, '');
    const p0 = it.prod;
    it.matched = C.DB.byBarcode.get(code) || (p0 && (!code || p0.variants?.some((v) => v.barcodes?.includes(code))) ? p0 : null);
    const m = it.matched;
    el.querySelector('[data-match]').innerHTML = m
      ? `<p class="notice small">網站上已經有這項商品：<a href="#/p/${encodeURIComponent(m.id)}">${C.esc(C.brandName(m.brand))} ${C.esc(m.name)}</a>。上傳可以幫忙更新或更正。</p>`
      : code.length >= 8 ? '<p class="small muted">網站上還沒有這項商品，謝謝你幫忙新增。</p>' : '';
    el.querySelector('[data-changes]').hidden = !m;
    const nm = el.querySelector('[data-name]');
    if (m && !nm.value) nm.value = `${C.brandName(m.brand)} ${m.name}`;
  }

  // 在本頁開相機掃條碼，掃完填回那一項（不離開頁面，已填的其他項不會不見）
  function openScanner(it) {
    const ov = document.createElement('div');
    ov.className = 'scan-overlay';
    ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-label', '掃描條碼');
    ov.innerHTML = `<div class="scan-box"><video playsinline muted aria-label="相機畫面"></video><div class="frame" aria-hidden="true"></div></div>
      <p class="scan-msg" aria-live="polite">將條碼放進框內。</p>
      <button type="button" class="btn block">取消</button>`;
    C.main.appendChild(ov);
    let done = false;
    const close = () => { done = true; C.stopScanner(); ov.remove(); };
    ov.querySelector('button').addEventListener('click', close);
    const msg = (t) => { ov.querySelector('.scan-msg').textContent = t; };
    C.startScanner(ov.querySelector('video'), (code) => {
      if (done) return;
      close();
      const inp = it.el.querySelector('[data-code]');
      inp.value = String(code).replace(/\D/g, '');
      showMatch(it);
      C.toast(`已填入條碼 ${inp.value}`);
    }, msg).then(() => { if (done) C.stopScanner(); });
  }

  addItem({ code: code0, name: prod ? `${C.brandName(prod.brand)} ${prod.name}` : '' });

  on('input', (e) => { if (e.target.matches('[data-code]')) showMatch(itemOf(e.target)); });
  on('change', async (e) => {
    const t = e.target;
    if (t.name?.startsWith('store-')) {
      if (t.value === '其他') {
        const o = t.closest('fieldset').querySelector('[data-store-other]');
        o.hidden = !t.checked; if (t.checked) o.focus();
      }
      return;
    }
    const k = t.dataset.file; if (!k) return;
    const f = t.files?.[0]; if (!f) return;
    const it = itemOf(t);
    const slot = t.closest('.slot');
    slot.classList.add('busy');
    try {
      const blob = await compress(f);
      it.files[k] = blob;
      const url = URL.createObjectURL(blob);
      const name = SLOTS.find(([x]) => x === k)[1];
      slot.querySelector('label').innerHTML = `<img src="${url}" alt="${name}照片預覽"><span>${name} · 重拍</span>`;
      slot.querySelector('.rm')?.remove();
      slot.insertAdjacentHTML('beforeend', `<button type="button" class="rm small" data-rm="${k}" aria-label="移除${name}照片">移除</button>`);
    } catch (err) { C.toast(err.message || '無法讀取這張照片'); }
    slot.classList.remove('busy');
    t.value = '';
  });
  on('click', (e) => {
    const rm = e.target.closest('[data-rm]');
    if (rm) {
      const it = itemOf(rm); const k = rm.dataset.rm; delete it.files[k];
      const [, name] = SLOTS.find(([x]) => x === k);
      rm.closest('.slot').querySelector('label').innerHTML = `<span class="ph" aria-hidden="true">＋</span><span>${name}</span>`;
      rm.remove(); return;
    }
    const sc = e.target.closest('[data-scan]'); if (sc) { openScanner(itemOf(sc)); return; }
    if (e.target.closest('[data-add]')) {
      // 新的一項沿用上一項的購買地點（通常是同一趟買的）
      const last = [...items.values()].pop();
      const stores = last ? [...last.el.querySelectorAll('[name^="store-"]:checked')].map((x) => x.value) : [];
      const other = last?.el.querySelector('[data-store-other]').value || '';
      const it = addItem({ stores, other });
      it.el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    const del = e.target.closest('[data-del-item]');
    if (del) {
      const it = itemOf(del);
      const filled = Object.keys(it.files).length || it.el.querySelector('[data-code]').value || it.el.querySelector('[data-name]').value;
      if (filled && !confirm('移除這一項？已選的照片也會一起移除。')) return;
      items.delete(it.el.dataset.item); it.el.remove(); renumber();
    }
  });

  // 檢查一項，回傳要送出的內容；有問題就回傳錯誤訊息
  function collect(it) {
    const el = it.el;
    const code = el.querySelector('[data-code]').value.replace(/\D/g, '');
    const name = el.querySelector('[data-name]').value.trim();
    const n = el.dataset.item;
    const chg = [...el.querySelectorAll(`[name="chg-${n}"]:checked`)].map((x) => x.value);
    let stores = [...el.querySelectorAll(`[name="store-${n}"]:checked`)].map((x) => x.value);
    const other = el.querySelector('[data-store-other]').value.trim();
    if (stores.includes('其他')) stores = stores.map((x) => (x === '其他' ? (other || '其他') : x));
    let note = el.querySelector('[data-note]').value.trim();
    if (code && !/^\d{8,14}$/.test(code)) return { err: '條碼應該是 8 到 14 位數字。' };
    if (!code && !name) return { err: '請填條碼或商品名稱，至少一項。' };
    if (!it.files.ingredients && !it.files.nutrition) return { err: '請至少拍成分表或營養標示其中一張。' };
    if (it.matched && !chg.length) return { err: '請勾選哪裡和網站上不一樣。' };
    const tags = [];
    if (chg.length) tags.push(`[更新：${chg.join('、')}]`);
    if (stores.length) tags.push(`[購買：${stores.join('、')}]`);
    note = `${tags.join('')} ${note}`.trim();
    return { row: { barcode: code || null, name_hint: name || null, product_id: it.matched?.id || null, note: note || null } };
  }

  async function sendOne(it, row, say) {
    let id = null;
    try {
      const { data, error } = await sb.from('submissions').insert(row).select('id').single();
      if (error) throw error;
      id = data.id;
      const keys = Object.keys(it.files);
      let k2 = 0;
      for (const k of keys) {
        say(`上傳照片 ${++k2}/${keys.length}…`);
        const { error: e2 } = await sb.storage.from(BUCKET).upload(`${id}/${k}.jpg`, it.files[k], { contentType: 'image/jpeg', upsert: false });
        if (e2) throw e2;
      }
      const { error: e3 } = await sb.from('submissions').update({ photos: keys, status: 'pending' }).eq('id', id);
      if (e3) throw e3;
      // 網站上已有的商品：直接用網站上的文字當第一個版本，請大家對照照片確認（失敗就留給站長處理）
      if (it.matched) {
        const { error: e4 } = await sb.rpc('start_from_site', { sid: id, data: siteData(it.matched) });
        if (e4) console.warn('start_from_site', e4); else it.direct = true;
      }
    } catch (err) {
      if (id) { // 清掉沒傳完的
        try {
          await sb.storage.from(BUCKET).remove(Object.keys(it.files).map((k) => `${id}/${k}.jpg`));
          await sb.from('submissions').delete().eq('id', id);
        } catch {}
      }
      throw err;
    }
  }

  let sentTotal = 0, sentDirect = 0;
  on('submit', async (e) => {
    e.preventDefault();
    const msg = (t, bad) => { const m = C.$('#upMsg'); m.textContent = t; m.classList.toggle('err', !!bad); };
    const list = [...items.values()];
    // 先全部檢查，有問題就停在第一個有問題的項目
    const rows = [];
    let firstBad = null;
    list.forEach((it) => {
      const r = collect(it);
      const m = it.el.querySelector('[data-msg]');
      m.textContent = r.err || ''; m.classList.toggle('err', !!r.err);
      if (r.err && !firstBad) firstBad = it;
      rows.push(r.row);
    });
    if (firstBad) {
      msg(list.length > 1 ? '有項目還沒填完整，請看紅字。' : firstBad.el.querySelector('[data-msg]').textContent, true);
      firstBad.el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    const btn = C.$('[data-submit]'); btn.disabled = true;
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      const pre = list.length > 1 ? `第 ${i + 1}/${list.length} 項：` : '';
      try {
        msg(`${pre}上傳中…`);
        await sendOne(it, rows[i], (t) => msg(pre + t));
        sentTotal++; if (it.direct) sentDirect++;
        items.delete(it.el.dataset.item); it.el.remove();
      } catch (err) {
        console.error(err);
        const left = items.size;
        msg(`${sentTotal ? `已送出 ${sentTotal} 項。` : ''}${friendly(err)}${left > 1 ? `（還剩 ${left} 項沒送出，可以稍後再按送出）` : ''}`, true);
        renumber(); btn.disabled = false;
        return;
      }
    }
    C.main.innerHTML = `<div class="stack"><h1>收到了，謝謝你！</h1>
      <p>${sentTotal > 1 ? `一共收到 ${sentTotal} 項商品。` : ''}${sentDirect === sentTotal ? '網站上已經有這些商品，會直接請其他人對照你的照片確認資料。' : sentDirect ? `其中 ${sentDirect} 項網站上已經有，會直接請其他人對照確認；其他的由站長轉成文字後再請大家確認。` : '站長會把照片轉成文字，再請其他人對照確認。'}${isAnon(ses) && sentDirect < sentTotal ? '免登入的上傳由站長人工處理，會慢一點。' : ''}</p>
      <p class="small muted">也可以幫忙確認別人上傳的資料：<a href="#/confirm">幫忙確認</a></p>
      <a class="btn primary block" href="#/upload">再上傳</a>
      <a class="btn block" href="#/mine">看我的上傳</a></div>`;
    window.scrollTo(0, 0);
  });
}
function friendly(err) {
  const m = err?.message || String(err);
  if (/上限/.test(m)) return m;
  if (/fetch|network/i.test(m)) return '網路好像斷了，請稍後再試。';
  if (/JWT|session|auth/i.test(m)) return '登入狀態過期了，請重新整理後再試。';
  return '上傳失敗：' + m;
}

// ---------- 我的上傳 ----------
async function signed(paths) {
  if (!paths.length) return {};
  const { data } = await sb.storage.from(BUCKET).createSignedUrls(paths, 3600);
  return Object.fromEntries((data || []).filter((x) => x.signedUrl).map((x) => [x.path, x.signedUrl]));
}
const fmtDate = (s) => new Date(s).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

async function viewMine() {
  document.title = '我的上傳｜翻背面';
  const ses = await session();
  if (!ses) {
    C.main.innerHTML = `<div class="stack"><h1>我的上傳</h1>${loginCard('登入後才能看到自己上傳的紀錄。')}</div>`;
    bindLogin(() => C.route()); bindAboutJump();
    return;
  }
  const { data, error } = await sb.from('submissions').select('id, created_at, barcode, name_hint, product_id, photos, status, note, admin_note')
    .eq('user_id', ses.user.id).order('created_at', { ascending: false }).limit(50);
  if (error) { C.main.innerHTML = `<div class="empty"><p>${C.esc(friendly(error))}</p></div>`; return; }
  const urls = await signed(data.flatMap((s) => s.photos.map((k) => `${s.id}/${k}.jpg`)));
  let reviewed = 0;
  if (!isAnon(ses)) { try { const { data: n } = await sb.rpc('my_review_count'); reviewed = n || 0; } catch {} }
  C.main.innerHTML = `<div class="stack"><h1>我的上傳</h1>${accountBar(ses)}
    ${reviewed ? `<p class="small">你已經幫忙確認 ${reviewed} 筆，謝謝！ <a href="#/rank">排行榜</a></p>` : ''}
    ${data.length ? `<ul class="list">${data.map((s) => {
      const [label, desc] = STATUS[s.status] || [s.status, ''];
      const p = s.product_id && C.DB.byId.get(s.product_id);
      return `<li class="card sub" data-id="${s.id}">
        <div class="sub-head"><strong>${C.esc(s.name_hint || (p ? C.brandName(p.brand) + ' ' + p.name : '') || s.barcode || '未命名')}</strong>
          <span class="badge st-${s.status}">${label}</span></div>
        <p class="small muted">${fmtDate(s.created_at)}${s.barcode ? ' · ' + C.esc(s.barcode) : ''}</p>
        <div class="thumbs">${s.photos.map((k) => urls[`${s.id}/${k}.jpg`] ? `<img src="${urls[`${s.id}/${k}.jpg`]}" alt="${SLOTS.find(([x]) => x === k)?.[1] || k}" loading="lazy">` : '').join('')}</div>
        ${desc || s.admin_note ? `<p class="small muted">${C.esc(s.status === 'rejected' && s.admin_note ? '原因：' + s.admin_note : desc)}</p>` : ''}
        ${['uploading', 'pending'].includes(s.status) ? `<button class="btn small-btn" data-del="${s.id}">刪除這筆</button>` : ''}
      </li>`;
    }).join('')}</ul>` : '<div class="empty"><p>還沒有上傳紀錄。</p><a class="btn" href="#/upload">拍照上傳</a></div>'}
  </div>`;
  bindLogin(() => C.route());
  on('click', async (e) => {
    const d = e.target.closest('[data-del]'); if (!d) return;
    if (!confirm('刪除這筆上傳和照片？刪除後無法復原。')) return;
    d.disabled = true;
    const s = data.find((x) => x.id === d.dataset.del);
    await sb.storage.from(BUCKET).remove(s.photos.map((k) => `${s.id}/${k}.jpg`));
    const { error: e2 } = await sb.from('submissions').delete().eq('id', s.id);
    if (e2) { C.toast(friendly(e2)); d.disabled = false; return; }
    C.toast('已刪除'); d.closest('li').remove();
  });
}

// ---------- 管理頁（只有 admins 表裡的帳號能用） ----------
const PROMPT = (s, p) => `請把附上的食品包裝照片，逐字轉成文字，用 JSON 回覆，不要加任何說明。

規則：
- 照包裝上的字抄，用繁體中文；看不清楚的字用「□」代替，不要猜。
- 包裝上沒有的項目填 null。
- 營養標示的數字只填數字（不含單位）；「0」照填 0；標示「<0.5」之類的照原樣填字串。
- basis：固體填 "solid"，飲料或液體填 "liquid"。

格式：
{
  "product_name": "品牌 品名 口味",
  "ingredients_raw": "成分欄的全文",
  "allergens_raw": "過敏原相關的全文（含同產線說明）",
  "diet": "素食標示原文，例如「全素」「蛋奶素」，沒有就 null",
  "nutrition": {
    "basis": "solid",
    "serving_size": 30, "serving_unit": "g", "servings_per_pack": 5,
    "per_serving": { "kcal": 0, "protein": 0, "fat": 0, "satFat": 0, "transFat": 0, "carb": 0, "sugar": 0, "sodium": 0 },
    "per_100": { "kcal": 0, "protein": 0, "fat": 0, "satFat": 0, "transFat": 0, "carb": 0, "sugar": 0, "sodium": 0 },
    "other": { "其他營養素名稱": "數值與單位" }
  },
  "origin": "原產地",
  "other_notes": "其他值得記下的標示（例如基改原料聲明、認證標章）"
}
${s.name_hint || p ? `\n參考：這項商品可能是「${s.name_hint || C.brandName(p.brand) + ' ' + p.name}」${s.barcode ? `，條碼 ${s.barcode}` : ''}。` : ''}`;

const ADMIN_TABS = [['pending', '待處理'], ['needs_review', '需再看'], ['confirming', '確認中'], ['approved', '已通過'], ['published', '已上線'], ['rejected', '未採用'], ['uploading', '未完成']];
const NUT_KEYS = ['kcal', 'protein', 'fat', 'satFat', 'transFat', 'carb', 'sugar', 'sodium'];

async function viewAdmin(params) {
  document.title = '管理｜翻背面';
  const ses = await session();
  if (!ses || isAnon(ses)) {
    C.main.innerHTML = `<div class="stack"><h1>管理</h1><p>請用 Google 登入。</p>
      <button class="btn primary block" data-google>${GOOGLE_ICON}用 Google 登入</button></div>`;
    bindLogin(() => C.route());
    return;
  }
  const { data: ok } = await sb.rpc('is_admin');
  if (!ok) {
    C.main.innerHTML = `<div class="stack"><h1>管理</h1><p>這一頁只有站長能使用。</p>
      <details class="card small"><summary>我是站長，要怎麼開通？</summary>
      <p>到 Supabase → SQL Editor 執行下面這行，再重新整理這頁：</p>
      <pre class="code">insert into public.admins (user_id) values ('${ses.user.id}');</pre></details>
      ${accountBar(ses)}</div>`;
    bindLogin(() => C.route());
    return;
  }
  const tab = ADMIN_TABS.some(([k]) => k === params.get('s')) ? params.get('s') : 'pending';
  const { data: subs, error } = await sb.from('submissions').select('*').eq('status', tab)
    .order('anonymous', { ascending: true }).order('created_at', { ascending: true }).limit(40);
  if (error) { C.main.innerHTML = `<div class="empty"><p>${C.esc(error.message)}</p></div>`; return; }
  const ids = subs.map((s) => s.id);
  const { data: trs } = ids.length ? await sb.from('transcriptions').select('*').in('submission_id', ids).eq('active', true) : { data: [] };
  const trBy = Object.fromEntries((trs || []).map((t) => [t.submission_id, t]));
  const { data: cfs } = ids.length ? await sb.from('confirmations').select('submission_id, transcription_id, verdict, comment').in('submission_id', ids) : { data: [] };
  const urls = await signed(subs.flatMap((s) => s.photos.map((k) => `${s.id}/${k}.jpg`)));

  C.main.innerHTML = `<div class="stack admin"><h1>管理</h1>${accountBar(ses)}
    <nav class="chips" aria-label="狀態">${ADMIN_TABS.map(([k, n]) => `<a class="chip" href="#/admin?s=${k}"${k === tab ? ' aria-current="true"' : ''}>${n}</a>`).join('')}</nav>
    <p class="small muted">${subs.length} 筆${subs.length === 40 ? '（只列前 40 筆）' : ''}。Google 登入的排在前面，免登入的在後面。</p>
    ${subs.map((s) => adminCard(s, trBy[s.id], urls, (cfs || []).filter((c) => c.submission_id === s.id))).join('') || '<div class="empty"><p>沒有資料。</p></div>'}
  </div>`;
  bindLogin(() => C.route());

  on('click', async (e) => {
    const card = e.target.closest('[data-sid]'); if (!card) return;
    const s = subs.find((x) => x.id === card.dataset.sid);
    const p = s.product_id && C.DB.byId.get(s.product_id);
    if (e.target.closest('[data-copy-prompt]')) {
      await navigator.clipboard.writeText(PROMPT(s, p)); C.toast('已複製提示詞');
    }
    if (e.target.closest('[data-dl]')) {
      for (const k of s.photos) {
        const u = urls[`${s.id}/${k}.jpg`]; if (!u) continue;
        const blob = await fetch(u).then((r) => r.blob());
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
        a.download = `${s.barcode || s.id.slice(0, 8)}-${k}.jpg`; a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      }
    }
    if (e.target.closest('[data-parse]')) {
      const raw = C.$('[data-ai]', card).value.trim().replace(/^```(?:json)?|```$/g, '');
      try { fillForm(card, JSON.parse(raw)); C.toast('已填入，請檢查'); } catch { C.toast('看不懂這段 JSON，請確認是完整的回覆'); }
    }
    const save = e.target.closest('[data-save]');
    if (save) {
      save.disabled = true;
      try {
        const t = readForm(card);
        await sb.from('transcriptions').update({ active: false }).eq('submission_id', s.id).eq('active', true);
        const { error: e1 } = await sb.from('transcriptions').insert({ submission_id: s.id, ...t });
        if (e1) throw e1;
        if (save.dataset.save === 'confirm') {
          const { error: e2 } = await sb.from('submissions').update({ status: 'confirming' }).eq('id', s.id);
          if (e2) throw e2;
          C.toast('已送去確認'); card.remove();
        } else C.toast('已儲存草稿');
      } catch (err) { C.toast(err.message || String(err)); }
      save.disabled = false;
    }
    const st = e.target.closest('[data-status]');
    if (st) {
      const to = st.dataset.status;
      let note = s.admin_note;
      if (to === 'rejected') { note = prompt('不採用的原因（上傳者看得到）', '照片看不清楚'); if (note === null) return; }
      const { error: e3 } = await sb.from('submissions').update({ status: to, admin_note: note }).eq('id', s.id);
      if (e3) { C.toast(e3.message); return; }
      C.toast('已更新'); card.remove();
    }
    if (e.target.closest('[data-purge]')) {
      if (!confirm('刪除這筆上傳和照片？刪除後無法復原。')) return;
      await sb.storage.from(BUCKET).remove(s.photos.map((k) => `${s.id}/${k}.jpg`));
      const { error: e4 } = await sb.from('submissions').delete().eq('id', s.id);
      if (e4) { C.toast(e4.message); return; }
      C.toast('已刪除'); card.remove();
    }
  });
}

function adminCard(s, t, urls, cf = []) {
  const p = s.product_id && C.DB.byId.get(s.product_id);
  const canEdit = ['pending', 'needs_review', 'uploading'].includes(s.status);
  return `<section class="card sub" data-sid="${s.id}">
    <div class="sub-head"><strong>${C.esc(s.name_hint || s.barcode || '未命名')}</strong>
      <span class="badge">${s.anonymous ? '免登入' : 'Google'}</span></div>
    <p class="small muted">${fmtDate(s.created_at)}${s.barcode ? ' · 條碼 ' + C.esc(s.barcode) : ''}${p ? ` · 對應 <a href="#/p/${encodeURIComponent(p.id)}">${C.esc(C.brandName(p.brand) + ' ' + p.name)}</a>` : s.barcode ? ' · 網站上沒有這個條碼' : ''}</p>
    ${s.note ? `<p class="small">備註：${C.esc(s.note)}</p>` : ''}
    ${s.admin_note ? `<p class="small muted">管理備註：${C.esc(s.admin_note)}</p>` : ''}
    ${cf.length || t ? `<p class="small">${t ? `目前版本：${{ admin: '站長轉寫', site: '網站原有資料', edit: '幫手修正' }[t.source] || ''}` : ''}${t ? ` · 確認一致 ${cf.filter((c) => c.verdict === 'match' && c.transcription_id === t.id).length}/3` : ''}${cf.some((c) => c.verdict === 'edit') ? ` · 修正 ${cf.filter((c) => c.verdict === 'edit').length} 次` : ''}${cf.some((c) => c.verdict === 'skip') ? ` · 略過 ${cf.filter((c) => c.verdict === 'skip').length}` : ''}</p>` : ''}
    ${cf.filter((c) => c.comment).map((c) => `<p class="small hint">${{ problem: '回報照片問題', edit: '修正說明', skip: '略過', match: '確認' }[c.verdict] || c.verdict}：${C.esc(c.comment)}</p>`).join('')}
    <div class="thumbs big">${s.photos.map((k) => { const u = urls[`${s.id}/${k}.jpg`]; return u ? `<a href="${u}" target="_blank" rel="noopener"><img src="${u}" alt="${SLOTS.find(([x]) => x === k)?.[1] || k}"></a>` : ''; }).join('')}</div>
    <div class="toolbar"><button class="btn" data-dl>下載照片</button><button class="btn" data-copy-prompt>複製提示詞</button></div>
    <details class="more"${canEdit ? ' open' : ''}><summary>轉成文字${t ? '（已有草稿）' : ''}</summary>
      <label class="small muted">貼上 AI 的回覆（JSON）</label>
      <textarea class="field mono" rows="3" data-ai placeholder="{ &quot;product_name&quot;: … }"></textarea>
      <button class="btn" data-parse>填入下面的欄位</button>
      ${editorFields(t || { product_name: s.name_hint }, s.id)}
      ${p ? '' : newProductFields(t, s.id)}
      <div class="toolbar"><button class="btn" data-save="draft">存草稿</button><button class="btn primary" data-save="confirm">儲存並送去確認</button></div>
    </details>
    <div class="toolbar small">
      ${s.status === 'needs_review' && t ? '<button class="btn primary" data-status="confirming">送回確認</button>' : ''}
      ${s.status !== 'pending' ? '<button class="btn" data-status="pending">退回待處理</button>' : ''}
      ${s.status !== 'rejected' ? '<button class="btn" data-status="rejected">不採用</button>' : ''}
      <button class="btn" data-purge>刪除</button></div>
  </section>`;
}

const numOrStr = (v) => { v = String(v ?? '').trim(); if (!v) return null; const x = Number(v); return Number.isFinite(x) ? x : v; };
function fillForm(card, j) {
  const set = (sel, v) => { const el = C.$(sel, card); if (el) el.value = v ?? ''; };
  set('[data-f="product_name"]', j.product_name);
  set('[data-f="ingredients_raw"]', j.ingredients_raw);
  set('[data-f="allergens_raw"]', j.allergens_raw);
  set('[data-f="diet"]', j.diet);
  const n = j.nutrition || {};
  const r = card.querySelector(`input[value="${n.basis === 'liquid' ? 'liquid' : 'solid'}"]`); if (r) r.checked = true;
  set('[data-n="serving_size"]', n.serving_size); set('[data-n="serving_unit"]', n.serving_unit); set('[data-n="servings_per_pack"]', n.servings_per_pack);
  for (const k of NUT_KEYS) { set(`[data-n="per_serving.${k}"]`, n.per_serving?.[k]); set(`[data-n="per_100.${k}"]`, n.per_100?.[k]); }
  set('[data-n-other]', otherToLines(n.other));
  set('[data-x="origin"]', j.origin); set('[data-x="other_notes"]', j.other_notes);
}
function readForm(card) {
  const v = (sel) => C.$(sel, card)?.value.trim() || null;
  const nut = { basis: card.querySelector('input[type=radio]:checked')?.value || 'solid', per_serving: {}, per_100: {} };
  for (const el of card.querySelectorAll('[data-n]')) {
    const val = numOrStr(el.value); if (val === null) continue;
    const [a, b] = el.dataset.n.split('.');
    if (b) nut[a][b] = val; else nut[a] = val;
  }
  const other = linesToOther(v('[data-n-other]'));
  if (other) nut.other = other;
  const hasNut = Object.keys(nut.per_serving).length || Object.keys(nut.per_100).length;
  return {
    product_name: v('[data-f="product_name"]'),
    ingredients_raw: v('[data-f="ingredients_raw"]'),
    allergens_raw: v('[data-f="allergens_raw"]'),
    diet: v('[data-f="diet"]'),
    nutrition: hasNut ? nut : null,
    extra: Object.fromEntries(Object.entries({ origin: v('[data-x="origin"]'), other_notes: v('[data-x="other_notes"]'),
      category: v('[data-x="category"]'), brand: v('[data-x="brand"]') }).filter(([, x]) => x !== null)),
  };
}

// ---------- 共用：轉寫內容的編輯欄位（管理頁和確認頁的「我來修正」都用這個） ----------
const otherToLines = (o) => (o && typeof o === 'object' ? Object.entries(o).map(([k, v]) => `${k}：${v}`).join('\n') : '');
function linesToOther(txt) {
  txt = String(txt || '').trim(); if (!txt) return null;
  if (txt.startsWith('{')) { try { return JSON.parse(txt); } catch {} }
  const o = {};
  for (const line of txt.split('\n')) { const m = line.match(/^\s*([^:：]+)[:：]\s*(.+?)\s*$/); if (m) o[m[1].trim()] = m[2]; }
  return Object.keys(o).length ? o : null;
}
function editorFields(t, key) {
  const n = t?.nutrition || {};
  const ex = t?.extra || {};
  const names = Object.fromEntries(C.NUTRIENTS.map(([k, nm]) => [k, nm]));
  const nutRow = (k) => `<tr><th scope="row">${names[k] || k}</th>
    <td><input class="num" data-n="per_serving.${k}" inputmode="decimal" value="${C.esc(n.per_serving?.[k] ?? '')}" aria-label="${names[k] || k} 每份"></td>
    <td><input class="num" data-n="per_100.${k}" inputmode="decimal" value="${C.esc(n.per_100?.[k] ?? '')}" aria-label="${names[k] || k} 每100"></td></tr>`;
  return `<label class="mt">品名<input class="field" data-f="product_name" value="${C.esc(t?.product_name || '')}"></label>
      <label class="mt">成分<textarea class="field" rows="5" data-f="ingredients_raw">${C.esc(t?.ingredients_raw || '')}</textarea></label>
      <label class="mt">過敏原<textarea class="field" rows="2" data-f="allergens_raw">${C.esc(t?.allergens_raw || '')}</textarea></label>
      <label class="mt">素食標示<input class="field" data-f="diet" value="${C.esc(t?.diet || '')}" placeholder="例如 全素、蛋奶素，沒有就留空"></label>
      <fieldset class="mt"><legend>營養標示</legend>
        <div class="row small">
          <label><input type="radio" name="basis-${key}" value="solid"${n.basis !== 'liquid' ? ' checked' : ''}> 固體（公克）</label>
          <label><input type="radio" name="basis-${key}" value="liquid"${n.basis === 'liquid' ? ' checked' : ''}> 液體（毫升）</label></div>
        <div class="row small"><label>每份 <input class="num" data-n="serving_size" inputmode="decimal" value="${C.esc(n.serving_size ?? '')}"></label>
          <label>單位 <input class="num" data-n="serving_unit" value="${C.esc(n.serving_unit ?? '')}"></label>
          <label>本包裝含 <input class="num" data-n="servings_per_pack" inputmode="decimal" value="${C.esc(n.servings_per_pack ?? '')}"> 份</label></div>
        <table class="nut"><thead><tr><th></th><th>每份</th><th>每100</th></tr></thead>
          <tbody>${NUT_KEYS.map(nutRow).join('')}</tbody></table>
        <label class="mt small">其他營養素 <span class="muted">（一行一項，例如「鈣：120 毫克」）</span><textarea class="field" rows="2" data-n-other>${C.esc(otherToLines(n.other))}</textarea></label>
      </fieldset>
      <label class="mt">產地<input class="field" data-x="origin" value="${C.esc(ex.origin || '')}"></label>
      <label class="mt">其他標示<textarea class="field" rows="2" data-x="other_notes">${C.esc(ex.other_notes || '')}</textarea></label>`;
}
// 網站上還沒有的新商品：站長選分類和品牌（沒選的話，發布時依品名自動判斷）
function newProductFields(t, key) {
  const ex = t?.extra || {};
  const opts = C.DB.categories.map((c) => `<optgroup label="${C.esc(c.name)}">${(c.children || []).map((x) =>
    `<option value="${x.id}"${ex.category === x.id ? ' selected' : ''}>${C.esc(x.name)}</option>`).join('')}</optgroup>`).join('');
  return `<fieldset class="mt"><legend>新商品</legend>
      <label class="small">分類<select class="field" data-x="category"><option value="">自動判斷</option>${opts}</select></label>
      <label class="mt small">品牌<input class="field" data-x="brand" list="brands-${key}" value="${C.esc(ex.brand || '')}" placeholder="例如 統一"></label>
      <datalist id="brands-${key}">${[...C.DB.brands.values()].map((b) => `<option value="${C.esc(b.name)}">`).join('')}</datalist>
    </fieldset>`;
}

// ---------- 幫忙確認 ----------
const SECS = [['product_name', '品名'], ['ingredients_raw', '成分'], ['allergens_raw', '過敏原'], ['nutrition', '營養標示'],
  ['diet', '素食標示'], ['origin', '產地'], ['other_notes', '其他標示']];
const PROBLEMS = ['照片拍糊了、看不清楚', '照片和這項商品不一樣', '只拍到一部分', '其他'];

function nutTable(n) {
  if (!n) return '';
  const names = Object.fromEntries(C.NUTRIENTS.map(([k, nm]) => [k, nm]));
  const unit = (k) => (k === 'kcal' ? '大卡' : k === 'sodium' ? '毫克' : '公克');
  const cell = (v, k) => (v === undefined || v === null || v === '' ? '—' : `${C.esc(v)} ${unit(k)}`);
  const other = n.other && Object.keys(n.other).length ? `<p class="small">其他：${C.esc(otherToLines(n.other).replace(/\n/g, '、'))}</p>` : '';
  return `<p class="small">每一份量 ${C.esc(n.serving_size ?? '—')} ${C.esc(n.serving_unit || (n.basis === 'liquid' ? '毫升' : '公克'))} · 本包裝含 ${C.esc(n.servings_per_pack ?? '—')} 份</p>
    <table class="nut"><thead><tr><th></th><th>每份</th><th>每100${n.basis === 'liquid' ? '毫升' : '公克'}</th></tr></thead><tbody>
    ${NUT_KEYS.map((k) => `<tr${['satFat', 'transFat', 'sugar'].includes(k) ? ' class="sub"' : ''}><th scope="row">${names[k] || k}</th><td>${cell(n.per_serving?.[k], k)}</td><td>${cell(n.per_100?.[k], k)}</td></tr>`).join('')}
    </tbody></table>${other}`;
}
function secValue(t, k) {
  if (k === 'nutrition') return t.nutrition && (Object.keys(t.nutrition.per_serving || {}).length || Object.keys(t.nutrition.per_100 || {}).length) ? nutTable(t.nutrition) : '';
  const v = k === 'origin' || k === 'other_notes' ? t.extra?.[k] : t[k];
  return v ? `<p class="val">${C.esc(v).replace(/\n/g, '<br>')}</p>` : '';
}

async function viewConfirm() {
  document.title = '幫忙確認｜翻背面';
  const ses = await session();
  if (!ses || isAnon(ses)) {
    C.main.innerHTML = `<div class="stack"><h1>幫忙確認</h1>
      <p>對照照片，檢查文字有沒有打錯；打錯了可以直接修正。每一筆都要三個不同的人確認一致，才會上線。</p>
      <p class="small muted">確認需要用 Google 登入：系統要能分辨「三個不同的人」，也要避免同一個人重複確認同一筆。只取得 email 和名稱，不公開也不寄信。排行榜只會顯示遮住中間的名字（例如「楊Ｏ明」），也可以選擇不顯示。</p>
      <button class="btn primary block" data-google>${GOOGLE_ICON}用 Google 登入</button>
      ${ses ? accountBar(ses) : ''}</div>`;
    bindLogin(() => C.route());
    return;
  }
  const [{ data: tasks, error }, { data: mine }] = await Promise.all([sb.rpc('confirm_tasks', { max_rows: 1 }), sb.rpc('my_review_count')]);
  if (error) { C.main.innerHTML = `<div class="empty"><p>${C.esc(friendly(error))}</p></div>`; return; }
  const t = tasks?.[0];
  const head = `<h1>幫忙確認</h1>${accountBar(ses)}
    <p class="small muted">你已經幫忙確認 ${mine || 0} 筆${t ? ` · 還有 ${t.total} 筆可以確認` : ''} · <a href="#/rank">排行榜</a></p>`;
  if (!t) {
    C.main.innerHTML = `<div class="stack">${head}
      <div class="empty"><p><strong>目前沒有需要你確認的資料了，謝謝！</strong></p>
      <p class="small muted">你上傳的、你寫過或修正過的、你已經看過的資料，都不會再給你確認。</p>
      <a class="btn" href="#/upload">拍照上傳</a> <a class="btn" href="#/rank">看排行榜</a></div></div>`;
    bindLogin(() => C.route());
    return;
  }
  const urls = await signed(t.photos.map((k) => `${t.submission_id}/${k}.jpg`));
  const p = t.product_id && C.DB.byId.get(t.product_id);
  const srcNote = { site: '這是網站上現有的資料，請對照新拍的照片檢查。', edit: '這是其他幫手修正過的版本。', admin: '這是站長轉出來的文字。' }[t.source] || '';
  C.main.innerHTML = `<div class="stack confirm">${head}
    <div class="photo-bar">${t.photos.map((k) => urls[`${t.submission_id}/${k}.jpg`] ? `<button type="button" class="ph-btn" data-zoom="${urls[`${t.submission_id}/${k}.jpg`]}"><img src="${urls[`${t.submission_id}/${k}.jpg`]}" alt="${SLOTS.find(([x]) => x === k)?.[1] || k}"><span>${SLOTS.find(([x]) => x === k)?.[1] || k} · 點開放大</span></button>` : '').join('')}</div>
    <p class="hint small">${srcNote}已有 ${t.confirmed}/3 人確認一致。逐區對照照片，一樣就打勾；照片上沒有的項目，文字也應該是空的。${p ? `<br>商品：<a href="#/p/${encodeURIComponent(p.id)}">${C.esc(C.brandName(p.brand) + ' ' + p.name)}</a>` : ''}</p>
    <div id="secs">${SECS.map(([k, name]) => { const v = secValue(t, k); return `<section class="card csec">
      <div class="sec-head"><h2>${name}</h2><label class="ok"><input type="checkbox" data-ok> ${v ? '和照片一樣' : '照片上也沒有'}</label></div>
      ${v || '<p class="muted small">（沒有填）</p>'}</section>`; }).join('')}</div>
    <div class="actions" id="acts">
      <button class="btn primary block" data-match disabled>全部一致</button>
      <button class="btn block" data-edit>我來修正</button>
      <div class="row"><button class="btn" data-skip>略過這筆</button><button class="btn" data-problem>照片有問題</button></div>
      <p class="small muted">略過：看不懂或沒把握時用。三個人都略過，這組照片會被移除，等人重新拍。</p>
    </div>
    <section class="card" id="problem" hidden><h2>照片有什麼問題？</h2>
      <div class="checks">${PROBLEMS.map((x, i) => `<label><input type="radio" name="prob" value="${x}"${i ? '' : ' checked'}> ${x}</label>`).join('')}</div>
      <textarea class="field mt" rows="2" maxlength="250" data-prob-note placeholder="補充說明（選「其他」時必填）"></textarea>
      <div class="toolbar"><button class="btn primary" data-send-problem>回報給站長</button><button class="btn" data-cancel>取消</button></div></section>
    <section class="card" id="editor" hidden><h2>修正文字</h2>
      <p class="small muted">照照片上的字改，看不清楚的字用「□」代替。送出後，會請另外三個人確認你的版本。</p>
      ${editorFields(t, 'rv')}
      <label class="mt">改了哪裡 <span class="small muted">（可不填）</span><input class="field" data-edit-note maxlength="200" placeholder="例如：鈉的數字打錯了"></label>
      <div class="toolbar"><button class="btn primary" data-send-edit>送出修正</button><button class="btn" data-cancel>取消</button></div></section>
  </div>`;
  bindLogin(() => C.route());

  const matchBtn = C.$('[data-match]');
  const refresh = () => {
    const boxes = [...C.main.querySelectorAll('[data-ok]')];
    const left = boxes.filter((b) => !b.checked).length;
    matchBtn.disabled = left > 0;
    matchBtn.textContent = left ? `全部一致（還有 ${left} 區沒勾）` : '全部一致';
  };
  refresh();
  const show = (id) => { for (const x of ['secs', 'acts', 'problem', 'editor']) C.$('#' + x).hidden = !(id === x || (id === 'main' && (x === 'secs' || x === 'acts'))); };
  const done = (msg) => { C.toast(msg); setTimeout(() => C.route(), 300); };
  const run = async (btn, fn) => {
    btn.disabled = true;
    try { await fn(); } catch (err) { C.toast(friendly(err)); btn.disabled = false; }
  };

  on('change', (e) => { if (e.target.matches('[data-ok]')) refresh(); });
  on('click', async (e) => {
    const z = e.target.closest('[data-zoom]');
    if (z) { openLightbox(z.dataset.zoom); return; }
    const b = e.target.closest('button'); if (!b) return;
    if ('match' in b.dataset) return run(b, async () => {
      const { data: r, error: er } = await sb.rpc('review_act', { tid: t.transcription_id, act: 'match' });
      if (er) throw er;
      done(r === 'approved' ? '你是第三位確認的人，這筆資料會在今晚上線！' : '謝謝！已記下你的確認。');
    });
    if ('skip' in b.dataset) return run(b, async () => {
      const { data: r, error: er } = await sb.rpc('review_act', { tid: t.transcription_id, act: 'skip' });
      if (er) throw er;
      done(r === 'unclear' ? '已經有三個人略過，這組照片會移除，等人重新拍。' : '已略過，換下一筆。');
    });
    if ('problem' in b.dataset) { show('problem'); C.$('#problem').scrollIntoView({ behavior: 'smooth' }); return; }
    if ('edit' in b.dataset) { show('editor'); C.$('#editor').scrollIntoView({ behavior: 'smooth' }); return; }
    if ('cancel' in b.dataset) { show('main'); return; }
    if ('sendProblem' in b.dataset) {
      const reason = C.main.querySelector('[name="prob"]:checked')?.value || '';
      const extra = C.$('[data-prob-note]').value.trim();
      if (reason === '其他' && !extra) { C.toast('請簡單說明照片的問題'); return; }
      return run(b, async () => {
        const { error: er } = await sb.rpc('review_act', { tid: t.transcription_id, act: 'problem', note: [reason, extra].filter(Boolean).join('：') });
        if (er) throw er;
        done('已回報給站長，謝謝！');
      });
    }
    if ('sendEdit' in b.dataset) return run(b, async () => {
      const f = readForm(C.$('#editor'));
      const data = { product_name: f.product_name, ingredients_raw: f.ingredients_raw, allergens_raw: f.allergens_raw, diet: f.diet,
        nutrition: f.nutrition, origin: f.extra.origin || null, other_notes: f.extra.other_notes || null };
      const { error: er } = await sb.rpc('review_edit', { tid: t.transcription_id, data, note: C.$('[data-edit-note]').value.trim() || null });
      if (er) throw er;
      done('已送出修正！接下來會請另外三個人確認你的版本。');
    });
  });
}
function openLightbox(src) {
  const box = document.createElement('div');
  box.className = 'lightbox'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', '照片');
  box.innerHTML = `<div class="lb-bar"><button type="button" class="btn" data-lb-zoom>放大</button><button type="button" class="btn" data-lb-close>關閉</button></div>
    <div class="lb-img"><img src="${src}" alt="照片放大"></div>`;
  const close = () => { box.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  box.addEventListener('click', (e) => {
    if (e.target.closest('[data-lb-close]')) close();
    const zb = e.target.closest('[data-lb-zoom]');
    if (zb) { const big = box.classList.toggle('big'); zb.textContent = big ? '縮小' : '放大'; }
  });
  document.addEventListener('keydown', onKey);
  C.main.appendChild(box);
  box.querySelector('[data-lb-close]').focus();
}

// ---------- 排行榜 ----------
async function viewRank(params) {
  document.title = '確認排行榜｜翻背面';
  const period = params.get('p') === 'all' ? 'all' : 'month';
  const ses = await session();
  const { data, error } = await sb.rpc('leaderboard', { period });
  if (error) { C.main.innerHTML = `<div class="empty"><p>${C.esc(friendly(error))}</p></div>`; return; }
  const rows = data || [];
  const top = rows.slice(0, 20);
  const me = rows.find((r) => r.is_me);
  const google = ses && !isAnon(ses);
  const hidden = ses?.user?.user_metadata?.hide_rank === true;
  const li = (r) => `<li${r.is_me ? ' class="me"' : ''}><span class="rk">${r.rank}</span><span class="nm">${C.esc(r.name)}${r.is_me ? ' <span class="badge st-confirming">你</span>' : ''}</span><span class="pt">${r.points} 分</span></li>`;
  C.main.innerHTML = `<div class="stack rank"><h1>確認排行榜</h1>
    <nav class="chips" aria-label="期間"><a class="chip" href="#/rank"${period === 'month' ? ' aria-current="true"' : ''}>本月</a><a class="chip" href="#/rank?p=all"${period === 'all' ? ' aria-current="true"' : ''}>累計</a></nav>
    <p class="small muted">確認一致或修正，每一筆得 1 分；你修正的版本最後通過，再加 1 分。名字只顯示一部分。</p>
    ${top.length ? `<ol class="board">${top.map(li).join('')}</ol>${me && !top.includes(me) ? `<ol class="board">${li(me)}</ol>` : ''}`
      : `<div class="empty"><p>${period === 'month' ? '這個月還沒有人確認，' : '還沒有人確認，'}成為第一個吧！</p></div>`}
    <a class="btn primary block" href="#/confirm">去幫忙確認</a>
    ${google ? `<label class="small"><input type="checkbox" data-show-name ${hidden ? '' : 'checked'}> 在排行榜顯示我的名字（只顯示一部分，例如「楊Ｏ明」）；不勾的話顯示「匿名幫手」</label>` : ''}
  </div>`;
  on('change', async (e) => {
    if (!e.target.matches('[data-show-name]')) return;
    const { error: er } = await sb.auth.updateUser({ data: { hide_rank: !e.target.checked } });
    if (er) { C.toast(friendly(er)); return; }
    C.toast('已更新'); C.route();
  });
}
