# Web2Term 在 macOS 上实现应用内更新

> 这份调研记录了早期共用 Windows Release 的方案。版本号、下载地址和发版权限以 [macOS 独立发版指南](macos-release.md) 为准。后续接入 Sparkle 时使用独立的 `mac-vX.Y.Z` Release。

2026-12-12 · 调研范围为 Apple Silicon 直装版。依据本仓库 `9db6725`、本地 `mac` 工作区待提交的更新逻辑与发布流程，以及已安装的 Electron 44.5.0、electron-updater 6.8.9 和 electron-builder 26.15.3。下文是实施建议，尚未在 Mac 上做升级验证。[项目依赖](../package-lock.json)

**建议沿用 Windows 的更新界面和 electron-updater。** 启动时和运行期间每 30 分钟自动检查，用户点击下载后显示进度，再点击“重启安装”。Windows 已设置 `autoDownload = false` 和 `autoInstallOnAppQuit = false`，Mac 也应保留用户对流量和重启时机的控制。[现有更新逻辑](../src/main/updater.ts)

## 旧用户为什么还要拖一次应用

旧客户端在 macOS 上只会打开浏览器下载 DMG。即使服务器补齐更新文件，这些客户端也没有调用安装逻辑。另一个限制来自签名。当前 [打包配置](../electron-builder.yml) 的 `identity: '-'` 是 ad hoc 签名，Apple 说明这种签名的代码身份规则只适用于这一次构建。Electron 底层的 Squirrel.Mac 会取出当前应用的身份规则，检验新版及嵌套代码，跨版本更新需要保持兼容的签名身份。[Apple TN3127](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements/) · [Electron 自动更新](https://www.electronjs.org/docs/latest/api/auto-updater#macos) · [Squirrel 签名校验源码](https://github.com/Squirrel/Squirrel.Mac/blob/master/Squirrel/SQRLCodeSignature.m#L71-L122)

第一次发布带更新器的正式签名版 A 时，保留 `Web2Term.dmg`，在官网和安装说明中提供指向该次 Mac Release 的下载链接。旧版使用的 `releases/latest/download/Web2Term.dmg` 在最新 Release 只有 Windows 包时可能失效。用户先彻底退出旧版，将 A 拖入“应用程序”覆盖旧应用，再从那里启动。直接从只读 DMG 运行会被 Squirrel 拒绝更新。下一次发布更高版本 B 时，A 才能演示完整的应用内升级。[旧版下载路径](https://github.com/naledao/Web2Term/blob/9db6725a66ff14d0b96cd18ad73ef41b56b87bc0/src/main/updater.ts) · [安装说明](../build/macos-installation.md) · [Squirrel 只读检查](https://github.com/Squirrel/Squirrel.Mac/blob/master/Squirrel/SQRLUpdater.m#L240-L278)

保持 `Web2Term.app`、现有 Bundle ID、后续发布的 Team ID 及数据目录选择逻辑稳定。应用已优先复用有 `conversations.db` 的新旧目录，无需删除用户数据。迁移时应单独检查会话、设置、钥匙串和登录状态，签名身份改变后 macOS 可能重新请求授权。[应用身份与数据目录](../src/main/app-identity.ts) · [Apple 对身份连续性的说明](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements/)

## 开发者需要准备什么

| 环节 | 作用和建议 |
| --- | --- |
| 正式签名 | 官网和 GitHub 直接分发使用 **Developer ID Application** 证书及私钥。只有制作 PKG 时才另需 Developer ID Installer。Apple Developer Program 标准年费为 99 美元，实际价格按注册地区结算。[Apple 会员费用](https://developer.apple.com/programs/enroll/) · [证书用途](https://www.electron.build/v26/docs/features/code-signing/code-signing-mac/) |
| Apple 公证 | 签名负责验证发布者身份和代码完整性。公证由 Apple 扫描后签发票据，供 Gatekeeper 检查。公开直装版建议两者都做，保留 Hardened Runtime 和安全时间戳。将票据附在应用上也方便离线首次启动。[Apple 公证要求](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution) · [附加票据](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow) |
| 暂时没有证书 | 继续采用自动检查、手动覆盖 DMG。可以改进为应用内下载并展示文件位置。避免引入自行替换正在运行的应用、绕开签名校验或清除隔离标记的更新脚本。[Electron 的签名要求](https://www.electronjs.org/docs/latest/api/auto-updater#macos) |

## Mac 打包与发布

1. 在 `mac` 分支的 `electron-builder.yml` 和 `.github/workflows/macos-release.yml` 中移除强制 ad hoc、关闭证书发现和禁用公证的设置。正式任务通过受保护的 CI 密钥提供 `CSC_LINK`、`CSC_KEY_PASSWORD`，限定为分发签名并启用 `mac.forceCodeSigning`。上传前确认实际签名是预期 Team ID 的 Developer ID Application。[签名配置](https://www.electron.build/v26/docs/features/code-signing/) · [证书选择源码](https://github.com/electron-userland/electron-builder/blob/electron-builder@26.15.3/packages/app-builder-lib/src/mac/MacTargetHelper.ts)
2. 公证可用 App Store Connect 团队 API 密钥。当前依赖组合将 `APPLE_API_KEY` 直接传给 `notarytool`，应给出临时 `.p8` 文件的绝对路径，另配 `APPLE_API_KEY_ID` 和 `APPLE_API_ISSUER`。无凭据时 builder 可能只警告并跳过公证，CI 需检查凭据、签名和 `xcrun stapler validate` 的结果，任何一项不合格都停止发布。[builder 26.15.3 公证逻辑](https://github.com/electron-userland/electron-builder/blob/electron-builder@26.15.3/packages/app-builder-lib/src/mac/MacTargetHelper.ts#L266-L300) · [@electron/notarize 2.5.0 参数与验证](https://github.com/electron/notarize/blob/v2.5.0/README.md)
3. 保留 [现有权限配置](../build/entitlements.mac.plist) 中 V8 所需的 `allow-jit`。正式版先检查 Framework、Helper、内置 ripgrep 和其他二进制的签名，再评估移除为 ad hoc 增加的 `disable-library-validation`。默认库验证允许 Apple 或同一团队签名的库，若仍需加载其他团队的库，再按具体需求保留例外。[Apple 库验证](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.security.cs.disable-library-validation) · [Electron 签名注意事项](https://www.electron.build/v26/docs/features/code-signing/code-signing-mac/)
4. 从同一份已签名、公证并附票据的 `.app` 生成 arm64 DMG 和 ZIP。DMG 给新装和手动恢复使用，应用内更新读取 `latest-mac.yml` 并下载 ZIP。发布 ZIP 对应的 `.zip.blockmap` 可支持差分下载，没有缓存或差分失败时会回退到完整 ZIP。现有 `.dmg.blockmap` 不能代替它。[builder 自动更新文档](https://www.electron.build/v26/docs/features/auto-update/) · [ZIP 构建源码](https://github.com/electron-userland/electron-builder/blob/electron-builder@26.15.3/packages/app-builder-lib/src/targets/ArchiveTarget.ts#L60-L78) · [MacUpdater 选包与回退](https://github.com/electron-userland/electron-builder/blob/electron-updater@6.8.9/packages/electron-updater/src/MacUpdater.ts#L70-L125)

ZIP 本身无法附加公证票据，发布前要对解压得到的应用再验签和验票。builder 26.15.3 自动提交公证的对象是 `.app`，DMG 有独立的签名选项。若对 DMG 本身另行签名、公证并附票据，须以最终文件生成对应的校验值、blockmap 和下载别名。[Apple 公证流程](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow) · [MacPackager](https://github.com/electron-userland/electron-builder/blob/electron-builder@26.15.3/packages/app-builder-lib/src/macPackager.ts#L367-L370) · [DMG 生成顺序](https://github.com/electron-userland/electron-builder/blob/electron-builder@26.15.3/packages/dmg-builder/src/dmg.ts#L90-L104)

## Windows 先发时，Mac 从哪里取更新

建议沿用一个 GitHub Release 存放多个平台的文件，第一版无需增加服务。默认 GitHub 更新源会先选最新的正式标签，再去该标签下取 `latest-mac.yml`。如果最新版本只有 Windows，就会报缺少清单。单独换一个 channel 名称也无法切换到较早的标签。参见 [GitHubProvider 6.8.9](https://github.com/electron-userland/electron-builder/blob/electron-updater%406.8.9/packages/electron-updater/src/providers/GitHubProvider.ts) 和 [GenericProvider 6.8.9](https://github.com/electron-userland/electron-builder/blob/electron-updater%406.8.9/packages/electron-updater/src/providers/GenericProvider.ts)。

例如，`v0.1.270` 仅有 Windows 安装包，`v0.1.269` 的 Mac ZIP 已上传但清单还未就绪，`v0.1.268` 的 Mac 文件齐全。此时已装 `0.1.265` 的 Mac 应看到 `0.1.268`，已装 `0.1.268` 的 Mac 无需更新。等 `v0.1.269` 的清单发布后再提示升级。版本号仅作示例。

1. **发布顺序**。Mac CI 先确认目标标签和 Windows 安装包，打包完成后始终使用这个标签。先上传带版本的 Mac ZIP、DMG 和辅助文件，最后单独上传 `latest-mac.yml`。把清单当作可更新的标志，减少读到不完整发布的机会。用于首次安装的固定名 `Web2Term.dmg` 保留。Windows 的 `latest.yml` 和便携 ZIP 均无需修改。
2. **确定版本**。沿用本地 `mac` 工作目录中 `src/main/updater.ts` 的 [GitHub Release 列表](https://docs.github.com/en/rest/releases/releases#list-releases) 查询。按语义版本降序筛选正式版，要求清单和对应的 **Mac** ZIP 已上传且非空。明确区分 Mac ZIP 与同一版本的 `Web2Term-Portable-win-x64-*.zip`。只认固定仓库、合法标签和预期文件路径。网络故障、限流或清单不合法要说明原因，不能报告“已是最新”。
3. **检查与下载**。每轮检查将选中的标签目录交给 `electron-updater` 的 generic 更新源，例如 `https://github.com/naledao/Web2Term/releases/download/v0.1.268/`。通过同一个 MacUpdater 实例读 `latest-mac.yml`，校验返回的版本和文件与目标一致后，允许用户下载。更新源只在新一轮检查时切换，下载中、已下载和安装中不切换。继续使用独立的 `electron-updater` 网络分区，代理覆盖检查和 ZIP 下载。参考 [自定义更新源](https://www.electron.build/v26/docs/features/auto-update/)、[AppUpdater](https://github.com/electron-userland/electron-builder/blob/electron-updater%406.8.9/packages/electron-updater/src/AppUpdater.ts) 和 [ElectronHttpExecutor](https://github.com/electron-userland/electron-builder/blob/electron-updater%406.8.9/packages/electron-updater/src/electronHttpExecutor.ts)。
4. **保留可用版本**。目前本地 `main` 的 [清理逻辑](../.github/workflows/desktop-release.yml) 保护最近一次有 DMG 的 Release。接入自动更新时还要保护最近一次“清单和对应 ZIP 均完整”的 Release。否则一次只上传了 DMG 的失败发布，就可能让后续清理删掉最后一套可升级的文件。第一版可关闭差分下载，先验收完整 ZIP 下载。以后再评估 ZIP 的 blockmap，尤其要覆盖旧版本已清理时的全量回退。参见 [MacUpdater 6.8.9](https://github.com/electron-userland/electron-builder/blob/electron-updater%406.8.9/packages/electron-updater/src/MacUpdater.ts)。

### Mac 单独修复时如何编号

`electron-updater` 先按 SemVer 比较应用版本。覆盖同一版本的 ZIP、只增加 `CFBundleVersion`，或把 `0.1.268` 改成 `0.1.268+mac.2`，均不能依靠默认比较触发升级。参见 [AppUpdater 的版本比较](https://github.com/electron-userland/electron-builder/blob/electron-updater%406.8.9/packages/electron-updater/src/AppUpdater.ts) 和 [SemVer 第 10 条](https://semver.org/lang/zh-CN/#spec-item-10)。

首版遵循现有共享版本规则，每个正式标签对应一个可升级的 Mac 版本。已对外发布的 Mac 修复版随下一个更高的正式版本交付，失败重试可以复用尚未完整发布的标签。如果需要在两次 Windows 发版之间向已安装用户推送 Mac 热修复，应单独设计递增的 Mac 应用版本，并记录它对应的 Windows 标签，清单与实际应用版本始终一致。此项会改变共用版本号的约定，需要单独决策。

## 客户端安装时的两个细节

**下载完成后还要等原生校验。** 使用现有 `electron-updater` 的事件、更新代理和进度显示。6.8.9 在 ZIP 下载完成并启动本机临时服务后就发出 `update-downloaded`。关闭退出自动安装时，用户点击“重启安装”调用 `quitAndInstall()` 才会让 Squirrel 读取本地 ZIP 并校验。此时应显示“正在准备安装”，防止重复点击，保留错误提示和手动下载入口。重启后读取实际版本再报告成功。[MacUpdater 源码](https://github.com/electron-userland/electron-builder/blob/electron-updater@6.8.9/packages/electron-updater/src/MacUpdater.ts#L214-L261)

**更新退出要处理托盘拦截。** [主进程](../src/main/index.ts) 默认阻止主窗口关闭并隐藏到托盘，窗口真正关闭后还会清空会话运行对象。Electron 安装更新时先发出原生 `autoUpdater` 的 `before-quit-for-update`，再关闭窗口，此时 `app.before-quit` 还没触发。建议用户确认重启前处理未保存内容和运行中的任务，再监听原生事件，复用可重复调用的退出准备逻辑，先保存会话并让窗口正常关闭。校验失败或用户取消退出时应能继续正常使用应用。[Electron 事件顺序](https://www.electronjs.org/docs/latest/api/auto-updater#event-before-quit-for-update) · [Electron 44.5.0 源码](https://github.com/electron/electron/blob/v44.5.0/shell/browser/api/electron_api_auto_updater.cc#L101-L116)

## 暂时不办 Apple 开发者会员怎么办

如果仍要求“应用内下载、自动替换、重新启动”，可用 **Sparkle 2 + Ed25519** 单独做一次 Mac 原型验证。签名私钥由发布端保管，应用内预置公钥。受保护的构建任务对最终更新包签名，发布 `appcast.xml`，由 Sparkle 验证并安装。Sparkle 的校验逻辑允许在有有效更新签名时使用 ad hoc 签名的应用。它提供的更新来源验证不等同于 Apple 对首次安装的认可，仍需在目标 Mac 上检查 Gatekeeper、签名、嵌套组件、安装权限和钥匙串行为。[Sparkle 安装与签名](https://sparkle-project.org/documentation/) · [SUUpdateValidator 源码](https://github.com/sparkle-project/Sparkle/blob/2.x/Sparkle/SUUpdateValidator.m#L248-L319) · [Apple 站外分发](https://developer.apple.com/macos/distribution/)

这条路线还有一个适合独立分支的特点。Sparkle 可以用递增的 `CFBundleVersion` 比较新旧构建，并另用 `CFBundleShortVersionString` 展示与 Windows 相同的版本号。例如显示版本一直是 `0.1.268`，Mac 构建从 12 升到 13。代价是要为 Electron 引入原生框架和桥接层，维护签名密钥及单独的更新清单，并决定使用原生安装界面还是把进度接入 React。需要先证明该组合在 Apple Silicon 真机上可以从 A 升到 B。[Sparkle 版本及发布规范](https://sparkle-project.org/documentation/publishing/) · [原生更新接口](https://sparkle-project.org/documentation/api-reference/Classes/SPUUpdater.html) · [自定义界面接口](https://sparkle-project.org/documentation/api-reference/Protocols/SPUUserDriver.html)

## 验收建议

由用户在真实 Apple Silicon Mac 上完成一次旧版手动迁移到 A，再完成 A 到 B 的应用内升级。检查下载进度、代理、正常退出与重启、版本号以及会话数据。另检查仅 Windows 发新版、断网重试、只读位置、签名或摘要不匹配、用户取消重启等情况。失败时应保留可用的旧版，提供明确原因和可用的恢复入口。
