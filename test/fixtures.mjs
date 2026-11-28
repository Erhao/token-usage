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
export const rawGeminiUsage = ({ fiveHourUsed = 0.36, weeklyUsed = 0.12, tier = 'TIER1', overage = false } = {}) => ([
  {
    data: {
      viewer: {
        status: { featureGates: { canSeeUsageLimits: true } },
        rpcs: {
          id: 'ViewerRpcs__viewer_rpcs_v1',
          getUsageInfo: {
            subscriptionTier: tier,
            useOverageAiCredits: overage,
            advancedSettings: null,
            pools: [
              { poolType: 'GXU_WEEKLY', percentageUsed: weeklyUsed, gxu: { windowRefreshesAt: new Date(Date.now() + 3 * 86400000).toISOString() } },
              { poolType: 'GXU_FIVE_HOURLY', percentageUsed: fiveHourUsed, gxu: { windowRefreshesAt: new Date(Date.now() + 2 * 3600000).toISOString() } },
            ],
          },
        },
        if_extra_usage_enabled: {
          rpcs: {
            getUsageInfo: {
              useOverageAiCredits: overage,
              pools: [
                { poolType: 'GXU_FIVE_HOURLY', remainingCredits: '1536' },
                { poolType: 'GXU_WEEKLY', remainingCredits: '42577' },
              ],
            },
          },
        },
      },
    },
    path: [],
  },
]);
export const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });
export const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
