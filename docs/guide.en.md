# Web2Term user guide

[中文首页](../README.md) · [中文手册](guide.md) · [Website](https://web2term.kangnasi.xyz) · [Releases](https://github.com/naledao/Web2Term/releases)

Web2Term turns a web AI conversation into a local agent that can work on your projects. Sign in with an existing **ChatGPT, Claude, Gemini, DeepSeek, or Google AI Studio** web account. No model API key is required.

Describe a task and review each proposed command, or let Web2Term run it automatically. The client sends the output, exit code, and working directory back to the same conversation. Local and SSH sessions do not require a Web2Term account.

- [Downloads](#downloads-and-installation) · [First session](#desktop-workflow) · [Accounts and skills](#views-accounts-and-skills) · [Platform support](#platform-support) · [Computer Use](#computer-use-on-windows)
- [Terminals, files, and tools](#terminals-files-and-tools) · [Windows devices](#windows-remote-terminal) · [Linux devices](#linux-device-tool-setup)
- [Scheduled tasks](#scheduled-tasks) · [Email notifications](#email-notifications) · [Settings](#settings-release-notes-and-diagnostics) · [Development](#development-and-validation)

## Downloads and installation

Windows and macOS have independent versions. On [GitHub Releases](https://github.com/naledao/Web2Term/releases), Windows uses `vX.Y.Z` and Latest. Mac releases use `mac-vX.Y.Z`.

| Program | Release target | Download |
| --- | --- | --- |
| Web2Term desktop client | Windows x64, NSIS installer | [Web2Term Windows installer](https://github.com/naledao/Web2Term/releases/latest/download/Web2Term-Setup.exe) |
| Web2Term portable | Windows x64, ZIP | [Download the portable edition](https://github.com/naledao/Web2Term/releases/latest/download/Web2Term-Portable-win-x64.zip) |
| Web2Term desktop client | macOS Apple Silicon, arm64 DMG | [Download Web2Term.dmg from the newest stable mac-v release](https://github.com/naledao/Web2Term/releases). |
| Linux device tool | Linux x86_64 / amd64 | [Binary](https://github.com/naledao/Web2Term/releases/latest/download/web2term-linux-amd64), [SHA-256 checksum](https://github.com/naledao/Web2Term/releases/latest/download/web2term-linux-amd64.sha256) |

The desktop installer includes its runtime. You only need Node.js and npm for source development. Install external programs such as Git and GitHub CLI on the machine where they run.

On macOS, drag the app into Applications. The package uses **ad-hoc signing without a Developer ID or Apple notarization**. See the [macOS installation guide](../build/macos-installation.md) for first-launch issues. The release workflow currently provides neither an Intel Mac installer nor a Linux desktop installer. Windows supports downloading and installing updates in the app.

**Mac users on 0.2.1 or earlier need to replace the app manually once.** Download `Web2Term.dmg` from the newest stable `mac-v` release, quit Web2Term and replace it in Applications. Versions 0.2.0 and 0.2.1 can also open the download in your browser from Settings → Updates & Diagnostics.

Starting with Mac 0.2.2, Settings → Updates & Diagnostics shows the build number and download progress for future updates. Save your work and let tasks and transfers finish, then select Restart and Install and confirm. The app verifies signatures on both the update feed and the installer.

### Windows portable edition

Extract the portable ZIP to a writable folder on a local or removable drive and run `Web2Term.exe`. The portable ZIP and Linux tool may appear after the Windows installer. If either is missing, check [earlier releases](https://github.com/naledao/Web2Term/releases).

If you already have Web2Term installed on Windows, you can also get the portable ZIP from **Settings → Updates & Diagnostics → Windows x64 Portable → Download ZIP**.

- **Import your workspace.** Update and open the installed client, then quit it from the system tray. In an empty portable workspace, choose **从本机安装版导入** and select **预览导入** to review the projects, conversations, and attachments. Choose **确认复制并重启** to copy the data and restart. Sign in again as needed.
- **Move to another PC.** Select **退出并移走工作区** in the system tray. Wait for the app to exit, then move or copy the entire folder. Use one copy on one PC at a time. On the next PC you can read saved local history, attachments, and drafts before signing in, locating external projects, or rebinding scheduled tasks. Select unsent files again. Keep `Data/` and its backups private because they contain readable conversations and files.
- **Upgrade from a build without the launcher.** Extract the new ZIP into an empty folder. Fully exit the old version and copy `Data/` and any `Projects/` folder next to the new `Web2Term.exe`. Keep the old folder until you confirm that the migration worked.
- **Update with the launcher.** Save your edits and finish pending drafts, then choose **Download and update** in **Settings → Updates & Diagnostics**. After verifying the download, the app waits for tasks and transfers to finish and checks for unsaved work before switching versions and restarting. It keeps `Data/` and `Projects/` in place. If the new version fails its startup check, the launcher restores the previous program and workspace snapshot.

## Desktop workflow

1. Use **＋** beside “本电脑” or a project to create a local, SSH, or Web2Term conversation. A project's optional local directory becomes the starting directory for new local sessions.
2. Choose ChatGPT, DeepSeek, Gemini, Claude, or AI Studio, then switch to Original view to sign in. Gemini and AI Studio use Google accounts. If Google blocks sign-in, use the sign-in retry button in the banner above the page. ChatGPT, DeepSeek, Gemini, and Claude can add isolated accounts from the Focus view account picker.
3. In the right “控制” tab, enable terminal mode and prompt injection, then check the target machine and directory.
4. Choose manual or automatic execution. In manual mode, select “运行” (run) or “读取” (read) to approve each request. Both modes send results back to the model. In Focus view, the queue above the composer shows which messages are waiting to be sent.
5. Pause and resume automatic execution as needed. Ending a task stops generation, the foreground command, and further automation. Background processes have their own lifecycle.

For example, open a task list project and ask “Find the component that renders the list. Explain how you'd add a filter for unfinished tasks. Wait for my approval before editing.” Once you agree on the plan, continue in the same chat with “Add a ‘Show unfinished only’ switch. Show all tasks by default. Run the project's build and summarize the changes.” Review the diff, then try switching the filter on and off in your app.

> [!IMPORTANT]
> Commands run on the selected machine. Web2Term sends command output, files you approve for upload, and Computer Use screenshots to the selected AI service. Review the scope before sharing sensitive data. A separate terminal opened with **＋** on the right keeps its output out of the chat.

To use **ChatGPT Dot**, select ChatGPT in the toolbar, then click the **Dot** button beside the dropdown. Dot uses the current ChatGPT account. Click the button again to return to the ChatGPT home page. Dot's Focus view supports terminal execution, attachments, returned results, and Dot's native confirmation cards. Changing Dot's avatar in Original view updates the icon in the Focus header and beside replies. Dot's website currently offers a single conversation and has no model settings, stop-generation control, or message editing and resending. Ending a Dot task stops the Web2Term workflow.

Projects group conversations and share supplementary Markdown instructions. Removing a project preserves its conversations under “本电脑”. Conversations outside projects store instructions per machine and working directory, without automatic inheritance by subdirectories.

Once you set a local directory for a project, choose “在资源管理器中显示” (Show in Explorer) — or “在访达中显示” (Show in Finder) on Mac 0.2.3 and later — from the “…” menu beside the project in the sidebar to locate its folder. If the folder moves, select it again in “编辑项目” (Edit Project).

## Views, accounts, and skills

- **Windows workspace.** Choose Orbit, Mist, Forge, or Pulse in the title bar. Under **Settings → General**, you can follow the system theme, reduce transparency, or enlarge chat and terminal text.
- **Windows layouts.** Each session remembers its layout. Choose side-by-side or stacked panels, review Git changes in a local or SSH repository alongside the conversation, or open a second terminal manually. Its output stays out of the chat unless you share it.
- **Three chat views:** **Focus view** (default), **Original** (embedded website), and **Local summary** (configured under **Settings → 对话**).
- **On-demand page loading.** At startup, chat pages load as needed when you open a conversation or an eligible background task needs its page. Use **释放网页内存** in an inactive conversation’s sidebar menu to unload its idle pages while keeping sign-in, history, and terminal connections. To load all saved conversations on the next launch, choose **全部加载** under **Settings → 对话 → 启动时加载对话网页**.
- **Multi-account management & isolation:** ChatGPT, DeepSeek, Gemini, and Claude each support adding labeled accounts (`1–40` characters) in Focus view. Each account uses an isolated Electron partition (`persist:<platform>-<id>`) with separate login cookies and session URLs, supports **有额度 / 无额度** (quota) tagging, and allows removing non-default accounts (wiping local storage/cache/auth).
- **Instruction history:** The Control panel lists the three most recent commands, questions, and tool requests. File reads can be run again on the original host and sent back to the model. Other newly supported tool requests can be copied.
- **Focus-view model & composer tools:** ChatGPT (model & reasoning effort Instant / Medium / High), Gemini (model & thinking level), and Claude (model incl. More models & effort) can be read and switched in the Focus header; DeepSeek shows fixed model info plus **深度思考** and **智能搜索** toggles beside the attachment button.
- **Claude thinking:** Focus view shows live thinking steps while generating, automatically expands the page's thinking disclosure (including nested sub-steps) once the reply settles, and syncs the full reasoning block separately from the final answer.
- **Gemini modes and usage:** New conversations in Focus view default to Tasks. Switch to Chat in the composer before sending the first message. After that, the mode is shown beside the attachment button. Tasks hides the thinking-level control and shows thinking progress as it happens. You can expand the progress panel again after the reply. The Focus header shows the active account’s current and weekly usage, with reset times and manual refresh.
- **AI Studio thinking and temporary chats.** Focus view displays thinking separately. When the website reports a permission denied error (403), Web2Term reruns that reply and increases the delay by 0.5 seconds on each retry. A temporary chat cannot be reopened from a history link after you leave it.
- **Outbound send queue & rich rendering:** The send queue shows the active send, retry reason, and numbered waiting messages (waiting user items can be edited, deleted, or pulled back with `↑` in an empty composer; active sends take a two-click cancel). Answers render KaTeX math, Mermaid diagrams (diagram/source toggle), and an isolated sandbox **HTML live preview** window (`运行预览`: desktop, 390px mobile, source view, re-run; up to 2M characters), plus context token breakdown and full-prompt injection countdown. ChatGPT also supports inline message editing, single/multi-question interactive Smart UI radio cards, native charts, citation popovers, and native file previews.
- **Selection questions and side chats** open a separate conversation on the same platform without executing terminal commands. On ChatGPT, DeepSeek, Gemini, and Claude, “询问 AI” includes context from locally saved messages.

### Platform support

Computer Use integrations marked “pending live testing” still need verification with the live website and desktop apps.

| Feature | ChatGPT | DeepSeek | Gemini | Claude | AI Studio |
| --- | --- | --- | --- | --- | --- |
| Original website, terminal execution, result delivery | Yes | Yes | Yes | Yes | Yes |
| Locally saved conversation summary | Yes | Yes | Yes | Yes | — |
| Focus conversation view (default) | Yes | Yes | Yes | Yes | Yes |
| Multi-account isolation & quota flags | Yes | Yes | Yes | Yes | — |
| Focus-view model / thinking controls | Model & effort | Fixed info + DeepThink / Search toggles | Model & thinking level | Model & effort | — |
| Compaction, handoff export, account handoff (`//`) | Yes | Yes | Yes | Yes | — |
| Inline message edit, Smart UI cards, native charts, citations | Yes | — | — | — | — |
| Computer Use, local Windows x64 sessions | Yes | Yes | Chat mode, pending live testing | Pending live testing | Pending live testing |
| Side chat & selection questions (`询问 AI`) | Yes | Yes | Yes | Yes | — |
| Full-file attachments through `read_files`, local / SSH | Integrated | Integrated | Integrated; automatic delivery awaits user acceptance | Integrated | — |
| Managed background commands | Yes | Yes | Yes | Yes | — |
| Scheduled tasks through `scheduled_task` (`//` skill) | Integrated | Integrated | Integrated | Integrated | — |
| Email notifications through `send_email` (`//` skill) | Integrated | Integrated | Integrated | Integrated | — |

The right panel's **＋** menu adds personal terminals, background tasks, scheduled tasks, GitHub repository management, or a side chat. Personal terminals are independent shells whose output is not automatically sent to the model.

In the right control panel, sign in to Web2Term to upload saved Markdown notes to your account. On another device or in another project, preview a note from the same account, replace or append to the editor contents, and save.

“查看工具提示词” manages the always-available catalog: **file reading (`read_files`)** and **background tasks (`background: true`)**.

### On-demand skills, compaction, and account handoff (`//`)

In **Focus view** for ChatGPT, DeepSeek, Gemini, or Claude, type `//` at the start of the composer or on a new line to open the skill picker.

1. **On-demand tool skills (`定时任务`, `邮件通知`, `电脑操作`):** Enabled by default for new conversations without occupying every system prompt. Selecting them attaches removable chips to the current message; on send, the model calls `read_tool_prompt` to fetch the latest definition (and live Computer Use `step_token`s). Click the slider button on any chip to toggle that tool per conversation, inspect/copy its full prompt, or set Computer Use's result delivery delay (`0–600` seconds).
2. **Compact conversation (`压缩会话`):** Available once the chat has a website URL and no active response/send/tool is running. Exports `source.md`, checks the context budget (at least 1,000 estimated tokens and net savings; summary + handoff overhead ≤ 70% of current context), generates `summary.md` on an isolated background page, and imports it into a continuation chat while preserving the workspace entry, terminal connection, scroll position, and local display history chain with a `✓ 会话已压缩` divider. Files live under `exports/compactions/<job-id>/`. See [conversation compaction details](conversation-compaction.md).
3. **Export task handoff (`生成任务交接文档`):** Pick any supported platform (and specific account on multi-account platforms) to generate an independent Markdown handoff document and export it locally (`任务交接-*.md`).
4. **Handoff to next account (`交给下一个号工作`):** Uses the next account marked **有额度** on the same platform to summarize and open a continuation chat on that account, migrating unsent drafts, skills, and pending attachments into the same workspace and inserting an account-handoff divider.
5. **Review Git commits (`审查 Git 提交`).** Select the skill in a Focus conversation connected to a local Git repository and send one or more commit SHAs. The model uses read-only terminal `command` requests to inspect diffs and related code, then shows individual P0–P3 findings in the same conversation. Expand a file location to see the code at the reviewed commit. Findings with insufficient evidence are marked as pending verification. The review turn ends automatically, and you can follow up in the same conversation to explicitly authorize a fix. See the [Git review guide](focus-git-review-design.md).
6. **Organize project constraints (`整理项目约束`, Windows).** In a workspace assigned to a project, save or discard pending note edits and select this skill on its own. Send it directly to organize long-term project constraints, or specify whatever scope and action you want (specific project documents/paths, conventions from the current conversation, direct text entries, or deduplicating, grouping, condensing, updating, or removing existing notes). Afterward you can continue refining notes directly in the same conversation without re-selecting the skill or passing turn tokens. Local sessions with a bound project directory can read project documents and quote excerpts with file names and line numbers; sessions without a readable local directory organize from the conversation, your instructions, and existing notes. Conflicting replacements, removals, and full overwrites of non-empty notes require your confirmation, within the 64 KiB note limit.

Gemini uses Tasks mode for both summary/handoff generation and continuation chats during compaction, task handoff export, and account handoff.

## Computer Use on Windows

Computer Use discovers and launches applications, observes real windows, and performs clicks, text entry, key combinations, scrolling, and dragging. Screenshots are uploaded as images to the current model website; operation receipts and subsequent observations return to the same conversation. No separate vision-model API key is required.

**Desktop actions are available in local Windows x64 sessions.** The source integrates ChatGPT, DeepSeek, Gemini, Claude, and Google AI Studio. Live testing is pending for Gemini Chat mode, Claude, and AI Studio. Windows installers include the desktop helper.

1. Open a **local session** and sign in to the model website. In Gemini, select Chat before sending the first message. In Google AI Studio, turn off Structured outputs in Run settings and choose a model that accepts images.
2. Enable terminal mode and prompt injection in “控制”.
3. In Focus view, type `//` and select **电脑操作** (enabled by default for new local sessions; click the slider button on its chip to toggle per conversation or configure result delivery delay `0–600` seconds).
4. Describe a goal, such as opening PowerPoint and creating a slide. The model can discover the application, inspect its window, and operate the current interface while the top-center desktop overlay tracks goal, current action, step count, and completion.

| Capability | Current scope |
| --- | --- |
| Applications and windows | Discover/launch applications, open files, folders or URLs, find/focus windows, and inspect associated menus and dialogs. |
| Observation | Single-display, window, or cropped-region screenshots; optional Windows accessibility controls, focus, and supported text selections. |
| Mouse and keyboard | Single/double clicks, text entry, keys and key combinations, scrolling, and bounded dragging within one visible application window. |
| Selection through dragging | Hold, move, and release the mouse to select text, draw a selection rectangle, or operate a canvas in applications that support it. Check the resulting interface to confirm selection. |
| Waiting and progress | Wait for window, text, control, or registered background-task conditions while retaining the task goal, steps, and actual receipts. |

Drag coordinates refer to the latest window screenshot. Cross-window paths and holding a button across separate requests are not supported. Region screenshots accept rectangle coordinates, but there is no dedicated user-operated drag-to-crop entry point. Successful input delivery alone does not establish that a file was saved, a message sent, or a drop accepted.

**To emergency-stop Computer Use, shake the mouse back and forth repeatedly while it controls the desktop.** The gesture interrupts desktop operations across all sessions and releases keys or mouse buttons held by the helper; the top overlay shows the stop state for six seconds. Detection requires at least four direction reversals within 1.2 seconds, with at least 40 physical pixels per reversal. Ordinary one-way movement, small jitter, and injected pointer movement do not contribute.

Emergency stop interrupts Computer Use desktop operations across sessions and releases helper-held input, while leaving terminal commands, conversation sends, compaction, scheduled deliveries, and background work running. “结束任务” stops the current session task. Repeated ordinary keyboard/mouse interference can pause Computer Use; a new message in the same conversation continues a task paused by user input, starting with a fresh observation.

## Terminals, files, and tools

- **Local:** persistent Windows PowerShell or macOS `/bin/zsh`, retaining directory, variables, and functions. macOS uses a non-interactive login shell with empty stdin; put additional login `PATH` configuration in `~/.zprofile` and reset the terminal afterward.
- **SSH:** separate shells for manual interaction and model commands, with directory synchronization where possible. Includes SFTP browsing, upload/download, PDF preview, **built-in CodeMirror remote text editing** (UTF-8 files up to 1 MB, JSON/SQL highlighting, line wrap, `Ctrl+S` save, BOM & LF/CRLF/CR preservation, SHA-256 conflict detection, atomic replacement), full-file model attachments, and remote Git inspection.
- **SSH host identity on Windows.** Automatic connections pause when the client has no saved fingerprint for a host or the host key changes. Reconnect manually and verify the SHA-256 fingerprint with the administrator over a separate trusted channel before accepting it. The portable edition stores fingerprints separately on each computer, so verify them again when switching computers.
- **SSH task manager** is available on Windows and on Mac starting with Web2Term 0.2.1. Connect to a Linux host over SSH, then choose “任务管理器” from “终端操作” or the panel’s “＋” menu. It shows 60-second CPU, RAM and per-GPU utilization and VRAM trends, plus the top 20 processes by CPU, RSS or NVIDIA compute memory. The read-only sampler, adapted from [sysmon](https://github.com/s3644/sysmon) under [Apache-2.0](../src/main/ssh-monitor/LICENSE), uses a separate SSH channel and requires Python 3.6+ and readable `/proc` on the host. GPU readings use `nvidia-smi` or AMDGPU sysfs where available. Sampling stops when paused or hidden.
- **Web2Term:** one PTY per workspace, shared by manual input and model commands. File browsing, `read_files`, and the Git panel are not integrated for this transport.

The `read_files` tool uploads complete snapshots of 1–3 non-empty files, at most 20 MiB each and 25 MiB combined, subject to the website's own restrictions. Relative paths use the command terminal's directory. Existing website drafts are preserved; uncertain submissions are not automatically sent again. See [file-reading details](ai-file-reading.md).

For long-running non-interactive work, the model sets `background: true` in its command JSON. The software starts the process, records its PID, creates stdout/stderr logs and an exit-code file, and monitors completion. Startup timeout is at most 30 seconds; it does not limit the full job. The original conversation receives a creation notice and a final result when delivery conditions allow. Closing the tab preserves observation; restarting the client restores records and resumes observation once the original execution target is available. Ending the task cancels automatic delivery while leaving background processes running. The panel currently provides no process stop/restart action.

The toolbox opens minimizable tool windows:

| Tool | Current scope |
| --- | --- |
| Git | Read-only local and SSH repository inspection, history, file statistics, unified and side-by-side diffs. Use the terminal for writes. |
| MySQL | Saved connections, table search, data/comments/DDL, table creation/deletion, schema export, primary-key-based field edits and row deletion, and single-statement SQL. Queries display at most 200 rows; writes directly affect the database. |
| Redis | Read-only standalone Redis browsing with credentials, DB selection, TLS, key search, pagination, TTL, common data types, and JSON formatting for strings. |
| Nacos | Embedded console with saved URLs/namespaces and browser navigation controls. |

**MySQL, Redis, and Nacos connect from the desktop computer**, without an automatic SSH or Web2Term tunnel. `127.0.0.1` refers to that computer. Database passwords use system-backed encryption.

**＋ → GitHub 仓库管理** uses the locally installed `gh` and its active `github.com` account. It supports account checks, AI-assisted login, logout, repository search/filtering/sorting, and cloning into a selected local directory with progress. AI-assisted login requires a local terminal with terminal mode and prompt injection enabled.

## Windows remote terminal

Any Windows client can expose itself as a PowerShell remote device for other clients signed in to the same backend and account, without installing sshd or extra tools.

- **Enable:** open **Settings → web2term devices** and turn on the local remote terminal. The first enable creates a device ID bound to the current backend and account; restarts and reconnects keep the same ID.
- **Connect:** sign in to the same backend and account from another Web2Term client, refresh the device list, and connect to this Windows machine.
- **Runtime:** PowerShell runs under ConPTY, preferring PowerShell 7 and falling back to the built-in PowerShell 5.1. Each device supports up to 3 terminals, each keeping its own directory, variables, and output.
- **Scope:** off by default. Once enabled, remote terminals run with the Windows user privileges of the client. The client stays online while minimized to the tray; quitting the app, disabling the switch, an expired login, or switching credentials revokes terminals. The record is bound to the backend and user ID, so switching backend or account requires enabling it again.
- **Versions:** both the device and the connecting client need the build with PowerShell protocol support; older clients only speak remote POSIX shell.
- **Logs:** runtime logs live in `%TEMP%\gpt-login-diag\web2term-windows-agent-*.log` and the path appears in device settings. This build starts with the client and registers no Windows service or login startup item.

See [Windows remote terminal and validation](windows-agent.md) for details.

## Scheduled tasks

Open **＋ → 定时任务** to save a schedule and a natural-language task, or select the `定时任务` skill chip via `//` and ask the model to create one. Supported schedules include minute/hour/day intervals, daily, weekdays, weekly, and five-field Cron expressions with a timezone. Fixed intervals are at least one minute; creating a plan does not execute it immediately.

```json
{"type":"scheduled_task","schedule":{"kind":"interval","minutes":30},"prompt":"Check the project's background services and investigate any failures."}
```

The AI can list, inspect, update, and delete existing plans in the current conversation. It uses the saved plan ID and revision to update the original plan without recreating it. The management tab supports pause/resume, editing, deletion, running immediately, and recent delivery records. Plans and delivery history persist locally across client restarts.

- Keep the client running. After exit or sleep, missed occurrences merge into the latest one when the client resumes.
- Delivery requires the original workspace, model platform, account, conversation, execution machine, and directory. Eligible terminal tasks can load their chat page and deliver in the background. Tasks involving desktop interaction require the original workspace to be selected. Terminal mode, prompt injection, and the scheduled-task tool must be enabled. Busy pages, drafts, disconnections, and pauses hold delivery. A global emergency stop only interrupts Computer Use and does not hold scheduled task delivery.
- A sent occurrence confirms delivery of the task message. Check the original conversation for the AI's actual work; uncertain submissions require review and are not automatically sent again.

See the [scheduled-task guide](scheduled-tasks.md) for calendar schedules, management, and delivery conditions.

## Email notifications

Under **设置 → 邮件通知**, save the receiving QQ Mail address, the sender's QQ Mail address, and its SMTP authorization code. Both addresses use personal `@qq.com` mailboxes and may be the same; sender and recipient settings are independent. Enable **邮件通知** (default on for new conversations) and select its `//` skill chip in Focus view with terminal mode and prompt injection enabled. Computer Use is not required.

Ask the model to email a result or reminder. The `send_email` tool accepts only a subject and a plain-text body; the client supplies saved addresses and credentials:

```json
{"type":"send_email","subject":"Task completed","body":"The task is complete.\nPlease review the project report."}
```

Subjects are limited to 200 characters without line breaks; bodies to 20,000 characters. Attachments and recipient overrides are not supported. The SMTP authorization code is encrypted with system-backed storage and is not provided to the AI. Email is sent from the desktop computer, including in SSH and Web2Term device workspaces.

Results return to the original AI conversation and appear in the terminal. Each call is durably deduplicated; historical replies do not trigger delivery again. Uncertain sends are not automatically retried. **SMTP acceptance does not prove inbox delivery**; check the inbox and spam folder.

Combine skills by selecting both `定时任务` and `邮件通知` via `//` and asking, for example, “Every weekday at 9 a.m., check the services and email me if there is a problem.” The scheduled-task delivery conditions still apply, and email must be configured and enabled. See the [email-notification guide](qq-mail-settings.md) for setup and user-run checks.

## Linux device tool setup

Install on Linux x86_64:

```bash
curl -fLO https://github.com/naledao/Web2Term/releases/latest/download/web2term-linux-amd64
curl -fLO https://github.com/naledao/Web2Term/releases/latest/download/web2term-linux-amd64.sha256
sha256sum -c web2term-linux-amd64.sha256 &&
  sudo install -m 0755 web2term-linux-amd64 /usr/local/bin/web2term
```

The desktop client also offers a checksum-verified download under **设置 → 远程设备**. Device assets are uploaded by a separate workflow after the desktop release, so they may appear later.

Select **登录 Web2Term** at the bottom of the desktop sidebar and sign in with your email and a six-digit code. For a self-hosted server, first save the matching address under **设置 → 账号与同步 → 服务器 · 高级**. With the Linux user who should own the terminal, run:

```bash
web2term set server
web2term login
web2term run
web2term status
```

Enter the backend address at the interactive prompt. Both programs default to `https://web2term.kangnasi.xyz`. To use a custom server, select it in Settings → Account & sync → Server → Advanced and save the address. Use the same backend and account on both sides. Custom HTTP/HTTPS base URLs may include a port and deployment path. Do not append API endpoints, WebSocket paths, query parameters, or credentials. The client connects to `/ws/desktop`, the device to `/ws/agent`; deployment paths are preserved.

`run` starts an independent background process and returns, surviving shell or SSH disconnection. Confirm that `status` reports a heartbeat acknowledged by the server before selecting the device from **＋ → web2term**. The desktop's device settings also support renaming devices.

For boot startup on a systemd Linux host, run as the same user:

```bash
web2term autostart enable
web2term autostart status
web2term status
web2term autostart disable
```

Do not prefix `autostart enable` with sudo: the tool requests elevation when needed and installs a `web2term-<UID>.service` that runs as the original user with the original configuration and device ID. Initial migration from a manually started daemon closes active terminals. `stop` stops the current process while preserving boot startup; `autostart disable` disables startup and stops the service. OpenRC, WSL without systemd, and ordinary containers are outside this feature's scope.

Each device allows **3 PTYs**, shared by workspace terminals, additional terminals, and background observation channels. The desktop currently maintains one Web2Term device connection; selecting another device disconnects the previous device's terminals. Recoverable device network failures reconnect automatically, but old shells are not restored. Reconnect from the desktop to create a new terminal.

After changing credentials or backend settings, restart the process. For upgrades, stop the old process as its original user, replace the binary, then use `run` or `autostart enable` to resume. Configuration is stored at `$XDG_CONFIG_HOME/web2term/config.json`, defaulting to `~/.config/web2term/config.json`, with `0600` permissions; it contains the access token. Model website login, backend login, and GitHub CLI login are separate.

See the [Linux tool README](../agents/linux/README.md) and [terminal protocol](../agents/linux/docs/terminal_protocol.md) for details. Device login prints its diagnostic log path; `status` reports runtime log paths. Desktop connection and attachment diagnostics are under the system temporary directory's `gpt-login-diag/`. Share relevant logs instead of token-bearing configuration files.

## Settings, release notes, and diagnostics

The **版本更新说明** (release notes) panel and its unread badge (`99+`) cover updates for your platform and announcements for everyone. The Windows installer and portable editions share the same notes. Select **全部已读** (mark all as read) to mark all notes available on this platform as read on this machine.

Select **反馈** (feedback) and sign in to Web2Term to report a problem, suggest an improvement, or track your submissions. Web2Term uses your sign-in email as the contact address for feedback. When the backend has SMTP configured, each new submission is emailed to every enabled administrator. Accounts with administrator access can open **管理后台** (admin console) to manage feedback, release notes by platform, and accounts.

Open Settings from the gear at the bottom of the sidebar. The seven pages cover general preferences, account and sync, remote devices, network proxies, web sign-in import, email notifications, and updates and diagnostics. Search for a setting at the top of the window and select a result to jump to it. General choices save immediately. Each editable section has its own save action, and closing Settings with unsaved changes asks whether to keep editing or discard them. Model website, Web2Term service, SSH, and update download proxies are configured separately. Model website proxy changes wait until running tasks finish.

## Development and validation

The desktop release workflow uses Node.js 22 and npm. On Windows x64, install the .NET 8 SDK or later. Run `npm run helper:restore` before building if the helper dependencies are missing from your local cache. See the [Windows helper notes](../native/computer-use/windows/README.md#构建与启动).

On Windows, `npm run build` on the `portable-workspace` branch also compiles the [portable launcher](../native/portable-launcher/) using Go 1.27.0 or later. Run `npm run dist:portable` to create a Windows x64 ZIP in `release/`.

```bash
npm ci
npm run dev
```

Use `npm run dev` to run the client. `npm run build` performs type checks and builds main/preload/renderer into `out/` without starting the application. `npm run dist:win` and `npm run dist:mac` produce installers in `release/`; the Windows installer embeds a self-contained computer use helper and needs a one-time networked `npm run helper:restore` on the build machine; `npm run dist:linux` remains an AppImage packaging option outside the current automatic release workflow.

Before development starts, the runtime installer honors HTTP(S) proxy environment variables (including lowercase and npm settings). Without explicit settings, it uses `127.0.0.1:7897` only if that local port accepts connections, otherwise it connects directly. These settings apply only to the installer. The default npmmirror source falls back to GitHub; a complete matching installation skips network access. Set `ELECTRON_MIRROR` to override the source. Mirror defaults live in `package.json` under `config`, avoiding unsupported npm 11 `.npmrc` keys. Installation failures include the source and underlying network error. Developers can run the offline regression suite with `node --test tests/electron-install.test.mjs`; it does not launch Electron or access the network.

The Linux tool requires Go 1.27.0 or later, as declared in its module:

```bash
cd agents/linux
GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -o dist/linux-amd64/web2term ./cmd/web2term
```

The desktop uses Electron 44, React 19, TypeScript, `WebContentsView`, typed preload IPC, CodeMirror, KaTeX, Mermaid, PDFium, ripgrep, and SQLite. The Go tool uses WebSocket and PTYs. `backend/` is the Go 1.26+ & SQLite service for Web2Term authentication, device routing, and release notes (with an accompanying stdio MCP server); see the [backend guide](../backend/README.md) for configuration and migration. `website/` is the separate Next.js 15 + React 19 project website.

Under this repository's [agent instructions](../AGENTS.md), users run tests and real interactions; agents implement changes and inspect logs. Agents use `npm run build` for build validation and do not launch Electron to test real accounts. **Build passed, awaiting user testing** is the delivery standard; it does not establish that login, attachments, remote terminals, or systemd startup have passed acceptance.

Website adapters depend on third-party DOM and authentication behavior; Google login includes a User-Agent compatibility workaround. Locally persisted data and logs may contain paths, conversation content, or credentials and should be handled accordingly.

## Friendly links

- [LINUX DO](https://linux.do/)

## License

MIT
