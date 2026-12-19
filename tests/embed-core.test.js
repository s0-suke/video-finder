import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scriptPlayerOf } from '../js/embed-core.js';

test('scriptPlayerOf: 16 進の id から hqq.tv の埋め込み URL を作る', () => {
  assert.equal(scriptPlayerOf('07b02207602203a02207a03805706e05204d07105a07805707506202207d'), 'https://hqq.tv/e/z8WnRMqZxWub');
});

test('scriptPlayerOf: 関係ない id や壊れた値は null', () => {
  for (const id of [null, '', 'content', '07b07d', '07b022076022', '07b0220760220300zz07d', '07b02207602203a02203c02207d']) {
    assert.equal(scriptPlayerOf(id), null, String(id));
  }
});
