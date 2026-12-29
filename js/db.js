// IndexedDB の薄いラッパー
//
// ストア一覧
//   sites    収集対象サイト        keyPath: id（自動採番）
//   posts    各サイトの投稿         keyPath: key（`${siteId}:${postId}`）、index: site
//   terms    タグ・カテゴリ名       keyPath: key（`${siteId}:${termId}`）
//   kv       設定などの単純な値     キーは自由
//   favs     お気に入り             keyPath: key（統合キー = video.key）
//   history  視聴履歴               keyPath: key（統合キー）
//   details  外部サイトの詳細情報のキャッシュ  keyPath: key（統合キー）
//   release  発売日の目安用の otokoki 記事（id・日付・品番・タイトルキー）  keyPath: id
//   actors   出演者データベース（otokoki の出演者カテゴリ + プロフィール）    keyPath: id

const DB_NAME = 'video-finder';
const DB_VERSION = 4;

let db;
let opening = null; // 開いている途中の約束（同時に 2 回開かない）

export function openDB() {
  if (db) return Promise.resolve(db);
  if (!opening) opening = connect().finally(() => { opening = null; });
  return opening;
}

function connect() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, DB_VERSION);
    r.onupgradeneeded = (e) => {
      const d = r.result;
      if (e.oldVersion < 1) {
        d.createObjectStore('sites', { keyPath: 'id', autoIncrement: true });
        d.createObjectStore('posts', { keyPath: 'key' }).createIndex('site', 'siteId');
        d.createObjectStore('terms', { keyPath: 'key' });
        d.createObjectStore('kv');
      }
      if (e.oldVersion < 2) {
        d.createObjectStore('favs', { keyPath: 'key' });
        d.createObjectStore('history', { keyPath: 'key' });
        d.createObjectStore('details', { keyPath: 'key' });
      }
      if (e.oldVersion < 3) {
        d.createObjectStore('release', { keyPath: 'id' });
      }
      if (e.oldVersion < 4) {
        d.createObjectStore('actors', { keyPath: 'id' });
      }
    };
    r.onsuccess = () => {
      db = r.result;
      // 別のタブで新しい版が開かれたら、こちらの接続を閉じて相手の更新を妨げない
      db.onversionchange = () => { db.close(); db = null; location.reload(); };
      // iPhone（WebKit）は、裏に回したときなどに接続を勝手に閉じることがある。次に使うときに開き直す
      db.onclose = () => { db = null; };
      resolve(db);
    };
    r.onerror = () => reject(r.error);
    // 古い版を開いたままのタブがあると更新が待たされる
    r.onblocked = () => console.warn('ほかのタブで古い版が開いています。閉じると更新が進みます');
  });
}

/** 自動テスト用: 接続を閉じる（iPhone が勝手に閉じたときのまね） */
export const dropConnection = () => { if (db) db.close(); };

const lost = (e) => e && (e.name === 'InvalidStateError' || e.name === 'UnknownError' || /closing|connection.*lost/i.test(e.message || ''));

/** fn(db) を実行する。接続が閉じられていたら開き直して、もう一度だけやり直す（fn はやり直しても同じ結果になる操作にする） */
async function run(fn) {
  const d = await openDB();
  try {
    return await fn(d);
  } catch (e) {
    if (!lost(e)) throw e;
    try { d.close(); } catch { /* 閉じ済み */ }
    if (db === d) db = null;
    return fn(await openDB());
  }
}

const req = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
const one = (name, mode, op) => run((d) => req(op(d.transaction(name, mode).objectStore(name))));

/** 1 回の保存でまとめて書く */
const batch = (name, op, aborted) => run((d) => new Promise((resolve, reject) => {
  const t = d.transaction(name, 'readwrite');
  op(t.objectStore(name));
  t.oncomplete = () => resolve();
  t.onerror = () => reject(t.error);
  t.onabort = () => reject(t.error || new Error(aborted));
}));

export const getAll = (name) => one(name, 'readonly', (s) => s.getAll());
export const get = (name, key) => one(name, 'readonly', (s) => s.get(key));
export const put = (name, row) => one(name, 'readwrite', (s) => s.put(row));
/** 自動採番の追加。返り値は割り当てられた id */
export const add = (name, row) => one(name, 'readwrite', (s) => s.add(row));
export const del = (name, key) => one(name, 'readwrite', (s) => s.delete(key));
export const clear = (name) => one(name, 'readwrite', (s) => s.clear());

export const putAll = (name, rows) => batch(name, (s) => { for (const row of rows) s.put(row); }, '保存が中断されました（容量不足の可能性）');

/** 複数のキーを 1 回の保存で消す */
export const deleteKeys = (name, keys) => batch(name, (s) => { for (const k of keys) s.delete(k); }, '削除が中断されました');

export async function deleteByIndex(name, index, value) {
  const keys = await one(name, 'readonly', (s) => s.index(index).getAllKeys(value));
  await deleteKeys(name, keys);
}

export const kvGet = (k, def) => one('kv', 'readonly', (s) => s.get(k)).then((v) => (v === undefined ? def : v));
export const kvSet = (k, v) => one('kv', 'readwrite', (s) => s.put(v, k));
