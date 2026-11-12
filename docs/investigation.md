> 这是实现前的接口调研记录；当前安装与功能说明请看项目根目录 README。

# ChatGPT plan usage 调研

2026-11-12，通过 Agent Bridge Lens 连接用户已登录的 Chrome，对
`https://chatgpt.com/settings/usage?tab=overview` 做只读检查。

## 已实测的网页内部接口

```http
GET https://chatgpt.com/api/auth/session
Cookie: <由浏览器自动附带>
```

读取响应中的 `accessToken`，仅在内存中用于下一次请求：

```http
GET https://chatgpt.com/backend-api/wham/usage
Authorization: Bearer <accessToken>
```

验证结果：

| 调用方式 | 结果 |
| --- | --- |
| usage 仅携带 Cookie，无 Authorization | HTTP 401 |
| session 获取令牌后，usage 携带 Bearer 和 Cookie | HTTP 200 |
| session 获取令牌后，usage 携带 Bearer，credentials: omit | HTTP 200 |

最后一次探测：`plan_type = prolite`，主窗口为 604800 秒（7 天），
`used_percent = 10`，即剩余 90%；重置时间为
2026-11-18 14:39:27（Asia/Shanghai），credits 余额为 0。
这些数值是当时的快照，不能作为当前值或测试固定值。
页面此前显示剩余 91%，说明页面旧快照和随后接口读取可能不同。

主要字段：

| 字段 | 含义 |
| --- | --- |
| rate_limit.primary_window / secondary_window | 主、次统计窗口；可为 null |
| used_percent | 已用百分比；剩余按 100 - used_percent 计算 |
| limit_window_seconds | 窗口时长；不要把 primary 写死为 5 小时 |
| reset_at | 下次重置的 Unix 秒时间戳 |
| credits | credits 余额及相关状态 |
| additional_rate_limits | 其他额度分组；本账号返回 null |
| rate_limit_reset_credits | 可用额度重置次数；本次为 2 |

页面文字明确说明 Plan limits 在 Codex、Work、Workspace Agents 和
ChatGPT for Excel 之间共享，普通 Chat conversations 不包含在内。
不能将这个额度百分比称为所有 ChatGPT 对话的 token 总数。

同页还观察到 `/backend-api/wham/usage/chatpass/apps` 和
`/backend-api/wham/rate-limit-reset-credits` 请求。
本次未读取它们的响应契约，也未执行任何购买、充值或使用重置操作。

## 公开支持的替代接口

OpenAI Docs 的 [Codex App Server 文档](https://learn.chatgpt.com/docs/app-server)
公开记录了 JSON-RPC 方法 `account/rateLimits/read`，返回用量百分比、
窗口和重置时间，以及 `account/rateLimits/updated` 通知。
这提供了经文档支持的本机集成路线；它不是网页 HTTP 接口，
通常需要运行 Codex app-server 和使用对应登录账号。
本次没有调用该路线，不能保证它与浏览器当前账号相同。

同一文档的 `account/usage/read` 用于 token 活动摘要，与配额剩余百分比
是不同数据。官方 [用量说明](https://learn.chatgpt.com/docs/pricing)
也提供 Usage dashboard 和 CLI `/status` 两种查看入口。

网页 `wham/usage` 是已观察并验证的内部接口；未找到其公开受支持的 HTTP
API 契约。API Platform 组织账单不能直接代替这里的个人套餐额度。

## Access token 有效期实测

2026-11-12 14:51（Asia/Shanghai）再次请求 session，仅在浏览器内解析
access token 的 JWT `iat` / `exp`，未输出或落盘令牌。

| 项目 | 本次结果（Asia/Shanghai） |
| --- | --- |
| iat 签发时间 | 2026-11-07 10:22:57 |
| exp 到期时间 | 2026-11-17 10:22:57 |
| exp - iat | 864000 秒，即 10 天 |
| 检查时剩余 | 约 4 天 19 小时 31 分 |
| session.expires | 2027-02-10 14:51:58 |

JWT 声明的到期时间不是保证可用时长，退出登录、撤销或服务端策略可使其
提前失效。上述 10 天只是本次令牌的实测值，不能写死为所有用户的固定期限。
`session.expires` 是会话到期字段，与 access token 的 `exp` 不同，
也不能据此保证插件一定能够自动续期；本次未验证令牌到期后的刷新流程。

## 浏览器插件实现方向

推荐先做 Chrome / Edge Manifest V3 插件：

1. 后台 service worker 获取登录 session，随后请求 usage；凭证只保留在
   本次函数调用内，不存入 storage，不经过自建服务器。
2. 工具栏 badge 显示剩余百分比，popup 显示各窗口、重置时间和最后成功
   更新时间。仅缓存脱敏后的用量，不缓存登录 session。
3. 用 alarms 每 60 秒尝试更新，用户打开 popup 时刷新；合并并发请求。
   浏览器休眠时刷新可能延后，这属于轮询近实时，不是服务器实时推送。
4. 401 提示重新登录，429 按 Retry-After 或退避等待；失败时明确显示
   缓存过期，不能把上次成功值标为实时。
5. 仅申请 `https://chatgpt.com/*` 的 host 权限和所需的 alarms / storage。
   首版不需要 cookies、debugger 或全站权限。

**尚待实际扩展环境验证**：service worker 对 session 的跨域请求、
浏览器 Cookie / SameSite 策略、站点风控、完全关闭 ChatGPT 标签页后的
读取，以及多账号和工作区选择。这次页面内的 HTTP 200 不能替代这些测试。
因此目前可以确认数据层可直接读取，尚未交付或验证无页面运行的完整插件。
若扩展后台无法取得 session，可再评估站点内读取或本机 app-server，
不预设无页面方案已经可用。

[`src/plan-usage.mjs`](src/plan-usage.mjs) 是最小只读探测模块，已经通过 Lens
在真实页面执行；仅返回插件需要的字段，不输出 token、邮箱或账号 ID。
它是数据层起点，还不包含 manifest、后台调度或 popup。
