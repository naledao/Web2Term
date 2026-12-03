# Web2Term v0.1.256 的 AI Studio 登录拒绝

2026-12-03 查阅 Google 官方文档、公开问题和 Web2Term `v0.1.256` 源码与历史探针记录。

## 截图能确认什么

`accounts.google.com/v3/signin/rejected` 和「此浏览器或应用可能不安全」指向 Google 账号的登录拒绝页，`aistudio.google.com/prompts/new_chat` 是登录后的返回目标。Google 账号帮助明确列出嵌入其他应用的浏览器和受软件自动控制的浏览器，称 Google 可能阻止通过这些环境登录。Google OAuth 2.0 政策也禁止把授权请求交给开发者可控制的嵌入式浏览器。截图能定位到 Google 登录环节，无法识别这一次命中了哪项检查。 [Google 账号帮助](https://support.google.com/accounts/answer/7675428?co=GENIE.Platform%3DDesktop&hl=zh-Hans) · [Google OAuth 2.0 政策](https://developers.google.com/identity/protocols/oauth2/policies)

## 为什么有时能进去

- **已有会话可以直接使用。** v0.1.256 在 Electron `WebContentsView` 里加载 AI Studio，默认使用持久分区 `persist:aistudio`，新增账号各用独立分区。分区里仍有有效登录态时，可以直接打开对话页。分区没有有效会话、或 Google 要求重新验证时，才需要再次经过账号登录页。直接进了对话页只说明当时的会话可用。 [嵌入视图](https://github.com/naledao/Web2Term/blob/v0.1.256/src/main/embed.ts#L678-L694) · [AI Studio 平台配置](https://github.com/naledao/Web2Term/blob/v0.1.256/src/shared/platforms.ts#L1638-L1646) · [账号分区配置](https://github.com/naledao/Web2Term/blob/v0.1.256/src/main/platform-accounts.ts#L32-L40) · [Electron Session 文档](https://www.electronjs.org/docs/latest/api/session#sessionfrompartitionpartition-options)
- **全新认证也有过成功。** 仓库 2026-12-02 的 AI Studio 探针笔记记载，测试使用原先没有 Google 登录态的 `persist:gemini` 分区，期间第一次登录被拒，随后完成登录。第一次被拒时，请求头的 User-Agent 显示 Firefox，页面脚本读到的 User-Agent 仍显示 Chrome。v0.1.256 的代码也明确记录了进入认证域名的重定向可能保留上一页的脚本可见身份。这是已有的本地线索。笔记未给出排除其他变量的登录对照，也没有这次截图对应的请求记录，无法据此确认 Google 的触发条件。 [探针历史记录](https://github.com/naledao/Web2Term/blob/v0.1.256/tools/diag/aistudio-focus-probe.md#L40-L62) · [重定向处理](https://github.com/naledao/Web2Term/blob/v0.1.256/src/main/embed.ts#L746-L790)

## 公开报告

- **同一拒绝路径和提示，Electron 应用。** 2026 年 7 月，Orca 用户报告应用内浏览器进入 `accounts.google.com/v3/signin/rejected`。报告者在不同浏览器身份配置下观察到拒绝和完整的新登录成功。结果来自 Orca 的特定测试环境。另一个 Electron 项目在 2025 年也收到相同提示的报告。 [Orca #11518](https://github.com/stablyai/orca/issues/11518) · [electron-browser-shell #164](https://github.com/samuelmaddock/electron-browser-shell/issues/164)
- **同一目标和提示，Google AI Studio。** 2026 年 9 月，一名开发者报告，已登录的普通 Chrome 可使用 AI Studio，而受 Playwright 控制、使用全新配置的 Edge 在新登录时出现相同提示。该帖的另一个现象是登录后的生成 403，应与登录拒绝分别看。 [Google AI Developers Forum](https://discuss.ai.google.dev/t/gemini-3-1-flash-tts-preview-assisted-run-returns-http-403/183088)
- **明确有时被拒，其他桌面浏览器。** 2026 年 4 月，Helium 的 Windows 用户报告 Google 账号会掉线，重新登录时有时出现同一提示。这个报告说明同一提示可以间歇出现，无法据此确认 Web2Term 的触发条件。 [Helium #1399](https://github.com/imputnet/helium/issues/1399)

在 Web2Term 的公开 GitHub Issues 中查找 `AI Studio`、`aistudio` 和「不安全」，未找到专门针对 v0.1.256 这一现象的公开问题。 [Web2Term Issues](https://github.com/naledao/Web2Term/issues)
