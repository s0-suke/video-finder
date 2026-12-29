import test from 'node:test';
import assert from 'node:assert/strict';
import { nameMatcher, nameIndex, overseasNames, normName } from '../js/actor-match-core.js';

test('タイトルに名前がある動画を紐付ける', () => {
  const m = nameMatcher(['五十嵐裕也']);
  assert.ok(m(['【五十嵐裕也】ナマ専用穴part3']));
  assert.ok(!m(['五十嵐の部屋']));
});

test('カタカナ・英字は、別の言葉の一部には当てない', () => {
  assert.ok(!nameMatcher(['バキ'])(['腹筋バキバキ陸上部']));
  assert.ok(!nameMatcher(['タクミ'])(['期待の新人タクミ登場']));
  assert.ok(!nameMatcher(['レンジャー'])(['レンジャーズ']));
  assert.ok(nameMatcher(['レンジャー'])(['期待の新人レンジャー登場']));
  assert.ok(nameMatcher(['HIDETO'])(['GUILTY ヒデト -HIDETO-']));
  assert.ok(!nameMatcher(['HIDETO'])(['HIDETOSHI']));
});

test('短い名前は【】かタグのときだけ', () => {
  const m = nameMatcher(['勇気']);
  assert.ok(!m(['勇気を出して']));
  assert.ok(m(['【勇気】初撮り']));
  assert.ok(m(['初撮り'], ['勇気']));
});

test('短い別名と、別の人も使う名前は使わない', () => {
  assert.ok(!nameMatcher(['向理来', 'せと'])(['せと内海の旅']));
  assert.ok(!nameMatcher(['圭吾', 'MAKOTO'])(['MAKOTO COLLECTION'], ['MAKOTO']));
  assert.ok(nameMatcher(['リョウ', '東雲怜弥'])(['東雲怜弥']));
  assert.equal(nameMatcher(['ゴーグルマン'], (n) => n === 'ゴーグルマン'), null);
});

test('海外はタイトルの人名・タグ・照合結果で紐付ける', () => {
  const s = overseasNames(['Sean Ford and Alex Myers'], ['Jake'], ['Leo Louis']);
  for (const n of ['Sean Ford', 'Alex Myers', 'Jake', 'Leo Louis']) assert.ok(s.has(normName(n)), n);
});

test('索引は、全員ぶんをまとめて調べる', () => {
  const find = nameIndex([{ id: 1, names: ['五十嵐裕也'] }, { id: 2, names: ['向理来'] }, { id: 3, names: ['勇気'] }]);
  assert.deepEqual([...find(['五十嵐裕也×向理来'], ['勇気'])].sort(), [1, 2, 3]);
  assert.equal(find(['勇気を出して']).size, 0);
});

test('人名ではない項目は、名前で紐付けない', () => {
  for (const n of ['潮吹き', 'スジ筋', 'サッカー部員', 'ゴリマッチョ', 'ジュノン系']) assert.equal(nameMatcher([n]), null, n);
});
