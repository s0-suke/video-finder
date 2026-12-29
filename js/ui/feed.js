// 動画の一覧（ホーム・履歴・お気に入りの共通部品）
//
// - createFeed: グリッドに、40 本ずつ無限スクロールでカードを並べる。タップで詳細（前後の移動はこの一覧の中）、
//   カードのハートで開かずにお気に入り。サムネイルが読めなければ代わりの表示にする。
// - videoMatcher: キーワード（タイトル・品番・タグ・スタジオ名）に当たる動画の判定（list-core.js）
// - bindSearch: タブ内の検索欄（日本語入力の変換中は絞らない）

import { esc, toast, bindThumbFallback, fadeClass } from '../util.js';
import { on, isNew } from '../data.js';
import { isFav, toggleFav } from '../favorites.js';
import { viewedAt, progressOf } from '../history.js';
import { shortDate } from '../list-core.js';
import { openDetail } from './detail.js';

import { normalizeQuery } from '../list-core.js';

export { videoMatcher, normalizeQuery } from '../list-core.js';

const PAGE = 40;

/**
 * 履歴・お気に入りに残っているが、いまの一覧にはない動画（サイトを外した・データを消した など）の代わり。
 * 黙って隠すと「消えた」ように見えるので、保存していた情報でカードを出す
 */
export function missingVideo(key, row = {}) {
  const title = row.title || '（タイトル不明）';
  return {
    key, title, thumb: row.thumb || '', code: row.code || '', studio: row.studio || '',
    sources: [], tags: [], date: '', seenAt: 0, missing: true,
    hay: normalizeQuery(`${title} ${row.code || ''} ${row.studio || ''}`),
  };
}

// 途中まで見た動画は、サムネイルの下に見た割合の線を出す
function progressBar(key) {
  const p = progressOf(key);
  return p ? `<span class="seen-bar"><i style="width:${Math.min(100, (p.pos / p.dur) * 100).toFixed(1)}%"></i></span>` : '';
}

/** 再生位置が変わったら、画面にあるカードの線を合わせる（ミニプレイヤーで見ている間も） */
on('position', (key) => {
  for (const c of document.querySelectorAll(`.card[data-key="${CSS.escape(key)}"]`)) {
    c.querySelector('.thumb .seen-bar')?.remove();
    c.querySelector('.thumb')?.insertAdjacentHTML('beforeend', progressBar(key));
  }
});

export function cardHTML(v, i, { dateBy = 'post' } = {}) {
  const fav = isFav(v.key);
  const date = dateBy === 'release' ? (v.release ? `発売 ${shortDate(v.release)}${v.releaseSrc === 'estimate' ? '頃' : ''}` : '発売日不明') : shortDate(v.date);
  return `<button class="card${v.missing ? ' missing' : ''}" data-i="${i}" data-key="${esc(v.key)}">
    <div class="thumb">
      ${v.thumb ? `<img src="${esc(v.thumb)}"${fadeClass(v.thumb)} loading="lazy" decoding="async" referrerpolicy="no-referrer" alt="">` : `<div class="ph">${esc(v.studio || v.title.slice(0, 12))}</div>`}
      ${v.code ? `<span class="badge code">${esc(v.code)}</span>` : ''}
      ${isNew(v) ? '<span class="badge new">NEW</span>' : ''}
      ${viewedAt(v.key) ? '<span class="watched">視聴済み</span>' : ''}
      ${progressBar(v.key)}
      ${v.missing ? '<span class="gone">一覧にありません</span>' : `<span class="qfav${fav ? ' on' : ''}" role="button" aria-label="お気に入り" aria-pressed="${fav}" data-qfav="${esc(v.key)}">${fav ? '♥' : '♡'}</span>`}
    </div>
    <div class="title">${esc(v.title)}</div>
    <div class="sub">${esc(v.missing ? '押すと削除できます' : date)}${v.studio ? ' · ' + esc(v.studio) : ''}</div>
  </button>`;
}

