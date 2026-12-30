// 動画の詳細シート
//
// 差し込み口
//   - 再生:        player.js の mountPlayer(container, embedUrl)
//   - お気に入り:  favorites.js の favButton(video)
//   - 詳細情報:    details.js の mountDetails(container, video, { onTag, onStudio })
//
// 再生・お気に入りはサムネイルのすぐ下（同じ動画の情報の近くに置く）。
// 前後の動画へは左右のスワイプで移る。関連動画・出演者の動画から開いたときは、右へ払うか上の ‹ 戻る で元の動画へ。

import { esc, fmtDate, bindThumbFallback } from '../util.js';
import { state, on, isNew, regionOf } from '../data.js';
import { loadContent } from '../source.js';
import { mountPlayer } from '../player.js';
import { favButton } from '../favorites.js';
import { mountDetails } from '../details.js';
import { recordView, progressOf, savePosition } from '../history.js';
import { releaseSpan, releaseLabel } from '../release.js';
import { openSheet, closeSheet, afterClose, miniPlayer, expandMini, closeMini, minimizePlaying } from './sheet.js';
import { showHome } from './home.js';
import { gotoActor } from './actors.js';
import { canZoom } from './zoom.js';
import { mountCast } from './cast.js';
import { findActor } from '../actors.js';
import { track, usageContext, currentSurface } from '../analytics.js';

// 詳細情報の取得で発売日が分かったら、開いている詳細の表示をその場で更新する
let shown = null; // { video, el }
on('release', (key) => {
  if (!shown || shown.video.key !== key) return;
  const rel = shown.el.querySelector('[data-role="release"]');
  if (rel) Object.assign(rel, { textContent: releaseLabel(shown.video).text, title: releaseLabel(shown.video).title });
});

// 前後の動画へ移るための並び（一覧から開いたときだけ）と、関連動画から開いたときに戻るための積み重ね
let nav = null; // { list, index }
let back = []; // [{ video, nav }]

function go(step, slide = step) {
  if (!nav) return;
  const i = nav.index + step;
  if (i < 0 || i >= nav.list.length) return;
  openDetail(nav.list[i], { list: nav.list, index: i, src: 'step', slide });
}

function goBack(slide = -1) {
  const prev = back[back.length - 1];
  back = back.slice(0, -1); // 配列は書き換えない（小さなプレイヤーに回した詳細が、同じ配列を覚えている）
  if (prev) openDetail(prev.video, { ...(prev.nav || {}), keepBack: true, slide });
}

// 同じスタジオの動画（新しい順。自分自身と同じタイトルは除く）。詳細の一番下に、下へ無限スクロールで並べる（動画をたどる入口）
const RELATED_PAGE = 24;

function relatedList(video) {
  if (!video.studioKey) return [];
  return state.videos.filter((v) => v.studioKey === video.studioKey && v.key !== video.key && v.title !== video.title);
}

const relatedCard = (v) => `<button class="rel" data-related="${esc(v.key)}">
  <div class="thumb">${v.thumb ? `<img src="${esc(v.thumb)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" alt="">` : `<div class="ph">${esc(v.studio || '')}</div>`}</div>
  <div class="title">${esc(v.title)}</div>
</button>`;

function relatedHTML(video, list) {
  if (!list.length) return '';
  return `
    <div class="section-title">${esc(video.studio)} の動画（${list.length.toLocaleString()} 本）</div>
    <div class="related-grid" data-role="related"></div>
    <div data-role="related-end" style="height:1px"></div>`;
}

/** 関連動画を、続きを読みながら下へ並べる（シートのスクロールで、末尾が近づくたびに足す） */
function mountRelated(el, sheetEl, list) {
  const grid = el.querySelector('[data-role="related"]');
  const end = el.querySelector('[data-role="related-end"]');
  if (!grid || !end) return;
  let shown = 0;
  const more = () => {
    const next = list.slice(shown, shown + RELATED_PAGE);
    if (!next.length) return;
    grid.insertAdjacentHTML('beforeend', next.map(relatedCard).join(''));
    shown += next.length;
  };
  more();
  // 続きの読み込みは、シート（スクロールする入れ物）の中で末尾が近づいたとき
  new IntersectionObserver((es) => { if (es[0].isIntersecting && shown < list.length) more(); }, { root: sheetEl, rootMargin: '600px' }).observe(end);
}

// 左右スワイプで前後の動画へ（左へ払うと次、右へ払うと前。関連動画から来たときは戻る）。指に合わせて画面がずれる。
// 横にスクロールする部品の上では使わない
const NO_SWIPE = '.dt-carousel, .tags, .cast-row, .perf-row, .hero iframe, .dt-root [class*="gallery"]';

