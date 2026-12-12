# macOS 独立更新

适用于 `mac` 分支的 Apple Silicon 包。**旧版客户端不认识 `mac-vX.Y.Z` 标签。** 首个独立版本发布后，请从 [GitHub Releases](https://github.com/naledao/Web2Term/releases) 的 Mac 正式版下载一次 `Web2Term.dmg`，退出旧版，将 Web2Term.app 拖到“应用程序”并替换。应用名、Bundle ID 和 `app-identity.ts` 的数据目录规则不变。

## 当前发布和更新方式

普通推送和提单不发包。维护者按 [AGENTS.md](../AGENTS.md) 提交申请，发布负责人从 `main` 手动选择审核过的 `mac` 提交，按 [独立发版指南](https://github.com/naledao/Web2Term/blob/main/docs/macos-release.md) 发布 `mac-vX.Y.Z`。首版号须高于已发布的旧 Mac 版本，发布说明须提醒旧用户手动迁移。Windows 保留 Latest。

当前手动发布入口生成的是手动安装包。应用启动时、运行期间每 30 分钟和点击「设置 → 更新与诊断 → 检查更新」时，通过更新代理分页检查 GitHub Releases。只选择已上传非空 `Web2Term.dmg` 的最高 `mac-v` 正式版，按版本号各段的数值比较。客户端不回退到旧的共用 DMG。点击「下载更新」时，浏览器打开检查时锁定的标签地址，使用浏览器网络设置。退出应用后覆盖安装。

## Sparkle 签名构建（#14，待发布端接入）

`main` 的手动发布入口目前不生成签名清单。`npm run dist:mac` 未设置 `SPARKLE_SDK`、`SPARKLE_PUBLIC_KEY` 和 `MAC_BUILD` 时生成手动安装包；配置不完整会阻止打包。仅签名更新构建在「设置 → 更新与诊断」显示 Mac 构建号。Ed25519 验证更新来源，不能替代 Developer ID 签名或 Apple 公证。

签名构建使用独立的 Mac 版本和递增构建号。`build/mac-release.mjs appcast` 只在本地验证最终 DMG 签名并生成待签名的 XML，不上传附件。客户端要求同一个正式 `mac-vX.Y.Z` 标签下有完整的 `Web2Term.dmg`、`Web2Term-Setup-X.Y.Z-N.dmg` 和 `appcast-N.xml`。签名版缺少组件或验签失败时停止更新，不会自动转入手动下载流程。

私钥留在钥匙串，按 [Sparkle 官方密钥说明](https://sparkle-project.org/documentation/) 做加密离线备份，只通过安全渠道交给受保护的签名任务。不要粘贴到聊天、工单、命令参数、仓库、日志或构建产物。不要为下一次发版重新生成密钥。首次验收使用隔离的测试仓库和测试密钥，替换下载源，不能把测试包或破坏性样本上传至正式 Release。

Electron 在启动时和运行期间每 30 分钟检查一次。设置页也可手动检查。GitHub API、清单和 DMG 都经过更新分区。Sparkle 仅通过临时的 `127.0.0.1` 地址读取本机已获取的内容，校验签名清单及其中的原始 GitHub URL、版本、构建号和大小。下载由用户触发。用户确认重启、保存工作区后，Sparkle 再次验证清单和 DMG，解包前验签，负责替换及重启。普通退出会清除暂存包。重新启动后在设置中核对实际构建号，失败时可重试或从正式 Releases 手动安装。

## 用户验收

- 本地回归：`npm run test:mac`。更新用例模拟 Electron、网络和原生桥，不能验证实际安装。
- 手动安装包：检查首次覆盖后原会话、历史和设置。确认 Windows 发版不会触发更新；检查到 Mac 新版后，即使又有新版发布，点击下载仍打开原标签的 `Web2Term.dmg`。覆盖安装后不再重复提示。
- 以下针对 #14 的签名构建：在真实 Apple Silicon 上记录 macOS 版本、提交、展示版本和构建号。用同一公钥构建 A、B，例如 `0.1.270 (100)` 和 `0.1.270 (101)`。在隔离环境中先手动迁移至 A，再提供 B，检查进度、稍后、普通退出不安装、重启后确为 B、不再提示。核对原会话、历史、设置、钥匙串与登录状态。
- 用现有更新代理核对 GitHub API、XML、DMG 请求都经过代理。断开代理时应明确失败，不直连。额外确认本机回环未被系统代理拦截。只记录目标主机、文件名和结果，不记录授权信息、Cookie 或重定向查询参数。
- 依次模拟多个 Windows 正式版、预发布、草稿、缺包、上传中断和较低构建。A 仍应获得最近的完整 B。分别改动清单及 DMG 的一个字节，确认错误可见、A 未被替换。验证只读挂载、无写权限、任务运行、SSH 传输、未保存编辑、取消及重试。
- 记录脱敏结果后再回填 #14。构建通过不能代替 A → B 真机验收。
