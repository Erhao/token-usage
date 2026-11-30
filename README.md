# Token Usage

Chrome / Edge 浏览器插件：在工具栏查看 ChatGPT 和 Antigravity 的套餐剩余额度，打开面板查看统计窗口、重置时间、Credits 和数据更新时间。支持后台轮询，不需要一直打开 Usage 页面。

这是独立工具，使用 ChatGPT 与 Antigravity 网页的内部只读接口，与 OpenAI / Google 无隶属关系。它显示套餐限额，**不是普通聊天的 token 总量**，也不是 API Platform 的账单。

## Antigravity 网页额度

直接复用当前浏览器已登录的 [Antigravity Remote](https://antigravity.google.com/remote?settingsOpen=true&settingsScreen=General) 会话读取各模型组的 5 小时、每周剩余额度与恢复时间，**无需安装本地连接器**，也不需要 API Key。

## 安装

### 直接加载

1. 下载发行页的 `token-usage-extension-版本.zip` 并解压到一个长期保留的目录。
2. 打开 `chrome://extensions`（Edge 使用 `edge://extensions`），开启开发者模式。
3. 选择“加载已解压的扩展程序”，选择直接包含 `manifest.json` 的目录。
4. 将 Token Usage 固定到工具栏，点击图标，再点“连接 ChatGPT 账号”。
5. 如提示登录，打开 ChatGPT 官网完成登录或验证，再回来点“重新连接”。无需 API Key、手动复制令牌或运行 Bridge。

开发者也可直接加载本仓库的 `extension/`，该目录就是完整扩展，不需要构建。

### 使用固定目录 updater 安装 / 更新

下载并解压 `token-usage-updater.zip`，保留这个工具文件夹。需要 Node.js 20+ 和系统 curl，不需要 `npm install`。

- Windows：双击 `update-extension.cmd`。
- macOS：双击 `update-extension.command`；无法执行时，在终端运行 `sh update-extension.command`。
- Linux：运行 `sh update-extension.sh`。

第一次运行时，已安装用户填写扩展详情中“加载路径”所示的**原目录**；新用户直接回车，默认使用 `~/.token-usage/extension`。
以后运行 updater 会自动查询 GitHub 最新正式版、下载、校验 SHA256、替换同一目录，并保留上一版。

**更新后在扩展管理页点击原插件的“重新加载”，再重新打开面板。不要删除旧扩展或把新目录重新导入。** 这样原扩展 ID、连接偏好和刷新设置会保留。
Chrome 不允许未上架的扩展自行替换安装文件或跳过用户的重新加载步骤。

```sh
node update-extension.mjs --dir "原扩展目录"
node update-extension.mjs --check
node update-extension.mjs --rollback
node update-extension.mjs --proxy http://127.0.0.1:7897
node update-extension.mjs --help
```

代理支持 HTTP / HTTPS / SOCKS5，支持环境变量、记住显式配置以及 macOS 系统手动代理。
下载失败或校验失败不替换原版本；中断后的恢复和锁文件处理见 [updater 详细说明](scripts/update/README.txt)。
updater 的在线下载依赖仓库已有公开 GitHub Release；仅配置 workflow 不会自动产生首个发布。
私有仓库无凭证访问、尚未发布、附件缺失等情况会给出说明。它不会更新自身或安装 Node / curl。

## 使用与异常恢复

- 默认每分钟读取一次，可改为 2 / 5 / 10 分钟，或暂停自动刷新。暂停后仅主动点击“刷新”才发起新读取。
- 工具栏显示主额度窗口中最低的剩余百分比，10% 及以下时使用警示色；其他功能额度分别列在面板中。
- 窗口时长来自接口，不把主窗口写死为 5 小时。支持每周窗口、主次窗口、其他额度和代码审查额度。
- 重置卡区域支持可用数量、逐张卡片的类型 / 状态 / 到期时间、临期提示和官网查看入口。明细单独处理失败与限流，不影响套餐额度；未提供到期时间时不会显示为永久有效。
- 百分比、余额和重置时间未提供时明确提示；0 是 0，不把缺失数据当作额度耗尽或不限量。
- 重置时间已到而尚未读取成功时，显示“待确认”，不会自动把额度改为 100%。
- 更新失败或数据过期时，工具栏显示 `!`，面板注明上次成功时间；网络失败可保留旧值供参考。
- 登录失效、权限撤销时清除旧额度。每次读取重新获取 session；检测到账号变更，先清掉旧账号数据。
- 请求超时为 12 秒；401 最多重新获取 session 一次；429 遵守 Retry-After，并且不允许连续点击绕过等待。
- 断网 / 超时 / 5xx 会逐步延长重试间隔；需要登录、验证或接口变化时降低请求频率。
- 浏览器休眠可能推迟刷新；浏览器关闭时不更新。扩展启动时恢复 alarm；被中断的 loading 状态可恢复。
- 清除缓存或断开连接后，仍在途中的请求不能将旧数据写回。快速点击与定时刷新合并为一次请求。

**登录后仍无法读取：** 确认扩展被允许访问 chatgpt.com，先在官网完成安全验证，并确认浏览器没有阻止本站登录 Cookie。浏览器策略、站点风控或网页内部接口变更可能导致读取失败；插件会说明当前状态，仍可通过“在官网查看”访问官方数据。不要反复复制或提交 access token。

支持当前浏览器默认登录会话。当前版本**不提供多账号列表或团队工作区选择**，不在无痕窗口运行；切换账号后的下一次读取会重新识别账号。团队工作区的归属与额度以官网为准。只读快照可能存在服务端统计延迟。

## 隐私与权限

扩展申请 `storage`、`alarms`、`cookies`、`declarativeNetRequestWithHostAccess`，以及 `chatgpt.com`、`antigravity.google.com` 与 `aicode.clients6.google.com` 的站点访问权限。`cookies` 仅用于读取 `antigravity.google.com` 的登录态计算请求签名，`declarativeNetRequestWithHostAccess` 仅用于将 `aicode.clients6.google.com` 的 Antigravity 用量接口 `Origin`/`Referer` 设为 `https://antigravity.google.com`。
不申请 `nativeMessaging`、`debugger`、全站访问或浏览历史权限，不注入其他网页，不连接自建服务器。

每次读取在后台内存中获取并使用 access token，不将完整 session、令牌、密码或 Cookie 写入 storage、日志、诊断输出或下载文件。
本机仅缓存额度、重置卡展示信息、遮蔽后的邮箱、账号不可逆指纹和插件偏好；不缓存重置卡 ID，不使用 Chrome 同步存储。
断开连接会清除额度缓存，但不退出 ChatGPT、不修改套餐、不购买 Credits、不消耗额度重置次数。

没有公开的稳定 `wham/usage` HTTP 接口契约，升级后可能需要适配。
初始实测记录和鉴权有效期见 [接口调研](docs/investigation.md)。

## 开发与验证

开发及 CI 使用 Node.js 24（standalone updater 仍只需 Node.js 20+）。Node 22 的测试运行器存在非 ASCII 日志解析问题，可能把中文 updater 日志误判为测试传输失败。

```sh
npm ci --ignore-scripts
npm run check
npm test
npx playwright install chromium
npm run test:browser
npm run package
```

- 数据与调度测试覆盖真实响应形状、空额度、多个窗口、身份切换、并发、断开连接竞态、存储失败、权限、时钟修正与重试。
- updater 测试覆盖代理、CONNECT / SOCKS5、证书校验、限流、重试、下载中断、校验失败、危险 ZIP、安装身份、并发锁、替换失败恢复和回滚。
- 浏览器测试加载真正的 Manifest V3 扩展，验证工具栏、各种错误和恢复提示、320px 布局、深色主题、敏感信息不落盘，以及 updater 更新 / 回滚后保留实际扩展 ID 和设置。
- 浏览器自动化使用合成会话与受控服务响应，测试凭证没有真实账号权限；不能替代全部账号、企业浏览器政策及线上风控的验证。
- 新数据模块另经 Agent Bridge Lens 在用户真实 ChatGPT 页面运行成功；这与直接访问线上接口的扩展后台端到端验证是两项不同的检查。

Ubuntu 新版本尚未被 Playwright 识别时，可使用 `PLAYWRIGHT_HOST_PLATFORM_OVERRIDE=ubuntu24.04-x64` 安装 / 运行测试。可通过 `TU_CHROMIUM_EXECUTABLE` 指定支持扩展加载的 Chromium；不要用禁用该功能的正式版 Chrome 替代。

本机视觉预览（明确标注示例数据，不会进入发布包）：

```sh
node scripts/preview.mjs
# http://127.0.0.1:8196/extension/preview.html
```

## 发布

`.github/workflows/ci.yml` 在 main / PR 上检查并生成 Actions 制品。
发布 workflow 仅在推送 `extension-v版本` 标签时运行，核对 package / manifest / tag 版本一致，通过测试后生成 GitHub Release：

- `token-usage-extension-版本.zip` 与 `.sha256`
- `token-usage-updater.zip` 与 `.sha256`

更新 `package.json`、`package-lock.json` 与 `extension/manifest.json` 中的版本，再按发布流程创建标签。仓库地址固定为 `Erhao/token-usage`，updater 仅从该仓库的正式 Release 获取安装包，不执行远程脚本。

依赖与参考代码说明见 [NOTICE](NOTICE.md)。
