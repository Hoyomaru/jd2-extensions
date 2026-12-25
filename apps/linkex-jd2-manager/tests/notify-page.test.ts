import assert from 'node:assert/strict';
import { test } from 'vitest';
import { pageOfNotice } from '../src/background/notify.ts';

test('通知を押したときに開く場所：失敗は失敗の一覧、JD2 で止まった件はその一覧、新着は見張り', () => {
  assert.equal(pageOfNotice('finished-error'), 'queue-error');
  assert.equal(pageOfNotice('share-error:abc'), 'queue-error');
  assert.equal(pageOfNotice('held'), 'queue-held');
  assert.equal(pageOfNotice('watch:abc'), 'watch');
  assert.equal(pageOfNotice('finished'), undefined);
  assert.equal(pageOfNotice('share:abc'), undefined);
});
