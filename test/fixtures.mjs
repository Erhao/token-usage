export const rawUsage = () => ({
  plan_type: 'prolite', user_id: 'must-not-be-stored', email: 'private@example.test',
  rate_limit: { allowed: true, limit_reached: false, primary_window: { used_percent: 10, limit_window_seconds: 604800, reset_at: Math.floor(Date.now() / 1000) + 518400 }, secondary_window: null },
  credits: { balance: '0', unlimited: false }, additional_rate_limits: null,
  rate_limit_reset_credits: { available_count: 2 },
});
export const session = (id = 'user-a') => ({ accessToken: 'private-test-token', user: { id, email: `${id}@example.test` } });
export const rawResetCards = () => ({ available_count: 2, credits: [
  { id: 'fixture-card-a', title: 'Full reset', reset_type: 'codex_rate_limits', status: 'available', is_supported_by_plan: true, granted_at: new Date(Date.now() - 86400000).toISOString(), expires_at: new Date(Date.now() + 18000000).toISOString(), redeem_started_at: null, redeemed_at: null },
  { id: 'fixture-card-b', title: 'Full reset', reset_type: 'codex_rate_limits', status: 'available', is_supported_by_plan: true, granted_at: new Date().toISOString(), expires_at: new Date(Date.now() + 604800000).toISOString(), redeem_started_at: null, redeemed_at: null },
] });
export const rawAntigravityProfile = ({ email = 'ag-user@gmail.com', planId = 'pro', planName = 'AI Pro' } = {}) => (
  [email, [planId, planName]]
);
export const rawAntigravityUsage = ({
  geminiFiveHour = 0.64,
  geminiWeekly = 0.88,
  claudeFiveHour = 0.72,
  claudeWeekly = 0.9,
  claudeReset = null,
} = {}) => {
  const nowSec = Math.floor(Date.now() / 1000);
  return [[[[
    // top-level buckets (unused when groups exist)
  ], [
    [
      [
        ['gemini-5h', 'Five Hour', '5h', geminiFiveHour, null, [String(nowSec + 7200), 0], null, false],
        ['gemini-weekly', 'Weekly', 'weekly', geminiWeekly, null, [String(nowSec + 3 * 86400), 0], null, false],
      ],
      'Gemini Models',
    ],
    [
      [
        ['3p-5h', 'Five Hour', '5h', claudeFiveHour, null, claudeReset, null, false],
        ['3p-weekly', 'Weekly', 'weekly', claudeWeekly, null, [String(nowSec + 5 * 86400), 0], null, false],
      ],
      'Claude and GPT models',
    ],
  ]]]];
};
export const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });
export const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
