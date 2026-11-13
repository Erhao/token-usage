# 重置卡明细

此改动补充逐张重置卡的信息，沿用现有 Achromatic ledger 面板样式，不新增组件库或权限。
只查询和显示，不调用重置卡兑换 / 消耗接口；使用操作仍由用户在 ChatGPT 官网完成。

## 数据与交互

- 优先采用 usage 中内嵌的 credit 明细；未提供时读取此前在用量页观察到的
  `GET /backend-api/wham/rate-limit-reset-credits`。
- 数量以服务端返回值为准，不根据可能被截断的明细数组推算余额。
- 明细模型兼容官方 App Server 文档中的 credits / resetType / grantedAt / expiresAt
  契约及对应 snake_case 字段；未知结构仅将卡片明细标记为暂不可用。
- 显示每张卡的标题、状态、到期时间及获得时间（有返回时）；可用卡按到期时间排序。
- 24 小时内到期时给出文字提醒；没有到期字段时显示“未注明到期时间”。
- 本机时间判断到期而服务端状态仍为可用时，显示“到期待确认”，不擅自修改可用总数。
- 先显示三张，更多卡片通过展开列表查看；所有文本均以 textContent 渲染。
- 明细有独立重试状态和 Retry-After 冷却，手动刷新不能绕过限流。
- 同一账号明细更新失败时保留并标注旧明细；账号切换后不复用旧账号卡片。
- 不缓存卡片的 opaque ID，不保存或输出令牌。

官方参考：[Codex App Server：Rate limits / Earned rate-limit resets](https://learn.chatgpt.com/docs/app-server)。
该文档描述的是 App Server 契约，不是网页内部 HTTP 接口的稳定公开契约。

## 验证状态

已完成模拟接口测试与真实 Chromium 扩展测试，覆盖倒计时、缺失到期信息、零卡片、
历史状态、部分失败、服务端限流、账号切换、旧缓存、展开列表与不可信文本。
320 / 380 / 480px 的界面检查为 0 FAIL / 0 WARN，已查看 380px 的完整面板截图。
保留原风格与 seed，无重新抽取设计方向。剩余限制是内容较长时浏览器 popup 需要滚动。

2026-11-13 已通过 Agent Bridge Lens 在真实登录页面核对该 HTTP 接口（HTTP 200），
并在页面中执行插件完整的数据模块，成功得到 ready 状态与逐张卡片明细。
实测字段包括 `credits`、`available_count`、`reset_type`、`is_supported_by_plan`、
`granted_at`、`expires_at`、`redeem_started_at`、`redeemed_at`；日期为带微秒的 ISO 字符串。
已补充当前套餐不适用、兑换已发起但未确认、已兑换待更新等状态的保守提示。
核对后已恢复原会话页面。未导出访问令牌、Cookie 或账号标识，也未消耗重置卡。

这验证了线上数据模块与页面响应；独立安装的用户插件仍可能受浏览器 Cookie 政策及站点风控影响，
相关失败会在面板内给出说明。
