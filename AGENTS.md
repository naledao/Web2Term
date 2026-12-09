# AGENTS.md

本文件约定 AI 智能体在本仓库中的工作方式。

## 运行方式

只用这一条命令运行项目：

```bash
npm run dev
```

不要为了"跑起来看看"而自己写启动脚本、探针脚本或后台任务去拉起 Electron。

## 测试分工：用户跑，智能体读日志

**智能体不跑测试，只负责写测试和读日志。**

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

交付标准是**「构建通过，等待测试」**，不是「已验证」。构建通过 ≠ 功能可用。

## 默认在 main 分支上开发

**默认直接在 `main` 分支上开发和提交。除非用户明确允许，否则不要创建任何其他分支**
（包括 `git switch -c`、`git checkout -b`、worktree，以及为了「先隔离一下」而开的临时分支）。

即使工具或通用规范建议「在默认分支上先开分支」，在本仓库也以这条为准。
提交和推送仍然只在用户要求时进行；注意推送到 `main` 可能触发自动发版和后端部署（见下文「推送后写更新说明」）。

## 不要主动编辑 tools 目录中的文件

**除非用户明确要求，否则不要编辑 `C:\codes\gpt-web-to-codex-terminal\tools` 目录及其子目录中的文件。**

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
npm run dist:win     # 打 Windows 安装包
```

改完代码至少让 `npm run build` 通过再交付。

## 推送前检查 README 和网站

每次推送前，都要根据本次改动检查根目录的 `README.md` 和 `website/` 是否需要更新。如有需要，在本次推送中一并更新。

## 推送 main 后同步便携分支

每次按用户要求推送 `main` 后，派出一名 `gpt-6.2-sol` 子代理，推理强度设为 `xhigh`（`fork_turns: "none"`）。把仓库路径、本次推送前后的提交 SHA 和下面的要求交给子代理。

1. 子代理切换到已有的 `portable-workspace` 分支，根据本次推送的提交范围同步便携版需要的改动，保留该分支的便携版实现和只构建、上传 Windows 便携 ZIP 的工作流。修改代码后运行 `npm run build`。
2. 子代理提交同步改动并推送 `portable-workspace`。如果本次 `main` 推送会发桌面新版，等该版 GitHub Release 和对应的 Windows 安装包发布后再推送便携分支，使 ZIP 上传到同一版本的 Release。
3. 共用同一检出目录时，由子代理完成分支切换和提交推送，结束后切回 `main`。

## 推送后写更新说明

推送到 `main` 时，各 workflow 按改动的路径触发：

| workflow | 触发条件 | 结果 |
| --- | --- | --- |
| `Build and Release Desktop` | 本次推送中**有任何文件不在**下列路径里：`backend/**`、`website/**`、`docs/**`、`tests/**`、`tools/**`、根目录的 `README.md` / `AGENTS.md` / `DESIGN.md` / `PRODUCT.md`、`backend-deploy.yml` / `website.yml` | patch 版本号加一并发布 Release；随后 `Build and Release Linux Agent` 上传 Linux Agent |
| `Build and deploy Go backend over SSH` | 改了 `backend/**` 或它自己 | 部署后端，不发新版本 |
| `website.yml` | 改了 `website/**` 或它自己 | 部署网站，不发新版本 |

准确的过滤规则以 `.github/workflows/desktop-release.yml` 里的 `paths-ignore` 为准。推送前先判断这次会不会发版，并告诉用户。

**会发新版本时**，推送后：

1. 用 `web2term-release-notes` 为新版本写更新说明，格式参照上一版，内容面向用户，先存为**草稿**。
2. 等这次 workflow 成功、GitHub Release 出现后，再发布这份更新说明。workflow 失败就保持草稿，并告诉用户。

**不发新版本时**（只改了后端、网站、文档、测试、诊断工具），不写更新说明。后端改动只要等部署 workflow 成功即可；失败就告诉用户。
用户能感知的后端变化，等下一次桌面端发版时写进那一版的更新说明。
