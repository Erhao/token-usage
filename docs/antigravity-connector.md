# Antigravity 连接器

Antigravity 的基础额度独立于 Gemini 网页版。插件新增独立标签，显示 Gemini 模型组及 Claude/GPT 模型组的 5 小时、每周额度；同组模型共享额度。切换组内模型不会避开同组限额。

## 安装

1. 更新插件到 0.4.0，在扩展管理页重新加载，并允许新增的 nativeMessaging 权限。
2. 下载 `token-usage-antigravity-connector.zip`，解压。需要 Node.js 20+、curl，以及已登录的 Antigravity 文件凭据。
3. 在解压目录打开终端，复制插件 Antigravity 标签「安装本地连接器」中的命令：

   `node scripts/native/install.mjs --extension-id 你的32位扩展ID`

4. 回到插件，点击「连接本机账号」。首次安装连接器后必要时重新启动浏览器。

安装器会查找 T3 Code 管理的 Antigravity 文件登录，以及 `~/.gemini/antigravity`、`~/.gemini/antigravity-cli` 中的文件登录。如果找到多个文件，不会猜账号：请添加 `--token-file /绝对路径/antigravity-oauth-token` 指定文件。参数是文件路径，不是令牌内容。

支持 Chrome、Edge、Chromium 的标准用户配置位置，安装器包含 Linux、macOS、Windows 分支；本次线上实测为 Linux + T3 Code 文件登录。仅存在于系统钥匙串的凭据暂不支持。非标准浏览器配置路径需自行注册 Native Messaging manifest。

## 登录有效期与安全

连接器每次读取原客户端的登录文件，不复制令牌，不自行刷新或修改 OAuth 凭据。原客户端更新该文件后，下次读取自动使用新令牌。令牌过期时插件显示登录失效并清除旧额度；需在原 Antigravity / T3 Code 客户端重新认证或刷新登录，不能保证原客户端长期关闭时持续监控。

连接器直接读取 Google 的 `retrieveUserQuotaSummary` 内部接口，不发模型请求，不消耗生成额度。接口和客户端标识可能变化；失败时不会回退到 Gemini 网页百分比，也不会把缺失值当成 100%。

插件只接收额度、重置时间、不可逆账号指纹和遮蔽后的邮箱。凭据仅由连接器在内存中读取，传给 Google；不传给浏览器、GitHub 或其他服务器。curl 从标准输入接收鉴权头，不将其放入进程参数。沿用系统代理环境设置。

连接器安装到 `~/.token-usage/antigravity-connector`，仅允许安装时指定的扩展 ID。断开按钮只清除插件缓存，不注销原客户端。更新连接器需下载新版并重新运行同一安装命令。

## 数据解释

- 0% 是额度耗尽；未提供或异常的百分比会报错，不伪造数值。
- 未开始使用的额度可能没有重置时间，显示「重置时间未提供」。
- 某一组限额用尽，不代表另一组也用尽；工具栏默认显示所有已连接服务中最低的已知剩余值。
- 重置时间到达后显示待确认，必须重新读取成功才更新额度。

官方说明：https://antigravity.google/docs/cli/commands/usage
