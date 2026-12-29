// 画面まわりの小さな共通関数

export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const fmtDate = (d) => (d ? d.slice(0, 10).replace(/-/g, '/') : '');

const decoder = document.createElement('textarea');
export function decodeEntities(s) {
  decoder.innerHTML = String(s || '').replace(/<[^>]+>/g, '');
  return decoder.value.trim();
}

// 画面下部に短いメッセージを出す
let toastTimer;
export function toast(message) {
  let el = $('#toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = message;
  el.classList.add('on');
  clearTimeout(toastTimer);
  // 長い文は読み終えられるよう長めに出す
  toastTimer = setTimeout(() => el.classList.remove('on'), Math.max(2200, message.length * 90));
}

/**
 * サムネイル（.thumb の中の img）の読み込みに失敗したら、代わりの表示（.ph。カードのタイトルの先頭）に切り替える。
 * error は伝わらないので、キャプチャで拾う。root に 1 回だけ付ける
 */
export function bindThumbFallback(root) {
  root.addEventListener('error', (e) => {
    const img = e.target;
    if (!img || img.tagName !== 'IMG') return;
    const thumb = img.closest('.thumb');
    if (!thumb) return;
    const label = (img.closest('.card, .rel')?.querySelector('.title')?.textContent || '').slice(0, 12);
    const ph = document.createElement('div');
    ph.className = 'ph';
    ph.textContent = label;
    img.replaceWith(ph);
  }, true);
}

/** 続けて呼ばれても、最後の呼び出しから ms たってから 1 回だけ実行する（収集のたびに一覧を作り直さないため） */
export function debounce(fn, ms = 600) {
  let t = 0;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

/** サムネイル・写真は、読み込めたらふわっと出す（css の .ld）。一度だけ呼ぶ */
const loadedImages = new Set(); // 一度出せた画像の URL

/** 一覧を作り直すときの img に付ける class。一度出せた画像は、ふわっと出し直さない（灰色に瞬かないように） */
export const wasLoaded = (src) => loadedImages.has(src);
export const fadeClass = (src) => (wasLoaded(src) ? ' class="ld"' : '');

export function initImageFade() {
  // img の load は window まで届かないので、document で受ける
  document.addEventListener('load', (e) => {
    if (!e.target || e.target.tagName !== 'IMG') return;
    e.target.classList.add('ld');
    loadedImages.add(e.target.getAttribute('src'));
  }, true);
}

/** 横に流すチップの列を描く。中身が同じなら触らず、作り直すときも横の位置を保つ。選んだチップが変わったときだけ、そこへ寄せる */
export function setChips(el, html, selected) {
  if (el.__html === html && el.childElementCount) return;
  const before = el.querySelector(selected)?.outerHTML;
  const x = el.scrollLeft;
  el.__html = html;
  el.innerHTML = html;
  el.scrollLeft = x;
  const on = el.querySelector(selected);
  if (on && on.outerHTML !== before) on.scrollIntoView({ inline: 'center', block: 'nearest' });
}

/** 手応えを返す（iPhone アプリ版だけ。Safari には振動の仕組みがないので何もしない） */
export function haptic(style = 'medium') {
  // アプリ側の受け口は、ページとは別の JavaScript の世界にあって直接は呼べないので、DOM のイベントで伝える（種類はイベント名で分ける）
  dispatchEvent(new Event(style === 'medium' ? 'vf-haptic-medium' : 'vf-haptic-success'));
}
