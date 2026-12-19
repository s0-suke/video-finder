// お気に入りの同期（iPhone ⇄ テレビ）の中身。DOM にも IndexedDB にも触らない（tests/sync-core.test.js）
//
// 仕組み
//   - 端末どうしは「同期コード」（ランダムな 20 文字）を共有する。サーバー（Cloudflare Worker。video-finder-sync）には、
//     同期コードから作った ID の名前で、同期コードから作った鍵で暗号化した塊を預けるだけ。サーバーは中身を読めない。
//   - 塊の中身（doc）: { v: 1, items: { key: 行 }, dels: { key: 外した日時 } }
//     行は { key, addedAt, title, thumb, code, studio, posts, src: [{ u: サイトの URL, p: 投稿 ID, l: 投稿の URL }] }。
//     src はテレビが本文（プレイヤー）を WordPress から直接取るのに使う。
//   - 外したお気に入りは dels に日時を残す（墓標）。追加の日時（addedAt）が外した日時より新しければ残る。
//     180 日より古い墓標は捨てる。

export const SYNC_URL = 'https://video-finder-sync.video-finder-sync.workers.dev';
const TOMB_DAYS = 180;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 読み間違えやすい 0/O・1/I は使わない

const subtle = () => globalThis.crypto.subtle;
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const b64 = (u8) => { let s = ''; for (const b of u8) s += String.fromCharCode(b); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** 新しい同期コード（20 文字。表示は 4 文字ずつ区切る） */
export function newSecret() {
  const r = globalThis.crypto.getRandomValues(new Uint8Array(20));
  return [...r].map((b) => ALPHABET[b % ALPHABET.length]).join('');
}

/** 入力された同期コードを正規化する（空白・ハイフンを除き大文字に）。不正なら '' */
export function normalizeSecret(s) {
  const t = String(s || '').toUpperCase().replace(/[\s-]/g, '');
  return /^[A-Z0-9]{16,64}$/.test(t) ? t : '';
}

export const formatSecret = (s) => s.replace(/(.{4})(?=.)/g, '$1-');

/** テレビ接続用の 8 桁の数字 */
export function newPairCode() {
  const r = globalThis.crypto.getRandomValues(new Uint32Array(1))[0];
  return String(r % 100000000).padStart(8, '0');
}

/** 同期コード → サーバー上の ID（64 桁の 16 進） */
export async function docIdOf(secret) {
  return hex(await subtle().digest('SHA-256', enc.encode('vf-sync:id:' + secret)));
}

/** 同期コード → 暗号鍵（AES-GCM 256） */
export async function keyOf(secret) {
  const base = await subtle().importKey('raw', enc.encode(secret), 'PBKDF2', false, ['deriveKey']);
  return subtle().deriveKey(
    { name: 'PBKDF2', salt: enc.encode('vf-sync:key'), iterations: 100000, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function encryptDoc(key, doc) {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(doc))));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv); out.set(ct, iv.length);
  return b64(out);
}

export async function decryptDoc(key, blob) {
  const all = unb64(blob);
  const pt = await subtle().decrypt({ name: 'AES-GCM', iv: all.slice(0, 12) }, key, all.slice(12));
  return normalizeDoc(JSON.parse(new TextDecoder().decode(pt)));
}

export const emptyDoc = () => ({ v: 1, items: {}, dels: {} });

export function normalizeDoc(d) {
  const out = emptyDoc();
  if (!d || typeof d !== 'object') return out;
  for (const [k, r] of Object.entries(d.items || {})) {
    if (r && typeof r === 'object' && r.key === k && Number.isFinite(r.addedAt)) out.items[k] = r;
  }
  for (const [k, t] of Object.entries(d.dels || {})) if (Number.isFinite(t)) out.dels[k] = t;
  return out;
}

/**
 * サーバーの doc と端末の状態を合わせる。
 *   remote: サーバーの doc
 *   local:  端末のお気に入りの行（配列）
 *   base:   前回同期したときに端末にあった key（配列）。そこから消えたものは端末で外したとみなす
 *   now:    いまの日時
 * 返り値: { doc: 新しい doc, add: 端末に足す行, remove: 端末から外す key }
 */
export function mergeFavs(remote, local, base, now) {
  const doc = { v: 1, items: {}, dels: { ...remote.dels } };
  const localMap = new Map(local.map((r) => [r.key, r]));
  // 端末で外したもの
  for (const k of base) if (!localMap.has(k)) doc.dels[k] = Math.max(doc.dels[k] || 0, now);
  // 両方の行のうち新しく追加された方を候補にし、墓標より新しければ残す
  const keys = new Set([...Object.keys(remote.items), ...localMap.keys()]);
  for (const k of keys) {
    const a = remote.items[k], b = localMap.get(k);
    let r = !a ? b : !b ? a : (b.addedAt >= a.addedAt ? { ...a, ...b } : { ...b, ...a });
    if (a && b && !r.src && a.src) r = { ...r, src: a.src };
    if ((doc.dels[k] || 0) >= r.addedAt) continue;
    doc.items[k] = r;
  }
  // 古い墓標と、もう要らない墓標（残っている行のもの）を捨てる
  for (const [k, t] of Object.entries(doc.dels)) {
    if (now - t > TOMB_DAYS * 86400000 || doc.items[k]) delete doc.dels[k];
  }
  const add = Object.values(doc.items).filter((r) => !localMap.has(r.key));
  const remove = [...localMap.keys()].filter((k) => !doc.items[k]);
  return { doc, add, remove };
}

// キーの順番に左右されない比較（変わっていないのに保存し直して、書き込み回数を使わないように）
const canon = (x) => Array.isArray(x) ? '[' + x.map(canon).join(',') + ']'
  : x && typeof x === 'object' ? '{' + Object.keys(x).filter((k) => x[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + canon(x[k])).join(',') + '}'
  : JSON.stringify(x);
export const sameDoc = (a, b) => canon(a) === canon(b);