/** どこかでお気に入りが変わったら、画面にあるカードのハートをすべて合わせる */
on('favs', () => {
  for (const q of document.querySelectorAll('.qfav[data-qfav]')) {
    const f = isFav(q.dataset.qfav);
    q.classList.toggle('on', f);
    q.setAttribute('aria-pressed', String(f));
    q.textContent = f ? '♥' : '♡';
  }
});

/**
 * 動画の一覧を作る。
 *   grid / sentinel / stateEl: 一覧の入れ物・続きを読む合図・空のときの案内を出す場所
 *   empty(): 0 件のときの案内（HTML）
 *   group(v): 日付などの見出し（前のカードと違うときに区切りを入れる）。省略可
 *   dateBy(): 'post' | 'release'（カードの日付）。省略可
 *   onMissing(v): 一覧にない動画のカードを押したとき。省略可
 * 返り値: { setList(videos, { keep }), list(), more() }
 */
export function createFeed({ grid, sentinel, stateEl, empty, group, dateBy, onMissing }) {
  let list = [];
  let shown = 0;
  let lastGroup = null;
  const visible = () => !!grid.offsetParent;

  const more = () => {
    const next = list.slice(shown, shown + PAGE);
    if (!next.length) return;
    let html = '';
    next.forEach((v, k) => {
      if (group) {
        const g = group(v);
        if (g !== lastGroup) { html += `<div class="day-sep">${esc(g)}</div>`; lastGroup = g; }
      }
      html += cardHTML(v, shown + k, { dateBy: dateBy ? dateBy() : 'post' });
    });
    grid.insertAdjacentHTML('beforeend', html);
    shown += next.length;
  };

  new IntersectionObserver((es) => { if (es[0].isIntersecting && shown < list.length && visible()) more(); }, { rootMargin: '800px' }).observe(sentinel);
  bindThumbFallback(grid);

  grid.addEventListener('click', (e) => {
    const q = e.target.closest('[data-qfav]');
    if (q) { // 開かずにお気に入りを付け外し
      e.stopPropagation();
      const v = list[+q.closest('.card').dataset.i];
      if (v) toggleFav(v).then((added) => toast(added ? 'お気に入りに追加しました' : 'お気に入りから外しました')).catch(() => {});
      return;
    }
    const c = e.target.closest('.card');
    if (!c) return;
    const i = +c.dataset.i;
    if (list[i].missing) return onMissing?.(list[i]);
    // 詳細の前後の移動は、開ける動画だけを対象にする
    const openable = list.filter((v) => !v.missing);
    openDetail(list[i], { list: openable, index: openable.indexOf(list[i]) });
  });

  return {
    // keep: 同じ一覧の描き直し。読み進めた分まで描いて、スクロール位置を戻せるようにする
    setList(next, { keep = false } = {}) {
      const before = keep ? shown : 0;
      list = next;
      shown = 0;
      lastGroup = null;
      grid.innerHTML = '';
      more();
      while (shown < Math.min(before, list.length)) more();
      stateEl.innerHTML = list.length ? '' : empty();
    },
    list: () => list,
    more,
  };
}

/** タブ内の検索欄。onQuery(キーワード) を、入力が落ち着いてから呼ぶ。返り値: { value(), set(q) } */
export function bindSearch(input, clear, onQuery) {
  let timer = 0;
  let composing = false;
  const sync = () => { clear.style.display = input.value ? 'block' : 'none'; };
  const fire = () => { clearTimeout(timer); timer = setTimeout(() => onQuery(input.value.trim()), 200); };
  input.addEventListener('compositionstart', () => { composing = true; });
  input.addEventListener('compositionend', () => { composing = false; fire(); });
  input.addEventListener('input', () => { sync(); if (!composing) fire(); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } });
  // 結果を指で送り始めたら、キーボードをしまう（変換中はそのまま）
  addEventListener('touchmove', (e) => { if (!composing && document.activeElement === input && e.target !== input) input.blur(); }, { passive: true });
  clear.onclick = () => { input.value = ''; sync(); onQuery(''); input.focus(); };
  sync();
  return {
    value: () => input.value.trim(),
    set(q) { input.value = q; sync(); onQuery(q); },
    /** 欄の文字だけ合わせる（絞り込みは呼ばない） */
    put(q) { input.value = q; sync(); },
  };
}
