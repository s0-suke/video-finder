// 長押しメニュー: 動画のカード・出演者のカードを長押し（PC では右クリック）すると、開かずに主な操作を選べる
// iPhone の標準アプリ（ミュージック・TV）の長押しメニューに合わせ、背景をぼかして項目の見出しと操作を出す

import { esc, toast, haptic } from '../util.js';
import { state, regionOf } from '../data.js';
import { isFav, toggleFav } from '../favorites.js';
import { performersOf, getActor, isFavActor, toggleFavActor } from '../actors.js';
import { openDetail, playNextOpen } from './detail.js';
import { gotoActor, photoHTML } from './actors.js';
import { viewedAt, removeView } from '../history.js';
import { showHome } from './home.js';
import { afterClose } from './sheet.js';

const HOLD = 450; // ms
const SLOP = 8; // px。これ以上動いたら長押しではない（スクロール）
const TARGETS = '.card, .rel[data-related], .ag-card[data-actor]';

let layer = null;

export const isPeekOpen = () => !!layer;

export function closePeek() {
  if (!layer) return;
  const el = layer;
  layer = null;
  el.classList.remove('open');
  setTimeout(() => el.remove(), 200);
}

// ───────────── 中身 ─────────────

// 押したときと同じ経路で開く（戻り先や、左右スワイプで前後へ移る並びが引き継がれる）
function openFrom(card, video, autoplay) {
  if (!card?.isConnected) return openDetail(video, { autoplay });
  playNextOpen(autoplay);
  card.click();
  playNextOpen(false);
}

function videoMenu(video, card) {
  const items = [
    { label: '再生', icon: '▶', run: () => openFrom(card, video, true) },
    {
      label: isFav(video.key) ? 'お気に入りから外す' : 'お気に入りに追加',
      icon: isFav(video.key) ? '♥' : '♡',
      run: () => toggleFav(video).then((added) => {
        toast(added ? 'お気に入りに追加しました' : 'お気に入りから外しました');
        dispatchEvent(new Event('vffavsmenu')); // お気に入りタブなら、一覧から外す
      }).catch(() => {}),
    },
    ...performersOf(video).slice(0, 3).map((a) => ({ label: `${a.display} のページ`, icon: '👤', nav: true, run: () => gotoActor(a.id) })),
    video.studioKey && video.studio ? { label: `${video.studio} の動画`, icon: '▦', nav: true, run: () => showHome({ studio: video.studioKey }) } : null,
    { label: '詳細を開く', icon: 'ⓘ', run: () => openFrom(card, video, false) },
    location.hash === '#history' && viewedAt(video.key) ? { label: '履歴から削除', icon: '✕', run: () => removeView(video.key).then(() => toast('履歴から削除しました')).catch(() => {}) } : null,
  ];
  const head = `${video.thumb ? `<img class="peek-thumb" src="${esc(video.thumb)}" referrerpolicy="no-referrer" alt="">` : ''}
    <div class="peek-title">${esc(video.title)}</div>`;
  return { head, items };
}

function actorMenu(a) {
  const fav = isFavActor(a.id);
  const items = [
    { label: '出演者のページを開く', icon: '👤', nav: true, run: () => gotoActor(a.id) },
    {
      label: fav ? 'お気に入りから外す' : 'お気に入りに追加',
      icon: fav ? '♥' : '♡',
      run: () => {
        toast(toggleFavActor(a.id) ? `${a.display} をお気に入りに追加しました` : `${a.display} をお気に入りから外しました`);
        dispatchEvent(new Event('vffavsmenu'));
      },
    },
    {
      label: 'この名前で動画を探す', icon: '⌕', nav: true,
      run: () => showHome({ q: (a.aliases || []).find((x) => x.length >= 2) || a.display, ...(a.overseas ? { region: 'overseas' } : { region: 'japan' }) }),
    },
  ];
  const head = `<div class="peek-actor"><span class="av">${photoHTML(a)}</span><div class="peek-title">${esc(a.display)}</div></div>`;
  return { head, items };
}

function menuFor(target) {
  if (target.matches('.ag-card')) {
    const a = getActor(+target.dataset.actor);
    return a ? actorMenu(a) : null;
  }
  const video = state.byKey.get(target.dataset.key || target.dataset.related);
  return video ? videoMenu(video, target) : null;
}

/** target のメニューを出す。出せたら true */
export function openPeek(target) {
  const menu = menuFor(target);
  if (!menu) return false;
  closePeek();
  const items = menu.items.filter(Boolean);
  const el = document.createElement('div');
  el.className = 'peek';
  el.innerHTML = `<div class="peek-box" role="menu">
    <div class="peek-head">${menu.head}</div>
    ${items.map((it, i) => `<button type="button" role="menuitem" data-i="${i}"><span>${esc(it.label)}</span><i aria-hidden="true">${it.icon}</i></button>`).join('')}
  </div>`;
  const openedAt = Date.now();
  el.addEventListener('click', (e) => {
    // 長押しの指を離したときのクリックは捨てる
    if (Date.now() - openedAt < 350) return;
    const b = e.target.closest('[data-i]');
    if (!b) return closePeek();
    const it = items[+b.dataset.i];
    closePeek();
    // ほかのページへ移る操作は、開いているシート（詳細）を閉じてから
    if (it.nav) afterClose(it.run); else it.run();
  });
  el.addEventListener('touchmove', (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false });
  document.body.appendChild(el);
  layer = el;
  requestAnimationFrame(() => el.classList.add('open'));
  haptic();
  return true;
}

// ───────────── 長押しの判定 ─────────────

export function initPeek() {
  let timer = 0, start = null, fired = false, held = null;
  const stopHold = (e) => { if (fired && e.cancelable) e.preventDefault(); };
  const cancel = () => {
    clearTimeout(timer);
    start = null;
    held?.removeEventListener('touchmove', stopHold);
    held = null;
  };

  document.addEventListener('touchstart', (e) => {
    cancel();
    fired = false;
    if (e.touches.length !== 1 || layer) return;
    const target = e.target.closest(TARGETS);
    if (!target || e.target.closest('[data-qfav], [data-fav-actor]')) return;
    start = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    held = e.target;
    held.addEventListener('touchmove', stopHold, { passive: false }); // 出したあとは、下の一覧を動かさない
    timer = setTimeout(() => {
      if (!start || !target.isConnected) return;
      fired = openPeek(target);
    }, HOLD);
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (!start || fired) return;
    const t = e.touches[0];
    if (Math.hypot(t.clientX - start.x, t.clientY - start.y) > SLOP) cancel();
  }, { passive: true });
  // 長押しのあとに指を離しても、カードを開いたり画面を払ったりしない（各画面の処理より先に止める）
  window.addEventListener('touchend', (e) => {
    if (fired) { if (e.cancelable) e.preventDefault(); e.stopPropagation(); fired = false; held?.dispatchEvent(new Event('touchcancel', { bubbles: true })); }
    cancel();
  }, { capture: true, passive: false });
  document.addEventListener('touchcancel', cancel);
  // PC の右クリック（Android の長押し）
  document.addEventListener('contextmenu', (e) => {
    const target = e.target.closest?.(TARGETS);
    if (target && openPeek(target)) e.preventDefault();
  });
  addEventListener('hashchange', closePeek);
  addEventListener('popstate', closePeek);
  addEventListener('keydown', (e) => { if (e.key === 'Escape') closePeek(); });
}
