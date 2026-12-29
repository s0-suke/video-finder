// 起動した瞬間に、前回のホームの先頭を出しておく
//
// 端末の全件（数万件）を読んで一覧を作り終えるまで 1〜2 秒かかるので、その間は前回の先頭のカードを見せる。
// 中身は一覧ができた時点で差し替わる（feed.setList がグリッドを空にして作り直す）。覚えるのは検索していないときだけ。

const KEY = 'vfHomeSnap';
const COUNT = 8;

/** いまのホームの先頭を覚える。q: 検索語（検索中は覚えない） */
export function saveSnapshot(grid, meta, q) {
  if (q) return;
  const cards = [...grid.querySelectorAll('.card')].slice(0, COUNT);
  if (!cards.length) return clearSnapshot();
  const html = cards.map((c) => c.outerHTML.replace(' loading="lazy"', '')).join('');
  try { localStorage.setItem(KEY, JSON.stringify({ html, count: meta.querySelector('span')?.textContent || '' })); } catch { /* 保存できなくても動く */ }
}

/** 起動のはじめに呼ぶ。ホームを開くときだけ、前回の先頭を表示する */
export function showSnapshot() {
  if (location.hash && location.hash !== '#home') return;
  let snap = null;
  try { snap = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { /* 壊れていれば使わない */ }
  if (!snap || !snap.html) return;
  const view = document.querySelector('#view-home');
  const grid = document.querySelector('#home-grid');
  grid.innerHTML = snap.html;
  grid.classList.add('stale'); // まだ押せない
  const meta = document.querySelector('#home-meta');
  if (snap.count) { const s = document.createElement('span'); s.textContent = snap.count; meta.replaceChildren(s); }
  view.classList.remove('hidden');
}

export function clearSnapshot() {
  try { localStorage.removeItem(KEY); } catch { /* 無視 */ }
}
