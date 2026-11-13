// Presentation accepts normalized millisecond timestamps only. Never infer
// that an unreported deadline means a reset card is valid forever.
export function resetCardPresentation(card, now = Date.now()) {
  const labels = { available: '可用', consumed: '已使用', expired: '已过期', revoked: '已失效', unknown: '状态待确认' };
  const available = card.status === 'available';
  const expiredLocally = available && card.expiresAt != null && card.expiresAt <= now;
  const remaining = card.expiresAt == null ? null : card.expiresAt - now;
  const redeemPending = available && card.redeemStartedAt != null && card.redeemedAt == null;
  const redeemedPending = available && card.redeemedAt != null;
  const canUse = available && card.supportedByPlan !== false && !redeemPending && !redeemedPending;
  let countdown = '';
  if (canUse && remaining > 0) {
    if (remaining < 60000) countdown = '不足 1 分钟';
    else if (remaining < 3600000) countdown = `剩余 ${Math.ceil(remaining / 60000)} 分钟`;
    else if (remaining < 86400000) countdown = `剩余 ${Math.ceil(remaining / 3600000)} 小时`;
    else countdown = `剩余 ${Math.floor(remaining / 86400000)} 天`;
  }
  return {
    title: card.title || '额度重置卡',
    status: redeemedPending ? '已兑换，待确认' : redeemPending ? '已发起，待确认' : expiredLocally ? '到期待确认'
      : available && card.supportedByPlan === false ? '当前套餐不适用' : Object.hasOwn(labels, card.status) ? labels[card.status] : labels.unknown,
    deadlineLabel: card.expiresAt == null ? '未注明到期时间' : expiredLocally ? '到期时间已过，待更新' : '到期于',
    countdown,
    urgent: canUse && remaining > 0 && remaining <= 86400000,
    historical: !available,
  };
}
