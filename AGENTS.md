# AGENTS.md

本文件约定 AI 智能体在本仓库中的工作方式。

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
  日志落在 macOS 系统临时目录 `os.tmpdir()` 不落仓库、别重复注册同一个 webRequest 监听器……）
  都在 **`tools/diag/README.md`** —— 动手写探针之前先读它。

**唯一允许智能体直接跑的 Electron 是 `npm run build`（只打包，不联网）。**

自己拉起 Electron 去跑测试 —— 即使设了 `show: false`、即使用户一个键都不用按 ——
**同样是违规的**。它用的是用户真实的 `persist:chatgpt` 分区，还会从同一个 IP
反复打真实第三方服务；`auth.openai.com` 就是被这样打到过「你的会话已结束」的限流页，
而那一页看起来和登录失败一模一样。

交付标准是**「构建与离线单测通过（如已运行），等待实机测试」**，不是「已验证」。构建或离线单测通过 ≠ 实机功能可用。

## 在已有的 mac 分支上开发

只在已有的 `mac` 工作目录维护 macOS 版，必要时用 `git worktree list` 定位。未经用户明确允许，不新建分支或工作树。只在用户明确要求时提交、推送。

按需从 `main` 选择性引入公共改动，保留 Mac 特有实现。不得将 `mac` 合回 `main`，也不得将 `mac` 和 `portable-workspace` 互相合并。涉及 Mac 使用方式或安装步骤时按需更新相关文档；官网或 `main` 公共文档需要改动时，通过 Issue 交接。

推送前核对**待推送的提交树**，不能只看工作目录：必须包含 `src/shared/macos-release.ts`，且不得包含旧的自动上传工作流 `.github/workflows/macos-release.yml`。若同步远端后旧工作流重新出现，先处理再推送。

## 不要主动编辑 tools 目录中的文件

**除非用户明确要求，否则不要编辑 `tools/` 目录及其子目录中的文件。**

该限制也适用于 `tools/diag/` 下的诊断探针；需要诊断或编写探针本身不视为用户授权。

## 不要主动编辑 AGENTS.md

**只有在用户明确要求时，才动这个文件。**

自己觉得某条经验值得记下来、顺手写进去，即使内容完全正确、即使上一轮刚刚踩过这个坑，
也不行 —— 用户没让改就是没让改。

想记录的经验**先说出来**，由用户决定要不要落盘、落到哪里。

## 常用命令

```bash
npm run dev          # 开发模式：Vite dev server + Electron（带 HMR）
npm run build        # typecheck + 打包到 out/
npm run typecheck    # 只做类型检查
```

改完代码至少让 `npm run build` 通过再交付。

## 通过评论关闭 Issue

用户明确要求关闭 `naledao/Web2Term` 的 Issue 时，使用 `main` 上的 `.github/workflows/close-issue.yml`，无需直接执行 `gh issue close`。

1. 核对编号和标题，确认目标是仍开放的 Issue，不是 PR。用 `gh api user --jq .id` 确认当前账号是 `greatLiverheat605`（ID `75070770`）。
2. 将 `<编号>` 替换为实际编号，执行 `gh issue comment <编号> -R naledao/Web2Term --body '/close'`。必须新发评论，正文仅为小写 `/close`，不加空格、换行或说明。编辑旧评论或重跑旧工作流均无效。
3. 等待工作流完成，用 `gh issue view <编号> -R naledao/Web2Term --json state,url` 复核。只有 `state` 为 `CLOSED` 才报告已关闭并附上链接；若仍开放，检查工作流运行记录并说明原因，不重复发评论。

## 通过 Fork 和 `/merge-mac` 推送到上游 mac

