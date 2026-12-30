// 画面の自動テスト（スモークテスト）
//
// URL に ?selftest を付けて開くと、起動後に主な操作を実際の画面で順に試し、結果を画面右上と
// window.__selftest（{ done, passed, failed, results: [{ name, ok, detail }] }）に出す。
// ?dev と一緒に使う（例: http://localhost:8790/?dev&selftest）。試験で変えた状態（絞り込み・お気に入り）は最後に元に戻す。

import { $, $$ } from './util.js';
import { state, emit, DEFAULT_SITES } from './data.js';
import { allActors, getActor, isFavActor, toggleFavActor, videosOf } from './actors.js';
import * as db from './db.js';
import { filters } from './ui/home.js';
import { rememberTap, takeTap } from './ui/snapshot.js';
import { openDetail } from './ui/detail.js';
import { recentKeys, recordView, savePosition, progressOf, removeView } from './history.js';
import { isFav, toggleFav } from './favorites.js';
import { isSheetOpen, miniPlayer, closeSheet, closeMini } from './ui/sheet.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await wait(100); }
  return false;
}
const tab = async (t) => { $(`#tabbar [data-tab="${t}"]`).click(); await wait(400); };
const visible = (sel) => $(sel).getClientRects().length > 0; // 固定表示の層は offsetParent が null なので使わない
const typeInto = async (sel, q) => {
  const input = $(sel);
  input.value = q;
  input.dispatchEvent(new Event('input'));
  await wait(500);
};
const cards = (sel) => $$(`${sel} .card:not(.skel)`).length;

