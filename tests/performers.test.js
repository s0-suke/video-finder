import test from 'node:test';
import assert from 'node:assert/strict';
import { nameCandidates, pickPerformer, isNameTag } from '../js/performers-core.js';

test('タイトルから人名の候補を抜き出す', () => {
  const c = nameCandidates('Sean Ford with Jordan Stark');
  assert.ok(c.includes('Sean Ford') && c.includes('Jordan Stark'));
  assert.ok(nameCandidates('Paddy O’Brian poolside orgy').includes('Paddy O’Brian'));
  assert.ok(nameCandidates('Troye Jacobs gives Zayne Bright’s friend').includes('Zayne Bright'));
  assert.deepEqual(nameCandidates('hung guy shows off'), []);
});

test('名前が完全に一致する男性だけを採る', () => {
  const list = [
    { _id: 1, name: 'Sean Ford', extras: { gender: 'Female' } },
    { _id: 2, name: 'Sean Ford Jr', extras: { gender: 'Male' } },
    { _id: 3, name: 'sean ford', slug: 's', thumbnail: 't', extras: { gender: 'Male' } },
  ];
  assert.deepEqual(pickPerformer('Sean Ford', list), { id: 3, name: 'sean ford', slug: 's', photo: 't' });
  assert.equal(pickPerformer('Jordan Stark', list), null);
});

test('isNameTag: 2〜3 語の人名の形だけ（1 語のジャンル名は使わない）', () => {
  assert.ok(isNameTag('Brock Magnus'));
  assert.ok(isNameTag('PJ Knox'));
  assert.ok(!isNameTag('Anal'));
  assert.ok(!isNameTag('Young/Twink'));
});
