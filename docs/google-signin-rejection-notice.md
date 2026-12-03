# Web2Term 的 Google 登录受限提示

2026-12-03 查阅 Google 账号帮助和 Microsoft Windows 桌面界面规范。

## 依据

- Google 说明，嵌入其他应用的浏览器可能被阻止登录，并建议使用受支持的浏览器。Web2Term 的历史探针有过首次被拒、后续登录成功的记录，重试成功率和重启效果仍待验证。 [Google 账号帮助](https://support.google.com/accounts/answer/7675428?co=GENIE.Platform%3DDesktop&hl=zh-Hans) · [AI Studio 登录拒绝记录](aistudio-google-signin-rejection.md#为什么有时能进去)
- Windows 的错误文案规范建议先用简短、平实的语言交代状态，再给出用户能执行的下一步。InfoBar 规范把内嵌提示用于需要在一段时间内可见、同时允许用户继续操作的状态。 [Windows 错误文案规范](https://learn.microsoft.com/en-us/windows/apps/design/style/writing-style#error-messages) · [Windows InfoBar 规范](https://learn.microsoft.com/en-us/windows/apps/develop/ui/controls/infobar)

## Web2Term 采用的方式

当前原始网页视图到达 Google 登录拒绝页（如 `https://accounts.google.com/v3/signin/rejected`）时，在地址栏下方、Google 网页上方显示一条 Web2Term 提示。用户可以直接操作下方的 Google 页面，或点提示条上的「重新登录」返回当前平台首页。离开拒绝页后收起提示。地址栏下的具体位置和琥珀色样式是 Web2Term 的界面选择。

> **Google 登录受限。**
>
> 如果重试几次仍被拒，退出并重新打开 Web2Term 后再试。

「重新登录」由 Web2Term 提供，所以 Google 网页暂未显示时仍可使用。此时网页位置显示「Google 登录页暂未显示」。文案提供重新打开应用作为后续可尝试的步骤，登录结果仍由 Google 决定。 [Google 账号帮助](https://support.google.com/accounts/answer/7675428?co=GENIE.Platform%3DDesktop&hl=zh-Hans)
