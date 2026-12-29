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
  const html = cards.map((c) => c.outerHTML.replace(' loading="lazy" decoding="async"', '')).join('');
  // 見出し（区分の切り替えとスタジオのチップ）も覚えて、起動後に一覧が下へずれないようにする
  const chips = document.querySelector('#home-chips').innerHTML;
  const toggle = document.querySelector('#home-region');
  const region = toggle.hidden ? '' : toggle.querySelector('button.on')?.dataset.region || '';
  try { localStorage.setItem(KEY, JSON.stringify({ html, chips, region, count: meta.querySelector('span')?.textContent || '' })); } catch { /* 保存できなくても動く */ }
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
  grid.classList.add('stale');
  rememberTap(grid);
  if (snap.chips) document.querySelector('#home-chips').innerHTML = snap.chips;
  if (snap.region) {
    const toggle = document.querySelector('#home-region');
    toggle.hidden = false;
    for (const b of toggle.querySelectorAll('button')) b.classList.toggle('on', b.dataset.region === snap.region);
  }
  const meta = document.querySelector('#home-meta');
  if (snap.count) { const s = document.createElement('span'); s.textContent = snap.count; meta.replaceChildren(s); }
  view.classList.remove('hidden');
  // 右のほうのスタジオを選んでいたら、見えるところまで寄せる（見出しを出したあとの描き直しは、同じ内容なら寄せないため）
  document.querySelector('#home-chips .chip.on:not([data-view])')?.scrollIntoView({ inline: 'center', block: 'nearest' });
}

let tapped = null;

/** 読み込み中のカードを押したら覚えておき、印を付ける（一覧ができたら、そのカードを開く） */
export function rememberTap(grid) {
  const onTap = (e) => {
    if (!grid.classList.contains('stale')) return grid.removeEventListener('click', onTap, true);
    e.stopPropagation();
    const c = e.target.closest('.card[data-key]');
    if (!c) return;
    for (const x of grid.querySelectorAll('.card.pending')) x.classList.remove('pending');
    c.classList.add('pending');
    tapped = c.dataset.key;
  };
  grid.addEventListener('click', onTap, true);
}

/** 読み込み中に押されたカードの key（一度だけ返す） */
export function takeTap() {
  const k = tapped;
  tapped = null;
  return k;
}

export function clearSnapshot() {
  try { localStorage.removeItem(KEY); } catch { /* 無視 */ }
}
