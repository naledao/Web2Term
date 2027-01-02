# AGENTS.md

本文件约定 AI 智能体在本仓库中的工作方式。

## 适用范围

开发约定适用于所有分支，包括修改文件、运行项目、测试、诊断和构建。

开发以外的约定只在 `main` 分支生效，包括 Git 分支管理、提交与推送、推送或 Mac 发版前的 README 和官网检查、部署、发版、更新说明及便携分支同步。由推送 `main` 触发的便携分支同步，按下文流程在 `portable-workspace` 完成。

## 运行方式

只用这一条命令运行项目：

```bash
npm run dev
```

不要为了"跑起来看看"而自己写启动脚本、探针脚本或后台任务去拉起 Electron。

## 测试分工：用户跑实机，智能体可跑离线单测

**不拉起 Electron、不联网、不触碰真实会话分区的离线单元测试，智能体可以直接运行。**

- 例如 `tests/` 下使用假对象 / 本地临时目录的 `node --test` 脚本（运行前先确认不启动 Electron、不访问第三方网络或用户真实数据）。
- 涉及 Electron、真实会话、登录、Cloudflare、代理、页面结构或真实网络行为的测试，**智能体不跑，由用户运行、智能体读日志**。
- 需要"跑一次才知道"的信息（登录、Cloudflare、代理、页面结构、真实会话里的行为），
  一律写成 `tools/diag/` 下的自包含探针，**由用户运行、用户操作**。
- 探针把过程写进日志文件。**智能体读日志、引用关键行、说明含义**，再决定下一步。
- 探针的长相、日志位置和硬性要求（`fs.appendFileSync` 而不是写流、cookie 只记名字和长度、
  日志落在 `%TEMP%` 不落仓库、别重复注册同一个 webRequest 监听器……）
  都在 **`tools/diag/README.md`** —— 动手写探针之前先读它。

**唯一允许智能体直接跑的 Electron 是 `npm run build`（只打包，不联网）。**

自己拉起 Electron 去跑测试 —— 即使设了 `show: false`、即使用户一个键都不用按 ——
**同样是违规的**。它用的是用户真实的 `persist:chatgpt` 分区，还会从同一个 IP
反复打真实第三方服务；`auth.openai.com` 就是被这样打到过「你的会话已结束」的限流页，
而那一页看起来和登录失败一模一样。

交付标准是**「构建与离线单测通过（如已运行），等待实机测试」**，不是「已验证」。构建或离线单测通过 ≠ 实机功能可用。

## 默认在 main 分支上开发

**默认直接在 `main` 分支上开发和提交。除非用户明确允许，否则不要创建任何其他分支**
（包括 `git switch -c`、`git checkout -b`、worktree，以及为了「先隔离一下」而开的临时分支）。

即使工具或通用规范建议「在默认分支上先开分支」，在本仓库也以这条为准。
提交和推送仍然只在用户要求时进行；注意推送到 `main` 可能触发自动发版和后端部署（见下文「推送后写更新说明」）。

公共功能和 Windows 安装版在 `main` 维护。macOS 版使用已有的 `mac` 分支，Windows 便携版使用已有的 `portable-workspace` 分支。两个分支各自按需引入 `main` 的改动，保留各自的平台实现和发布工作流。不得把 `mac` 合并回 `main`，两个衍生分支也不互相合并。

## 不要主动编辑 tools 目录中的文件

**除非用户明确要求，否则不要编辑 `C:\codes\gpt-web-to-codex-terminal\tools` 目录及其子目录中的文件。**

该限制也适用于 `tools/diag/` 下的诊断探针；需要诊断或编写探针本身不视为用户授权。

## 不要主动编辑 AGENTS.md

**只有在用户明确要求时，才动这个文件。**

自己觉得某条经验值得记下来、顺手写进去，即使内容完全正确、即使上一轮刚刚踩过这个坑，
也不行 —— 用户没让改就是没让改。

想记录的经验**先说出来**，由用户决定要不要落盘、落到哪里。

## 不要使用 CDP

**以后不要在项目中使用 CDP（Chrome DevTools Protocol，包括 `contents.debugger.attach` / `sendCommand`）实现页面监听、抓取或交互功能。**

与页面相关的监听、响应抓取和交互统一使用脚本注入方式（`src/main/injected/` + `executeJavaScript`），与项目现有其他功能保持一致。

## 常用命令

```bash
npm run dev          # 开发模式：Vite dev server + Electron（带 HMR）
npm run build        # typecheck + 打包到 out/
npm run typecheck    # 只做类型检查
npm run dist:win     # 打 Windows 安装包
```

改完代码至少让 `npm run build` 通过再交付。

## 推送 main 或发布 Mac 版前检查 README 和网站

每次推送 `main` 前，都要根据本次改动检查根目录的 `README.md` 和 `website/` 是否需要更新。如有需要，在本次推送中一并更新。

**每次发布 Mac 版前，即使本次不推送 `main`，也要检查 `main` 根目录的 `README.md` 和 `website/`。** 对照上一版 Mac 到本次候选提交的实际变化，核对功能介绍、平台差异、下载入口和安装升级说明，按需更新。提交和推送仍按上文约定执行。