function canSwipe(dir) {
  if (dir < 0) return back.length > 0 || !!(nav && nav.index > 0);
  return !!(nav && nav.index < nav.list.length - 1);
}

// 払った先の動画（左右のスワイプ中に、隣に見せる）
function neighbor(dir) {
  if (dir < 0 && back.length) return back[back.length - 1].video;
  return nav && nav.list[nav.index + dir];
}

/** 隣の動画の仮の画面（画像とタイトルだけ）を、dir の側に並べる。指に付いて一緒に動く */
function sidePage(el, dir) {
  const v = neighbor(dir);
  if (!v) return null;
  const page = document.createElement('div');
  page.className = `side-page ${dir > 0 ? 'next' : 'prev'}`;
  page.setAttribute('aria-hidden', 'true');
  page.style.top = `${el.closest('.sheet').scrollTop}px`; // 読み進めた位置でも、画面の上に見えるように
  page.innerHTML = `<div class="hero">${v.thumb ? `<img src="${esc(v.thumb)}" referrerpolicy="no-referrer" alt="">` : `<div class="ph">${esc(v.studio || v.title.slice(0, 16))}</div>`}</div>
    <div class="side-button">▶ 再生</div>
    <div class="side-title">${esc(v.title)}</div>`;
  el.appendChild(page);
  return page;
}

function bindSideSwipe(el) {
  let start = null, dx = 0, locked = false, side = null, sideDir = 0;
  const dropSide = () => { side?.remove(); side = null; sideDir = 0; };
  const reset = (animate) => {
    if (!animate) dropSide();
    el.style.transition = animate ? 'transform .2s' : '';
    el.style.transform = '';
    start = null; locked = false; dx = 0;
  };
  el.addEventListener('touchstart', (e) => {
    reset(false);
    if (el.closest('.sheet.mini')) return; // 小さなプレイヤーの映像を横に払っても、別の動画は開かない
    // 左端（24px）から右へ払うのは「閉じる」に使う（ui/sheet.js）。閉じる側が受けないとき（戻り先がある・再生中・動きを減らす設定）は、ここで受ける
    const root = el.closest('.sheet');
    const edgeCloses = root && canZoom(root) && !root.querySelector('[data-act="back"], .hero iframe, .hero video');
    if (e.touches.length === 1 && (e.touches[0].clientX >= 24 || !edgeCloses) && !e.target.closest(NO_SWIPE)) start = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() };
  }, { passive: true });
  el.addEventListener('touchmove', (e) => {
    if (!start) return;
    const x = e.touches[0].clientX - start.x, y = e.touches[0].clientY - start.y;
    if (!locked) {
      if (Math.abs(x) < 10 && Math.abs(y) < 10) return;
      if (Math.abs(y) > Math.abs(x) * 0.8) { start = null; return; } // 縦のスクロールは、そのまま
      locked = true;
    }
    if (e.cancelable) e.preventDefault();
    dx = x;
    const dir = x < 0 ? 1 : -1;
    if (dir !== sideDir) { dropSide(); sideDir = dir; side = canSwipe(dir) ? sidePage(el, dir) : null; }
    el.style.transform = `translateX(${canSwipe(x < 0 ? 1 : -1) ? x : x * 0.2}px)`; // 先がなければ、少ししか動かさない
  }, { passive: false });
  el.addEventListener('touchend', () => {
    if (!start || !locked) return reset(false);
    const dir = dx < 0 ? 1 : -1;
    const far = Math.abs(dx) > 70 || (Math.abs(dx) > 40 && Date.now() - start.t < 250);
    if (!far || !canSwipe(dir)) return reset(true);
    // 隣を見せながら来たときは、次の画面は入り直しの動きなしで差し替える
    const move = () => { const slide = side ? 0 : undefined; if (dir < 0 && back.length) goBack(slide); else go(dir, slide); };
    start = null; locked = false;
    // 今の内容を画面の外へ送り出してから、次の内容を反対側から入れる
    if (!el.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) { reset(false); return move(); }
    const away = (el.offsetWidth + 32) * -dir; // 32: シートの左右の余白。隣の画面がちょうど正面に来る
    const out = el.animate([{ transform: `translateX(${dx}px)` }, { transform: `translateX(${away}px)` }], { duration: 180, easing: 'cubic-bezier(.32,.72,0,1)', fill: 'forwards' });
    let done = false;
    const next = () => { if (done) return; done = true; move(); out.cancel(); el.style.transform = ''; };
    out.onfinish = next;
    setTimeout(next, 260); // 画面が裏に回っていると onfinish が来ないことがある
  });
  el.addEventListener('touchcancel', () => reset(true));
}