export async function runSelftest() {
  const results = [];
  const errors = [];
  addEventListener('error', (e) => errors.push(e.message));
  addEventListener('unhandledrejection', (e) => errors.push(String(e.reason)));
  const savedFilters = { ...filters };
  $('#home-region [data-region="japan"]')?.click(); // 始まりは国内にそろえる
  const check = async (name, fn) => {
    try {
      const detail = await fn();
      results.push({ name, ok: true, detail: detail || '' });
    } catch (e) {
      results.push({ name, ok: false, detail: e.message });
    }
  };
  const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

  await until(() => state.videos.length > 0, 20000);
  // 以降のテストは、すべての動画で始める（前回の保存状態の「新着」「お気に入り」ではなく）
  await tab('home');
  $('#home-chips [data-all]').click();
  await until(() => cards('#home-grid') > 0, 10000);

  await check('ホームのヘッダーは、下へ読み進めると引っ込み、戻すと出る', async () => {
    location.hash = '#home';
    const header = $('#view-home header.top');
    const tucked = () => header.classList.contains('tucked');
    window.scrollTo(0, 0);
    await wait(300);
    for (const y of [200, 500, 800]) { window.scrollTo(0, y); await wait(100); }
    assert(await until(tucked, 2000), `下へ送っても引っ込まない（位置 ${window.scrollY}）`);
    for (const y of [760, 700]) { window.scrollTo(0, y); await wait(100); }
    assert(await until(() => !tucked(), 2000), '戻しても出てこない');
    window.scrollTo(0, 0);
  });

  await check('長押し（右クリック）でメニューが出て、お気に入りを付け外しできる', async () => {
    location.hash = '#home';
    const find = () => [...document.querySelectorAll('#home-grid:not(.stale) .card')].find((c) => c.getClientRects().length);
    assert(await until(find, 3000), '動画のカードがない');
    const card = find();
    const heart = () => card.querySelector('[data-qfav]').getAttribute('aria-pressed');
    const before = heart();
    const pick = async () => {
      card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      assert(await until(() => document.querySelector('.peek'), 1000), 'メニューが出ない');
      await wait(400);
      const b = [...document.querySelectorAll('.peek button')].find((x) => /お気に入り(に追加|から外す)/.test(x.textContent));
      assert(b, 'お気に入りの項目がない');
      b.click();
    };
    await pick();
    assert(await until(() => heart() !== before, 2000), 'お気に入りが切り替わらない');
    await pick();
    assert(await until(() => heart() === before, 2000), 'お気に入りが元に戻らない');
    assert(await until(() => !document.querySelector('.peek'), 1000), 'メニューが閉じない');
  });

  await check('長押しで、履歴の削除とお気に入りの解除がすぐ一覧に反映される', async () => {
    const video = state.videos.find((v) => !isFav(v.key) && !recentKeys().includes(v.key));
    assert(video, '試せる動画がない');
    const menu = async (grid, re) => {
      const find = () => [...document.querySelectorAll(`${grid} .card`)].find((c) => c.dataset.key === video.key);
      assert(await until(find, 3000), '一覧に出ない');
      find().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      assert(await until(() => document.querySelector('.peek'), 1000), 'メニューが出ない');
      await wait(400);
      const b = [...document.querySelectorAll('.peek button')].find((x) => re.test(x.textContent));
      assert(b, '項目がない');
      b.click();
      assert(await until(() => !find(), 3000), '一覧から消えない');
      await wait(400);
    };
    await recordView(video);
    await tab('history');
    await menu('#history-grid', /履歴から削除/);
    assert(!recentKeys().includes(video.key), '履歴に残っている');
    await toggleFav(video);
    await tab('favs');
    if ($('#favs-seg [data-seg="videos"]')) $('#favs-seg [data-seg="videos"]').click();
    await menu('#favs-grid', /お気に入りから外す/);
    assert(!isFav(video.key), 'お気に入りに残っている');
    await tab('home');
  });

  await check('読み込めた画像は透明のまま残らない', async () => {
    const box = document.createElement('div');
    box.className = 'thumb';
    box.style.cssText = 'position:fixed;left:0;top:0;width:40px;height:40px';
    box.innerHTML = '<img src="data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACwAAAAAAQABAAACAkQBADs=" alt="">';
    document.body.appendChild(box);
    try {
      assert(await until(() => getComputedStyle(box.firstChild).opacity === '1', 2000), '画像が表示されない');
    } finally { box.remove(); }
  });

  await check('読み進めている途中の新着は、知らせを押すと先頭に出る', async () => {
    location.hash = '#home';
    const pill = document.querySelector('#new-pill');
    assert(await until(() => document.querySelector('#home-grid:not(.stale) .card'), 3000), '動画のカードがない');
    const top = state.byKey.get(document.querySelector('#home-grid .card').dataset.key); // サムネのある動画を元にする
    const fake = { ...top, key: 'selftest:new', title: 'selftest の新着', date: '2999-01-01T00:00:00' };
    window.scrollTo(0, 900);
    state.videos.unshift(fake);
    try {
      emit('data');
      assert(await until(() => !pill.classList.contains('hidden'), 3000), '知らせが出ない');
      pill.click();
      assert(pill.classList.contains('hidden') && window.scrollY === 0, '先頭へ戻らない');
      assert(document.querySelector('#home-grid .card').dataset.key === fake.key, '新着が先頭にない');
    } finally {
      state.videos.splice(state.videos.indexOf(fake), 1);
      emit('data');
      window.scrollTo(0, 0);
    }
  });

  await check('端末の保存: 接続が閉じられても開き直して読み書きできる', async () => {
    db.dropConnection();
    await db.kvSet('selftest', 1);
    db.dropConnection();
    assert((await db.kvGet('selftest', 0)) === 1, '読み書きできない');
    db.dropConnection();
    await db.putAll('kv', []);
    await db.del('kv', 'selftest');
  });

  await check('5 つのタブが並んでいる', () => {
    const tabs = $$('#tabbar [data-tab]').map((b) => b.dataset.tab).join(',');
    assert(tabs === 'home,actors,history,favs,settings', `タブ: ${tabs}`);
  });

  await check('ホーム: 動画の一覧が出る', () => {
    const n = cards('#home-grid');
    assert(n > 0, 'カードがない');
    return `${state.videos.length} 本 / カード ${n} 枚`;
  });

  await check('ホーム: 新着のチップはなく、すべて・お気に入りスタジオで切り替えられる', async () => {
    assert(!$('#home-chips [data-view="new"]'), '新着のチップが残っている');
    assert($('#home-chips [data-all]').classList.contains('on'), 'はじめが「すべて」でない');
    $('#home-chips [data-view="fav"]').click();
    await wait(300);
    assert($('#home-chips [data-view="fav"]').classList.contains('on'), 'お気に入りが選ばれない');
    $('#home-chips [data-all]').click();
    await wait(300);
    assert(cards('#home-grid') > 0, 'すべてで 0 件');
  });

  await check('ホーム: サムネのない動画を隠すのがはじめの状態で、1 列 / 2 列を切り替えられる', async () => {
    assert(filters.hideNoThumb === true, 'サムネなし除外が初期値でない');
    const two = getComputedStyle($('#home-grid')).gridTemplateColumns.split(' ').length;
    $('#view-home [data-cols-toggle]').click();
    await wait(200);
    const one = getComputedStyle($('#home-grid')).gridTemplateColumns.split(' ').length;
    $('#view-home [data-cols-toggle]').click();
    await wait(200);
    assert(one === 1, `1 列にならない（${one}）`);
    assert(getComputedStyle($('#home-grid')).gridTemplateColumns.split(' ').length === two, '元の列数に戻らない');
  });

  await check('ホーム: 検索で絞り込める（品番のハイフンなしでも当たる）', async () => {
    const v = state.videos.find((x) => x.code);
    assert(v, '品番のある動画がない');
    await typeInto('#q', v.code.replace(/-/g, '').toLowerCase());
    assert(cards('#home-grid') >= 1, `「${v.code}」で 0 件`);
    assert($('#home-meta').textContent.includes('件'), '件数が出ない');
    $('#q-clear').click();
    await wait(400);
  });

  await check('ホーム: スタジオのチップで絞り込める', async () => {
    const chip = $('#home-chips [data-studio]');
    assert(chip, 'スタジオのチップがない');
    chip.click();
    await wait(300);
    assert($('#home-meta .cond[data-clear="studio"]'), '条件が出ない');
    $('#home-meta .cond[data-clear="studio"]').click();
    await wait(300);
  });

  await check('ホーム: タグやスタジオから開いたあと、前の一覧に戻れる', async () => {
    const before = $('#home-meta span').textContent;
    window.scrollTo(0, 600);
    const y = window.scrollY;
    const { showHome } = await import('./ui/home.js');
    showHome({ q: '一致しないはずの検索語' });
    await wait(500);
    assert($('#q').value && window.scrollY === 0, '検索結果が先頭から出ない');
    const back = $('#home-meta [data-back]');
    assert(back, '戻るボタンがない');
    back.click();
    await wait(1200);
    assert($('#q').value === '' && $('#home-meta span').textContent === before, '前の一覧に戻らない');
    assert(Math.abs(window.scrollY - y) < 4, `位置が戻らない（${window.scrollY} / ${y}）`);
    assert(!$('#home-meta [data-back]'), '戻るボタンが残る');
    window.scrollTo(0, 0);
  });

  await check('出演者のページから検索して戻っても、下の画面と戻り先が保たれる', async () => {
    const card = $('#home-grid .card');
    const { gotoActor } = await import('./ui/actors.js');
    const id = [...state.actors.keys()][0];
    if (!id || !card) return '出演者がまだないので省略';
    gotoActor(id);
    await wait(800);
    const { showHome } = await import('./ui/home.js');
    showHome({ q: '一致しないはずの検索語' });
    await wait(800);
    $('#home-meta [data-back]').click();
    await wait(1200);
    assert(location.hash === `#actor/${id}`, `戻り先: ${location.hash}`);
    assert(!$('#view-home').classList.contains('hidden') && cards('#home-grid') > 0, '下のホームが元に戻らない');
    $('#actor-back').click();
    await wait(1200);
    assert(location.hash === '#home', `‹ の戻り先: ${location.hash}`);
  });

  await check('出演者: 見つからないときは、同じ言葉で動画を探せて戻れる', async () => {
    location.hash = '#actors';
    await wait(800);
    await typeInto('#aq', '一致しないはずの名前');
    const find = $('#actors-list [data-find]');
    if (!find) return '出演者の一覧がまだないので省略';
    find.click();
    await wait(800);
    assert(location.hash === '#home' && $('#q').value === '一致しないはずの名前', '動画の検索に移らない');
    $('#home-meta [data-back]').click();
    await wait(800);
    assert(location.hash === '#actors', `戻り先: ${location.hash}`);
    $('#aq-clear').click();
    await wait(400);
    location.hash = '#home';
    await wait(500);
  });

  await check('ホーム: 新着のバッジは先頭を見ると消え、取得できないサイトは知らせる', async () => {
    const kept = localStorage.getItem('vfHomeSeen');
    await tab('actors');
    localStorage.setItem('vfHomeSeen', '0');
    dispatchEvent(new HashChangeEvent('hashchange'));
    await wait(300);
    const before = $('#new-badge').classList.contains('on');
    await tab('home');
    window.scrollTo(0, 0);
    await wait(1600);
    assert(!$('#new-badge').classList.contains('on'), '先頭を見てもバッジが残る');
    if (kept) localStorage.setItem('vfHomeSeen', kept);
    const s = state.sites.find((x) => x.enabled);
    const was = s.error;
    s.error = true;
    emit('favstudios'); // 件数の行を描き直す
    assert($('#home-meta [data-settings]'), '失敗の知らせが出ない');
    $('#home-meta [data-settings]').click();
    await wait(300);
    assert(location.hash === '#settings', '設定が開かない');
    s.error = was;
    await tab('home');
    emit('favstudios');
    return before ? 'バッジあり→消えた' : '新着なし';
  });

  await check('再生: 続きの位置を覚え、カードに線が出て、詳細に「続きから再生」が出る', async () => {
    await tab('home');
    const key = $$('#home-grid .card').map((c) => c.dataset.key).find((k) => !recentKeys().includes(k));
    assert(key, '未視聴の動画がない');
    const video = state.byKey.get(key);
    await recordView(video);
    savePosition(key, 100, 600);
    await recordView(video); // 再生し直しても位置は残る
    assert(progressOf(key)?.pos === 100, '位置が残らない');
    const bar = $(`#home-grid .card[data-key="${CSS.escape(key)}"] .seen-bar`);
    assert(bar && getComputedStyle(bar).opacity === '1' && bar.offsetWidth > 0, 'カードに線が出ない');
    openDetail(video);
    await wait(600);
    assert($('.play-main').textContent.includes('続きから'), 'ボタンが変わらない');
    closeSheet();
    await wait(500);
    savePosition(key, 590, 600);
    assert(!progressOf(key), '最後まで見ても位置が残る');
    await removeView(key);
  });

  await check('履歴: 一覧から消えた動画も出し、削除できる', async () => {
    const key = 'selftest:gone';
    await recordView({ key, title: 'テスト用の消えた動画', thumb: '', code: '', sources: [] });
    await tab('history');
    await wait(300);
    const card = $(`#history-grid .card[data-key="${key}"]`);
    assert(card && card.classList.contains('missing'), '消えた動画が出ない');
    const ask = window.confirm;
    window.confirm = () => true;
    try { card.click(); await wait(600); } finally { window.confirm = ask; }
    assert(!$(`#history-grid .card[data-key="${key}"]`) && !recentKeys().includes(key), '削除できない');
    await tab('home');
  });

  await check('ホーム: 国内 / 海外を切り替えられる', async () => {
    const seg = $('#home-region');
    if (seg.hidden) return '海外の掲載元なし';
    const count = () => +$('#home-meta span').textContent.replace(/[^\d]/g, '');
    seg.querySelector('[data-region="overseas"]').click();
    await wait(400);
    const abroad = count();
    assert(abroad > 0, '海外の動画が出ない');
    assert(!$('#home-chips [data-studio]'), '海外でスタジオのチップが出ている');
    seg.querySelector('[data-region="japan"]').click();
    await wait(400);
    assert($('#home-chips [data-all]'), '国内に戻してもチップが出ない');
    return `国内 ${count()} / 海外 ${abroad}`;
  });

  await check('国内 / 海外の切り替えは出演者タブと共通で、並び順も切り替えられる', async () => {
    const seg = $('#home-region');
    if (seg.hidden) return '海外の掲載元なし';
    seg.querySelector('[data-region="overseas"]').click();
    await tab('actors');
    assert($('#actors-region [data-region="overseas"]').classList.contains('on'), '出演者タブが海外になっていない');
    $('#actors-region [data-region="japan"]').click();
    await wait(300);
    const before = $('#actor-sort').textContent;
    $('#actor-sort').click();
    await wait(300);
    assert($('#actor-sort').textContent !== before, '並び順が切り替わらない');
    $('#actor-sort').click();
    await tab('home');
    assert(seg.querySelector('[data-region="japan"]').classList.contains('on'), 'ホームが国内に戻っていない');
  });

  await check('ホーム: カードのハートでお気に入りを付け外しできる', async () => {
    const q = $('#home-grid .qfav');
    assert(q, 'ハートがない');
    const key = q.dataset.qfav;
    const before = isFav(key);
    q.click();
    await until(() => isFav(key) !== before, 3000);
    assert(isFav(key) !== before, 'お気に入りが変わらない');
    assert($(`.qfav[data-qfav="${CSS.escape(key)}"]`).classList.contains('on') === isFav(key), 'ハートの見た目が合わない');
    if (isFav(key) !== before) await toggleFav(state.byKey.get(key)); // 元に戻す
  });

  await check('ホーム: カードを押すと詳細が開き、閉じられる', async () => {
    $('#home-grid .card').click();
    await until(() => isSheetOpen(), 3000);
    assert(isSheetOpen(), '詳細が開かない');
    assert($('#sheet .play-main'), '再生ボタンがない');
    history.back();
    await until(() => !isSheetOpen(), 3000);
    assert(!isSheetOpen() || miniPlayer(), '詳細が閉じない');
  });

  await check('詳細: 左右のスワイプで前後の動画に切り替わる', async () => {
    const { openDetail } = await import('./ui/detail.js');
    const list = state.videos.slice(0, 2);
    openDetail(list[0], { list, index: 0 });
    const title = () => $('#sheet h2').textContent;
    const swipe = (from, to) => {
      const el = $('#sheet h2');
      const at = (x) => new Touch({ identifier: 1, target: el, clientX: x, clientY: 300 });
      const fire = (type, x, end) => el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: end ? [] : [at(x)], changedTouches: [at(x)] }));
      fire('touchstart', from); fire('touchmove', to); fire('touchend', to, true);
    };
    swipe(300, 100);
    assert(await until(() => title() === list[1].title, 2000), '左へ払っても次の動画にならない');
    swipe(100, 300);
    assert(await until(() => title() === list[0].title, 2000), '右へ払っても前の動画に戻らない');
    closeSheet();
    await until(() => !isSheetOpen(), 3000);
    closeMini();
  });

  await check('詳細: 同じスタジオの動画が一番下に、下へ無限スクロールで並ぶ', async () => {
    const counts = new Map();
    for (const v of state.videos) counts.set(v.studioKey, (counts.get(v.studioKey) || 0) + 1);
    const [studioKey] = [...counts].filter(([k]) => k).sort((a, b) => b[1] - a[1])[0] || [];
    if (!studioKey || counts.get(studioKey) < 40) return 'スタジオの動画が少ないので省略';
    await tab('home');
    const { openDetail } = await import('./ui/detail.js');
    const v = state.videos.find((x) => x.studioKey === studioKey);
    openDetail(v, { list: [v], index: 0 });
    await until(() => $('#sheet .related-grid .rel'), 3000);
    const grid = $('#sheet .related-grid');
    assert(grid, '関連動画がない');
    assert(grid.nextElementSibling && grid.nextElementSibling.dataset.role === 'related-end', '一番下に置かれていない');
    assert(getComputedStyle(grid).gridTemplateColumns.split(' ').length === 2 || innerWidth >= 640, '2 列でない（横スクロールのまま）');
    const n0 = grid.children.length;
    $('#sheet').scrollTo(0, $('#sheet').scrollHeight);
    assert(await until(() => grid.children.length > n0, 3000), 'スクロールしても続きが読み込まれない');
    history.back();
    await until(() => !isSheetOpen(), 3000);
  });

  await check('出演者: 3 列の正方形グリッドで並ぶ', async () => {
    await tab('actors');
    assert(visible('#view-actors'), '出演者のページが出ない');
    $('#actors-chips [data-reset]')?.click(); // 前に選んだ絞り込み（海外など）が残っていると、後の確認が失敗する
    await until(() => allActors().length > 0 && $$('#actors-list .ag-card').length > 0, 20000);
    const cs = $$('#actors-list .ag-card');
    assert(cs.length > 0, 'カードがない');
    const cols = getComputedStyle($('#actors-list .actor-grid')).gridTemplateColumns.split(' ').length;
    if (innerWidth < 640) assert(cols === 3, `スマホ幅で列が ${cols}`); // 広い画面では列が増える
    const r = $('#actors-list .ag-photo').getBoundingClientRect();
    assert(Math.abs(r.width - r.height) < 2, `正方形でない: ${r.width}x${r.height}`);
    return `${allActors().length} 人 / 表示 ${cs.length}`;
  });

  await check('出演者: カードの本数は手元の動画の本数', async () => {
    const find = () => $$('#actors-list .ag-card').find((c) => /\d+ 本$/.test(c.querySelector('.ag-sub').textContent));
    await until(find, 20000);
    const card = find();
    assert(card, 'カードに本数が出ない');
    const a = getActor(+card.dataset.actor);
    const n = +card.querySelector('.ag-sub').textContent.match(/([\d,]+) 本$/)[1].replace(/,/g, '');
    const actual = videosOf(a).length;
    assert(n === actual, `カード ${n} 本 / 手元 ${actual} 本`);
    return `${a.display} ${n} 本`;
  });

  await check('出演者: 検索で名前を絞り込める', async () => {
    const a = allActors().find((x) => !x.overseas && x.count > 0 && x.display.length >= 2);
    await typeInto('#aq', a.display);
    assert($$('#actors-list .ag-card').length >= 1, `「${a.display}」で 0 件`);
    $('#aq-clear').click();
    await wait(400);
  });

  await check('出演者: 「名前あり」・体型タグのチップで絞り込める', async () => {
    await until(() => $('#actors-chips [data-mode="named"]'), 3000);
    const before = $$('#actors-list .ag-card').length;
    $('#actors-chips [data-mode="named"]').click();
    await wait(400);
    assert($('#actors-chips [data-mode="named"]').classList.contains('on'), '名前ありが選ばれない');
    assert($$('#actors-list .ag-card').length <= before, '絞り込みで増えた');
    $('#actors-chips [data-reset]').click();
    await wait(300);
    // 体型のチップ（otokoki から取る。取れなければ飛ばす）
    if (await until(() => $('#actors-chips [data-tag]'), 8000)) {
      const total = allActors().length;
      $('#actors-chips [data-tag]').click();
      assert(await until(() => !$('#actors-meta').textContent.includes('調べています'), 60000), 'タグの絞り込みが終わらない');
      // 通信に失敗すると（otokoki への連続アクセスで断られたときなど）チップが外れて全員の表示に戻る。その場合は確かめられないので省く
      if (!$('#actors-chips [data-tag].on')) return '通信できなかったのでタグの絞り込みは省略';
      const n = +$('#actors-meta span').textContent.replace(/[^\d]/g, '');
      assert(n > 0 && n < total, `タグで ${n} 人（全 ${total} 人）`);
      $('#actors-chips [data-reset]').click();
      await wait(300);
    }
  });

  await check('詳細: サムネイルから広がり、‹ で閉じるとカードへ戻って何も残らない', async () => {
    await tab('home');
    window.scrollTo(0, 0);
    await wait(300);
    $('#home-grid .card').click();
    await wait(600);
    assert($('#sheet .detail-close'), '閉じるボタンがない');
    $('#sheet .detail-close').click();
    await wait(800);
    assert(!isSheetOpen(), 'シートが開いたまま');
    assert(!miniPlayer(), '再生していないのに小さいプレーヤーが残っている');
    assert(!document.querySelector('.sheet.closing'), '閉じる途中の画面が残っている');
    assert(!$('#home-grid .card .thumb').style.visibility, 'サムネイルが隠れたまま');
    await tab('actors'); // 次のテストは出演者タブから
  });

  await check('詳細: 広がる途中で閉じても、サムネイルが消えたままにならない', async () => {
    await tab('home');
    window.scrollTo(0, 0);
    await wait(300);
    const card = $('#home-grid .card');
    card.click();
    await wait(80);
    $('#sheet .detail-close').click();
    await wait(900);
    assert(!isSheetOpen(), 'シートが開いたまま');
    assert(!document.querySelector('.sheet.closing'), '閉じる途中の画面が残っている');
    assert(!card.querySelector('.thumb').style.visibility, 'サムネイルが隠れたまま');
    await tab('actors');
  });

  await check('起動: 読み込み中に押したカードを覚えておく', async () => {
    const grid = document.createElement('div');
    grid.className = 'grid stale';
    grid.innerHTML = '<button class="card" data-key="x1"><div class="thumb"></div></button>';
    rememberTap(grid);
    grid.firstChild.click();
    assert(grid.firstChild.classList.contains('pending'), '押した印が付かない');
    assert(takeTap() === 'x1', 'key を覚えていない');
    assert(takeTap() === null, '二度返した');
  });

  await check('ミニプレイヤー: 再生中に別の動画を開いても流れ続け、映像を押すと大きくなる', async () => {
    await tab('home');
    window.scrollTo(0, 0);
    await wait(300);
    const [a, b] = state.videos;
    openDetail(a);
    await wait(600);
    const frame = document.createElement('iframe'); // 再生中のまね
    $('#sheet .hero').replaceChildren(frame);
    openDetail(b);
    await wait(600);
    assert(miniPlayer() && miniPlayer().contains(frame), 'ミニプレイヤーに残っていない');
    assert(isSheetOpen() && $('#sheet').dataset.key === b.key, '次の詳細が開いていない');
    assert(miniPlayer().classList.contains('over'), 'シートの上に出ていない');
    miniPlayer().querySelector('.hero').click();
    await wait(600);
    assert(!miniPlayer() && $('#sheet').dataset.key === a.key, '大きく表示されない');
    closeSheet();
    await wait(600);
    assert(miniPlayer(), '閉じてもミニプレイヤーが残らない');
    if (window.TouchEvent && window.Touch) { // 下へ払うと、指に付いて下がって終了する
      const bar = miniPlayer();
      const touch = (type, y) => {
        const t = new Touch({ identifier: 1, target: bar, clientX: 100, clientY: y });
        bar.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [t], changedTouches: [t] }));
      };
      touch('touchstart', 700);
      touch('touchmove', 730);
      assert(bar.style.transform.includes('30px'), '指に付いて動かない');
      touch('touchend', 770);
      await wait(400);
      assert(!miniPlayer(), '下へ払っても終了しない');
    } else closeMini();
    assert(!isSheetOpen(), 'シートが開いたまま');
    await tab('actors');
  });

  if (window.TouchEvent && window.Touch) await check('詳細: 左へ払うと隣の動画が指に付いて見え、次の動画に変わる', async () => {
    await tab('home');
    window.scrollTo(0, 0);
    await wait(300);
    const list = state.videos.slice(0, 3);
    openDetail(list[0], { list, index: 0 });
    await wait(700);
    const el = $('#sheet .detail');
    const touch = (type, x) => {
      const p = new Touch({ identifier: 1, target: el, clientX: x, clientY: 400 });
      el.dispatchEvent(new TouchEvent(type, { touches: type === 'touchend' ? [] : [p], changedTouches: [p], bubbles: true, cancelable: true }));
    };
    touch('touchstart', 300);
    touch('touchmove', 270);
    touch('touchmove', 100);
    assert($('#sheet .side-page.next'), '隣の画面が出ない');
    touch('touchend', 100);
    await wait(700);
    assert($('#sheet').dataset.key === list[1].key, '次の動画にならない');
    assert(!$('.side-page'), '仮の画面が残っている');
    closeSheet();
    await wait(700);
    await tab('actors');
  });

  await check('出演者: ♥ でお気に入りに付け外しでき、詳細ページを開ける', async () => {
    await until(() => $('#actors-list .ag-card'), 3000);
    const card = $('#actors-list .ag-card');
    const id = +card.dataset.actor;
    const before = isFavActor(id);
    card.querySelector('[data-fav-actor]').click();
    assert(isFavActor(id) !== before, '♥ で変わらない');
    toggleFavActor(id); // 元に戻す
    window.scrollTo(0, 120);
    await wait(100);
    const y = window.scrollY;
    card.click();
    await wait(500);
    assert(visible('#view-actor'), '詳細ページが開かない');
    assert(visible('#view-actors'), '下の一覧が残っていない');
    const doc = document.scrollingElement;
    assert(doc.scrollWidth <= doc.clientWidth, `横にはみ出している（${doc.scrollWidth}px）`);
    assert($('#view-actor-body h1').textContent === getActor(id).display, '名前が違う');
    $('#actor-back').click();
    await wait(700);
    assert(visible('#view-actors') && !visible('#view-actor'), '戻れない');
    assert(!$('#view-actor').getAnimations().length && !$('#view-actor').getAttribute('style'), '層に動きの跡が残っている');
    assert(Math.abs(window.scrollY - y) < 4, `戻ると位置がずれる（${y} → ${window.scrollY}）`);
  });

  await check('戻るスワイプ: 出演者ページも詳細も、縮まずに横へずれる', async () => {
    const drag = (el, from, to) => {
      const at = (x) => new Touch({ identifier: 1, target: el, clientX: x, clientY: 400 });
      const fire = (type, x) => el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchcancel' ? [] : [at(x)], changedTouches: [at(x)] }));
      fire('touchstart', from); fire('touchmove', to);
      return () => fire('touchcancel', to);
    };
    await until(() => $('#actors-list .ag-card'), 3000);
    $('#actors-list .ag-card').click();
    await wait(700);
    let end = drag($('#view-actor'), 120, 260);
    const page = $('#view-actor').style.transform;
    end();
    await wait(400);
    $('#actor-back').click();
    await wait(700);
    assert(page.startsWith('translateX'), `出演者ページ: ${page}`);

    await tab('home');
    await until(() => $('#home-list .card, .tab-page:not(.hidden) .card'), 3000);
    $('.tab-page:not(.hidden) .card').click();
    await wait(900);
    end = drag($('#sheet h2'), 10, 150);
    const sheet = $('#sheet').style.transform;
    end();
    await wait(300);
    closeSheet();
    await until(() => !isSheetOpen(), 3000);
    closeMini();
    assert(sheet.startsWith('translateX'), `詳細: ${sheet}`);
    await tab('actors');
  });

  await check('履歴: 見た動画が日付ごとに並び、検索で絞れる', async () => {
    await tab('history');
    assert(visible('#view-history'), '履歴のページが出ない');
    const n = recentKeys().filter((k) => state.byKey.has(k)).length;
    if (!n) { assert($('#history-state').textContent.includes('再生した動画'), '空の案内が出ない'); return '履歴なし'; }
    assert(cards('#history-grid') > 0, 'カードがない');
    assert($('#history-grid .day-sep'), '日付の区切りがない');
    const v = state.byKey.get(recentKeys().find((k) => state.byKey.has(k)));
    await typeInto('#hq', v.title.slice(0, 4));
    assert(cards('#history-grid') >= 1, '検索で 0 件');
    $('#hq-clear').click();
    await wait(300);
    return `${n} 本`;
  });

  await check('お気に入り: 動画と出演者を切り替えられ、検索できる', async () => {
    await tab('favs');
    assert(visible('#view-favs'), 'お気に入りのページが出ない');
    assert(!$('#favs-seg button[data-seg="studios"]'), 'スタジオの切り替えが残っている');
    $('#favs-seg [data-seg="actors"]').click();
    await wait(300);
    assert(visible('#favs-actors'), '出演者が出ない');
    await typeInto('#fq', 'あ');
    $('#fq-clear').click();
    $('#favs-seg [data-seg="videos"]').click();
    await wait(300);
    assert(visible('#favs-videos'), '動画が出ない');
  });

  await check('設定: 開ける（収集対象・収集・データ）', async () => {
    await tab('settings');
    assert(visible('#view-settings'), '設定のページが出ない');
    assert($('#sites .site'), '収集対象サイトがない');
    assert($('[data-section="usage"]'), '利用データの項目がない');
    const sync = $('[data-section="sync"]');
    assert(sync, 'テレビと同期の項目がない');
    assert(sync.querySelector('[data-act="new"], [data-act="tv"]'), 'テレビと同期のボタンがない');
  });

  await check('設定: ThePornDB のトークンをボタンから入れられる', async () => {
    const el = $('[data-section="performers"]');
    assert(el?.querySelector('[data-act="save"]'), '入力のボタンがない');
    // iPhone アプリ版は入力欄を描かないので、置かない
    assert(!$('#settings-extra input:not([type="file"]):not([type="checkbox"])'), '設定に入力欄がある（アプリ版に出ない）');
  });

  await check('既定のサイトを登録済みとして覚えている（あとから既定に足したサイトを、一度だけ登録するため）', async () => {
    const seeded = await db.kvGet('seededDefaults', null);
    assert(Array.isArray(seeded), 'seededDefaults が記録されていない');
    for (const u of DEFAULT_SITES) assert(seeded.includes(u), `${u} が登録済みの記録にない`);
  });

  await check('想定外の例外が出ていない', () => {
    // Service Worker の登録失敗（確認用ブラウザの制約）は除く
    const real = errors.filter((m) => !/ServiceWorker|fetching the script/i.test(m));
    assert(!real.length, real.join(' / '));
  });

  // 試験で変えた絞り込みを元に戻す
  Object.assign(filters, savedFilters);
  await tab('home');

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  window.__selftest = { done: true, passed, failed, results };
  const box = document.createElement('div');
  box.style.cssText = `position:fixed;top:calc(env(safe-area-inset-top) + 8px);right:8px;z-index:99;max-width:300px;padding:10px;border-radius:10px;font-size:11px;line-height:1.5;background:${failed ? '#5a1d24' : '#1d4a2c'};color:#fff;white-space:pre-wrap`;
  box.textContent = `selftest: ${passed} 件成功 / ${failed} 件失敗\n` + results.filter((r) => !r.ok).map((r) => `✗ ${r.name}: ${r.detail}`).join('\n');
  box.onclick = () => box.remove();
  document.body.appendChild(box);
  console.log('selftest', window.__selftest);
}
