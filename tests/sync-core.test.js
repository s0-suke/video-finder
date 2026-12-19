import test from 'node:test';
import assert from 'node:assert/strict';
import { newSecret, normalizeSecret, formatSecret, newPairCode, docIdOf, keyOf, encryptDoc, decryptDoc, emptyDoc, mergeFavs } from '../js/sync-core.js';

const row = (key, addedAt, extra = {}) => ({ key, addedAt, title: key, ...extra });

test('同期コードの作成と正規化', () => {
  const s = newSecret();
  assert.match(s, /^[A-Z2-9]{20}$/);
  assert.equal(normalizeSecret(formatSecret(s).toLowerCase()), s);
  assert.equal(normalizeSecret('abc'), '');
  assert.match(newPairCode(), /^\d{8}$/);
});

test('ID は同期コードごとに決まり、暗号化した doc は同じコードで戻せる', async () => {
  const id = await docIdOf('AAAABBBBCCCCDDDDEEEE');
  assert.match(id, /^[0-9a-f]{64}$/);
  assert.equal(id, await docIdOf('AAAABBBBCCCCDDDDEEEE'));
  assert.notEqual(id, await docIdOf('AAAABBBBCCCCDDDDEEEF'));
  const key = await keyOf('AAAABBBBCCCCDDDDEEEE');
  const doc = { v: 1, items: { a: row('a', 1) }, dels: { b: 2 } };
  const blob = await encryptDoc(key, doc);
  assert.ok(!blob.includes('"a"'));
  assert.deepEqual(await decryptDoc(key, blob), doc);
  await assert.rejects(decryptDoc(await keyOf('ZZZZBBBBCCCCDDDDEEEE'), blob));
});

test('初回: 端末の分がそのまま上がる', () => {
  const { doc, add, remove } = mergeFavs(emptyDoc(), [row('a', 10)], [], 100);
  assert.deepEqual(Object.keys(doc.items), ['a']);
  assert.deepEqual(add, []);
  assert.deepEqual(remove, []);
});

test('サーバーにしかない分は端末に足す', () => {
  const remote = { v: 1, items: { b: row('b', 20) }, dels: {} };
  const { doc, add } = mergeFavs(remote, [row('a', 10)], ['a'], 100);
  assert.deepEqual(Object.keys(doc.items).sort(), ['a', 'b']);
  assert.deepEqual(add.map((r) => r.key), ['b']);
});

test('端末で外したものはサーバーからも消え、墓標が残る', () => {
  const remote = { v: 1, items: { a: row('a', 10), b: row('b', 20) }, dels: {} };
  const { doc, add, remove } = mergeFavs(remote, [row('b', 20)], ['a', 'b'], 100);
  assert.deepEqual(Object.keys(doc.items), ['b']);
  assert.equal(doc.dels.a, 100);
  assert.deepEqual(add, []);
  assert.deepEqual(remove, []);
});

test('ほかの端末で外したものは端末からも外す。その後に追加し直したものは残る', () => {
  const remote = { v: 1, items: {}, dels: { a: 50, b: 50 } };
  const { doc, remove } = mergeFavs(remote, [row('a', 10), row('b', 60)], ['a'], 100);
  assert.deepEqual(remove, ['a']);
  assert.deepEqual(Object.keys(doc.items), ['b']);
  assert.equal(doc.dels.b, undefined);
});

test('サーバーの再生情報（src）は端末の行で上書きされても残る', () => {
  const remote = { v: 1, items: { a: row('a', 10, { src: [{ u: 'https://x/', p: 1 }] }) }, dels: {} };
  const { doc } = mergeFavs(remote, [row('a', 10, { title: '新' })], ['a'], 100);
  assert.equal(doc.items.a.title, '新');
  assert.deepEqual(doc.items.a.src, [{ u: 'https://x/', p: 1 }]);
});

test('古い墓標は捨てる', () => {
  const remote = { v: 1, items: {}, dels: { a: 1 } };
  const { doc } = mergeFavs(remote, [], [], 1 + 181 * 86400000);
  assert.deepEqual(doc.dels, {});
});
