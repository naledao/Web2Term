# macOS 独立发版指南

Mac 维护者负责提交代码和提请发版，发布负责人从 [手动发布工作流](../.github/workflows/publish-macos.yml) 选择审核过的提交。普通推送和 Issue 事件都不会启动这个工作流。

| 平台 | 版本来源 | GitHub Release | 下载与更新 |
| --- | --- | --- | --- |
| Windows 安装版、便携版和 Linux Agent | `main` 自动递增 | `vX.Y.Z`，占用 Latest | 原有安装包、ZIP 和 Linux 下载地址 |
| macOS Apple Silicon | 发布负责人选定的新版本和独立构建号 | `mac-vX.Y.Z`，独立正式版 | 首装用 `Web2Term.dmg`，应用内更新用同标签的签名清单和带构建号的 DMG |

版本号只在同一平台内比较。例如 Windows 仍为 `v0.1.265` 时，Mac 可以先后发布 `mac-v0.2.0` 和 `mac-v0.2.1`。这两个示例版本都不会修改 Windows 的版本文件。GitHub Release 正文和客户端「版本更新说明」分别发布。工作流将 `notes` 写入对应的 Mac Release。客户端说明由发布负责人通过[更新说明 MCP](../backend/mcp/README.md) 维护，使用 `platform=macos` 和不带标签前缀的版本号。Mac 维护者在申请中提供用户可见的改动，无需持有发布令牌。

## 维护者合入代码

@greatLiverheat605 可在自己的 PR 下使用 [`/merge-mac`](../.github/workflows/merge-mac.yml)，无需上游仓库的写权限。其他贡献者仍可提交 PR 供仓库所有者审核。

