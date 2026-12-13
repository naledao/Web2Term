<a name="中文"></a>

<h1 align="center">
  <img src="website/public/brand-icon.png" width="72" alt=""><br>
  Web2Term
</h1>

<p align="center">
  <strong>用已有的 AI 网页账号操作本机和远程终端，无需 API Key。</strong>
</p>

<p align="center">
  <a href="package.json"><img alt="Electron 44" src="https://img.shields.io/badge/Electron-44-278494"></a>
  <a href="package.json"><img alt="React 19" src="https://img.shields.io/badge/React-19-087EA4"></a>
  <a href="package.json"><img alt="TypeScript 5.9" src="https://img.shields.io/badge/TypeScript-5.9-3178C6"></a>
  <a href="package.json"><img alt="Vite 7" src="https://img.shields.io/badge/Vite-7-8055D9"></a>
  <a href="#下载与安装"><img alt="Windows x64" src="https://img.shields.io/badge/Windows-x64-0078D4"></a>
  <a href="#下载与安装"><img alt="macOS arm64" src="https://img.shields.io/badge/macOS-arm64-687585"></a>
  <a href="#许可证与致谢"><img alt="License MIT" src="https://img.shields.io/badge/License-MIT-78A331"></a>
</p>

<p align="center">
  <a href="https://web2term.kangnasi.xyz">官网</a> ·
  <a href="#下载与安装">下载</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="docs/guide.md">使用手册</a> ·
  <a href="https://github.com/naledao/Web2Term/issues">Issues</a> ·
  <a name="english" href="docs/guide.en.md">English</a>
</p>

Web2Term 是一款面向 Windows 和 macOS 的桌面应用。你在对话中描述任务，AI 提出命令，Web2Term 在选定的机器上运行，并把输出、退出码和工作目录发回同一段对话。你可以逐条确认命令，也可以开启自动执行。

支持 **ChatGPT、Claude、Gemini、DeepSeek 和 Google AI Studio**。模型和使用额度由各平台的网页账号决定。使用本机或 SSH 终端无需注册 Web2Term 账号。

