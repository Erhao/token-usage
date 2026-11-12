# 界面与验证记录

2026-11-12。采用 design-taste-frontend 的 App screen 流程。

- 方向：Achromatic ledger；seed `1343136405`，无重抽。该风格适合几秒钟看一眼的额度工具。
- 面板问题：当前套餐还剩多少额度、什么时候恢复、这个数是否可信。
- 主体：额度窗口及剩余比例；辅助：重置时间、最后成功时间、身份遮蔽、失败后的恢复操作。
- 特征：主次额度取较低值显示在工具栏；数据过期时用 `!` 代替旧百分比。
- 不绘制虚构历史曲线，不填充未返回的额度值，不将零余额写成缺失。
- UI 选型：本项目是独立 Manifest V3 小型面板，使用原生按钮、select、checkbox、details 和标准 ARIA。无需引入完整 React / Vue 业务组件运行时。
  对照了候选 Mantine 的 [Button](https://mantine.dev/core/button/) 和 [Select](https://mantine.dev/core/select/) 官方示例；本项目没有 React 运行时，少量原生表单控件已经覆盖所需交互，因此未引入该库。
- 字体：本地打包 Geist（附 SIL OFL 许可证），中文回退到系统无衬线。无外部字体、照片或图片依赖。
- 视觉标识为自绘的三根额度柱，不使用 OpenAI 商标。

## 检查

`lint.mjs --app extension`：0 FAIL、0 WARN。

`inspect.mjs --app ... --widths 320,380,480`：0 FAIL、0 WARN。
选这三个宽度是因为产物为 380px 浏览器弹出面板，宽屏不会扩展为后台工作台。
已查看三个尺寸的截图。页面标题保持一行，边距一致，主百分比易读；数字使用 tabular-nums。
真实扩展浏览器测试还检查了 320px 无横向溢出、暗色界面与错误状态。

最后一轮主观复核：设计 7.5、可用性 8、创意 7、内容 8；加权约 7.6/10。
仍有限制：复杂账户 / 工作区没有独立选择界面，设置页较长，浏览器 popup 高度不足时需滚动。
没有图片、动画或第三方统计证明需要替换。界面预览与自动化使用明确标注的示例数据；
正式扩展只渲染接口返回值，不包含预览脚本。

## 测试边界

真实 Chromium 已加载 Manifest V3 产物，使用隔离 HTTPS 测试服务及合成 Secure / HttpOnly / SameSite=Lax Cookie，
验证没有 ChatGPT 标签页时，扩展后台可附带登录 Cookie 请求 session，再使用 Bearer 且不带 Cookie 请求 usage。
测试服务证书的忽略设置只作用于隔离测试进程，正式扩展和 updater 不关闭证书校验。

数据层还经 Agent Bridge Lens 在用户真实登录页面运行成功。
尚未在用户已安装的插件中完成真实账号、完全关闭 ChatGPT 页面后的线上端到端验证；
不能据合成 Cookie 测试保证所有企业策略、第三方 Cookie 限制及线上风控都一致。
Chrome 对 host permissions 与 SameSite 的说明见[官方文档](https://developer.chrome.com/docs/extensions/develop/concepts/storage-and-cookies)。

更新 / 回滚测试实际替换临时安装目录并由 Chromium 重新加载，确认扩展 ID 和偏好保留。
GitHub 发布 workflow 已配置，工作流本身和公开 Release 下载需要首次远端发布后再验证。
