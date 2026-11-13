import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resetCardPresentation } from '../extension/reset-card-view.mjs';
const now = Date.UTC(2026, 10, 13);
test('deadline urgency, not colour alone, explains a reset card that expires today', () => {
  const card = { status: 'available', title: '全量重置卡', expiresAt: now + 3600000 };
  const p = resetCardPresentation(card, now);
  assert.equal(p.urgent, true); assert.equal(p.countdown, '剩余 1 小时'); assert.equal(p.status, '可用');
});
test('missing expiry is not presented as a permanent reset', () => {
  assert.equal(resetCardPresentation({ status: 'available', expiresAt: null }, now).deadlineLabel, '未注明到期时间');
});
test('a passed deadline is not treated as a usable card or silently subtracted from server count', () => {
  const p = resetCardPresentation({ status: 'available', expiresAt: now - 1 }, now);
  assert.equal(p.status, '到期待确认'); assert.equal(p.countdown, ''); assert.equal(p.urgent, false);
});
test('consumed and expired cards retain their server status; unknown status is honest', () => {
  assert.equal(resetCardPresentation({ status: 'consumed' }, now).status, '已使用');
  assert.equal(resetCardPresentation({ status: 'expired' }, now).status, '已过期');
  assert.equal(resetCardPresentation({ status: 'unknown' }, now).status, '状态待确认');
});
test('an unsupported or redeeming card is not advertised as usable', () => {
  const card = { status: 'available', expiresAt: now + 3600000 };
  const unsupported = resetCardPresentation({ ...card, supportedByPlan: false }, now);
  assert.equal(unsupported.status, '当前套餐不适用'); assert.equal(unsupported.urgent, false);
  const pending = resetCardPresentation({ ...card, redeemStartedAt: now - 1000, redeemedAt: null }, now);
  assert.equal(pending.status, '已发起，待确认'); assert.equal(pending.countdown, '');
  assert.equal(resetCardPresentation({ ...card, redeemedAt: now - 1000 }, now).status, '已兑换，待确认');
});