本分支维护 **Windows x64 便携版**。从安装版导入数据、换机或升级旧版前，请看[便携工作区迁移与更新说明](docs/guide.md#windows-安装版与便携版)。

## 下载与安装

| 平台 | 下载 | 如何使用 |
| --- | --- | --- |
| Windows x64 安装版 | [安装程序 (.exe)](https://github.com/naledao/Web2Term/releases/latest/download/Web2Term-Setup.exe) | 运行安装程序，按提示选择安装目录。 |
| Windows x64 便携版 | [免安装包 (.zip)](https://github.com/naledao/Web2Term/releases/latest/download/Web2Term-Portable-win-x64.zip) | 解压到可写目录，运行 `Web2Term.exe`。移动整个目录前先退出应用。 |
| macOS Apple Silicon | [选择最新的 `mac-v` 正式版](https://github.com/naledao/Web2Term/releases) | 下载 `Web2Term.dmg`，将应用拖入「应用程序」。 |
| Linux x86_64 设备端 | [命令行工具](https://github.com/naledao/Web2Term/releases/latest/download/web2term-linux-amd64) · [SHA-256](https://github.com/naledao/Web2Term/releases/latest/download/web2term-linux-amd64.sha256) | 让桌面端连接 Linux 设备，无需开启 SSH 服务。见[接入指南](docs/guide.md#linux-设备接入)。 |

桌面安装包已包含运行环境。Windows 和 macOS 独立发版，GitHub 的 **Latest** 指向 Windows 版。便携包和 Linux 工具可能稍后上传，可在 [Releases](https://github.com/naledao/Web2Term/releases) 查看历史版本。

<details>
<summary>首次打开 Mac 版、升级旧版本或迁移便携版</summary>

- **macOS** 目前仅支持 Apple Silicon。安装包使用 ad-hoc 签名，尚无 Developer ID 签名或 Apple 公证。首次打开遇到提示时，请参阅 [macOS 安装说明](build/macos-installation.md)。
- **Mac 0.2.1 及更早版本** 需要退出后手动覆盖安装一次。从 0.2.2 起，可在「设置 → 更新与诊断」中下载更新。
- **Windows 便携版** 将工作区保存在程序目录下。请妥善保管含有对话和文件的 `Data/` 目录及备份。详见[安装与升级](docs/guide.md#安装与升级)。

</details>

## 快速开始

1. 点击左侧「本电脑」或项目旁的 **＋**，选择「本地终端」或「SSH 连接」。
2. 选择 AI 平台，在「原始」视图登录网页账号，然后切回「专注对话」。
3. 打开右侧「控制」，确认 **终端模式** 和 **提示词注入** 已开启，核对目标机器和工作目录。
4. 选择 **手动执行**，发送任务。检查 AI 提出的命令，点击「运行」查看结果。

如果当前目录是 Git 仓库，可以先试试这句话。

> 看看我还没提交哪些改动，区分已修改和新增的文件。只查看，不修改。

假设 AI 提出 `git status --short`，终端返回以下内容。

```console
$ git status --short
 M src/app.ts
?? docs/usage.md
```

AI 收到输出后，就能告诉你 `src/app.ts` 有尚未暂存的修改，`docs/usage.md` 是未跟踪的新文件。你可以接着问「只看第一个文件，具体改了什么？」

> [!IMPORTANT]
> 终端命令会在所选机器上实际运行。命令输出、通过「读取」上传的文件和桌面操作截图会发送给当前 AI 平台。处理敏感项目时，请先核对命令和文件范围。要独立操作，可从右侧 **＋** 新开终端，它的输出不会自动发给 AI。

## 主要功能

| 场景 | 用法 |
| --- | --- |
| 管理长对话 | 按项目共享说明，通过 `//` [压缩会话或交接到另一个账号](docs/guide.md#按需技能)。 |
| 审查代码 | 查看本机或 SSH 仓库的 Git 差异，在本机项目里让 AI [审查指定提交](docs/focus-git-review-design.md)。 |
| 远程开发 | 通过 SSH 浏览文件、用 SFTP 编辑文本、查看 Linux 主机资源。也可以连接 [Linux 设备](docs/web2term-desktop-connection.md) 或 [Windows 远程终端](docs/windows-agent.md)。 |
| 运行长任务 | 将构建交给[后台任务](docs/background-tasks.md)，完成后把结果发回原对话。 |
| 定期检查 | 设置[定时任务](docs/scheduled-tasks.md)，需要提醒时使用 [QQ 邮件通知](docs/qq-mail-settings.md)。 |
| 查看数据 | 从[工具箱](docs/guide.md#工具箱与-github-仓库管理)连接 MySQL、浏览 Redis 或打开 Nacos 控制台。 |

各平台可用功能有所不同。查看[平台功能对照表](docs/guide.md#平台功能对照表)或[官网交互演示](https://web2term.kangnasi.xyz/#workflow)。

### Computer Use

在 **Windows x64** 本机会话的「专注对话」中，输入 `//` 选择「电脑操作」，让 AI 查看窗口、点击和输入。快速来回晃动鼠标可中断所有会话的桌面操作，终端命令和后台任务仍会继续运行。

目前支持 ChatGPT 和 DeepSeek。Gemini 对话模式、Claude 和 Google AI Studio 已接入，实际桌面操作仍待验证。详见 [Computer Use 使用说明](docs/guide.md#computer-use)。

## 从源码运行

桌面端使用 Electron、React 和 TypeScript。准备 Node.js 22 和 npm，在仓库根目录执行以下命令。

```bash
npm ci
npm run dev
```

使用 `npm run typecheck` 检查类型，使用 `npm run build` 构建到 `out/`。在 Windows x64 上构建本分支还需要 .NET 8 或更高版本的 SDK 和 Go 1.27.0 或更高版本。首次构建前运行 `npm run helper:restore` 准备依赖。使用 `npm run dist:portable` 将便携 ZIP 打包到 `release/`。

- [桌面端构建与打包](docs/guide.md#源码开发与构建) · [源码目录](docs/guide.md#技术与目录) · [协作约定](AGENTS.md)
- [Linux 设备工具](agents/linux/README.md) · [自建后端](backend/README.md) · [官网源码](https://github.com/naledao/Web2Term/tree/main/website)
- [Windows 安装版](https://github.com/naledao/Web2Term/tree/main) · [Windows 便携版](https://github.com/naledao/Web2Term/tree/portable-workspace) · [macOS 分支](https://github.com/naledao/Web2Term/tree/mac)

## 反馈与排查

遇到问题时，先查看[常见问题和日志位置](docs/guide.md#设置数据与排查)。可以在客户端标题栏点击「反馈」，或提交 [GitHub Issue](https://github.com/naledao/Web2Term/issues/new)。请附上系统、客户端版本、模型平台、复现步骤和预期结果，分享日志或截图前请遮盖账号、凭据和私人内容。

## 许可证与致谢

Web2Term 采用 MIT 许可证（见 [`package.json`](package.json)）。SSH 任务管理器的采集器改编自 [sysmon](https://github.com/s3644/sysmon)，保留其 [Apache-2.0 许可证](src/main/ssh-monitor/LICENSE)。

友情链接 · [LINUX DO](https://linux.do/)