用户明确要求推送时，保留 `origin` 指向 `naledao/Web2Term`。通过个人 Fork 和 `main` 上的 [merge-mac 工作流](https://github.com/naledao/Web2Term/blob/main/.github/workflows/merge-mac.yml) 快进上游 `mac`，不要直接推送上游、强推或执行 `gh pr merge`。**推到 Fork 或创建 PR 都不算完成。**

1. **核对账号和基线。** 用 `gh api user --jq .id` 确认当前账号为 `greatLiverheat605`（`75070770`）。执行 `git fetch origin mac main`，记录 `git rev-parse origin/mac` 的完整 SHA 作为推送前基线。
2. **检查全部新增提交。** `origin/mac` 必须是 `HEAD` 的祖先，`origin/mac..HEAD` 不得含合并提交。逐提交检查 `.github/`、`.gitmodules`、`.gitattributes`、根目录和 `docs/` 下的 `CODEOWNERS`，路径不分大小写，先改后撤也会被拒绝。受保护路径交给仓库所有者处理。按上文核对最终提交树和构建结果。
3. **推送到个人 Fork。** 执行 `git push https://github.com/greatLiverheat605/Web2Term.git HEAD:refs/heads/mac`。复用本人从 `greatLiverheat605:mac` 发往 `naledao/Web2Term:mac` 的开放 PR；没有时用 `gh pr create -R naledao/Web2Term --base mac --head greatLiverheat605:mac --draft` 创建，写明改动和验证情况。
4. **核准后新发评论。** 下列 `<编号>` 均替换为实际 PR 编号。草稿先执行 `gh pr ready <编号> -R naledao/Web2Term`。用 `gh api repos/naledao/Web2Term/pulls/<编号>` 复核作者、Fork 所有者、开放非草稿状态、目标分支和前后 SHA。仅当上游基线未变且 PR 的 `head.sha` 等于本地 `git rev-parse HEAD` 时，执行 `gh pr comment <编号> -R naledao/Web2Term --body "/merge-mac $(git rev-parse HEAD)"`。正文只能是命令、一个空格和 40 位小写 SHA。
5. **等待并复核。** 用 `gh run list -R naledao/Web2Term --workflow merge-mac.yml` 按 PR 编号和评论时间定位本次运行，执行 `gh run watch <运行ID> -R naledao/Web2Term --exit-status`。成功后重新 `git fetch origin mac`，确认 `git rev-parse origin/mac` 与申请合入的 SHA 一致、PR 为 `MERGED`，再用上游前后两个完整 SHA 执行下方 Windows 同步评估和 Mac 发版判断。

若基线变化，先基于最新上游 `mac` 重新整理线性提交并复核。工作流失败先查日志和远端状态，修正后按最新 SHA 新发评论；编辑旧评论或重跑旧工作流均无效。不要在结果未明时重复发评论。

## 推送 mac 后独立评估 Windows 同步需求

仅在 `mac` 分支执行本节。提交和推送仍需用户明确要求；评估不阻塞 Mac 发布，不改变 `main` 或便携版的发布流程。

1. 每次推送 `mac` 前记录远程 `mac` 的完整 SHA，成功后确认实际推送成功的完整 SHA。无论是否发版、是否仅涉及 Mac 或文档，主代理均将前后两个 SHA、仓库路径和 GitHub 仓库名交给一名独立的 Windows 同步评估子代理。
2. 子代理不继承对话历史（`fork_turns: "none"`），省略 `model` 和 `reasoning_effort`，继承主会话设置。只做差异评估与 Issue 跟踪，不切换分支、不改文件、不提交或推送代码、不将 `mac` 合回 `main`。
3. 只检查本次推送完整的提交范围与实际差异，对照最新 `origin/main` 及其远程 SHA。关注共享界面、模型接入、终端执行、数据格式、跨端协议和通用修复。排除 Windows 已有的实现和刚从 `main` 同步过来的内容；混合改动仅提取 Windows 需要的部分。
4. 确需同步时先检索本仓库已有 Issue；复用同一需求，按需补充，不重复建单。新单标题用 `[win] 同步 …`，正文列出前后 SHA、比较链接、关键提交与文件、Windows 受影响行为、建议同步范围、应保留的平台差异和验收要点，不附敏感信息。
5. 子代理返回依据和新建或复用的 Issue 链接，主代理向用户汇报。无需同步时说明理由，不建空单。无法确认基线、查询或建单失败时，明确报告失败原因和待办，不视为无需同步。

## 推送 mac 后按需申请发版

每次成功推送 `mac` 后，主代理另行判断 Mac 用户是否需要新客户端。此项与 Windows 同步评估互不替代，Mac 独有的修复也可能需要发版。

1. 查看上述两个 SHA 之间的实际差异。用户可见的功能、修复、安全更新，以及影响安装、启动、升级或兼容性的改动，都要考虑是否需要换包。仅涉及文档、流程说明等不影响交付的改动，说明无需发版的理由，不建空单。
2. 需要发版时，先查本仓库未关闭的 `[mac] 申请发版` Issue。同一批待发内容可复用并补充，保留每次推送范围和比较链接。正文中只保留一行以 `候选 SHA：` 开头的记录，冒号后直接填写最新的 40 位小写提交 SHA。候选提交已进入发布流程后不得替换，后续改动另开申请。
3. 在推送结果中返回新建或复用的 Issue 链接。查询、创建或更新失败时，报告原因和待办。
4. 维护者负责到提单为止。普通推送和提单都不发布、不改版本号。发布负责人审核候选提交，确定独立的 Mac 版本号，整理更新说明，从 `main` 手动发布 `mac-vX.Y.Z`，核对 `Web2Term.dmg` 和更新入口后回填版本、实际 SHA 和 Release 链接。失败时保留申请并说明阻塞原因。

申请模板：

```md
[mac] 申请发版 · <本次主要变化>

候选 SHA：<40 位小写提交 SHA>

- 推送范围与比较链接（before…after）
- 用户可见的变化、影响范围和发版理由
- 构建结果、真机验证情况及待验证项
- 升级注意事项、已知风险和关联 Issue
```