1. [Fork Web2Term](https://github.com/naledao/Web2Term/fork) 到个人账号，取消勾选只复制 `main`。在自己的 Fork 中基于上游最新的 [`mac`](https://github.com/naledao/Web2Term/tree/mac) 开发，按需引入公共改动。保留线性历史，避免整条合并其他平台的分支。
2. 推送到自己的 Fork，创建目标为 **`naledao/Web2Term:mac`** 的 PR。确认 PR 已退出草稿状态，在本地完成构建和相应验证。
3. 在已推送的分支上运行下方命令，核对输出的 SHA 与 PR 最新提交一致，把**整行输出**单独作为 PR 的新评论发送。

```bash
printf '/merge-mac %s\n' "$(git rev-parse HEAD)"
```

在 [Actions](https://github.com/naledao/Web2Term/actions/workflows/merge-mac.yml) 按 PR 编号查看结果。成功时，`mac` 直接前进到指定 SHA，运行摘要提供差异链接。合入不会发版。失败时查看失败步骤，修正后重新发一条评论。编辑旧评论或重新运行旧任务均不会合入。

- 如果上游有更新，先将本次改动变基到最新的上游 `mac`，解决冲突后推送到个人 Fork，再使用新的 SHA。
- 工作流检查所有新增提交，即使后来撤销也会拦截对 `.github/`、`.gitmodules`、`.gitattributes`、根目录或 `docs/` 中 `CODEOWNERS` 的改动。这些文件交给仓库所有者单独处理。
- 只读任务检查 Git 历史，写入任务仅使用 `main` 上的脚本，复核维护者账号 ID、Fork 所有者、PR 目标和前后两个 SHA。它只允许快进更新 `refs/heads/mac`，不执行 PR 代码。正式构建和发布仍需负责人审核。

## 已完成的独立发版迁移

1. 将手动工作流和下载逻辑放到默认分支 `main`，确认 Actions 出现 **Publish macOS from an approved commit**。新入口只接受从 `main` 发起的手动运行，沿用仓库已有的 `naledao` 身份限制，包括重新运行。若负责人换账号，需要先调整授权。
2. 仓库所有者已从 `mac` [移除旧的自动上传工作流](https://github.com/naledao/Web2Term/commit/d03216175f1f4236cf160cf2542987d0c9a35077)。维护者先同步此提交，按 [#16](https://github.com/naledao/Web2Term/issues/16) 更新该分支的协作约定。
3. 在同一批 Mac 改动中，引入 [版本选择逻辑](../src/shared/macos-release.ts)、[更新检查和下载逻辑](../src/main/updater.ts) 对应的 Mac 部分以及 [回归用例](../tests/macos-updater.test.mjs)。保留 `mac` 分支的 `npm run test:mac` 入口、终端适配和打包配置。先评审差异，避免覆盖 Mac 专有实现。
4. 首版号必须高于旧版已发布的最高 Mac 版本（目前为 `0.1.265`）。旧客户端不认识新标签，请在发布说明中提醒用户从[发布列表](https://github.com/naledao/Web2Term/releases)手动下载一次。官网在独立版出现前仍能找到旧 DMG。

## 首次配置 Sparkle

0.2.0 和 0.2.1 仍使用手动安装。旧包内的 `manual-mac-updates` 标记不会随 Release 附件变化。首次启用 Sparkle 时，用户需下载一次新 DMG 并覆盖安装。更新签名用于验证更新来源，应用仍使用 ad-hoc 代码签名，首次安装仍需遵循 [macOS 安装说明](../build/macos-installation.md)。

由发布负责人在可信 Mac 上按 [Sparkle 密钥说明](https://sparkle-project.org/documentation/) 准备两套独立的 Ed25519 密钥。使用与工作流一致的 [Sparkle 2.10.1](https://github.com/sparkle-project/Sparkle/releases/tag/2.10.1)，核对下载包 SHA-256。用 `bin/generate_keys --account web2term-test` 和 `bin/generate_keys --account web2term-release` 分开管理钥匙串条目。已有密钥时使用对应账号的 `-p` 读取公钥，保留原密钥。正式私钥需有加密离线备份。

| 配置位置 | 演练 | 正式 |
| --- | --- | --- |
| [仓库 Actions 变量](https://github.com/naledao/Web2Term/settings/variables/actions) | `SPARKLE_TEST_PUBLIC_KEY` 和 `SPARKLE_TEST_REPOSITORY` | `SPARKLE_PUBLIC_KEY` |
| [GitHub Environment](https://github.com/naledao/Web2Term/settings/environments) | `macos-sparkle-test` | `macos-sparkle` |
| 各环境独立的 Secret | `SPARKLE_PRIVATE_KEY`，测试私钥 | `SPARKLE_PRIVATE_KEY`，正式私钥 |

- 公钥是 Sparkle 输出的单行 Base64 字符串。测试仓库变量填写独立、公开、由发布负责人控制的测试仓库全名 `owner/repo`，大小写与 GitHub 一致。客户端匿名读取 Release。测试仓库不能指向正式仓库。
- 两个环境的 Deployment branches and tags 均选择 Selected branches and tags，只允许一条分支规则 `main`，不允许标签。建议正式环境配置必需审阅人。环境不存在或分支限制不符时，工作流会在构建前停止。
- 私钥使用对应钥匙串条目中 Sparkle 导出的单行 Base64 值。只在可信设备上通过受保护的输入方式写入对应环境的 Secret。不要设置同名仓库或组织 Secret。不要把私钥放进聊天、Issue、命令参数、日志、仓库或构建产物。更换密钥会使已安装的客户端无法验证更新。

### 先做 A → B 隔离演练

1. 审核已进入 `mac` 的完整 SHA，先设置测试环境。由 `naledao` 从 `main` 手动运行两次 [Publish macOS from an approved commit](https://github.com/naledao/Web2Term/actions/workflows/publish-macos.yml)，两次都**勾选仅生成隔离演练包**，Issue 填 `28`。使用相同 SHA、测试公钥和相同的展示版本，说明分别填 A、B。第一次完成后再发起第二次新运行，重新运行同一任务不会增加构建号。
2. 演练只在临时检出目录中切换 Release API 和下载地址，使用测试签名环境，跳过正式发布任务。下载两次运行的 `macos-test-N-尝试序号` 产物，核对 B 的构建号大于 A。只用测试机或隔离的 macOS 用户，测试包保留真实应用身份和数据目录规则。
3. 在 Apple Silicon 上把 A 的带构建号 DMG 内的应用装入“应用程序”，记录系统版本、SHA、展示版本、构建号和测试工作区。在**独立测试仓库**创建同版本 `mac-vX.Y.Z` 草稿，放入 B 的 `Web2Term-Setup-X.Y.Z-N.dmg` 及其逐字节副本 `Web2Term.dmg`。确认内容一致后再上传 B 的 `appcast-N.xml` 并发布为该测试仓库的正式版。客户端跳过草稿和预发布。禁止上传到 Web2Term 正式仓库。
4. 在 A 内检查更新，按[客户端验收约定](https://github.com/naledao/Web2Term/blob/mac/docs/macos-updates.md)记录下载进度、代理、安装、重启后构建号和历史保留情况。另在隔离环境分别改动清单和 DMG 一个字节，核对拒绝安装且 A 仍可用。用未保存编辑、运行任务和 SSH 传输检查推迟重启。每次用干净的 A 和对应的测试数据复现。不要把破坏性样本发到正式渠道。
5. 客户端的单击触发和安全退出由 `mac` 实现。如果仍有二次确认或工作状态保护尚未完成，请记录在 [#28](https://github.com/naledao/Web2Term/issues/28)。仅凭工作流成功不能确认自动安装可用。演练本身不属于发版申请，不发布客户端更新说明。

签名与发布逻辑的离线回归用例由维护者运行 `node --test tests/macos-publish.test.mjs`。用例使用临时内存密钥，不接触 GitHub、正式密钥或 Electron。

## 合入后的申请

每次合入上游 `mac` 后判断用户是否需要换包。需要时新建或补充同一批次的申请，正文保留唯一一行 `候选 SHA：`，后面直接填写 40 位小写提交 SHA。历史比较链接可以保留。候选提交进入发布流程后，后续变更另开申请。

```text
标题
[mac] 申请发版 · <主要变化>

正文
候选 SHA：<40 位小写提交 SHA>
推送范围与比较链接
用户可见的变化和发版理由
构建结果、真机验证和待验证项
升级注意事项、已知风险和关联 Issue
```

## 客户端更新说明

先部署支持平台字段的后端并更新 MCP，确认 Mac 客户端已在四个公开请求中携带 `platform=macos`。版本号可以与 Windows 相同，按平台和版本定位记录。

- 构建前用 `release_notes_list` 精确筛选 `macos`，按版本号查重，使用 `release_notes_create` 或 `release_notes_update` 整理 HTML 草稿，保存返回的说明 ID。
- 首个签名版的客户端说明也要写明一次性覆盖安装的方法。工作流成功且核对独立 Release、两种版本化 DMG、固定下载名、blockmap 和签名清单后，用 `release_notes_get` 复核平台、版本及内容，再按 ID 调用 `release_notes_publish`。构建失败保留草稿。
- 若仅客户端说明发布失败，保留已有 Release，核对草稿状态后重试说明发布。

## 专人发布

1. 审核申请及对应代码，确认候选提交已进入 `mac`。在 GitHub Actions 打开 **Publish macOS from an approved commit**，选择 **Run workflow**，运行分支选 `main`。
2. 填写申请编号（仅数字）、候选 SHA、版本号（如 `0.2.2`，不加前缀）及给用户的更新说明，**不勾选演练**。工作流在构建、签名和上传前复核申请仍开放、候选 SHA 一致、提交属于 `mac` 历史、版本递增且标签未使用。构建号 N 取本工作流的 `github.run_number`，允许跳号，必须高于已有 Mac 更新附件的构建号。已有签名清单时使用本次公钥复核上个正式版的清单。
3. 只读构建任务用经哈希核对的 SDK、固定公钥和 N 在指定提交运行 Mac 回归用例并打包。独立验包任务只读挂载最终 DMG，检查应用版本、构建号、更新配置、原生桥、框架、签名和手动更新标记。受保护的签名任务只使用派发时的 `main` 脚本和重新校验的 SDK，读取同一个不可变产物，不挂载候选 DMG。它分别签署 DMG 和清单，并用公钥验证两者。
4. 发布任务在新机器上复验签名及清单，创建指向候选 SHA 的草稿。先上传 `Web2Term-Setup-X.Y.Z-N.dmg`、同内容的 `Web2Term.dmg` 和 `Web2Term-Setup-X.Y.Z.dmg`，以及原来的 `Web2Term-Setup-X.Y.Z.dmg.blockmap`。逐项核对上传状态、大小和 SHA-256 后才上传 `appcast-N.xml`。再次核对全部附件后，以 `make_latest=false` 公开草稿，保留 Windows Latest。
5. 核对标签、最终下载地址、Windows Latest 的 EXE 和官网下载页。按上文发布客户端说明，回填版本、构建号、实际 SHA、Release 链接和验收情况，再关闭申请。

构建失败时保持申请开放。若上传中断或发布后的检查失败，先检查同名草稿、标签、正式版和 Latest，避免重复发布。已发布的版本不覆盖，修复后使用更高的 Mac 版本号。Mac 版本不参与 Windows 历史清理。

## Mac 历史版本

新版发布后，工作流核验正式版附件、标签指向和 Windows Latest，再按数字版本号从高到低保留三个 `mac-vX.Y.Z` 正式版。更早的 Mac Release 和附件会删除，Git 标签保留。Windows、历史共用版本、草稿和预发布均不计入。演练和发布前失败不会触发清理。若清理失败，先检查已发布的版本和历史列表，避免重复发版。
