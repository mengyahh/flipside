// 翻背面：共創（登入、上傳、我的上傳、管理頁）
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
  needs_review: ['需要再看一下', '有人覺得文字和照片不一樣，站長會再檢查。'],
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
  const fn = { contribute: viewHub, upload: viewUpload, mine: viewMine, admin: viewAdmin }[name];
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
    <p class="small muted">每天最多 3 筆，由站長人工處理，速度比較慢。換手機或清除瀏覽資料後，就看不到自己的上傳紀錄。</p>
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
  if (isAnon(ses)) return `<p class="small muted account">免登入模式（每天 3 筆）· <a href="#" data-switch-google>改用 Google 登入</a> · <a href="#" data-logout>登出</a></p>`;
  return `<p class="small muted account">已登入：${C.esc(ses.user.email || 'Google 帳號')} · <a href="#" data-logout>登出</a></p>`;
}

// ---------- 入口頁 ----------
async function viewHub() {
  document.title = '幫忙補資料｜翻背面';
  const ses = await session();
  C.main.innerHTML = `<div class="stack"><h1>幫忙補資料</h1>
    <p>拍下商品背面的成分表和營養標示，由站長轉成文字，再請另外三個人對照確認，都沒問題才會上線。</p>
    <p class="small muted">有空再幫就好，不用勉強。每一張照片都很有幫助，謝謝你。</p>
    <a class="btn primary block" href="#/upload">拍照上傳</a>
    <a class="btn block" href="#/mine">我的上傳</a>
    <section class="card"><h2>幫忙確認文字</h2><p class="muted small">對照照片檢查轉出來的文字有沒有打錯。即將開放。</p></section>
    ${accountBar(ses)}
    <p class="small"><a href="#/about" data-about-upload>收集哪些資料、照片怎麼使用</a></p>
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
const MAX_ITEMS = { anon: 3, user: 10 };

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
    C.$('#addNote').textContent = full ? `一次最多 ${max} 項${isAnon(ses) ? '（不登入每天最多 3 筆）' : ''}。` : '';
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

  let sentTotal = 0;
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
        sentTotal++;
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
      <p>${sentTotal > 1 ? `一共收到 ${sentTotal} 項商品。` : ''}站長會把照片轉成文字，再請其他人對照確認。${isAnon(ses) ? '免登入的上傳由站長人工處理，會慢一點。' : ''}</p>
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
  C.main.innerHTML = `<div class="stack"><h1>我的上傳</h1>${accountBar(ses)}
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

const ADMIN_TABS = [['pending', '待處理'], ['needs_review', '需再看'], ['confirming', '確認中'], ['approved', '已通過'], ['rejected', '未採用'], ['uploading', '未完成']];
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
  const urls = await signed(subs.flatMap((s) => s.photos.map((k) => `${s.id}/${k}.jpg`)));

  C.main.innerHTML = `<div class="stack admin"><h1>管理</h1>${accountBar(ses)}
    <nav class="chips" aria-label="狀態">${ADMIN_TABS.map(([k, n]) => `<a class="chip" href="#/admin?s=${k}"${k === tab ? ' aria-current="true"' : ''}>${n}</a>`).join('')}</nav>
    <p class="small muted">${subs.length} 筆${subs.length === 40 ? '（只列前 40 筆）' : ''}。Google 登入的排在前面，免登入的在後面。</p>
    ${subs.map((s) => adminCard(s, trBy[s.id], urls)).join('') || '<div class="empty"><p>沒有資料。</p></div>'}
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

function adminCard(s, t, urls) {
  const p = s.product_id && C.DB.byId.get(s.product_id);
  const n = t?.nutrition || {};
  const nutRow = ([k, name]) => `<tr><th scope="row">${name}</th>
    <td><input class="num" data-n="per_serving.${k}" value="${C.esc(n.per_serving?.[k] ?? '')}" aria-label="${name} 每份"></td>
    <td><input class="num" data-n="per_100.${k}" value="${C.esc(n.per_100?.[k] ?? '')}" aria-label="${name} 每100"></td></tr>`;
  const names = Object.fromEntries(C.NUTRIENTS.map(([k, nm]) => [k, nm]));
  const canEdit = ['pending', 'needs_review', 'uploading'].includes(s.status);
  return `<section class="card sub" data-sid="${s.id}">
    <div class="sub-head"><strong>${C.esc(s.name_hint || s.barcode || '未命名')}</strong>
      <span class="badge">${s.anonymous ? '免登入' : 'Google'}</span></div>
    <p class="small muted">${fmtDate(s.created_at)}${s.barcode ? ' · 條碼 ' + C.esc(s.barcode) : ''}${p ? ` · 對應 <a href="#/p/${encodeURIComponent(p.id)}">${C.esc(C.brandName(p.brand) + ' ' + p.name)}</a>` : s.barcode ? ' · 網站上沒有這個條碼' : ''}</p>
    ${s.note ? `<p class="small">備註：${C.esc(s.note)}</p>` : ''}
    ${s.admin_note ? `<p class="small muted">管理備註：${C.esc(s.admin_note)}</p>` : ''}
    <div class="thumbs big">${s.photos.map((k) => { const u = urls[`${s.id}/${k}.jpg`]; return u ? `<a href="${u}" target="_blank" rel="noopener"><img src="${u}" alt="${SLOTS.find(([x]) => x === k)?.[1] || k}"></a>` : ''; }).join('')}</div>
    <div class="toolbar"><button class="btn" data-dl>下載照片</button><button class="btn" data-copy-prompt>複製提示詞</button></div>
    <details class="more"${canEdit ? ' open' : ''}><summary>轉成文字${t ? '（已有草稿）' : ''}</summary>
      <label class="small muted">貼上 AI 的回覆（JSON）</label>
      <textarea class="field mono" rows="3" data-ai placeholder="{ &quot;product_name&quot;: … }"></textarea>
      <button class="btn" data-parse>填入下面的欄位</button>
      <label class="mt">品名<input class="field" data-f="product_name" value="${C.esc(t?.product_name || s.name_hint || '')}"></label>
      <label class="mt">成分<textarea class="field" rows="4" data-f="ingredients_raw">${C.esc(t?.ingredients_raw || '')}</textarea></label>
      <label class="mt">過敏原<textarea class="field" rows="2" data-f="allergens_raw">${C.esc(t?.allergens_raw || '')}</textarea></label>
      <label class="mt">素食標示<input class="field" data-f="diet" value="${C.esc(t?.diet || '')}" placeholder="例如 全素、蛋奶素，沒有就留空"></label>
      <fieldset class="mt"><legend>營養標示</legend>
        <div class="row small">
          <label><input type="radio" name="basis-${s.id}" value="solid"${n.basis !== 'liquid' ? ' checked' : ''}> 固體（公克）</label>
          <label><input type="radio" name="basis-${s.id}" value="liquid"${n.basis === 'liquid' ? ' checked' : ''}> 液體（毫升）</label></div>
        <div class="row small"><label>每份 <input class="num" data-n="serving_size" value="${C.esc(n.serving_size ?? '')}"></label>
          <label>單位 <input class="num" data-n="serving_unit" value="${C.esc(n.serving_unit ?? '')}"></label>
          <label>本包裝含 <input class="num" data-n="servings_per_pack" value="${C.esc(n.servings_per_pack ?? '')}"> 份</label></div>
        <table class="nut"><thead><tr><th></th><th>每份</th><th>每100</th></tr></thead>
          <tbody>${NUT_KEYS.map((k) => nutRow([k, names[k] || k])).join('')}</tbody></table>
        <label class="mt small">其他營養素（JSON）<textarea class="field mono" rows="2" data-n-other>${C.esc(n.other ? JSON.stringify(n.other) : '')}</textarea></label>
      </fieldset>
      <label class="mt">產地<input class="field" data-x="origin" value="${C.esc(t?.extra?.origin || '')}"></label>
      <label class="mt">其他標示<textarea class="field" rows="2" data-x="other_notes">${C.esc(t?.extra?.other_notes || '')}</textarea></label>
      <div class="toolbar"><button class="btn" data-save="draft">存草稿</button><button class="btn primary" data-save="confirm">儲存並送去確認</button></div>
    </details>
    <div class="toolbar small">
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
  set('[data-n-other]', n.other && Object.keys(n.other).length ? JSON.stringify(n.other) : '');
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
  const other = v('[data-n-other]');
  if (other) { try { nut.other = JSON.parse(other); } catch { throw new Error('「其他營養素」不是正確的 JSON'); } }
  const hasNut = Object.keys(nut.per_serving).length || Object.keys(nut.per_100).length;
  return {
    product_name: v('[data-f="product_name"]'),
    ingredients_raw: v('[data-f="ingredients_raw"]'),
    allergens_raw: v('[data-f="allergens_raw"]'),
    diet: v('[data-f="diet"]'),
    nutrition: hasNut ? nut : null,
    extra: { origin: v('[data-x="origin"]'), other_notes: v('[data-x="other_notes"]') },
  };
}
