// 詳細シートの出演者: 丸いアイコンの並び（押すと出演者のページ）と、出演者ごとの「他の動画」のカルーセル
//
// 出演者は、手元の出演者データベースとの照合（actors.js の performersOf）と、otokoki の「出演者」（details.js から addNames で届く）。
// 海外の動画は、まだ照合していない名前があれば、開いたときに問い合わせる（performers.js の matchVideo）。

import { esc } from '../util.js';
import { on, regionOf } from '../data.js';
import { performersOf, findActor, getActor, videosOf, enrich, photoOf } from '../actors.js';
import { matchVideo } from '../performers.js';
import { photoHTML, bindAvatarFallback } from './actors.js';

const ROW_MAX = 20; // 1 つのカルーセルに出す本数
const CAROUSEL_MAX = 6; // 大勢が出る作品でも、カルーセルはこの人数まで

const norm = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');

let current = null; // いま開いている詳細の描き直し（出演者の一覧が更新されたとき用）
on('actors', () => { if (current && current.isLive()) current.render(); });

const card = (v) => `<button class="rel" data-related="${esc(v.key)}">
  <div class="thumb">${v.thumb ? `<img src="${esc(v.thumb)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" alt="">` : `<div class="ph">${esc(v.studio || '')}</div>`}</div>
  <div class="title">${esc(v.title)}</div>
</button>`;

/**
 * el: 詳細の要素。data-role="cast"（アイコン）と data-role="cast-videos"（カルーセル）に描く。
 * onPerson(id) は出演者のページへ、onSearch(名前) はデータベースにいない人の名前で探す。
 */
export function mountCast(el, video, { onPerson, onSearch }) {
  const icons = el.querySelector('[data-role="cast"]');
  const rows = el.querySelector('[data-role="cast-videos"]');
  const extra = []; // otokoki の「出演者」の名前
  const rowsDone = new Set();
  const asked = new Set();
  bindAvatarFallback(icons);

  const people = () => {
    const fresh = (a) => getActor(a.id) || a; // 取ったばかりの写真は、最新の行にある
    const list = performersOf(video).map((a) => ({ a: fresh(a), name: a.display }));
    const ids = new Set(list.map((p) => p.a.id));
    for (const name of extra) {
      const a = findActor(name);
      if (a && !ids.has(a.id)) { ids.add(a.id); list.push({ a: fresh(a), name: a.display }); }
      else if (!a && !list.some((p) => !p.a && norm(p.name) === norm(name))) list.push({ a: null, name });
    }
    return list;
  };

  const iconHTML = ({ a, name }) => `<button class="cast" type="button" ${a ? `data-cast="${a.id}"` : `data-cast-name="${esc(name)}"`}>
    <span class="av av-cast" ${a ? `data-av="${a.id}"` : ''}>${a ? photoHTML(a) : `<span class="av-ph">${esc(name.slice(0, 1))}</span>`}</span>
    <span class="cast-name">${esc(name)}</span>
  </button>`;

  let sig = '';
  const render = () => {
    const list = people();
    const next = list.map((p) => (p.a ? `${p.a.id}:${photoOf(p.a) || ''}` : p.name)).join('|');
    if (next !== sig) {
      sig = next;
      icons.innerHTML = list.map(iconHTML).join('');
      icons.classList.toggle('hidden', !list.length);
    }
    // アイコンで出した名前は、下のタグには出さない
    const names = new Set(list.flatMap((p) => (p.a ? [p.a.display, p.a.name, ...(p.a.aliases || [])] : [p.name])).map(norm));
    for (const t of el.querySelectorAll('.tags [data-q]')) if (names.has(norm(t.dataset.q))) t.remove();
    // 写真がまだない国内の出演者は、ここで取る（取れると 'actors' が知らせて描き直す）
    for (const { a } of list) {
      if (a && !a.overseas && !photoOf(a) && !asked.has(a.id)) { asked.add(a.id); enrich(a.id, 'brief').catch(() => {}); }
    }
    for (const p of list.filter((x) => x.a).slice(0, CAROUSEL_MAX)) addRow(p.a.id);
  };

  // 本数の多い出演者は数えるのに少しかかるので、1 人ずつ、画面を描いた後に
  const addRow = (id) => {
    if (rowsDone.has(id)) return;
    rowsDone.add(id);
    const box = document.createElement('div');
    box.className = 'hidden';
    rows.appendChild(box); // 届く順にかかわらず、アイコンの順に並べる
    setTimeout(() => {
      const a = getActor(id);
      if (!a || !el.isConnected) return;
      const others = videosOf(a).filter((v) => v.key !== video.key && v.title !== video.title);
      if (!others.length) return;
      box.className = '';
      box.innerHTML = `
        <div class="perf-head">
          <div class="section-title">${esc(a.display)} の他の動画（${others.length.toLocaleString()} 本）</div>
          <button class="link" type="button" data-cast="${a.id}">すべて見る ›</button>
        </div>
        <div class="perf-row">${others.slice(0, ROW_MAX).map(card).join('')}</div>`;
    }, 50);
  };

  el.addEventListener('click', (e) => {
    const c = e.target.closest('[data-cast]');
    if (c) return onPerson(+c.dataset.cast);
    const n = e.target.closest('[data-cast-name]');
    if (n) onSearch(n.dataset.castName);
  });

  current = { render, isLive: () => el.isConnected };
  setTimeout(() => {
    render();
    if (regionOf(video) === 'overseas') matchVideo(video).then((found) => { if (found && el.isConnected) render(); }).catch(() => {});
  }, 0);

  return {
    addNames(names) {
      const add = names.filter((n) => !extra.includes(n));
      if (!add.length) return;
      extra.push(...add);
      if (el.isConnected) render();
    },
  };
}