## GitHub Issue 与 Mac 维护者

**Mac 端维护者是 @greatLiverheat605。每次在本仓库新建 GitHub Issue，都要在正文开头用普通文本直接提及 @greatLiverheat605。** 不要把提及放在行内代码或代码块里。复用已有 Issue 补充 Mac 任务时，也在补充评论中提及他。

这条规则同时适用于主代理和代为提单的子代理。主代理派发提单任务时须明确传达用户名和提及要求。即使 GitHub 无法设置 Assignee，也要在正文中提及他并写清交接内容，不为指派 Issue 增加仓库权限。

## 发版核验

**所有平台发版时，主代理和子代理都不要自行下载发布产物复核。** 通过 GitHub Actions 的结果与日志、Git 标签、Release 状态和附件元数据核对版本、提交、文件名、上传状态、大小及摘要。验包和验签以发布工作流的结果为准。

不要完整或分段下载安装包、便携包、更新清单、blockmap 等附件，也不要另行下载 Actions 构建产物。现有工作流内的自动检查照常执行。日志或元数据不足时，明确说明未确认的项目。

## 仅部署后端

用户明确要求「仅部署后端」时，只推送 `backend/**` 改动以触发 [backend-deploy.yml](.github/workflows/backend-deploy.yml)，**不触发桌面端发版，不创建或发布更新说明，也不派出 Mac 同步评估与 Windows 便携版同步子代理**。

1. 先核验本次后端改动的离线单测及 Linux amd64 交叉编译（`CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -mod=readonly -trimpath ./cmd/server`），并检查改动是否需要更新根目录 `README.md` 或 `website/`。
2. 若本地 `main` 领先 `origin/main` 的提交均为纯 `backend/**` 改动，直接推送到 `origin/main`；若未推送提交中混有桌面端改动（如 `src/**`），不创建临时分支，直接在 `main` 上基于 `origin/main` 拆出一个只包含 `backend/**` 最终状态的纯后端提交（核对暂存区全部位于 `backend/` 下）推送到 `origin/main`，随后将剩余桌面端提交按原提交说明无损重放到该纯后端提交之上，并用 `git diff <原HEAD> HEAD` 确认与拆分前完全一致。
3. 推送后等待 `Build and deploy Go backend over SSH` 工作流执行完成，确认成功且未触发 `Build and Release Desktop`，向用户汇报部署结果即可。

## 推送 main 后的两个独立子代理

每次按用户要求成功推送 `main` 后（**上文「仅部署后端」的纯后端推送除外**），分别派出 Mac 同步评估子代理和 Windows 便携版同步子代理。**两者的模型、推理强度等模型参数都继承当前主会话的设置**。创建时均使用 `fork_turns: "none"`，省略 `model` 和 `reasoning_effort`，不单独指定或覆盖模型参数。两个子代理各自接收任务，互不兼任。

### Mac 同步评估与 GitHub Issue

主代理记录推送前远程 `main` 的 SHA 和本次实际推送的 SHA。**无论是否触发桌面发版**，都由 Mac 同步评估子代理判断本次改动是否需要给 `mac` 提 Issue。主代理不要自行筛掉任何一次推送。

将仓库路径、GitHub 仓库名、本次推送前后两个 SHA 及以下要求交给 Mac 评估子代理。它可以与便携版同步并行工作，应按明确的提交和远程引用读取差异，不依赖当前检出的分支或工作区内容。

1. 查看给定的完整提交范围和实际差异，排除随后由工作流自动递增版本号的提交。结合最新 `origin/mac` 判断 Mac 用户是否会受影响、对应改动是否已存在。重点检查共享界面、模型接入、命令执行、数据格式、跨端协议、依赖和打包。纯 Windows 或便携版改动、仅改文案等通常无需同步。后端协议变化也要检查 Mac 客户端是否需要适配。
2. **需要同步时，在本仓库 GitHub 提一个 Issue**，标题用 `[mac] 同步 …`。先查已有 Issue，已覆盖同一改动的直接复用并按需补充。新建正文或补充评论须直接提及 @greatLiverheat605，包含本次推送前后 SHA 和比较链接、相关提交与文件、对 Mac 的影响、建议同步的内容、应保留的 Mac 特有行为和验收要点。已有对应 Release 时附上版本链接。
3. 向主代理返回判断依据和新建或复用的 Issue 链接。无需同步时说明原因，不建空 Issue。查询或创建失败时明确报告失败和待办内容，不得当作无需同步。

评估子代理只负责评估和跟踪 Issue，禁止切换分支、修改文件、提交、合并或推送代码。主代理收取结果后向用户汇报结论及链接。评估与 Windows 发版、便携版同步和更新说明发布相互独立，实际同步 `mac` 另等用户明确要求。

### Windows 便携版同步

把仓库路径、本次推送前后的提交 SHA 和下面的要求交给 Windows 便携版同步子代理。

