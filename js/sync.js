// お気に入りの同期（iPhone ⇄ テレビ）。中身の計算と暗号化は sync-core.js
//
// 同期コードは端末の kv 'sync' にだけ保存する: { secret, rev, base: [前回同期した key], at: 最終同期日時 }
// 同期するのは「お気に入りの動画」だけ（出演者・スタジオ・履歴は対象外）。
// テレビとつなぐ: テレビの画面に出る 8 桁の数字を入力すると、同期コードをサーバー経由でテレビに渡す（5 分で消える）。

import * as db from './db.js';
import { state, on } from './data.js';
import { toast, esc } from './util.js';
import { registerSettingsSection } from './ui/settings.js';
import { favRows, applySync } from './favorites.js';
import { SYNC_URL, newSecret, normalizeSecret, formatSecret, docIdOf, keyOf, encryptDoc, decryptDoc, emptyDoc, mergeFavs, sameDoc } from './sync-core.js';

const KV = 'sync';
let conf = null; // { secret, rev, base, at }
let running = null;
let again = false;
let timer = 0;
let lastError = '';
let sectionEl = null;

export async function init() {
  conf = await db.kvGet(KV, null);
  registerSettingsSection({ id: 'sync', title: 'テレビと同期', render: renderSection });
  on('favs', () => schedule(3000));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') schedule(1000); });
  if (conf) schedule(2000);
}

function schedule(ms) {
  if (!conf) return;
  clearTimeout(timer);
  timer = setTimeout(() => syncNow().catch(() => {}), ms);
}

// 投稿の key（siteId:postId）から、テレビが本文を取りに行く先を作る
function srcOf(row) {
  const v = state.byKey.get(row.key);
  const posts = v && v.sources && v.sources.length
    ? v.sources
    : (row.posts || []).map((k) => state.posts.get(k) || { siteId: k.split(':')[0], postId: +k.split(':')[1] });
  const out = [];
  for (const p of posts) {
    const site = state.sites.find((s) => String(s.id) === String(p.siteId));
    if (site && p.postId) out.push({ u: site.url, p: p.postId, l: p.link || '' });
  }
  return out.length ? out : undefined;
}

export function syncNow() {
  if (!conf) return Promise.resolve();
  if (running) { again = true; return running; }
  running = (async () => {
    try {
      do { again = false; await syncOnce(); } while (again);
      lastError = '';
    } catch (err) {
      lastError = err.message || String(err);
      throw err;
    } finally {
      running = null;
      paint();
    }
  })();
  return running;
}

async function syncOnce() {
  const secret = conf.secret;
  const [id, key] = await Promise.all([docIdOf(secret), keyOf(secret)]);
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(`${SYNC_URL}/v1/doc/${id}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`同期サーバーに接続できません（HTTP ${res.status}）`);
    const cur = await res.json();
    let remote = emptyDoc();
    if (cur.blob) {
      try { remote = await decryptDoc(key, cur.blob); } catch { throw new Error('同期コードが違うか、データが壊れています'); }
    }
    const local = favRows().map((r) => ({ ...r, src: srcOf(r) }));
    const { doc, add, remove } = mergeFavs(remote, local, conf.base || [], Date.now());
    const changed = !sameDoc(doc, remote) || !cur.blob;
    let rev = cur.rev;
    if (changed) {
      const put = await fetch(`${SYNC_URL}/v1/doc/${id}`, {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ rev: cur.rev, blob: await encryptDoc(key, doc) }),
      });
      if (put.status === 409) continue; // ほかの端末が先に書いた。読み直してやり直す
      if (!put.ok) throw new Error(`同期サーバーに保存できません（HTTP ${put.status}）`);
      rev = (await put.json()).rev;
    }
    if (conf.secret !== secret) return; // 途中で同期をやめた・コードを変えた
    await applySync(add, remove);
    conf = { ...conf, rev, base: Object.keys(doc.items), at: Date.now() };
    await db.kvSet(KV, conf);
    return;
  }
  throw new Error('ほかの端末と同時に更新されたため、同期できませんでした');
}

async function start(secret) {
  conf = { secret, rev: 0, base: [], at: 0 };
  await db.kvSet(KV, conf);
  paint();
  try {
    await syncNow();
    toast('同期しました');
  } catch (err) {
    toast(err.message);
  }
}

async function stop() {
  if (!confirm('この端末の同期をやめますか？（お気に入りは消えません）')) return;
  conf = null;
  await db.del('kv', KV);
  paint();
}

async function pairTv(code) {
  const c = String(code || '').replace(/\D/g, '');
  if (c.length !== 8) return toast('テレビに出ている 8 桁の数字を入力してください');
  const res = await fetch(`${SYNC_URL}/v1/pair/${c}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ secret: conf.secret }),
  }).catch(() => null);
  toast(res && res.ok ? 'テレビに送りました。テレビの画面が切り替わるまでお待ちください' : '送れませんでした。通信を確かめてください');
}

// ---- 設定画面 ----

function renderSection(el) {
  sectionEl = el;
  paint();
}

function paint() {
  const el = sectionEl;
  if (!el || !el.isConnected) return;
  if (!conf) {
    el.innerHTML = `
      <p class="note">お気に入りの動画を、テレビ（Google TV の Video Finder）やほかの端末と同期します。データは端末で暗号化してから預けます。</p>
      <div class="btn-row">
        <button class="btn" type="button" data-act="new">同期を始める</button>
        <button class="btn" type="button" data-act="join">同期コードを入力</button>
      </div>`;
    el.querySelector('[data-act="new"]').onclick = () => start(newSecret());
    el.querySelector('[data-act="join"]').onclick = () => {
      const input = prompt('ほかの端末の「同期コード」を入力してください');
      if (input === null) return; // キャンセル
      const s = normalizeSecret(input);
      if (s) start(s); else toast('同期コードの形式が違います');
    };
    return;
  }
  const when = conf.at ? new Date(conf.at).toLocaleString('ja-JP') : 'まだ';
  el.innerHTML = `
    <div class="note">${running ? '同期中…' : `最終同期: ${esc(when)}`}${lastError ? `<br><span class="err">${esc(lastError)}</span>` : ''}</div>
    <div class="btn-row">
      <button class="btn" type="button" data-act="tv">テレビとつなぐ</button>
      <button class="btn" type="button" data-act="now">今すぐ同期</button>
    </div>
    <details class="more"><summary>同期コード・同期をやめる</summary>
      <p class="note">ほかの iPhone などをつなぐときは、この同期コードを入力します。人に見せないでください。</p>
      <p><code data-role="secret">${esc(formatSecret(conf.secret))}</code></p>
      <button class="btn" type="button" data-act="stop">この端末の同期をやめる</button>
    </details>`;
  el.querySelector('[data-act="tv"]').onclick = () => {
    const c = prompt('テレビの Video Finder に出ている 8 桁の数字');
    if (c) pairTv(c);
  };
  el.querySelector('[data-act="now"]').onclick = () => syncNow().then(() => toast('同期しました'), (e) => toast(e.message));
  el.querySelector('[data-act="stop"]').onclick = stop;
}