// opts.list / opts.index を渡すと、その並びで前後の動画へ移れる。
// opts.keepBack は「戻る」で開いたとき（戻り先の積み重ねを消さない）
// スタジオの表示: 親があれば「親 › 子」（どちらも押すとそのスタジオで絞り込む。親を押すと子の動画も出る）
function studioCrumb(video) {
  if (!video.studio) return '';
  const chain = [];
  const byKey = new Map(state.studios.map((x) => [x.key, x]));
  for (let k = byKey.get(video.studioKey) && byKey.get(video.studioKey).parent, n = 0; k && n < 4; n++) {
    const p = byKey.get(k);
    if (!p) break;
    chain.unshift(p);
    k = p.parent;
  }
  const link = (key, name) => `<button class="link" data-studio="${esc(key)}">${esc(name)}</button>`;
  return chain.map((p) => link(p.key, p.name) + '<span class="crumb">›</span>').join('') + link(video.studioKey, video.studio);
}

// 長押しメニューの「再生」用。このあとカードを押して開く詳細は、そのまま再生する
let playNext = false;
export const playNextOpen = (on) => { playNext = on; };

export function openDetail(video, opts = {}) {
  if (!video) return;
  if (playNext) { playNext = false; opts = { ...opts, autoplay: true }; }
  // ミニプレイヤーで再生中の動画なら、それを大きく表示する（読み込み直さない）
  const m = miniPlayer();
  if (m && m.dataset.key === video.key) return expandMini();
  if (document.querySelector('#sheet')?.dataset.key !== video.key) minimizePlaying();
  nav = opts.list ? { list: opts.list, index: opts.index } : null;
  if (!opts.keepBack && !opts.fromRelated) back = [];
  track('open', { src: opts.src || (opts.fromRelated ? 'related' : opts.keepBack ? 'back' : currentSurface()), newV: isNew(video), ...usageContext() });

  const related = relatedList(video);
  const el = document.createElement('div');
  el.className = 'detail' + (opts.slide ? (opts.slide > 0 ? ' from-right' : ' from-left') : '');
  el.innerHTML = `
    <div class="detail-top"><button class="detail-close" type="button" data-act="${back.length || opts.fromRelated ? 'back' : 'close'}" aria-label="${back.length || opts.fromRelated ? '前の動画へ戻る' : '閉じる'}">‹</button></div>
    <div class="hero" data-role="hero">${video.thumb
      ? `<img src="${esc(video.thumb)}" referrerpolicy="no-referrer" alt="">`
      : `<div class="ph">${esc(video.studio || video.title.slice(0, 16))}</div>`}</div>
    <div class="detail-actions">
      <button class="btn primary play-main">${progressOf(video.key) ? '▶ 続きから再生' : '▶ 再生'}</button>
      <span data-role="fav"></span>
    </div>
    <h2>${esc(video.title)}</h2>
    <div class="kv">
      ${video.code ? `<span>${esc(video.code)}</span>` : ''}
      ${studioCrumb(video)}
      <span>掲載 ${esc(fmtDate(video.date))}</span>
      ${releaseSpan(video)}
    </div>
    <div class="cast-row hidden" data-role="cast"></div>
    <div data-role="details"></div>
    ${video.tags.length ? `<div class="tags">${video.tags.map((t) => `<button class="tag" data-q="${esc(t)}">${esc(t)}</button>`).join('')}</div>` : ''}
    <div class="section-title">掲載サイト（${video.sources.length}）</div>
    ${video.sources.map((s) => `
      <div class="source">
        <div class="head"><span class="name">${esc(s.siteName)}</span></div>
        <div class="btn-row">
          <span class="embeds" data-key="${esc(s.key)}"></span>
          ${s.link ? `<a class="btn" href="${esc(s.link)}" target="_blank" rel="noopener noreferrer">サイトで開く ↗</a>` : ''}
        </div>
      </div>`).join('')}
    <div data-role="cast-videos"></div>
    ${relatedHTML(video, related)}
  `;
  const hero = el.querySelector('[data-role="hero"]');
  el.querySelector('[data-role="fav"]').appendChild(favButton(video));
  // 出演者のページへ。戻ると、この動画の詳細を同じ位置で開き直す
  const toActor = (id) => {
    const opts = { list: nav && nav.list, index: nav && nav.index, src: 'back' };
    const sheetNow = el.closest('.sheet');
    const top = sheetNow ? sheetNow.scrollTop : 0;
    const prevBack = back;
    afterClose(() => gotoActor(id, () => {
      openDetail(video, opts);
      back = prevBack;
      const s = document.querySelector('#sheet');
      if (s) s.scrollTop = top;
    }));
  };
  const toName = (name) => afterClose(() => showHome({ q: name, region: regionOf(video) }));
  const cast = mountCast(el, video, { onPerson: toActor, onSearch: toName });
  mountDetails(el.querySelector('[data-role="details"]'), video, {
    onPerformers: (names) => cast.addNames(names),
    onTag: (t) => afterClose(() => showHome({ q: t, region: regionOf(video) })),
    onStudio: (key) => afterClose(() => showHome({ studio: key })),
    // 出演者データベースにいる人なら、その人のページ（出演作の一覧）へ。いなければ、名前で動画を探す
    onActor: (name, q) => {
      const a = findActor(name);
      if (a) toActor(a.id); else toName(q || name);
    },
  });

  const main = el.querySelector('.play-main');
  let wantPlay = false; // プレイヤーの取得中に「再生」が押された
  const play = (url) => {
    closeMini(); // 再生するのは 1 本だけ
    mountPlayer(hero, url, {
      resumeAt: progressOf(video.key)?.pos,
      onPosition: (pos, dur) => savePosition(video.key, pos, dur),
    });
    el.closest('.sheet').scrollTo({ top: 0, behavior: 'smooth' });
    recordView(video);
    track('play', usageContext());
    main.textContent = '↻ 読み込み直す';
    main.classList.remove('primary'); // 再生を始めたあとは脇役にする（失敗したように見えないように）
    main.dataset.embed = url; // 今見ているプレイヤーを読み込み直す
  };

  el.addEventListener('click', (e) => {
    const t = e.target.closest('[data-q]');
    if (t) return afterClose(() => showHome({ q: t.dataset.q, region: regionOf(video) }));
    const st = e.target.closest('[data-studio]');
    if (st) return afterClose(() => showHome({ studio: st.dataset.studio }));
    const em = e.target.closest('[data-embed]');
    if (em) return play(em.dataset.embed);
    const rel = e.target.closest('[data-related]');
    if (rel) {
      // 関連動画へ移る。‹ で今の動画に戻れるよう積んでおく（開く先がなければ積まない）
      const next = state.byKey.get(rel.dataset.related);
      if (!next) return;
      back = [...back, { video, nav }];
      return openDetail(next, { fromRelated: true });
    }
    if (e.target.closest('button.play-main')) { // まだ取得中。取れたら再生する
      wantPlay = true;
      main.textContent = '読み込み中…';
      return;
    }
    if (e.target.closest('[data-act="back"]')) return goBack();
    if (e.target.closest('[data-act="close"]')) return closeSheet();
  });

  bindSideSwipe(el);

  bindThumbFallback(el); // 関連動画のサムネイルが読めないとき
  const sheetEl = openSheet(el, { tall: true });
  mountRelated(el, sheetEl, related);
  shown = { video, el };
  // ミニプレイヤーから大きく戻したとき、前後移動・戻る先をこの動画のものに戻す
  sheetEl.dataset.key = video.key;
  const myNav = nav, myBack = back;
  sheetEl.__restore = () => { nav = myNav; back = myBack; shown = { video, el }; };

  // 各掲載サイトの本文からプレイヤーを取り出す。最初に見つかったものを大きな再生ボタンに割り当てる
  let mainUrl = null;
  let failed = false;
  const jobs = video.sources.map((s) => {
    const slot = el.querySelector(`.embeds[data-key="${CSS.escape(s.key)}"]`);
    return loadContent(s)
      .then((p) => {
        slot.innerHTML = p.embeds.map((u, k) => `<button class="btn" data-embed="${esc(u)}">▶ ${p.embeds.length > 1 ? k + 1 : '再生'}</button>`).join('');
        if (!mainUrl && p.embeds.length) {
          mainUrl = p.embeds[0];
          main.textContent = progressOf(video.key) ? '▶ 続きから再生' : '▶ 再生';
          main.dataset.embed = mainUrl;
          if ((opts.autoplay || wantPlay) && main.isConnected && main.closest('#sheet.open') && !main.closest('.closing')) play(mainUrl);
        }
      })
      .catch(() => { failed = true; slot.innerHTML = '<span class="note">プレイヤーを取得できません</span>'; });
  });
  // 再生できるプレイヤーがなければ、大きなボタンを「サイトで開く」にする
  Promise.allSettled(jobs).then(() => {
    if (mainUrl || !main.isConnected) return;
    if (failed) { // 通信の失敗なら、この場でやり直せるようにする
      main.textContent = navigator.onLine ? '↻ 再読み込み' : 'オフラインです。↻ 再読み込み';
      main.onclick = () => openDetail(video, { ...opts, slide: 0, keepBack: true, autoplay: true, src: 'back' });
      return;
    }
    const link = video.sources.map((s) => s.link).find(Boolean);
    if (!link) { main.textContent = '再生できません'; main.disabled = true; return; }
    const a = document.createElement('a');
    a.className = 'btn primary play-main';
    a.href = link;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = 'サイトで開く ↗';
    main.replaceWith(a);
  });
}