1. 子代理切换到已有的 `portable-workspace` 分支，根据本次推送的提交范围同步便携版需要的改动，保留该分支的便携版实现和只构建、上传 Windows 便携 ZIP 的工作流。修改代码后运行 `npm run build`。
2. 子代理提交同步改动并推送 `portable-workspace`。如果本次 `main` 推送会发桌面新版，等该版 GitHub Release 和对应的 Windows 安装包发布后再推送便携分支，使 ZIP 上传到同一版本的 Release。
3. 共用同一检出目录时，由子代理完成分支切换和提交推送，结束后切回 `main`。

## mac 分支独立发布

用户要求在 `mac` 上开发或处理同步时，先用 `git worktree list` 找到已有的 `mac` 工作目录，在该目录操作。按 Issue 选择性引入改动，保留 Mac 特有实现，修改代码后运行 `npm run build`。

Mac 维护者按需提交 `[mac] 申请发版 …` Issue，提供候选 SHA、用户可见变化、构建与验证情况和升级注意事项。普通推送、同步 Issue 和发版申请均不代表授权发布。首次切换前按 [macOS 独立发版指南](docs/macos-release.md) 核对候选提交已移除旧的 `macos-release.yml` 并接入独立更新逻辑，避免旧流程向 Windows Release 上传 DMG。

用户明确要求发布 Mac 版时，由发布负责人审核仍开放的申请，核对候选 SHA 和独立版本号，完成上文的 README 和网站检查，再按下文准备 Mac 更新说明草稿。使用 `naledao` 从 `main` 手动运行 `.github/workflows/publish-macos.yml`，填写申请编号、候选 SHA、版本号和面向用户的 `notes`。Mac 使用独立的 `mac-vX.Y.Z` 正式版，Windows 保留 Latest。工作流将 `notes` 写入 GitHub Release 正文，客户端更新说明另由发布负责人通过 MCP 发布。

## 推送后写更新说明

### 判断是否发版

推送 `main` 前，根据本次提交和各工作流的实际触发条件判断是否发版、部署，并提前告诉用户。

| workflow | 触发条件 | 结果 |
| --- | --- | --- |
| `Build and Release Desktop` | 至少一个改动文件未被 [desktop-release.yml](.github/workflows/desktop-release.yml) 的 `paths-ignore` 排除 | patch 版本号加一，Windows 安装包构建成功即可发布 Release，无需等待 Mac 或便携版。随后 `Build and Release Linux Agent` 上传 Linux Agent |
| `Build and deploy Go backend over SSH` | 改了 `backend/**` 或它自己 | 部署后端，不发新版本 |
| `website.yml` | 改了 `website/**`、`src/shared/macos-release.ts` 或它自己 | 部署网站，不发新版本 |

**本次推送不发桌面新版时，不为该次推送创建或发布版本更新说明**，包括使用 `[skip ci]` 跳过发版的推送。仅部署后端时，等待部署工作流完成并报告结果。**不要把后台的更新写到更新说明里面**（包括管理后台页面、统计、管理接口等后台改动）；更新说明只记录面向普通客户端用户的可见变化。非后台且用户能感知的后端变化留到受影响平台下次发版时说明。

### 按平台管理客户端更新说明

统一使用 [web2term-release-notes MCP](backend/mcp/README.md)。**按 `platform` 和 `version` 共同定位记录**，版本号写 `X.Y.Z`，去掉 `v` 或 `mac-v` 前缀。不同平台可以有相同版本号。列表查重和新建时显式指定平台，禁止仅凭版本号覆盖或发布另一平台的说明。

| 内容 | `platform` | 草稿与发布时机 |
| --- | --- | --- |
| Windows 安装版和便携版 | `windows` | 推送 `main` 后，确认工作流递增的实际版本号再写草稿。桌面工作流成功后，核对 `vX.Y.Z` 正式版和对应的 Windows 安装包已上线，再发布说明。便携 ZIP 和 Linux Agent 不重复发说明。 |
| macOS 独立版 | `macos` | 审核发版申请后、手动启动构建前写草稿。工作流成功且 `mac-vX.Y.Z` 正式版、对应 DMG、固定下载名和 blockmap 均已就绪后发布说明。核对后回填申请的版本、实际 SHA、Release 链接及验收情况，再关闭申请。 |
| 全平台公告 | `all` | 仅用于明确面向两个平台的共同公告。单个平台发版时不使用 `all`，不改写迁移为 `all` 的历史说明。 |

1. 用 `release_notes_list` 按目标平台分页查重，参照同平台上一版格式，根据本次实际交付、面向普通客户端用户的可见变化撰写 HTML（不要把后台更新写入更新说明）。用 `release_notes_create` 创建草稿（`status=0`），已有同平台同版本草稿则先读取再用 `release_notes_update` 更新。记录返回的 ID，已发布的说明不重复发布。
2. 满足对应平台的发布条件后，用 `release_notes_get` 按 ID 复核平台、版本、草稿状态和正文，再用 `release_notes_publish` 发布并核对结果。若后端或 MCP 尚不支持平台字段，明确报告，不能省略平台把 Mac 说明发到 Windows。
3. 构建或发版失败时保留草稿并告知用户，Mac 发版申请保持开放。若仅更新说明发布失败，保留已有 Release，先查明记录状态，再按原 ID 处理，避免重复建档或重新发版。
