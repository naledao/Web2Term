# tools/diag — user-driven diagnostics

Small, throwaway probes for problems that only reproduce against live third-party
pages inside the user's real session. Per `AGENTS.md`, **the user runs and drives
them; the agent reads the log file.**

## renderer-memory-probe.cjs

用于定位 Web2Term 渲染进程的内存持续上涨和 CPU 高占用。先正常退出现有 Web2Term 实例，再在项目根目录的 PowerShell 中运行：

```powershell
$env:WEB2TERM_RENDERER_DIAG = '1'
npm run dev
```

让应用照常恢复会话，保持出现高占用时的操作方式。占用升高后保留现场约 30 秒，并告诉智能体“探针跑好了”。未复现时让它采满 5 分钟，日志也可用于对照。采集结束后，在启动用的 PowerShell 中执行 `Remove-Item Env:WEB2TERM_RENDERER_DIAG` 可恢复普通启动。

日志同步追加到 `%TEMP%\gpt-login-diag\renderer-memory-<UTC 时间>-<主进程 PID>.log`，启动时会打印路径。按 `tick`、`pid` 和进程创建时间对照：

- `PROCESSES` 每 8 秒记录 Electron 进程的 CPU、工作集和 Windows 私有提交量，以及主页面或跨进程子框架的视图 ID 和站点类别。一个渲染进程可能对应多个视图。
- `TARGET-MEMORY` 记录最多两个高占用渲染进程的 JavaScript 堆、DOM 节点和监听器计数。指标来自所采样的渲染目标，同进程多个视图不能据此拆分用量。`null` 表示该项暂未取到。
- `CPU-PROFILE` 记录高 CPU 渲染目标的 2.5 秒 JavaScript 调用栈摘要。`web2term-interceptor` 标记 Web2Term 的聊天注入脚本，其他脚本按来源类别、脚本 ID 和行号记录。堆和 DOM 平稳时，仍需结合进程提交量和 CPU 看是否有原生侧开销。
- `ALLOCATION-START` 与 `ALLOCATION-PROFILE` 自动对最多两个高占用的 ChatGPT 主页面做 15 秒 V8 堆分配采样。日志保留采样结束时仍存活的分配栈摘要、已知静态脚本文件名和行列号，以及采样前后的 Chromium DOM 总计数和当前文档树节点数。当前文档树计数最多走访 10 万节点，不含 iframe 子文档和 shadow tree，不能把两项计数相减当作脱离节点数。
- `TARGET-UNAVAILABLE` 表示视图关闭、DevTools 正在使用、子框架匹配不到或采样失效。`RENDERER-GONE` 记录渲染退出原因。

探针只在手动开启的开发版中工作，对应用现有的页面短暂附加本地调试器。请把 DevTools 保持关闭，以便采样。复现时只需照常启动一次。普通采样不另开网页、不发送消息、不强制垃圾回收，也不读取聊天、页面源码、Cookie 或存储。日志只保留站点类别、计数和经筛选的调用栈，不包含完整 URL。日志最多 2 MiB，采样到期自动停止。

### 自动采集 DOM 保留引用链

先退出当前 Web2Term，再在项目根目录的 PowerShell 中启动一次。让原会话照常恢复，保持 DevTools 关闭，采集期间无需切换会话或发消息。

```powershell
$env:WEB2TERM_RENDERER_DIAG = '1'
$env:WEB2TERM_RENDERER_DIAG_RETAINERS = '1'
npm run dev
```

探针选中一个正在增长的 ChatGPT 渲染进程，串行采集同一文档的两份堆快照。两份快照之间留出 30 秒观察窗口，并采集 CPU 和 JavaScript 分配栈。快照采集会触发垃圾回收，页面可能短暂停顿。工作线程分块解析，只保留引用图和符合白名单的结构标签。原始快照不落盘，日志不含会话 URL、DOM 属性或字符串值。系统可用内存不足、引用图的预测内存超出预算或分块处理跟不上时，日志会记录停止原因和已接收的数据量。

- `RETAINERS-SNAPSHOT` 记录采集后的 DOM 计数、堆图里的节点分类，以及从存活节点采样的候选保留引用链。`window` 表示可追到其中一个 Window，`gc-root` 表示路径追到堆图根。路径按样本聚合，表示可达引用，未计算支配树或整棵子树的保留大小。
- `RETAINERS-COMPARISON` 汇总两次回收后仍存在的不同类别对象数量变化。`RETAINERS-SCRIPTS` 将快照和热点里的脚本 ID 对应到内容哈希和能安全识别的静态资源名。
- `RETAINERS-UNAVAILABLE` 记录本轮在哪个阶段停止。快照数字表出错时会记录表、行或列；若基线解析失败且页面仍在，探针还会在同一轮采集热点和脚本哈希。收到 `RETAINERS-COMPARISON` 或者采集结束后，告诉智能体读取同一日志即可，无需手动导出。

退出后可在启动用的 PowerShell 执行 `Remove-Item Env:WEB2TERM_RENDERER_DIAG_RETAINERS` 恢复普通采样。再移除 `WEB2TERM_RENDERER_DIAG` 可恢复普通启动。

### 自动追踪短命 DOM 对象的触发链

从托盘退出当前 Web2Term，在项目根目录的 PowerShell 中只启动一次。让原会话自然恢复，保持 DevTools 关闭，无需切换会话或发消息。

```powershell
$env:WEB2TERM_RENDERER_DIAG = '1'
$env:WEB2TERM_RENDERER_DIAG_TIMELINE = '1'
npm run dev
```

这个模式优先于保留引用链模式，即使上次的环境变量仍在也无需修改。探针等到选中一个高占用的 ChatGPT 渲染器后，按进程开启有界的 Chromium 环形录制，同时采集约 10 秒的 DOM 计数、CPU 热点及包含大小两类 GC 已回收对象的 V8 分配栈。DOM 采样结束时即开始停止录制，避免在等待其他分析数据时占用缓冲区。没有发现目标时，约 90 秒后自动停止。

- `PERF-TIMELINE` 只保留目标 PID 的渲染主线程摘要，将 DOM 上涨窗口与定时器、动画帧和其他重复回调对齐。优先使用 Chromium 自带单调时间戳，保留的页面标记可用于校验或还原时间。摘要还会记录实际覆盖时长。有匹配的注册事件时记录相应栈。录制缓冲区可能覆盖较早的注册事件。
- `PERF-ASYNC` 汇总主线程高耗时函数在 DOM 上涨前后的执行次数、外层事件、已配对和未配对的次数，以及可定位的调度栈。配对使用 Chromium 的 V8 任务关联、浏览器事件的注册 ID 或原生任务的入队关联，支持同一渲染进程内跨线程查找。`nativeTasks` 记录 Chromium 源文件名、函数名、入队关联和回调是否落在 `MessagePort::Accept` 内。外层事件表示时间线中的嵌套关系。调度落在同一函数的较早一次执行内部时，会计入 `scheduledInsideSameFunction`。
- `PERF-CALLBACK-STACKS` 在无断点录制与脚本定位结束后补采。最耗时的 ChatGPT 回调在 DOM 上涨区间重复出现且仍缺调用方时，探针在本次实际加载的脚本上设断点，最多记录三次同步栈和异步父栈，命中后自动继续。断点等待窗口为 2.5 秒，结束后会清除断点并解除调试器。日志仅保留脚本位置和筛选后的栈。补采的暂停时间与前一阶段的性能数据独立。
- `PERF-PROFILES` 记录 DOM 计数、CPU 和分配栈。分配采样衡量 V8 JavaScript 对象。浏览器原生 DOM 对象的归因需要和时间线、函数摘要一起核对。
- `PERF-DONE` 的 `profileWindowAligned` 表示时间线通过采样时钟或标记对齐了 CDP 采样窗口。使用 `trace-counters` 时，回调和 DOM 增长区间都来自 Chromium 录制窗口本身。
- `PERF-SCRIPTS` 保留热点脚本的哈希，以及从少量已识别静态脚本中提取的函数位置和已知 DOM API 或调度 API。源代码仅在内存中交给本机解析器，日志不含代码片段。静态函数内的调用只是代码线索，时间线和运行栈用于核对实际触发。

Electron 会在当前用户的临时目录短暂写出 Chromium 追踪文件，探针在本机分析后删除。日志不输出原始事件、截图、完整 URL 或会话内容。终端出现 `performance capture recorded` 或 `performance capture stopped` 后，告诉智能体读取 `renderer-memory-*.log` 即可。

退出后移除 `WEB2TERM_RENDERER_DIAG_TIMELINE` 可使用其他采样模式。

### 对照隐藏 ChatGPT 页面的后台节流

从托盘退出 Web2Term，在项目目录启动一次。让历史会话自然恢复，保持 DevTools 关闭，等对照结束再切换会话。

```powershell
$env:WEB2TERM_RENDERER_DIAG = '1'
$env:WEB2TERM_RENDERER_DIAG_THROTTLE = '1'
npm run dev
```

这个模式优先于时间线和引用链模式。探针选取一个高 CPU、独占其渲染进程的隐藏 ChatGPT 视图，并核对应用任务、发送队列和网页生成状态。它依次采集现有策略、临时打开节流、恢复现有策略，每段约 10 秒。视图重新显示、导航、关闭或开始工作时，对照会中断并恢复设置。恢复成功后，探针可以等该视图重新空闲，或换另一个符合条件的视图重试。启动后三分钟内最多开始四次尝试，已经开始的对照可以继续采完。

- `THROTTLE-TARGET` 记录被选中的 PID 和视图 ID。`THROTTLE-PHASE` 记录每段的 CPU、私有提交量、DOM 计数和网页可见性。
- `THROTTLE-BLOCKED` 记录高 CPU 视图暂时不符合条件的原因。`THROTTLE-RETRY` 记录中断的尝试、所在阶段和原因。重试用尽、等待到期或恢复失败时记录 `THROTTLE-UNAVAILABLE`。
- `THROTTLE-DONE` 记录 Chromium 原生帧任务频率、基准窗口最重回调的执行频率，以及各窗口的内存变化。帧数来自时间线，采样标记对齐后才参与比较。`frameRateRatio` 是节流窗口相对基准窗口的帧频比值。

终端出现 `background throttling comparison finished` 或 `background throttling comparison stopped` 后，告诉智能体读取原日志即可。退出后可执行 `Remove-Item Env:WEB2TERM_RENDERER_DIAG_THROTTLE` 恢复上一次诊断模式。

## deepseek-composer-modes-probe.cjs

User-run, read-only discovery of the 深度思考 / 智能搜索 composer switches.
See [steps and log contract](deepseek-composer-modes-probe.md). The user clicks each
switch twice without sending messages. Trusted clicks and following state changes are
recorded automatically; manual phase marks remain optional. Discovery records the
composer ancestor scopes and independent label matches, including nonsemantic controls.
Bounded attributes/classes/colors use synchronous append under `%TEMP%`.
It never reads drafts, messages, cookies, storage or request bodies, and never clicks.

## chatgpt-model-settings-probe.cjs

User-run, passive discovery of ChatGPT's native model and thinking-effort menus.
See [steps and log contract](chatgpt-model-settings-probe.md). The user expands menus,
selects another model/effort and restores the original selections without sending.
The probe records trusted clicks, composer scopes, portal/ARIA-linked menus, semantic
selection markers and bounded icon structure. Known model/effort labels are retained;
other text is length-only, IDs are aliased, and editors/message regions are excluded.
It reuses the application's existing profile and `persist:chatgpt`, defaults to the
local proxy, and synchronously appends under `%TEMP%`. It never clicks, types,
captures network/storage/cookies, or starts the application injection pipeline.

## gemini-model-settings-probe.cjs

用于排查 Gemini 原始页有模型名称、专注对话却显示「尚未读取」的情况。
先从系统托盘退出 Web2Term，然后在仓库根目录的 PowerShell 中运行：

```powershell
.\node_modules\electron\dist\electron.exe .\tools\diag\gemini-model-settings-probe.cjs
```

1. 等 Gemini 首页加载，在「任务」模式展开 `Hydrogen` 所在的模型菜单。按一次 `F8`，让菜单保持展开约 2 秒。
2. 关闭菜单并切到「对话」模式。展开该模式的模型菜单，再按一次 `F8`，保持展开约 2 秒。
3. 关闭探针窗口。终端会打印日志路径，日志在 `%TEMP%\gpt-login-diag\gemini-model-settings-*.log`。

探针复用已有的 Gemini 登录分区和本地代理。由用户打开菜单和切换模式，采集期间无需选其他模型或发送消息。
如果只看到登录页，关闭探针并反馈该情况。`PROBE_USER_DATA`、`PROBE_PARTITION`、`PROBE_PROXY` 和 `PROBE_START_URL` 可覆盖本次运行设置。

`SNAPSHOT` 的 `composerMode` 和 `reason: "F8"` 用于对照两次采集。`currentAdapter` 记录 v0.1.255 的识别规则在触发按钮、弹层关联、选项匹配或选中状态中的结果。
`optionRead` 提供匹配数、合格数、重复 ID 数及选项被排除的原因。`popups` 保留额外的语义控件和弹层结构，帮助定位现有选择器遗漏的菜单项。
日志同步追加，未知文本只记录长度，DOM ID 使用别名。采集范围排除输入框内容、对话正文、Cookie、存储和网络请求。

## gemini-cancel-dialog-probe.cjs

用于采集 Gemini 生成回答过程中弹出「要取消生成回答吗？」确认弹窗时的 DOM 结构、按钮属性及底层页面（输入框、停止按钮、对话区）是否被设置 `aria-hidden` / `inert` 或遮罩拦截。
先从系统托盘退出 Web2Term，然后在仓库根目录的 PowerShell 中运行：

```powershell
.\node_modules\electron\dist\electron.exe .\tools\diag\gemini-cancel-dialog-probe.cjs
```

1. 打开一个会触发较长思考（如 `Neon` / 深入思考）的对话并发送一条问题。
2. 看到「正在深入思考…」和停止按钮后，点击停止按钮弹出「要取消生成回答吗？」；保持约 2 秒（可按 `F8` 补采结构）。
3. 先点「不要」观察恢复，再触发一次并点「是，取消」等待停止完成，最后关闭探针窗口。

默认复用 `persist:gemini` 分区及 Web2Term 中的 Gemini 代理设置（可用 `PROBE_PARTITION`、`PROBE_PROXY`、`PROBE_START_URL`、`PROBE_USER_DATA` 覆盖）。日志位于 `%TEMP%\gpt-login-diag\gemini-cancel-dialog-*.log`。只记录界面控件与弹窗结构，不读取对话正文、输入框文本、Cookie、存储或网络请求体。

## gemini-json-tree-probe.cjs

用于采集 Gemini JSON 代码块在 `Tree` 与 `代码` 两种视图下的 DOM 结构、切换控件属性、隐藏/shadow DOM `<pre><code>` 存在性，以及现有 `send-interceptor.js` 协议检测规则在两种视图下的匹配结果。
先从系统托盘退出 Web2Term，然后在仓库根目录的 PowerShell 中运行：

```powershell
$env:PROBE_START_URL = 'https://gemini.google.com/app/<会话ID>'
.\node_modules\electron\dist\electron.exe .\tools\diag\gemini-json-tree-probe.cjs
```

1. 打开包含 JSON `Tree | 代码` 卡片的会话，在默认 `Tree` 视图下停留约 2 秒（可按 `F8` 手动补采）。
2. 点击卡片右上角 **`代码`** 切到源码视图，停留约 2 秒（可再按 `F8`）。
3. 再点回 **`Tree`**，停留约 2 秒（可选：展开一个 `options` 查看 DOM 变化），最后关闭探针窗口。

默认复用 `persist:gemini` 分区及 Web2Term 中的 Gemini 代理设置（可用 `PROBE_PARTITION`、`PROBE_PROXY`、`PROBE_START_URL`、`PROBE_USER_DATA`、`PROBE_LOG_DIR` 覆盖）。日志同步追加到 `%TEMP%\gpt-login-diag\gemini-json-tree-*.log`。纯观察，不点击、不输入、不发送、不读写剪贴板；不记录对话正文、提问/选项内容、Cookie、存储或网络请求体。

## deepseek-edit-probe.cjs

User-run, passive capture of DeepSeek's native edit-and-resend: the unlabelled edit icon, the
in-row editor and its send/cancel controls, Enter behaviour, the `1 / 2` version pager, the edit
and regenerate endpoints, and where a `<ds_safety>…</ds_safety>Safe` reply shows up (page and
stream). See [steps and log contract](deepseek-edit-probe.md). It never clicks, types or replays
requests; text is length-only. Log: `%TEMP%\gpt-login-diag\deepseek-edit-<timestamp>-<pid>.log`.

## mouse-extrainfo-probe.ps1

**The question this run answers:** does the `dwExtraInfo` that `SendInput` attaches reach a
`WH_MOUSE_LL` / `WH_KEYBOARD_LL` hook with all 64 bits intact? The Windows helper marks its own
input as `(pid << 32) | 0x57325443` (`ClickInterop.Marker`) and classifies any other injected
click as `external_input` (`DesktopActivityPolicy.Classify`). Every `external-input` in the
`desktop-activity-*.log` files so far is a `click`, timed with the helper's own click steps.

Not Electron: a standalone PowerShell script with inline C#, same struct layouts as the helper.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools\diag\mouse-extrainfo-probe.ps1
```

1. A small topmost window **“dwExtraInfo 探针”** opens. Do not touch mouse or keyboard for ~5 s:
   it moves the cursor onto its own window and sends move ±1px, left click, wheel and the
   unassigned virtual key `0x88`, once per marker variant. Button/wheel are sent only while the
   cursor is over the probe's own window; otherwise the case logs `SKIP`.
2. Optional, 20 s: click 空白文稿 / title / subtitle placeholders in PowerPoint, so any third-party
   injector shows up as `FOREIGN`. Closing the window ends the run early.

| Line | Meaning |
| --- | --- |
| `START … is64= inputSize=` | must be `True` / `40`; a 32-bit run proves nothing |
| `SEEN case= kind= extra= -> …` | per hooked injected event: `PRESERVED`, `TRUNCATED_LOW32`, `SIGN_EXTENDED_LOW32`, `OTHER` |
| `SUMMARY case=helper-style button=…` | the case that matches the helper's real marker |
| `VERDICT` | `SURVIVES` → truncation is not the cause; `LOSES its high 32 bits` → the helper misjudges its own clicks |
| `FOREIGN` / `PASSIVE end foreignInjected=` | injected input from someone else during the passive phase |

Rules: no coordinates, window titles or real key values are written; extra/flags/message only.
It sets `$env:LIB` to empty for its own process (an unexpanded `%LIB%` breaks `Add-Type`).

Log: `%TEMP%\gpt-login-diag\mouse-extrainfo-<timestamp>-<pid>.log` (`PROBE_LOG_DIR` overrides).

## injected-key-probe.ps1

**The question this run answers:** which injected keyboard event interrupts a computer-use drag? On
2026-10-27 three of four drags stopped ~0.9 s after the request with `external-input keyboard` in
`desktop-activity-*.log`. The helper sends no keyboard input during a drag, so the key-down came from
another program. The activity log deliberately keeps no key or source, so this probe names them.

Not Electron: a standalone PowerShell script with inline C# and one `WH_KEYBOARD_LL` hook, the same
injected test as `DesktopActivityPolicy.Classify` (`LLKHF_INJECTED | LLKHF_LOWER_IL_INJECTED`).

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools\diag\injected-key-probe.ps1
```

1. Keep the app running as usual. Start the probe: a small topmost window **“注入按键探针”** opens at the
   top-left and shows two counters.
2. In Web2Term, ask the AI to drag in ZERO EX again (any drag that failed before). Do not touch the
   keyboard while it runs.
3. When the drag has failed (or succeeded), close the probe window. The terminal prints the log path.

| Line | Meaning |
| --- | --- |
| `START … is64=` | must be `True` |
| `HOOK keyboard=True` | the hook is installed; `False` means nothing was recorded |
| `FOREIGN n= at= msg= vk= flags= extra= lowerIl= interrupts= foreground=` | one injected key event without Web2Term's marker. `interrupts=True` (keydown/syskeydown) is what stops the helper; compare `at` with the drag in `desktop-activity-*.log`. `vk=packet` is Unicode input; `foreground` is the process owning the foreground window then, not necessarily the injector |
| `DONE foreignInjected= web2termMarked=` | totals; `web2termMarked` counts the helper's own marked keys (none expected during a drag) |

Rules: physical keys are neither logged nor counted; a `VK_PACKET`'s character, window titles and
coordinates are never written. Only Web2Term's marker (`0x5732xxxx`, `ClickInterop.Marker`) is filtered out.
Writes happen on a background thread so the hook never delays real input; the hook is removed when the
window closes. It sets `$env:LIB` to empty for its own process (an unexpanded `%LIB%` breaks `Add-Type`).

Log: `%TEMP%\gpt-login-diag\injected-key-<timestamp>-<pid>.log` (`PROBE_LOG_DIR` overrides).

## web2term desktop/workspace checks

Only the user runs these offline checks:

```powershell
node tools/diag/web2term-desktop-connect-check.cjs
node tools/diag/web2term-terminal-check.cjs
node tools/diag/web2term-workspace-check.cjs
```

They load the actual TypeScript modules using synthetic settings, HTTP responses,
WebSockets and protocol messages. They do not launch Electron, access credentials,
SQLite or the network, or open a real Shell/PTY. All logs use synchronous
`fs.appendFileSync` under `%TEMP%\gpt-login-diag\<check-name>-<timestamp>-<pid>.log`.
The agent writes checks and reads logs; the user executes them.

- Desktop connection coverage: URL/context/IPv6 handling, authenticated device
  queries, response validation/redaction, stale-account rejection, main-frame IPC,
  the three handshake headers, stable client IDs, one shared socket, errors,
  timeout/expiry/disposal, picker races, and normal managed workspace activation.
- Protocol coverage: workspace-owned allocation, three active slots including
  opening/closing, late ready cleanup, input chunking/limits, Base64/UTF-8 bytes,
  resize validation, history limits, tool errors, confirmation timeouts, close
  retries, state/output subscriptions and disposal isolation.
- Workspace coverage: actual `Web2termShell`, `RemoteShell` and `CommandRunner`
  integration; initialization, framed command results, split UTF-8/markers,
  persistent cwd, manual input, model execution/result return, independent PTYs,
  interruption/slot reuse, offline pending commands, account binding and no local
  Shell fallback; user close while idle/running/opening/connecting, task
  cancellation, transcript retention, no automatic resurrection, final socket
  release, close timeout/retry/send failure and explicit reconnect. A fake local
  Shell constructor throws if accidentally reached. Close timeouts use fake timers.

Live acceptance: the user starts **only `npm run dev`** and checks:

1. Log in through **设置 → 后端服务** with the tool's backend/account.
2. Open **＋ → web2term 连接**. Expect the SSH-style **我的设备** modal over the
   existing workspace, with devices, states, refresh and connect buttons. Verify
   empty/error/offline/disabled lists, long names, scrolling, both themes, minimum
   window size, Esc/backdrop/close, focus trapping and returning focus to **＋**.
3. Connect a device. Expect the original managed session/chat interface. The right
   terminal displays the device, readiness and environment probe; no dedicated
   connection page or xterm workbench. Run `pwd`, `whoami`, and a Chinese printf.
   Change directories and verify subsequent commands keep the chosen cwd.
4. Ask the model to run a command using the existing workflow. Verify its output,
   exit status, execution record and result return appear as usual.
5. Connect the same device again through **＋**, up to three normal sessions;
   verify each has its own cwd/output. The fourth active session is rejected.
   Close one and reconnect after the tool confirms its exit. Check switching
   sessions preserves the transcript and current execution.
6. Start a long command and use **中断** / Ctrl+C in the input. Expect the current
   PTY to close and be replaced after tool confirmation, with cwd restoration.
   **重置** clears its transcript and recreates its Shell. Other sessions survive.
   Click **关闭** while idle, running, creating a PTY or waiting for the connection:
   the workspace/transcript remain, the current task stops, input becomes read-only
   and no replacement PTY opens. Other active terminals survive. Close the last
   one: after tool confirmation the desktop socket disconnects, while the tool
   remains online. The backend should log `Desktop disconnected` (its existing
   handler removes the desktop Session and agent-to-desktop mapping). Reconnect
   explicitly and verify history remains, including from a narrow terminal panel
   and both themes. If closing
   times out, expect a retry option while other terminals are active; with none
   active, disconnect and show that tool cleanup was not confirmed.
7. Stop/restart the tool or backend. Expect visible failure/read-only input and
   **重新连接**; commands must never execute on the local Windows machine.
   Check a registered offline tool produces a 10-second creation timeout.
8. Restart the app: existing web2term workspaces remain bound to their devices,
   initially disconnected. Reconnect explicitly. Change account/backend and
   confirm old bindings cannot silently connect under the new identity.
   Selecting another device replaces the shared transport and disconnects older
   device workspaces. Closed workspaces kept in the sidebar must not retain an
   otherwise unused transport. Deleting the last active session also closes it.

Hover the terminal's device label for device ID, connection feedback and the
metadata-only `%TEMP%\gpt-login-diag\web2term-desktop-connect-*.log` path.
Connection/terminal logs omit tokens, email, commands, stdin/stdout, response bodies
and raw error messages. Device GETs use the login service's metadata log.

Current scope is the existing command terminal. Full-screen interactive programs,
SFTP/Git file UI and `read_files` attachments are not connected to web2term.
Real abrupt-loss cleanup still depends on the current backend/tool. These offline
checks and a successful build do not verify live behavior.

## backend-login-check.cjs

The user runs `node tools/diag/backend-login-check.cjs` for offline Windows
web2term backend login checks. It loads the actual auth service and URL normalizer
with fake HTTP responses, encryption and in-memory settings. It also extracts the
actual IPC authorization callbacks and the store's settings transaction. It never
starts Electron, reads real app credentials or SQLite, sends mail or uses the
network. Output uses `fs.appendFileSync` under
`%TEMP%\gpt-login-diag\backend-login-check-<timestamp>-<pid>.log`.

Coverage includes documented endpoints and JSON/status contracts, deployment
paths, leading-zero codes, timeout/redirect rules, classified errors, response
validation/size limits, credential isolation, persistence/expiry, storage failure
rollback, main-frame IPC access, duplicate requests and stale response rejection
after a server change. All fixtures are synthetic. The agent does not run it.

For live acceptance, start the app with `npm run dev`, open **设置 → 后端服务**,
enter the backend base address, and click **登录** to the right of **清空地址**.
Enter an email, click **获取验证码**, then enter the received six-digit code and
click **确认登录**. Success automatically saves the backend address and encrypted
login; the account email and expiry should be shown, including after restarting.
No separate settings Save is needed for a successful login. Confirm wrong/expired
codes and unreachable services show actionable errors without clearing a previous
valid login. A send cooldown should survive closing/reopening the same form but
reset for a different backend. Saving a changed or cleared backend address clears
the old login. Confirm focus returns to **登录** after success or cancellation,
requests disable address/close/save controls, and check both themes and the minimum
window size. Build success does not verify these live interactions.

Real user-driven login requests write metadata-only synchronous logs under
`%TEMP%\gpt-login-diag\web2term-desktop-login-<timestamp>-<uuid>.log`.
Failures display their log path in the form. Records contain endpoint, HTTP status,
timing and fixed error categories, without email, code, token, headers, raw error
messages or response bodies. No third-party browser partition is used by these
requests.

## web2term-server-check.cjs

The user runs `node tools/diag/web2term-server-check.cjs` to check the Go agent's
interactive `web2term set server`, `web2term login`, and `web2term run` commands offline. It runs `go test -count=1 -v -timeout=90s ./...`
in `agents/linux` with module downloads disabled. All configuration fixtures use
Go test temporary directories; no real user configuration, Electron, or network
connection is accessed. Output is appended synchronously to
`%TEMP%/gpt-login-diag/web2term-server-check-<timestamp>.log`.

The local Go module cache must already contain `github.com/coder/websocket v1.8.15`
and `github.com/creack/pty v1.1.24` (a normal agent build downloads them).
The check does not fetch missing dependencies.

Coverage includes invalid-input retries, CRLF/whitespace input, existing-value
retention, EOF cancellation, HTTP/HTTPS base URLs and IPv6, port validation,
preservation of unrelated JSON fields, rejection of corrupt configuration, and
temporary-file cleanup. On Linux it also checks the saved file's `0600` permissions.
Login checks use fake HTTP transports (no listening sockets or mail delivery) for
the documented endpoints, JSON fields, context paths, leading-zero codes, redirects,
error redaction, and malformed responses. CLI/storage checks cover cancellation,
retrying incorrect codes, preserving old logins on failure, UTC expiry, and clearing
credentials when changing backends. Success output must not include tokens or codes.
Diagnostic-log checks cover private files, synchronous JSON records, UTC times,
write-failure warnings, separate code/login requests, simulated HTTP trace events,
EOF and other underlying error categories, and omission of tokens, codes, email,
response bodies, raw parser errors and untrusted backend error codes.
Run checks use fake HTTP and WebSocket transports for authenticated handshake
headers, context paths, redirect rejection, persistent UUIDs, login expiry,
immediate heartbeat and acknowledgement, heartbeat timeout, reconnect backoff,
normal closure/replacement, Ctrl+C-style cancellation, and reader cleanup.
No WebSocket listener or real server is started.
Background checks use in-memory HTTP handler requests for status/stop, state
persistence, private permissions, log retention and CLI output. On Linux, file-only
checks cover inherited lock ownership, stale PID rejection and idle status/stop.
By default the check never starts a daemon, Shell, or PTY, or sends a signal to a
real process. Terminal checks use memory pipes/fake processes and cover the
three-session limit (including opening/closing), fourth-request rejection,
duplicate/retired IDs, per-session byte input and resize, ordered output/exit,
startup failure, disconnect cleanup, input backpressure, status counts, log privacy,
protocol validation, heartbeat priority and single-writer WebSocket multiplexing.

On a Linux x86_64 test machine with Node.js and Go, the user can explicitly run
`node tools/diag/web2term-server-check.cjs --pty`. This additionally starts a local
`/bin/sh -i` in a temporary directory and checks PTY output, resize via `stty size`,
and whether closing the master unblocks reads. It terminates/reaps that Shell;
it does not access the backend or start a daemon. The default command forces the
PTY opt-in environment variable off, even if inherited from the parent shell.
Both modes write to the same temporary log location and require user execution.
Real `web2term login` invocations now write their own private per-run JSON-lines log
to the system temporary directory and print its path. On Linux this is normally
`/tmp/web2term-login-<UTC timestamp>-<random>.log` (or the configured `TMPDIR`).
These logs capture user-driven real requests; the offline check does not send mail
or access the backend. See the agent README for collection and retention details.
Real `web2term run` invocations also print a private JSON-lines log path, normally
`/tmp/web2term-run-<UTC timestamp>-<random>.log`. These logs record connection,
heartbeat, close-code and retry metadata without tokens, headers, message bodies
or raw close reasons. Real connectivity is verified by the user running the tool.
`web2term run` now detaches its worker and returns after initialization. The user
checks `web2term status`, repeats `run` to confirm one PID, closes the original
terminal/SSH session, queries from a new terminal, then uses `web2term stop`.
Both run JSON logs and `web2term-daemon-<UTC timestamp>-<random>.log` console output
are private temporary files; `status` prints their paths even after a recorded exit.
Old foreground versions must be stopped with Ctrl+C before installing this version.
Manual terminal acceptance and PATH installation are described in
`agents/linux/README.md`. Build success alone does not verify interaction.

## mysql-ddl-check.cjs

The user runs `node tools/diag/mysql-ddl-check.cjs` for offline MySQL table/DDL checks.
It extracts the actual runtime query/DDL/password methods and renderer tab/copy callbacks,
using synthetic MySQL results and deferred IPC/clipboard fixtures. It never starts
Electron, connects to a database, reads app storage or credentials, or uses the
network. Logs use `fs.appendFileSync` under
`%TEMP%\gpt-login-diag\mysql-ddl-check-<timestamp>.log`.

Coverage includes exact table/view CREATE statements, escaping database/table
identifiers, local/SSH saved-password scope, explicit password precedence, missing
input/results, permission/connect/query failures, connection cleanup, duplicate-tab
prevention, stale refresh/closed-tab responses, and clipboard/IPC failures. Table
checks cover the exact executed SQL, identifier escaping, the 200-row cap, comments
matched by column name, bound metadata-query values, empty tables, and retaining
valid row data when the comment query fails. Date/time checks require the driver
to return raw strings and preserve DATE/DATETIME/TIMESTAMP text, fractional seconds,
TIME values, zero dates and NULL without applying the computer's time zone.

For live acceptance, the user starts the app with `npm run dev`, opens a saved
MySQL connection, and clicks **查看 DDL** at the right of a table row. Confirm its
DDL tab identifies the database and table, preserves the server's full statement,
and supports **刷新** and **复制 DDL**. The SQL viewer should show MySQL syntax
highlighting, line numbers and folding. Confirm typing/pasting cannot alter the
statement; selecting/copying text still works. Use **查找** or Ctrl+F to search,
then Escape to close the search panel while keeping the DDL page open. Toggle
**自动换行** on a long statement and confirm **复制 DDL** still copies the original
SQL. Try two tables, a view, light/dark themes, and a connection without sufficient
permissions. Clicking the table name should still open its rows. Build success
does not verify live behavior.

On a table's data tab, confirm the header displays the actual SELECT statement in
the SQL viewer. Hover or keyboard-focus a column name to read its database comment;
an uncommented column shows **暂无字段注释**. Repeat on an empty table (its headers
should still be visible), with long/multiline comments, horizontal scrolling, and
both themes. Refresh should update the SQL and comments along with the rows.
For date/time columns, compare the displayed values with the same SELECT in another
MySQL client using the same session time zone. The viewer should preserve the
server's date/time text and fractional seconds, without adding T/Z or shifting
hours. DATE stays a date, and NULL/zero-date values stay unchanged.

## directory-notes-check.cjs

The user runs `node --experimental-sqlite tools/diag/directory-notes-check.cjs`
for offline directory-note regressions. It loads the actual SQLite store, path
normalizer, runtime note methods/cwd callbacks and editor apply callback with fake
shells/views. It never opens the app database, starts Electron, launches a shell
or uses the network. Fixtures and append-only logs are created under `%TEMP%`:
`%TEMP%\gpt-login-diag\directory-notes-check-<timestamp>.log`.

Notes belong to **machine + exact working directory**, with no parent inheritance.
Windows case/slash/trailing-separator aliases share one key; SSH POSIX paths keep
case distinctions. Same-directory sessions share saves and refresh cached platform
prompts. A save includes its displayed owner and is rejected if the cwd changed.
Unknown SSH directories disable editing/saving until the execution shell is ready.
Legacy machine notes remain stored but are never automatically injected into an
unset directory. **导入原机器说明** copies them to the editor; Save explicitly assigns
that copy to the current directory. An explicitly cleared directory stays empty.

For live acceptance, the user starts the app with `npm run dev` and:

1. Saves different notes in local directories A and B, then switches between them.
   Confirm the editor's directory, note marker and system-prompt preview follow it.
2. Opens a second session in A. Save in one session and confirm the other reads
   the same note, while a session in B stays separate. Switch chat platforms too.
3. Changes cwd with a terminal command and checks the note switches after its
   result. Repeat on SSH with two absolute paths and another saved host record.
4. Restarts and checks both saved notes. A new child directory must start empty.
5. Imports an old machine note into one directory, saves it, then clears and saves
   it. Other unset directories stay empty; the old machine note remains available.

These offline checks and build success do not verify live UI or terminal behavior.

## conversation-scroll-check.cjs

The user runs `node tools/diag/conversation-scroll-check.cjs` for offline reading
position checks. It loads the actual renderer scroll controller with fake DOM,
storage, resize observers and animation frames. No Electron, real application
data, third-party page or network is accessed. Logs use `fs.appendFileSync` under
`%TEMP%\gpt-login-diag\conversation-scroll-check-<timestamp>.log`.

Checks cover view remounts, independent workspace/platform/conversation positions,
renderer reloads, late image heights, appended replies, manually leaving the bottom,
the bottom button, temporary short content, unavailable storage and observer/frame
cleanup. The UI stores only coordinates, a message ID and the bottom-follow flag
in localStorage. Restoration waits for the current conversation's messages.

For live acceptance, the user starts the app with `npm run dev` and:

1. Opens the alternate conversation view, scrolls to an older message, switches to
   the native page and back. Expect the same message at the same viewport offset.
2. Switches between two workspace sessions or two stored conversations, opens their
   alternate views, and confirms each restores its own position.
3. While reading history, waits for a new reply or an image to load. Expect the
   reading position to remain; **回到底部** stays in the lower-right corner.
4. Clicks **回到底部**. Expect the latest message and subsequent replies to remain
   visible. The button hides at the bottom and reappears after scrolling upwards.
5. Checks keyboard activation, light/dark themes and a narrow conversation pane.

Build success and these offline checks do not establish live UI correctness.

## ssh-files-directory-check.cjs

The user runs `node tools/diag/ssh-files-directory-check.cjs` for offline SSH file
directory checks. It extracts the actual renderer data helpers and file callbacks,
uses simulated directory responses, and exercises the installed filemanager data
store. No Electron, real SSH connection, shell, download or network is used.
Logs use `fs.appendFileSync` under
`%TEMP%\gpt-login-diag\ssh-files-directory-check-<timestamp>.log`.

Checks cover opening at the displayed PTY cwd, model cwd fallback, reopening after
`cd`, refresh at the browsed directory, nested/root/empty/Unicode directories,
lazy navigation, request deduplication, stale results and directory-read failures.
They also exercise the root button's actual renderer handler, ancestor navigation,
typed absolute paths, path normalization, invalid/file targets, Escape cancellation,
IME Enter handling and retaining the selected view after a browser remount.

For live acceptance, the user starts the app with `npm run dev`, connects SSH and:

1. Enters an existing nested directory in the terminal, then clicks **文件**.
   Confirm its listing and full window-header path match the terminal directory.
2. Browses a child directory and clicks Refresh. Confirm the child stays selected.
   Click a path segment to go to its ancestor and the home icon to return to `/`.
   Check list, grid and panel views and a long path with scrollable breadcrumbs.
3. Closes the window, changes the terminal directory and opens **文件** again.
   Confirm it starts at the new terminal directory. Also check an empty directory.
4. Clicks the current path segment or the edit icon, enters an existing absolute
   path and presses Enter (or clicks **进入**). Confirm the header and listing agree.
   Check paths with spaces/Chinese, `.`/`..`, an invalid path and a file path.
   Escape must cancel editing without closing the modal. Chinese IME Enter must
   confirm composition without prematurely navigating. Check light/dark themes.

Build success and the offline checks do not establish live UI or SSH correctness.

## ssh-terminal-check.cjs

The user runs `node tools/diag/ssh-terminal-check.cjs` for offline SSH terminal
regressions. It does not start Electron, a shell, or a network connection. Fake
channels exercise the actual SSH input and Ctrl+C methods, the command runner,
the interrupt IPC handler, and the React editor callbacks. Checks cover multiline
here-documents, blank lines, CRLF, advertised bracketed paste across split packets,
password non-disclosure, idle fallback, IME input and copying selected text.
Editor checks also cover copied commands ending in LF/CRLF/CR: one terminal line
ending is removed only when pasting at the end of the draft. Internal newlines,
blank lines, indentation, multiple trailing line endings and middle-draft separators
are preserved; paste never submits a command.

Log: `%TEMP%\gpt-login-diag\ssh-terminal-check-<timestamp>.log`.

For live acceptance, the user starts the app with `npm run dev`, connects SSH and:

1. Pastes this harmless multiline command and presses Enter. Expect `first`, a
   blank line, and `last`, followed by the normal shell prompt:

   ```sh
   cat <<'EOF'
   first

   last
   EOF
   ```

2. Sends only `cat <<'EOF'`, waits for `>`, then clicks **中断**. Expect the normal
   shell prompt to return; `ls` must then list the directory. Repeat with Ctrl+C
   while focus is in the command editor and no text is selected.
3. Uses Shift+Enter to add a draft line; confirms Enter during Chinese IME
   composition does not submit, and Ctrl+C with selected draft text copies it.
4. Checks a model-issued running command still uses its existing interrupt path.
5. Copies a single-line command such as `usts-login set info` with a question code
   block's copy button and pastes it without sending. Expect one draft line and
   the caret at the end, not an empty second line. Repeat with a plain selection
   and with multiline code: its internal newlines must remain. Paste at the middle
   of an existing draft and confirm its separators remain; pasting alone must not
   execute anything. Only send the harmless sample in step 1 for live SSH checks.

These offline checks do not establish live SSH behavior or visual correctness.

## Automatic raw-send guard logs

When a command result or question answer is blocked before insertion, the app
automatically appends metadata to
`%TEMP%\gpt-login-diag\<platform>-raw-send-<timestamp>-<pid>.log`.
This does not require `DSH_APP_LOG=1`. Reasons distinguish `programmatic-send`,
`model-generating`, `image-draft`, `attachment-draft` and `text-draft`.
The record contains only counts/flags and an allowlisted reason; it excludes
draft text, command output, filenames, toolbar labels, URLs and cookie values.
Old runs without these guard events cannot be reconstructed from the new logger.

The user runs `node tools/diag/task-prompt-check.cjs` for offline guard and logger
checks. The real main/page bridge is exercised with Electron and file writes
stubbed; blocked sends preserve drafts, empty drafts still accept a result,
untrusted content is filtered, and log-write failures remain harmless.

For live acceptance, start the app with `npm run dev`. In Claude with an empty
composer and a model version shown in its toolbar, complete a harmless command
and wait for its response to finish. The result should be returned. A real text
or attachment draft must still block a return. If blocked, retain the corresponding
`claude-raw-send-*.log`; its reason identifies the guard used at that moment.

For the ChatGPT `attachment-draft` report captured on 2026-10-06, the model
selector measured in the 2026-10-05 attachment capture is excluded from draft
filename evidence. Its visible model version and nested title/aria-label hints
must not block result return or the cleared-draft check after an upload.
The user runs `node tools/diag/read-files-check.cjs` for this regression; genuine
clickable file previews, numeric extensions, selected files, images and upload
progress must remain protected. Logs land in
`%TEMP%\gpt-login-diag\read-files-check-<timestamp>.log`.
For live acceptance in ChatGPT, leave the composer empty with `GPT-6.1` shown
in the model selector, run a harmless command, and confirm its result returns.
Then retain a real text or attachment draft and confirm automatic return does
not overwrite it. If blocked with an empty draft, retain `chatgpt-raw-send-*.log`.

## Automatic prompt/send boundary logs

The app also writes `%TEMP%\gpt-login-diag\<platform>-prompt-<timestamp>-<pid>.log`
without `DSH_APP_LOG=1`. These retain `configured`, trusted-user `send-observed`,
`injected`, `sent`, `inject-failed`, `send-failed` and `send-recovery`, including prompt lengths,
editor kind/length, page/main task generation and injection flags. Early returns
name missing/mismatched composers, disabled terminal mode, an empty prefix,
programmatic sends, rejected drafts, empty drafts, IME, Shift+Enter, repeats or
previously prevented events. Synthetic app feedback does not emit user-attempt
records. The logger independently allowlists fields and values; it excludes
drafts, prompt text, filenames, conversation IDs, URLs, cookie values and toolbar
text. Writes use `fs.appendFileSync`; disk failures cannot interrupt a send.
Failure/recovery records also retain retry counts, editor length, whether the
matched Send is visible, inside the composer toolbar and disabled, whether Stop
is present, and the allowlisted recovery action. Button labels, draft snippets
and toolbar contents remain excluded from this automatic log.

The user's `chatgpt-enter-2026-10-06T12-10-36-683Z.log` showed the home-page
bootstrap `textarea#pending-home-input` at line 2 with no shipped composer match.
At lines 4–5 the editor had become ProseMirror and Enter reached both window and
document capture, with a matching target and `defaultPrevented=false`. This is
evidence of a bootstrap selector gap, not proof that every failed send used it.
The app now accepts this measured textarea and resolves an event/focused editor
before document-order fallback, including overlap while the full editor mounts.

After the user runs `node tools/diag/task-prompt-check.cjs`, start the normal app
with `npm run dev`. In a new ChatGPT conversation, send a terminal task once as
soon as the home input is available, then check a normal hydrated-editor send.
The prompt log should show `send-observed`/`accepted`, then `injected` and
`sent promptInjected=true` for a new task. An ordinary follow-up in that task
should have `promptInjected=false` and `mainTaskPromptInjected=true`. A remaining
bypass is diagnosed from the same automatically saved file; no second standalone
probe is needed. User-run checks and build success do not verify live injection.

The later `chatgpt-prompt-2026-10-06T12-25-30-882Z-24348.log` showed successful
sends first, then `injected` at 12:27:26Z and 12:27:40Z followed by `send-failed`
about eight seconds later. The user's terminal buffer held the full diagnosis:
91 waits, `sendButtonFound=true`, `sendButtonDisabled=true`, no Stop, while the
current toolbar inventory held a Send with `disabled=false`. The lookup was
document-wide and selected an older disabled control after navigation home.
The app now resolves visible Send/Stop controls within the current composer
toolbar. An existing local scope is authoritative even when its Send is disabled
or absent; a document fallback only runs without a local scope and also filters
hidden/detached controls. The keyboard and composer-clear confirmation still
determine whether a user send is accepted and completed.

For this regression, run the offline command above, then restart with
`npm run dev`. Send a CPU task, wait for its completion, use Home/new chat and
send the task again by Enter. Expect a new `sent promptInjected=true` record
after each task's injection; the composed draft must clear and the reply begin.
Repeat once with the visible Send button. An active reply or a genuinely
disabled current button must still block submission.

## attachments-probe.js / read-files-check.cjs

Attachment observation and offline checks for AI-selected file uploads. See
[AI file reading](../../docs/ai-file-reading.md) for the protocol and acceptance steps.

The user runs `node tools/diag/read-files-check.cjs` for offline checks. It never
starts Electron or accesses the network; fixtures and logs are created under `%TEMP%`.
It covers original file bytes (including text/source files), upload limits, SSH routing,
and all four supported platforms' CDP file-selection path with a fake page.
Gemini fixtures cover transient chooser backend nodes, enabling interception before
opening local upload, compact Files tiles that open the chooser directly or expand
the measured local submenu, single clicks across polling/DOM rebuilds, retries,
hidden/ambiguous entry rejection, single submission and interception cleanup on failure/cancellation.
They also distinguish resumable upload errors from unrelated Google service errors.
Claude draft checks include version text such as `Sonnet 5.5`, truncated toolbar
labels and old-message images: none is a new attachment. Native selections,
extensionless cards, small PDF previews and uploading cards remain protected.

The tool allows 1–3 files per call. Boundary checks exercise the real injected and
main-process request parsers, all supported platform prompts, and rejection of oversized
stored requests before any file is read. Larger byte-preservation fixture sets
are read in separate calls of at most three files.

DeepSeek checks cover
custom disabled buttons, filename cards, old-row rerenders and recycled virtual rows.
They also cover numeric/opaque key mixtures, reasoning-only rows and the actual
command scanner after confirmation succeeds or expires. Release must preserve
command deduplication, allow only one next-command report, retain pre-submit drafts,
and avoid scheduling resumed scans for disabled terminal mode or restored history.
It also exercises the actual attachment scope/text extraction for file cards above
the toolbar, clickable cards and full filenames in labels, excluding editor text
and conversation history.
Composer-scope fixtures also model a nested native form with a historical five-file
batch (attachment detection only; this does not bypass the three-file tool limit):
cards relocate outside the form after upload, one long filename is shortened,
and empty-text attachment history must still stop ancestor expansion. Finding a
form does not end discovery; a form that contains history must not be selected.
Filename checks also cover Unicode/whitespace normalization, long names displayed
with an ellipsis, ambiguous shared prefixes, missing batch members and read-only
`contenteditable="false"` previews. The same matcher is used before submission and
when acknowledging a new user message. Ambiguous truncated names remain blocked.
ChatGPT checks normalize nested selectable text to the user unit, inspect sibling
document/image cards and title/aria-label filenames, and exercise an extensionless
`hosts` attachment. They reject matching names in previous messages, assistant
claims and the composer by using the actual bounded attachment-root helpers.
The 2026-10-05 user-driven structure capture additionally established the full
`group/user-message` wrapper with `data-chatgpt-search-unit-key`: its attachment
card survives while the inner content-search text unit is removed/recreated.
Regression fixtures now exercise direct full-wrapper discovery without any text
unit, text hydration without duplicate messages, old-wrapper rerenders, wrapper
DOM reuse and the website's `hosts(1)` filename suffix. Full-wrapper keys are used
only during attachment acknowledgement; command selectors and persistent IDs stay
unchanged.
Claude checks use the user-captured outer ms-auto message wrapper and native
file-thumbnail cards, including missing/hydrated text units, repeated filenames,
old-row rerenders, surrounding transcript-row positions, recycled rows, image/PDF
alt filenames, missing batch members and exclusion of plain filename claims.
They cover extensionless draft cards after FileList resets, small/not-yet-loaded PDF
previews and preservation of original transport names and bytes.
DeepSeek checks also cover extensionless UTF-8 text snapshots (including .gitconfig),
the .txt transport filename without byte changes, original ChatGPT names, SSH routing,
binary/non-UTF-8 rejection and the distinction between missing inputs and unsupported types.
The real injected picker is also
checked against the three-input layout observed in the attachment send log; these
checks do not verify the live website.

Normal application attachment sends also append a small phase log automatically to
`%TEMP%\gpt-login-diag\<platform>-file-send-<timestamp>-<pid>.log`, without `DSH_APP_LOG`.
The prefix is `chatgpt`, `deepseek`, `claude` or `gemini`, and each platform has its own log file.
Look for `begin-result`, `page-diagnostics`, `cdp-start` / `cdp-done`, `upload-state`, `confirm-state`, `release-result`,
and the final `finish` stage/reason. Only structural state and upload metadata are
recorded; message text, file contents, image bytes and cookies are excluded.
Each attachment's `textNameAlias` flag records whether an extensionless UTF-8 text
snapshot used DeepSeek's .txt filename compatibility; it does not record source contents.
When filename recognition stalls, `page-diagnostics` additionally records composer
ancestor depths, the selected scope, control/image counts and filename-match counts
in text or labels. It never records the matching text or labels themselves.
`rootIsForm` and ancestor `isForm` flags distinguish the selected scope from the
nearest native form, including cards rendered outside it.
For the local 2026-10-06 `no-file-input` failure, the page reported six inputs:
two identical sets of media, image and unrestricted inputs, all outside the chosen
composer scope. No CDP selection or upload ran. The diagnostic now records each
input's compatibility, selected/nearby flags and up to sixteen owner ancestors,
including owner visibility, composer counts and the first shared composer owner
or conversation boundary. Hidden native inputs are normal and their own visibility
is not interpreted as inactivity. `composerCandidates` identifies the visible,
focused and selected editor using indices/flags only. Composer ancestor rows now
include input counts and extend to sixteen levels so an eight-level scope limit
can be distinguished from a portal or a duplicate composer. A failed begin passes
requested-file metadata to diagnostics for accurate compatibility flags; filename
values remain excluded from the log. These additions observe the ambiguity and do
not relax input selection or attachment readiness.

For this input-entry failure, restart the normal app with `npm run dev`, wait until
the reply has ended and the composer is empty, then click **重试回传** once on the
failed file request (or repeat the request if it is no longer available). Keep the
new `chatgpt-file-send-*.log`. No standalone probe is needed for this capture.
The user-run offline `read-files-check.cjs` also covers the six-input diagnostic
and filters private text/filename/ID fields from retained structural metadata.
The follow-up `chatgpt-file-send-2026-10-06T13-03-42-268Z-41996.log` confirmed
one hidden old composer and one visible/focused current composer. The current
three-input owner was at composer ancestor depth 8 and its native form at depth
10; the previous limit inspected only depths 0–7. The bounded attachment scope
now inspects up to sixteen ancestors, retaining the conversation/body boundaries.
When this scope has native file inputs, it is authoritative even when they are
disabled, incompatible or unable to select multiple files; the picker cannot
fall back to the old editor's inputs. Two ambiguous unrestricted inputs inside
the current scope still block selection. Offline fixtures exercise this measured
depth/duplicate-composer layout, original dotfile names, native hidden inputs,
and those guards. After the user runs `node tools/diag/read-files-check.cjs`, restart
with `npm run dev` and retry the file request. Expect the CDP selection phase and
attachment cards to appear, followed by upload-ready/submission/confirmation.
If a later phase fails, retain the same automatically generated phase log;
build/offline success alone does not establish successful live uploads.

`nameEvidence` reports each attachment's index, filename length and matching method
(`exact`, `normalized`, `truncated`, `image` or `missing`). It contains no filenames
or card text. Only a unique truncated prefix/suffix of at least 12 visible prefix
characters is accepted; upload completion and send-button checks still apply.
Confirmation diagnostics include key presence, whether a key was already in the
baseline, baseline key count, numeric-baseline availability and user-turn count.
The keys themselves are not recorded. If the new user message appears but its
files are not recognized, `confirmation-diagnostics` records `userAttachmentAncestors`:
depth, selected scope, image/filename-match counts and boundaries at another message,
an assistant answer or the composer. It excludes text and label values.
`release-result` records the page release
call after the send finishes, including an unconfirmed submission; that outcome
does not trigger another submission, and future command scanning can continue.
The app sends only attachments. Read results/errors stay in the local execution record,
and the request token is used only for local correlation. Offline checks include an
attachment-only send with an empty composer and old-message rerender protection.

For live DOM evidence, close the app, then run:

```powershell
node_modules\electron\dist\electron.exe tools\diag\attachments-probe.js deepseek
```

Manually open the attachment menu, select a harmless image, wait for upload,
send it, and repeat with a PDF or text file. The probe does not select, upload,
or send files. It records changes in file inputs, preview counts, progress
semantics and send-button state. Cookies are logged as names and lengths only;
file contents, image bytes and conversation text are not logged.

Omit `deepseek` to observe ChatGPT; the old `chatgpt-attachments-probe.js` entry point
also still works. The probe loads the app's adapter instead of duplicating selectors.
It also records composer ancestor structure, numeric row positions, key type/length
and reasoning markers without opaque keys or turn text.

Log: `%TEMP%\gpt-login-diag\<platform>-attachments-<timestamp>.log`.
The proxy defaults to `http://127.0.0.1:7897`; `PROBE_PROXY`, `PROBE_USER_DATA` and
`PROBE_PARTITION` override the probe process only. Use application testing to
confirm the CDP upload path; an observed file input is not proof of a successful upload.

### Focused draft capture: uploaded cards not recognized

For uploaded ChatGPT cards that stay in the composer while the automatic send log
shows `uploading=false`, an enabled Send and `namesSeen=false`, use the focused
draft capture first. It can run on the current computer; if that layout works,
repeat on the computer that produced the failure with the same repository version.
The user runs and operates it, with the normal app closed:

```powershell
node_modules\electron\dist\electron.exe tools\diag\attachments-probe.js --draft
```

The command prints a directory containing three harmless Markdown samples with
short, long and Chinese/space filenames. Open a new conversation, wait five seconds,
select those three files manually, then leave the completed cards in the composer
for fifteen seconds before sending. Adjust the window width once if filenames
become shortened. Finally send manually, wait for the reply and ten more seconds,
then close the probe. Logs stay at `%TEMP%\gpt-login-diag\chatgpt-attachments-*.log`.

`draftStructure` adds the visible/focused composer, a deeper bounded composer tree,
filename nodes and sixteen ancestor levels, basename/extension/whitespace-joined
name flags, label/reference matches, short ellipsis candidates, progress markers,
manual selection/click/Enter events, node aliases and viewport dimensions.
Short/partial matches are discovery evidence only; this does not loosen the app's
ready or confirmation checks. The probe records app/Electron/Chrome versions for
comparison between computers. Filename text, drafts, document bytes, cookie values
and raw conversation routes are excluded. It does not automate any file selection
or submission, and this observer does not verify the normal app's CDP send path.

### Attachment-only messages missing from the turn selectors

When the website shows a sent card but the application still says "submission
unconfirmed", close the normal app and run this user-driven capture:

```powershell
node_modules\electron\dist\electron.exe tools\diag\attachments-probe.js --file-name hosts
```

Open the conversation that already contains the failed `hosts` / `hosts(1)` card,
wait ten seconds, then optionally upload and send the harmless sample whose absolute
path the probe prints. Wait for the reply to finish, wait ten more seconds, and close
the probe window. The sample is created with an exclusive filename under `%TEMP%`;
it has no extension for ChatGPT, matching the observed `hosts` case. DeepSeek's
sample has a `.txt` suffix. The probe never chooses, uploads or sends it.

`--file-name` can be repeated for existing attachment names. The capture uses a
filename match to find the visible card independently of the application's turn
selectors, including website-added suffixes such as `(1)`. Native file selections
are observed by one capture-phase change listener before the page clears FileList.

The new `messageStructure` snapshot records selector hit counts, matching leaf
elements, their ancestors and a bounded nearby DOM tree. Each element includes its
tag, classes, attribute **names and lengths**, role markers, key aliases, matching
filename indices and counts. No message text, file contents, href/src values,
title/aria-label values, or raw message identifiers are returned. Node and key aliases
are stable during one page load, so the log can distinguish a new message from a
rerender and show whether its card ever acquires the app's expected message marker.
`attachment-structure.cjs` contains this browser-only read function; the observer
serializes it into the inspected page and never runs it against a browser by itself.

This diagnostic is an evidence-gathering step, not a website compatibility verdict.
The agent writes it and reads the user's log; only the user runs and drives Electron.

## claude-attachments-probe.js / claude-attachments-check.cjs

Claude attachment discovery for `read_files`. The 2026-10-06 user-run capture established
the unrestricted multiple-file input, native file-thumbnail cards, ms-auto full user
wrapper, aria-busy upload state and PDF alt filenames. The production adapter now uses
those structures; application CDP selection and automatic delivery still require user
acceptance. The observer does not install the application's send
interceptor, run terminal commands, choose files, upload or send a message. The user
performs every website action.

The user runs the offline checks first:

```powershell
node tools/diag/claude-attachments-check.cjs
```

They serialize the real capture function into an in-memory DOM using the shipped
Claude descriptor. Checks cover hidden file inputs, separation of composer cards and
conversation history, stable node/key aliases, DOM recycling, route aliases, native
FileList capture before the page clears it, manual send observations, composer
replacement, one-time listener registration, upload-marker transitions between polling
ticks and exclusion of conversation/file/label/key/route values. No Electron or network
is started. Prompt checks require Claude to share the same generic tool description as
the other supported platforms, without platform/model names in its title or body.

Close the normal application before running the live probe from the repository root:

```powershell
node_modules\electron\dist\electron.exe tools\diag\claude-attachments-probe.js
```

It uses `persist:claude` and the app's userData directory, so an existing login is reused.
The process proxy defaults to `http://127.0.0.1:7897`. `PROBE_PROXY`, `PROBE_USER_DATA`,
`PROBE_PARTITION` and `PROBE_START_URL` override this probe process only; the start URL
must have Claude's origin. The Chrome identity rewrite is installed once for the whole
partition, matching the current app; it is not combined with a second header listener.

The terminal prints the log path and a new sample directory under `%TEMP%`. It creates
only harmless local fixtures: `.txt`, `.js` (never executed), a generated PNG, a small
PDF, an extensionless `hosts` and a long-named text file. The same instructions are
saved as `操作说明.txt` in that directory.

1. Log in if necessary and enter a diagnostic conversation. Wait five seconds.
2. Open the attachment menu, wait three seconds, select `sample.txt`, then wait five
   seconds after upload. With an empty composer, try sending only the attachment.
   If the website blocks this, keep that state briefly and then add `只回复 OK` to send;
   report that attachment-only sending was blocked.
3. After the reply ends, select `sample.js`, `sample.png` and `sample.pdf` together
   (three files). Remove `sample.js`, wait three seconds, then add it again. Wait five
   seconds after upload and send.
4. After the reply ends, select `hosts` and the `long-` text file. Type `只回复 OK`,
   leave the draft for five seconds, then send. If a type is rejected, keep the error
   visible for five seconds before removing it; do not intentionally disrupt the network.
5. After the reply ends, upload and send `sample.txt` again. Then visit another
   conversation, wait five seconds, and return. This captures repeated names and history
   rerenders as well as the new-chat to conversation transition.
6. Wait five seconds and close the window. Send the `.log` file to the agent.

Each selection contains at most three files. Use the generated samples rather than
private documents. The probe records structural snapshots on changes and native events
before website handlers reset FileList. A read-only MutationObserver also records
semantic upload markers that may appear and disappear between the 500 ms polling ticks.
The final snapshot is taken before webContents is destroyed, with a bounded close timeout.

`SNAPSHOT` includes current selector counts, safe `data-testid` markers, native input
accept/multiple/disabled/visibility, bounded composer/menu/message trees, status semantics,
filename match indices and possible truncated-name evidence. Arbitrary filenames remain
inside the page; their indices/lengths and selected-file MIME/size metadata leave it.
Node aliases, key aliases and route aliases distinguish new nodes, recycled nodes, changed
attributes and navigation without logging raw IDs or conversation URLs. Visible text,
file bytes, input values, title/aria-label values and href/src values are excluded. Cookies
are logged only as names and value lengths.
The updated capture directly discovers full user wrappers and normalizes nested text
units; filename ancestors extend to sixteen levels so virtual transcript-row indices
remain visible even when a card is deeply nested. The initial capture's
`filenameInUserMessage=false` reflected its text-only user selector, not failed uploads.

`REQUEST`, `RESPONSE` and `REQUEST-FAILED` correlate mutation requests on first-party
hosts and possible upload requests on storage hosts using local aliases, method,
resource type, upload-body/path flags and response status. Request/response bodies,
headers, URLs and opaque request identifiers are never logged. `COVERAGE` says which
states were observed; missing evidence remains inconclusive. In particular, a visible
file input is not proof that CDP selection or production attachment delivery works.

Logs: `%TEMP%\gpt-login-diag\claude-attachments-<timestamp>-<pid>.log` and
`%TEMP%\gpt-login-diag\claude-attachments-check-<timestamp>.log`.
Samples: `%TEMP%\gpt-login-diag\claude-attachment-samples-<timestamp>-<pid>\`.
The agent writes these probes and reads the user's logs; only the user runs them.

## gemini-attachments-probe.js / gemini-attachments-check.cjs

Evidence gathering for Gemini `read_files`. Gemini's ordinary composer and message
descriptor already exist. Two user-driven captures established local upload controls,
transient file inputs, attachment-only submission, surrounding message IDs and deep
draft/image-card structures. The production file tool is now enabled; automatic
application delivery still awaits user acceptance. Synthetic fixture tags in the
observer checks are not live evidence. Native selectors are taken from the captures.

The user runs the offline observer/network checks:

```powershell
node tools/diag/gemini-attachments-check.cjs
```

They serialize the actual shared read-only observer into a fake Quill/Angular page
using the shipped Gemini descriptor. Checks cover an empty composer, hidden file input,
local/Drive menu semantics, disabled send, nested assistant markers, pure-attachment
user messages, HTML `id` aliases, node recycling, remounted composers and route changes.
Native FileList is captured before the website clears it. ARIA and Angular/class-based
status transitions are observed between polling ticks; custom status candidates are
discovery evidence, not upload-success/failure verdicts. Repeated filenames, Chinese/
space names, truncated-name candidates and privacy are covered. Request fixtures
exercise Google resumable uploads, non-Gemini Google API POSTs, PUTs, RPC requests,
invalid URLs and allowlisted header metadata without network or Electron access.
Additional fixtures cover deep native card roots, split basename/extension flags,
linked and missing ARIA tooltip references, scoped image dimensions/source categories,
and file inputs created/removed between polling ticks. Partial-name flags and image
dimensions are discovery metadata, not an upload-ready verdict.

Log: `%TEMP%\gpt-login-diag\gemini-attachments-check-<timestamp>.log`.

Close the normal app, then run the live probe from the repository root:

```powershell
node_modules\electron\dist\electron.exe tools\diag\gemini-attachments-probe.js
```

It reuses the app's `persist:gemini` partition and userData directory, with the
process proxy defaulting to `http://127.0.0.1:7897`. An existing Gemini login should be
available. If a Google login/availability wall appears, retain it for five seconds
and close the probe; do not repeatedly sign in or supply cookie values to the agent.
`PROBE_PROXY`, `PROBE_USER_DATA`, `PROBE_PARTITION` and `PROBE_START_URL` override only
this process; the start URL must have Gemini's origin. The Chrome identity rewrite
uses one `onBeforeSendHeaders` handler for the partition, matching the application.

The probe prints the exact log path, sample directory and **absolute sample.txt path**.
It generates harmless `.txt`, `.js` (never executed), PNG, PDF, extensionless `hosts`,
long `.txt` and Chinese/space `.md` files, plus `操作说明.txt`, under `%TEMP%`.
Every selection, upload, removal, input and send is performed by the user:

1. Open a diagnostic conversation and wait five seconds. Open the attachment/menu
   controls and wait three seconds before selecting **local computer upload**.
2. Upload `sample.txt`, wait five seconds after completion, and try sending without
   text. If this is unavailable, keep the attachment and empty composer visible for
   five seconds, then type `只回复 OK`, wait five seconds and send.
3. After the response ends, select `sample.js`, `sample.png`, `sample.pdf` together.
   If `sample.js` uploads, remove it, wait three seconds and add it again. Preserve
   any rejected-file UI for five seconds, remove that file, and send accepted files.
4. After the response ends, select `hosts`, the `long-` text and `样本 空格.md`
   (three files). Keep any rejection visible five seconds before removing the file.
   Type `只回复 OK`, wait five seconds and send accepted files.
5. Send `sample.txt` again after the response ends, then visit another conversation,
   wait five seconds and return to the diagnostic conversation. This captures same-name
   old/new cards and DOM rebuilding without treating a rerender as a send.
6. Wait five more seconds and close the probe. Share its `.log` path/file with the agent.

Live log: `%TEMP%\gpt-login-diag\gemini-attachments-<timestamp>-<pid>.log`.
`SNAPSHOT` carries selector hit counts, composer/toolbar/card trees, file inputs,
custom-element counts, status candidates, filename indices and stable node/key/route
aliases. `REQUEST`/`RESPONSE`/`REQUEST-FAILED` report request aliases, method/type,
origin category, upload-protocol/command enums and status codes. No URLs, bodies,
filenames, raw message/route IDs, draft/message text, file bytes or header values
outside those enums are logged. Cookie records contain names and lengths only.
The observer never installs the app's send interceptor, calls a terminal, selects files,
uploads or submits. The `COVERAGE` line is evidence completeness, not a compatibility
verdict; absent markers may require another capture. Close captures are bounded and
occur before the webContents is destroyed.

`attachment-capture.cjs` is the standalone browser observer shared with Claude;
`claude-attachment-capture.cjs` retains its existing entry point and default state.
Neither module starts a browser. Only the user runs tests and drives the probe.

### First Gemini capture and focused follow-up

The user's `gemini-attachments-2026-10-06T06-57-33-030Z-25752.log` contains 100
snapshots and 27 file-related HTTP responses, all 200. Native selection events at
lines 153, 237, 278, 363 and 457 cover all seven generated samples, including an
extensionless file and a Chinese/space filename. An empty composer accompanies the
first attachment-only send. Coverage is recorded at line 569.

The menu exposes restricted document and image inputs (line 214); the local upload
control additionally creates an unrestricted `accept=""`, `multiple=true` input
(line 443). These inputs disappear with the menu. The observed local control is
`button[data-test-id="local-images-files-uploader-button"]`, distinct from Drive's
`button[data-test-id="uploader-drive-button"]`. Existing production selection only
searches for an input, so enabling the platform gate alone cannot handle this lifecycle.

Draft cards have `uploader-file-preview` roots and sent cards live inside
`user-query-file-carousel`. The original five-level tree limit truncated draft card
children and the sent image card. Full filenames also appear in CDK tooltip nodes,
linked from draft `file-preview-container` by `aria-describedby`; this relationship
must be captured rather than treating a global tooltip as a draft attachment.
Sent document buttons contain full filenames in aria-label. The user-query itself
has no ID; surrounding `.conversation-container` IDs keep the same aliases when
the old messages are rebuilt after returning to the conversation (line 545).

The updated observer independently records bounded deeper `attachmentDetails.draft`
and `attachmentDetails.sent` trees from those native roots. It resolves ARIA IDREFs
internally and emits only aliases, presence and filename-match flags. Filename parts
remain flags/indices; image sources remain categories, with dimensions and load state.
The same single MutationObserver records `file-inputs` creation/removal events. No
tooltip text, ID value, image URL or extra page action is logged or performed.

Only one additional three-file send is needed:

```powershell
node_modules\electron\dist\electron.exe tools\diag\gemini-attachments-probe.js --focused
```

Close the normal app, open the existing diagnostic conversation and wait five seconds.
Open the upload menu and wait three seconds before choosing local upload. Select
`sample.txt`, `sample.png` and `sample.pdf` from the **new sample directory printed by
this run**. Wait ten seconds after upload; hover each document card for three seconds
to capture filename hints. Send without text, wait for the response to finish, wait ten
more seconds, then close and share the new log path. There is no need to repeat removal,
extensionless/long-name uploads or conversation switching. `START.captureMode` identifies
this short run; the default command retains the full sequence for future diagnostics.

Manual upload evidence does not establish CDP selection, automatic readiness checks
or application submission. The user runs the updated offline checks and live capture;
the agent only reads the logs and runs the build.

The user completed the focused capture in
`gemini-attachments-2026-10-06T08-54-37-950Z-34612.log`. Lines 169 and 206 show all
three native draft cards, with complete filenames in their linked `role="tooltip"`
nodes. A document renders separate extension/basename spans, while a media card
has a blob image. Line 211 shows the attachment-only pending-request user turn;
line 235 shows its final surrounding conversation ID, full document aria-labels
and `img[data-test-id="uploaded-img"]`. All nine file-related responses are 200.
`filenameInDraft=false` at line 247 belongs to the older leaf-name metric, which
does not follow ARIA references; the independent attachmentDetails contain the names.
The user's updated observer check log has ten PASS groups.

Production now scopes draft cards to the measured fieldset, reads linked tooltip
names only from the current cards and scopes sent document/image evidence to
user-query. It waits for the final surrounding conversation ID, excluding pending
placeholders and old-row rebuilds. Local selection enables CDP chooser interception
before opening the upload menu, then sets files on the reported backend node. The
protocol parameters were checked against the
[Chrome DevTools protocol definition](https://github.com/ChromeDevTools/devtools-protocol/blob/master/json/browser_protocol.json).
Interception is released on success, cancellation or exception. Resumable upload
requests are tracked by their upload headers; unrelated Google RPC errors are not
classified as attachment failures.

Run `node tools/diag/read-files-check.cjs`, then `npm run dev` for application
acceptance. In a new Gemini terminal task, request one text file and a three-file
text/PNG/PDF batch. Confirm there is no system picker, a single attachment-only
message appears, the local record becomes successful and the next model command
continues. Repeat a filename and check that old messages cannot confirm the new
send; existing text or native draft cards must be preserved. Further cases and
`gemini-file-send-*.log` stages are listed in [AI file reading](../../docs/ai-file-reading.md).

### Compact Gemini menu regression

The application's first automatic attempt is recorded in
`gemini-file-send-2026-10-06T09-35-03-849Z-40276.log`. Line 9 finishes at
`file-chooser / local-upload-entry-missing` with `submitted=false`; the CDP
interception commands succeeded, but there is no chooser-opened event or file
selection. The screenshot shows a compact menu with a visible Files tile labelled
`文件`, rather than the previously captured local upload marker.

The adapter now accepts the unique visible `文件` / `Files` control inside a
visible role=menu, after removing icon text, as well as the measured local marker.
This is a semantic fallback based on the screenshot's caption, not a new claim
about the compact tile's unobserved test-id. Each menu step is clicked once;
main waits for Page.fileChooserOpened whether Files opens the chooser directly or
reveals the local submenu. Retry resets the steps; polling and remounted controls
cannot repeat them. The offline fixtures cover these paths plus English captions,
history/Drive/photos boundaries and hidden/ambiguous entries.

Chooser failures append `chooser-diagnostics` counts/flags for visible menus,
native/caption candidates, ambiguity and whether an entry was clicked, without
recording menu text. Run the offline check above and restart with `npm run dev`;
request the same two files again to check the compact layout. After a process
restart, unsent snapshots are not reread automatically. Keep the new automatic
log if the attempt still stops. Build success does not establish live upload success.

## task-prompt-check.cjs

The sidebar **提示词注入** switch applies to the current app workspace session
(the left session list), including its cached/later platform views. It defaults
to ON and persists in that session's SQLite row; existing rows migrate to ON.
It controls the combined system/tool prefix independently of terminal mode.
OFF sends keep user text/images and confirmed command tracking without consuming
the task's injection. Turning ON injects on the next eligible user send if that
task has not already confirmed a prompt; it does not duplicate a previous prompt.
Already composed/sent prompts are not retroactively removed. With terminal mode
OFF, the page's existing ordinary-chat behavior still bypasses interception.

In addition to the page/main checks below, the user runs the session persistence checks:

```powershell
node --experimental-sqlite tools/diag/prompt-injection-session-check.cjs
```

This uses the real SQLite store/migration and actual runtime methods with fake
web views. It creates its database only in a new `%TEMP%\gpt-login-diag` fixture
directory, never opens the app database and never starts Electron or network
connections. It covers old-row defaults, two independent session settings,
cached/new platform propagation and reopening saved ON/OFF rows.
Log: `%TEMP%\gpt-login-diag\prompt-injection-session-check-<timestamp>.log`.
The task-prompt checks also cover unmodified multiline/image sends while OFF,
live command tracking, re-enabling without duplicate task prompts and independent
terminal mode. Automatic prompt logs retain the boolean `promptInjectionEnabled`.

For live acceptance, use `npm run dev`, create sessions A and B, turn OFF only A,
and compare their sidebar states and first task sends. Restart and confirm A
remains OFF and B remains ON. Re-enable A and check its next task; switching
platform inside A must use A's setting. The prompt preview links remain readable
while OFF, with a note that their contents are configured rather than injected.

Task-scoped prompt injection: the first confirmed user send in a task carries the
full prompt. Follow-up messages, question answers and command output reuse it.
Only explicit `【任务完成】`, manual task termination or a real conversation change
resets the prompt; ordinary explanatory replies do not end the task.

The user runs the offline regressions:

```powershell
node tools/diag/task-prompt-check.cjs
```

This script never starts Electron or accesses a real page, cookies or the network.
It loads the actual interceptor functions into an in-memory editor and uses a
deterministic timer queue. It covers both textarea and contenteditable submission,
failed prefix writes and prepared-draft retries, multiline follow-ups, image-only
messages, live command tracking, clarification pauses, completion/manual termination,
configuration/mode changes, reload restoration and stale task callbacks. It also
checks bootstrap/fully mounted editor ownership, real keyboard-handler guards and
the automatic prompt logger's metadata filtering and confirmation bridge. It
checks an old disabled document-wide Send alongside an enabled current-toolbar
Send, hidden/detached editor/control copies, local disabled/aria/CSS guards and
visible Stop protection through the actual submit/retry path. It
transpiles the real main-process embed methods with Electron stubbed out, checking
that successful sends are restored after reload and late confirmations stay ignored.
Question checks connect those real embed methods to the actual injected answer path:
SSH environment/prompt updates and terminal-mode toggles retain an open question,
answers and live follow-up questions still work with terminal mode off, failed drafts remain retryable, and
environment updates retain an in-flight reply. Explicit task termination and
replaced question IDs still invalidate old answers.
Local-cancellation checks exercise the real page/main/IPC paths: cancellation
clears the question and its owned failed-answer draft without sending a message,
preserves task timestamps and the injected prompt, keeps later user edits, and
rejects stale IDs. DOM/configuration updates must not reopen cancelled questions;
late cancellation results must preserve a newer question. The runner is not called.
Question-format checks load the real JSON parser and preserve multiline commands
through the main-process bridge, both as plain text and as nested Markdown code
blocks inside an outer JSON fence. They cover LF/CRLF, blank lines, indentation,
standalone here-document delimiters and literal shell escapes; no commands execute.
Logs use `fs.appendFileSync` under
`%TEMP%\gpt-login-diag\task-prompt-check-<timestamp>.log`.

For live acceptance, the user starts the application with `npm run dev` and checks
ChatGPT and DeepSeek separately:

1. Start a task that needs a command and a clarification. The injected count increases once.
2. During that task, send a correction, a follow-up and an image. The count stays unchanged;
   user messages/images are still recorded, and the next command can still be handled.
3. Answer the app's question dialog and let command results return. Neither adds a prompt.
4. After an explicit `【任务完成】`, send another task in the same conversation. The count increases once.
5. Repeat after using the app's “结束任务”; confirm that the new task receives a prompt.
6. Reload during a task, or update machine notes without ending it. The next follow-up
   still skips the prompt; the updated prompt is used when the next task starts.
7. In auto mode, wait for a question, type an answer, then close/disconnect/reconnect
   SSH, change the working directory or update machine notes. The question and draft
   must remain available, and confirming the answer must send it without another prompt.
8. With a question open, turn terminal mode off/on. The question remains; an answer
   can also be submitted while it is off, and the model's next live question still appears.
   Commands must stay disabled while it is off.
9. Ask the model for a question containing the harmless `cat <<'EOF'` sample from
   the SSH acceptance section, once as plain multiline text and once as a fenced
   code block. Plain paragraphs must retain each source line; the fenced version
   must display as code instead of failing to open the question dialog. Copy the
   command by selection (plain version) or the code block's copy button, then paste
   it into the terminal editor. Confirm blank lines and the standalone `EOF` are
   intact before submitting. Expect `first`, a blank line, `last` and the normal
   shell prompt. Repeat in light/dark themes; do not use the real systemd write as
   a diagnostic. Clipboard and live PTY behavior require this user-run check.
10. With a question open, type an answer and click **取消**. The dialog and pending
    question shortcut disappear, no message is sent to the model, and the task
    remains active. SSH/mode/environment changes must not reopen the old question.
    Sending a follow-up yourself continues the same task without another prompt.
    **收起** must still retain the question/draft, and the separate **结束任务**
    action must still end the task. Repeat cancellation after an unconfirmed answer
    send: only the app-owned draft is cleared; later edits in the page are retained.

The normal main-process log now reports `sent promptInjected=true/false` and
`taskPromptInjected=true/false`. The first value describes that specific user message;
the second describes the current task. To retain application logs for inspection,
set `$env:DSH_APP_LOG = '1'` in the user's PowerShell session before `npm run dev`;
the app prints its log path. Offline checks and a successful build do not verify
the live third-party websites.

## google-login-probe.js

**The question this run answers:** with the embedded identity patched on the wire
(User-Agent *and* the `Sec-CH-UA` client-hint brand list), does Google's OAuth flow
run to completion — or is it still cut off at `/signin/rejected`?

If it completes → the login window is buildable as a feature.
If it is still rejected → spoofing is a dead end and the app needs the
cookie-import route instead.

### What earlier runs established (do not re-litigate)

| Finding | Evidence |
| --- | --- |
| Google renders the sign-in form fine in the embedded view; the refusal lands **one step later**, when the flow is handed to OAuth | phase 1 of the previous run: `blocked=false` on the form page, then `/signin/rejected` |
| The UA string is **not** the tell: this Electron's stock UA carries no `Electron` token, and `setUserAgent` does reach the wire | verified with `onBeforeSendHeaders` |
| The visible tell is the client-hint brand list: the page reports `["Not?A_Brand","Chromium"]` with **no `"Google Chrome"`** | `SNAPSHOT brands=` / `uaData=` in the previous run |
| Electron 44 has no `setUserAgentMetadata`, so `Sec-CH-UA` can only be rewritten in `onBeforeSendHeaders` | `electron.d.ts` has no such symbol |
| A session has **one** `onBeforeSendHeaders` slot — a second registration replaces the first | observed directly |

### Run it (from the repo root, PowerShell)

```powershell
node_modules\electron\dist\electron.exe tools\diag\google-login-probe.js
```

A window titled **“Google 登录诊断”** opens on chatgpt.com.

1. Click **使用 Google 账号继续 / Continue with Google**.
2. **Drive it to the end**: enter the account, click 下一步, do the second factor if
   asked. Do not stop at the sign-in form — a form that renders proves nothing here.
3. Close the window. The verdict is written at that moment.

The probe uses the app's real `persist:chatgpt` partition, so if the login succeeds,
**the app itself ends up logged in**.

### Reading the log

| Line | Meaning |
| --- | --- |
| `STAGE -> …` | furthest point reached: `form` < `challenge` < `rejected` / `error-return` < `completed` |
| `FINAL STAGE:` + `VERDICT:` | the decision, written when the window closes |
| `HDR-IN` / `HDR-OUT` | the headers a Google request carried **before** and **after** the rewrite — proves the patch is live |
| `NET <status> …` | Google/OpenAI responses that are not plain 200s, and every XHR |
| `TICK(...) brands=` / `highEntropy=` | what the page believes about its own identity |
| `BEFORE/AFTER AUTH COOKIES` | `__Secure-next-auth.session-token` / `oai-sc`, **names and lengths only** |

Log file (newest = the run you just did):

```powershell
Get-ChildItem "$env:TEMP\gpt-login-diag" | Sort-Object LastWriteTime -Descending |
  Select-Object -First 3 Name,Length,LastWriteTime
```

### Rules

- It never types, never submits a form, never reads a credential, never uploads.
- Cookies are logged as `name(len=N)`; values are never written.
- The identity rewrite covers **Google-owned hosts only**, and only on that
  partition's session while the probe runs. The real app is untouched.
- Nothing here claims success from "the form appeared" — that is the mistake the
  second version of this probe made, and it cost a run.

### Overrides (environment variables)

| Variable | Effect |
| --- | --- |
| `PROBE_USER_DATA` | different userData dir (different partition jar) |
| `PROBE_LOG_DIR` | different log directory |
| `PROBE_PARTITION` | different session partition |

## email-login-probe.js

**The run that decides whether the email/OTP route works** — currently the only route
that can sign in inside the embedded view, since Google answers
`/v3/signin/rejected` no matter how the client presents itself.

It answers two open questions in one run:

1. `auth.openai.com/log-in` rendered the email form on one attempt and
   **“你的会话已结束”, with no form at all**, on a later one. Which one you get, and
   what the page says about itself, is logged.
2. Whether the flow can be driven to a code/password step at all. This used to ask whether the
   hops after the email address stayed inside the app's **navigation allowlist** — that allowlist
   has since been **removed** (Cloudflare's challenge needs `challenges.cloudflare.com`, which was
   never on it, so a protected site could not finish loading), so every hop is allowed now and the
   question is only about the page.

**Run (from the repo root, PowerShell):**

```powershell
node_modules\electron\dist\electron.exe tools\diag\email-login-probe.js
```

A window titled **“邮箱登录探针”** opens on the OpenAI sign-in page.

1. Type your own email and continue, then finish the code/password step if one appears.
2. **Leave the result on screen for ~15 seconds** so a snapshot lands.
3. Close the window — the verdict is written at that moment.

The probe uses the app's real `persist:chatgpt` partition, so a successful login also
logs the app in. Log: `%TEMP%\gpt-login-diag\email-login-<timestamp>.log`

### Reading the log

| Line | Meaning |
| --- | --- |
| `START/NAV/IN-PAGE APP-ALLOWS` | a hop, with its host. **Always** `APP-ALLOWS` now — see below |
| `INITIAL` / `AFTER-NAV` / `TICK` | URL, title, which fields exist (`email=/code=/password=/phone=`), visible text |
| `sessionEnded=true` | the “你的会话已结束” dead end — a page state |
| `cloudflare=true` | a Cloudflare interstitial; the app waits it out (~24s measured) |
| `WINDOW-OPEN REQUEST` | a popup was requested; denied and recorded, never launched |
| `BEFORE/AFTER COOKIES` | cookie **names and lengths only** |
| `VERDICT:` | the summary, written when the window closes |

**`APP-WOULD-BLOCK` can no longer appear.** The probe used to duplicate the app's navigation
allowlist so it could judge hops the way the real app would; that allowlist is gone (Cloudflare's
challenge needs `challenges.cloudflare.com`, which was never on it), so every hop is allowed and
the label is now always `APP-ALLOWS`. The hop lines are kept because they still show which hosts
the flow visits. The only case left where the app hands a URL out is `WINDOW-OPEN REQUEST` — a page
asking for a **new window** — and that is unchanged.

## reset-session-urls.mjs

**The question this answers: "why does this session keep landing on a login page?"**

A session's URL is persisted so a restart reopens where you were — which is wrong when the site
redirected through something a restart must not re-enter. On claude.ai the row held

```
https://claude.ai/login?from=logout&reauth=1&returnTo=%2Fnew%3F
```

and `reauth=1` is an explicit "log out and start over". Loading it put the app back into the auth
flow — behind Cloudflare — on **every** launch, so it could never reach the page a probe entered
directly, where the same challenge cleared in ~24 seconds. The session looked permanently broken
while the site was fine.

**Run (from the repo root, with the app CLOSED):**

```powershell
node --experimental-sqlite tools\diag\reset-session-urls.mjs            # report only
node --experimental-sqlite tools\diag\reset-session-urls.mjs --apply    # write
```

```
[reset] sessions: 1, needing repair: 1

  bba4ffab  claude
      was: https://claude.ai/login?from=logout&reauth=1&returnTo=%2Fnew%3F
      ->   https://claude.ai/new

[reset] dry run — nothing written. Re-run with --apply to write.
```

- **Dry run by default.** Check the list before writing; it names the exact URLs it would replace.
- Only the `url` column changes. Titles, conversations, terminal cwd and SSH state are untouched,
  so a session keeps its identity.
- The rule that stops this recurring lives in `isRestorableUrl` (`src/main/session-runtime.ts`).
  The check in this script is a **copy** of it, because a `.mjs` diagnostic cannot import the
  app's TypeScript. **Keep the two in sync** — otherwise this starts flagging sessions the app
  considers fine.

## clear-cloudflare-state.mjs

**The question this answers: "it works now — how do I get the challenge back?"**

When a Cloudflare challenge is solved, Cloudflare plants `cf_clearance` in the jar and stops
challenging that client for a while. That is why a failure caused by a bot check becomes
**unreproducible the moment anything waits the check out** — the app or a probe, either one. The
bug is not fixed; the condition that exposed it is simply gone. This deletes the clearance cookie
and puts the partition back to "first visit".

**Run (from the repo root, with the app CLOSED — it holds the jar open):**

```powershell
node --experimental-sqlite tools\diag\clear-cloudflare-state.mjs claude
```

```
[cf] partition : claude
[cf] mode      : cloudflare state only (login kept)
[cf] removing 3 cookie(s):
       .claude.ai             __cf_bm                            198 bytes
       .claude.ai             cf_clearance                       533 bytes
       .hcaptcha.com          __cf_bm                            198 bytes
```

- The argument is a bare partition name; the script lists the partitions that exist when it cannot
  find the one you asked for.
- **The login is kept**, because a challenge can be reproduced while still signed in and signing
  out costs a real login. Add `--login` only when you actually want the partition signed out.
- Backs the jar up first and leaves the backup in place. It never prints cookie values —
  `cf_clearance` is a bearer token, and anyone holding it can present as this client.

Then start the app and load that platform: it should be challenged again, which is the state the
bot-check handling exists for.

> Related, and deliberately the opposite: `clear-embed-cookies.mjs` **keeps** `cf_clearance` on
> purpose, because dropping bot-management state only makes the next load solve a challenge again.
> This script exists precisely because that is sometimes the thing you want.

## clear-embed-cookies.mjs

Signs the embedded view out by removing the ChatGPT/OpenAI **login** cookies from the
app's `persist:chatgpt` partition.

**Run (from the repo root, with the app fully closed):**

```powershell
node --experimental-sqlite tools\diag\clear-embed-cookies.mjs
```

```
[clear] removing 7 login cookie(s):
          .auth.openai.com  auth-session-minimized  (602 bytes)
          .chatgpt.com  __Secure-next-auth.session-token  (3919 bytes)
          ...
[clear] deleted rows: 7
[clear] remaining cookies for chatgpt/openai: 29
```

- **Why a script:** the jar is a SQLite file that the running app holds under an
  exclusive lock, and Electron's cookie API only works from inside the app. This edits
  the file directly — after writing a timestamped backup beside it.
- **What it removes:** the login/session families only (`__Secure-next-auth.*`,
  `auth-session-minimized*`, `oai-login-csrf*`, `oai-sc`, a bare `session`, …).
- **What it keeps on purpose:** `cf_clearance`, `__cf_bm`, `__cflb`, `_cfuvid` and
  `oai-did`. Those are bot-management and anonymous-device state rather than
  credentials — deleting them only makes the next page load solve a Cloudflare
  challenge again.
- **Never prints values**, only names, domains and lengths.
- `--experimental-sqlite` is required on system Node 22.12. The app itself does not need
  it: it runs inside Electron 44, whose Node has the module unflagged.

> A cookie list is never evidence about login state. One run of this removed a valid
> `__Secure-next-auth.session-token` **and** left `oai-sc` behind, so neither "the
> session cookie is gone" nor "auth cookies are present" tells you anything on its own —
> the import path therefore verifies by probing the page, not by reading the jar.

## chatgpt-enter-probe.js

Use this focused, read-only capture when the app reports `configured enabled=true`
and matching prompt lengths but a user Enter send produces no `injected`, `sent`
or `inject-failed` record. The agent does not run this probe; the user does.

Close the normal app first, then run from the repository root:

```powershell
node_modules\electron\dist\electron.exe tools\diag\chatgpt-enter-probe.js
```

Wait for the ChatGPT home page, type `当前cpu状态`, wait three seconds, press Enter
once, and close the probe after the reply finishes. The probe never types, clicks,
submits, prevents events, or installs the application's interceptor. It records
`native-enter`, `window-capture` and `document-capture`, the Enter flags, selected
composer/actual target metadata, selector counts and candidate visibility. The
event observers install once per document, including full reloads.

Logs are appended synchronously to
`%TEMP%\gpt-login-diag\chatgpt-enter-<timestamp>.log`. Only DOM metadata and text
lengths are recorded; no drafts, conversation text, cookie values or request URLs.
The proxy defaults to `http://127.0.0.1:7897`; `PROBE_PROXY` can override it for this
probe process. The composer/send selectors are independent copies of the shipped
ChatGPT descriptor and must remain synchronized with it.

A missing selected composer or a selected composer that does not contain the
event target explains the keyboard interceptor's early return. An Enter reaching
document capture with `defaultPrevented=true` also explains its current early
return. A native Enter with no page report only establishes that page listeners
did not observe it; it does not by itself prove which listener consumed it.
These observations establish DOM/event behavior, not successful app injection.

## chatgpt-dom-probe.js

**The run that answers: did chatgpt.com's markup change out from under the interceptor?**

The interceptor is built on facts read off the live page — the composer is a
contenteditable div, an assistant turn is found through its message wrapper, and the
composer clearing is the only trustworthy "the send really happened" signal. **A selector
that stops matching fails silently**: no error, no log, the automation just never fires
again. So "the page changed" has to be measured, not guessed.

The **first generation** of that list — `#prompt-textarea`, `data-testid="send-button"`,
`data-message-author-role`, `data-message-id` — went to zero matches in the 2026-09 markup
change and took the automation down with it. `src/shared/platforms.ts` records what
replaced each one. Re-run this probe after any unexplained stop.

The probe does two jobs, in that order:

1. **Test every selector the app currently ships** and print `HIT` / `MISS` for each.
2. If something missed, dump enough to write the replacement from **one** run: the
   `data-*` histogram (how a *renamed* attribute is found), the full button inventory,
   the ancestor chain above a turn, and the raw markup of one turn.

```powershell
node_modules\electron\dist\electron.exe tools\diag\chatgpt-dom-probe.js
```

A window opens on chatgpt.com, in the app's real `persist:chatgpt` partition.

1. **Open a conversation that already has a few turns** — an empty page proves nothing
   about the turn selectors.
2. **Type a few characters into the composer, then stop. Do not send.**
3. Wait ~15 seconds so a tick lands with the text still sitting in the box.
4. Press Enter to send it, and **leave the reply streaming** for ~15 seconds so a tick
   catches the stop button.
5. Let the reply finish, wait ~15 seconds more, then close the window. The verdict is
   written at that moment.

Steps **2-4 are not optional**. The two button groups only exist in those states, and a run
that skips them produces `MISS`es that mean nothing — see below.

The probe **never types, clicks or submits** — every observation is a read of the DOM.
The user drives.

Log: `%TEMP%\gpt-login-diag\chatgpt-dom-<timestamp>.log`
Markup: the matching `chatgpt-dom-<timestamp>.markup.html` beside it.

### Reading the log

| Line | Meaning |
| --- | --- |
| `HIT` / `MISS` per selector | the headline. A `MISS` on the *only* selector in a group is the break |
| `^ A MISS HERE PROVES NOTHING …` | a qualifier printed under a `*** BROKEN ***` verdict when the page never had a reason to render that group. **Read it before believing the verdict** |
| `composer: OK` / `*** BROKEN ***` | per group summary, repeated on every tick |
| `candidate attributes` | **what replaced `data-message-author-role` / `data-message-id`.** One line per attribute with a count and sample values — the role discriminator is the *suffix* of one of those values |
| `data-* histogram` | every `data-` attribute on the page, counted — the renamed attribute is in here |
| `composer chain (innermost -> out)` | the composer's ancestors with a `buttons=` count each, so the toolbar container is identifiable |
| `composer toolbar buttons` | **the send/stop button lives here.** Scoped to the composer's subtree on purpose — see the note below |
| `id-ish attribute counts=` | counts for the dead generation (`data-message-id`, `data-testid`, `data-turn-id`, `data-message-author-role`) **and** the live one (`data-chatgpt-selection-message-id`, the `data-content-search-unit-key` role suffixes). The app dedupes executions by message id, so a `0` on the live id attribute is fatal to idempotency |
| `turn ancestors (innermost -> body)` | walking UP from the last turn. The per-turn wrapper and the thread list are named by the level where `turnsInside` stops growing |
| `buttons (N)` | flat inventory, capped at 45 for readability |
| `activeIsComposer=` / `composerText=` | whether the user had started typing when the tick landed — the send-confirmation depends on the box clearing, **and an empty box means the send button does not exist** |
| `urlLooksLikeConversation=` | whether the URL still matches `/c/<uuid>`, which is also how conversations are persisted |
| `sidebar links=` | `a[href^="/c/"]`, for the sidebar sync feature |
| `=== VERDICT ===` | the summary. It separates `BROKEN` groups from `NEVER TESTED` ones — a group whose absence the page state explains is not reported as broken any more |

### Why the buttons are reported twice

The flat `buttons (N)` list is **capped at 45 of 129**, and the sidebar rows fill that
window — so the one button that matters, the send button in the composer toolbar, never
appeared. The first run of this probe came back without it.

`composer toolbar buttons` exists so that cannot happen again: it walks up from the
composer to the first ancestor holding more than one button and lists **only what is
inside it**. Small, precise, and unaffected by how many sidebar rows exist.

### A MISS is only evidence when the element could have been on screen

Two runs of this probe reported `sendButton: *** BROKEN ***` and `stopButton: *** BROKEN ***`
and both verdicts were worthless: every tick had caught the composer **empty**
(`composerText= "\n"`), and ChatGPT does not render a send button until there is something
to send. The fourth and last toolbar slot held `开始语音` — the *voice* button — instead. The
stop button likewise exists only while a reply is generating, and nothing was generating.

A verdict that reads as "the app is broken" sent a whole round after three selectors that
had never been given a chance to match. So the probe now:

- prints a qualifier under any all-`MISS` group whose absence the page state explains,
  naming the state the user has to produce;
- keeps those groups out of `BROKEN` in the verdict and lists them as `NEVER TESTED`.

This is a general trap, not a send-button quirk: **before treating a `MISS` as a
regression, check that the tick happened in a state where the element exists.** An empty
composer, an idle page, and a page with no conversation open are all states in which
several of these selectors are *supposed* to match nothing.

**Confirmed the hard way.** The `sendButton` group reported `*** BROKEN ***` in both runs,
and those three selectors were in fact working the entire time. That was established later by
BEHAVIOUR rather than by this probe: clicking send *and* pressing Enter both still prepend the
system prompt, and from a click the only route into the code that prepends it is the click
interceptor that matches on that list. A round of diagnosis went into selectors that had never
been broken, while the actual fault — a 150ms single-sample send confirmation — sat somewhere
else entirely.

### Rules

- **Never guess a replacement selector.** A wrong guess fails silently and looks exactly
  like the bug you were fixing. The answer is in the histogram and the ancestor chains.
- **The shipped-selector list is duplicated inside the probe on purpose**, so it can say
  *which* one broke. **Change it whenever `src/shared/platforms.ts` changes**, or the
  probe starts reporting on selectors nobody uses any more.
- The page script is one big template literal: **one backtick inside it ends the string
  and breaks the whole file** (`SyntaxError: Unexpected identifier`). Spelling a word
  out in prose is cheaper than debugging that twice.
- **`node --check` does not check the page script**, because the page script is a *string*
  inside the file. To verify an edit to it, evaluate the template literal and parse the
  result — slicing the raw source between the backticks leaves the escapes unprocessed and
  produces a false `Invalid regular expression flags`, which sends you after a bug that is
  not there.
- Text is replaced with `«text»` in the dumped markup and long attribute values are
  truncated — the goal is the shape, not the user's conversation.

## chatgpt-reasoning-probe.cjs

User-run capture of where ChatGPT's "已思考 N 秒 / Thought for Ns" block sits relative to
the measured turn (`data-chatgpt-selection-message-id`) and answer
(`data-markdown-text-style="assistant-message"`) elements, while streaming, expanded and
collapsed. Its result fills `CHATGPT_PAGE.focus.reasoningSelectors`, which is empty until
then. Steps, log fields and data limits: [chatgpt-reasoning-probe.md](chatgpt-reasoning-probe.md).

```powershell
.\node_modules\electron\dist\electron.exe .\tools\diag\chatgpt-reasoning-probe.cjs
```

Log: `%TEMP%\gpt-login-diag\chatgpt-reasoning-<timestamp>-<pid>.log`. Read-only; the user
chats and clicks. Only fixed-format captions are logged verbatim; all other text is a length.

The same run also records smart components inside the answer (charts and other large svg,
canvas, iframe, figure or role=img/figure content): their top-level block, svg size and
element counts, iframe host, list/table counts and visually hidden text, plus a redacted
markup tree. This is for the focus view, which currently spells such a chart out as text.

## chatgpt-smart-ui-probe.cjs

User-run passive capture for generated answer forms: radio/checkbox choices, custom
buttons, selection/disabled state, native submit requests and persisted component data.
Instructions and privacy/coverage limits: [chatgpt-smart-ui-probe.md](chatgpt-smart-ui-probe.md).

```powershell
.\node_modules\electron\dist\electron.exe .\tools\diag\chatgpt-smart-ui-probe.cjs
```

Log: `%TEMP%\gpt-login-diag\chatgpt-smart-ui-<timestamp>-<pid>.log`. The user opens an
existing component, changes options, submits once and refreshes. The standalone probe
observes only; it does not click, type, send, replay requests or load app code.
Text, identifiers and values are reduced to lengths and per-run HMAC references.
It records bounded DOM/ARIA/form structure, computed layout, open shadow roots, allowed
child frames, passive events and JSON schemas including genui state snapshots.

## claude-dom-probe.js

**The run that answers: what does `claude.ai` actually look like, from scratch?**

Unlike `chatgpt-dom-probe.js`, there is no list of shipped selectors to test — Claude is a NEW
platform, so this probe's job is **discovery**. It does try a handful of plausible selectors,
but only because a lucky hit saves a round of descriptor-writing: a `MISS` here means nothing
at all, and nothing in the log should be read as "broken". The real deliverable is the
structure:

| Section | Fills in |
| --- | --- |
| `data-testid VALUES` (sorted by count) | **the role markers** — Claude marks up its chat with test ids, so this table usually names both turn selectors outright. The `data-*` histogram cannot, because it counts attribute *names* only |
| `id-ish data-* attributes` | `messageIdAttr` — or proof that the site has none, which is a real finding |
| `composer chain` | `composerSelectors`, and whether it is `contenteditable` or a `textarea` |
| `composer toolbar` | `sendButtonSelectors` (the primary action is the LAST control) and `stopButtonSelectors` |
| `turn ancestors` | `assistantSelectors` / `messageSelectors` |
| `path=` + `NAVIGATE` lines | `conversationIdFromPath` / `conversationUrl` |
| `sidebar links` | how conversations are linked, for the sidebar sync |

```powershell
node_modules\electron\dist\electron.exe tools\diag\claude-dom-probe.js
```

If `claude.ai` is not reachable from this machine, hand it the same proxy the app would use:

```powershell
$env:PROBE_PROXY='http://127.0.0.1:7897'
```

It uses the app's **`persist:claude`** partition, so a login done in the probe window is a login
the app inherits — and equally, an existing app login means no sign-in step at all.

1. Log in, if a sign-in page appears.
2. **Open a conversation that already has a few turns.**
3. **Type a few characters, then STOP — do not send.** Wait ~15s for a tick.
4. Send it and **leave the reply streaming** ~15s, so a tick catches the stop control.
5. Let it finish, wait ~15s more, then close the window.

Steps 3 and 4 are not optional, for the reason recorded above: Claude renders no send control
while the composer is empty and no stop control while nothing is generating, so a run that skips
them produces `MISS`es that mean nothing. The probe prints a qualifier under any such group.

Log: `%TEMP%\gpt-login-diag\claude-dom-<timestamp>.log`
Markup: the matching `claude-dom-<timestamp>.markup.html` beside it.

### Cloudflare, and the identity patch this probe needs

The first run never left **"正在验证您是否是真人"**. The cause is the tell this repo already
recorded for Google: Electron's `Sec-CH-UA` advertises `["Not?A_Brand","Chromium"]` with no
`"Google Chrome"`, so every request says *same User-Agent as Chrome, different browser* — which
is precisely what a browser pretending to be Chrome looks like. `setUserAgent` cannot fix it;
the brand list is browser metadata, and Electron 44 has no `setUserAgentMetadata`.

The probe therefore rewrites `sec-ch-ua*` **and** the UA in a single `onBeforeSendHeaders`
handler, applied to the **whole partition** (`google-login-probe.js` scopes the same rewrite to
google.com only).

**The app does not do this yet.** `src/main/embed.ts` patches the User-Agent string and nothing
else, so unless this is ported into the embed, a Claude view will sit on that challenge page
forever — the descriptor work is not the whole job of adding this platform.

| Line | Meaning |
| --- | --- |
| `identity patch on the wire for …` | the rewrite reached a claude.ai/anthropic.com request, with the before-value |
| `TICK identity: webdriver=… brands=… challenge=…` | what the page's **JS** sees. Headers cannot change `navigator.userAgentData`, so if the challenge sticks while this still reads `Not?A_Brand`, the JS-visible identity is the remaining tell |
| `^ STILL ON THE CHALLENGE PAGE` | repeated on every tick means the patch did not satisfy it |

### Checking an edit to the page script

`node --check` never looks inside the template literal, so verify it separately — and verify it
**by line range**, not by "the first backtick after the opener". That second approach finds a
stray backtick *inside* the literal, mistakes it for the closing delimiter, truncates the range,
and reports a clean bill of health for the broken file. Both halves of that were done while
writing this probe, twice, which is why the note is here rather than in a commit message.

### Overrides (environment variables)

| Variable | Effect |
| --- | --- |
| `PROBE_PROXY` | proxy for this partition, applied for the life of the probe only |
| `PROBE_START_URL` | load something other than `https://claude.ai/new` |
| `PROBE_PARTITION` | different session partition |
| `PROBE_LOG_DIR` | different log directory |
| `PROBE_USER_DATA` | different userData dir (different partition jar) |

## gemini-dom-probe.js

**Two questions, and the FIRST one is not about the DOM.**

`gemini.google.com` is a Google property and needs a Google account. This repo has already
measured that third-party OAuth cannot complete inside an embedded view — `accounts.google.com`
answers `/v3/signin/rejected` even with a patched UA and a corrected `Sec-CH-UA` brand list
(recorded beside `EMBED_LOGIN_URL` in `src/shared/types.ts`). A DOM descriptor is worthless if the
page never gets past a sign-in screen, so this probe answers both in one run instead of producing
a beautiful dump of a login form.

**Why it is still worth running.** The same notes record that Google *renders the sign-in form
fine* in the embedded view, and that the refusal lands one step LATER, when the flow is handed to
OAuth. **Gemini's sign-in is a direct Google sign-in, not a third-party OAuth hand-off** — a path
nothing here has measured.

```powershell
node_modules\electron\dist\electron.exe tools\diag\gemini-dom-probe.js
```

Optional proxy if Google is unreachable: `$env:PROBE_PROXY='http://127.0.0.1:7897'`

It uses `persist:gemini`, so a login that succeeds here is one the app inherits.

1. **If a sign-in form appears, try it.** That IS question 1, and its answer is worth more than
   the DOM dump. The probe only watches.
2. If Gemini loads: open a conversation that already has a few turns.
3. Type a few characters, **do not send**, wait ~15s for a tick.
4. Send it, leave the reply **streaming** ~15s so a tick catches the stop control.
5. Let it finish, wait ~15s more, close the window.

### Reading the log

| Line | Meaning |
| --- | --- |
| `NAVIGATE/IN-PAGE GEMINI\|GOOGLE-AUTH\|OTHER-GOOGLE\|EXTERNAL APP-ALLOWS\|APP-WOULD-BLOCK` | **the line that decides the feature.** The app hands anything outside a platform's allowlist to the system browser; `APP-WOULD-BLOCK` on a `GOOGLE-AUTH` hop means the embed cannot log itself in |
| `pageKind=` | `gemini` / `google-signin` / `google-identifier` / `google-account` / `unknown`, decided from the DOM, not the URL — the URL says `gemini.google.com` even while a sign-in form is what is rendered |
| `^ NOT A GEMINI PAGE` | nothing below it is evidence about the descriptor |
| `custom elements` | **the Angular component tags** (`rich-textarea`, `model-response`, `user-query`) — on this site they are far more stable than the generated class names beside them |
| `data-test-id VALUES` | both `data-test-id` and `data-testid`, by value — where role markers live |
| `=== VERDICT ===` | which of the two questions the run answered, and what is still open |

**Check the id SHAPE before writing `conversationIdFromPath`.** `isConversationId()` in
`src/shared/platforms.ts` requires a UUID; a site using some other shape needs that check widened
deliberately, not assumed — the `path=` and `segments=` lines are what say which case this is.

Log: `%TEMP%\gpt-login-diag\gemini-dom-<timestamp>.log`
Markup: the matching `gemini-dom-<timestamp>.markup.html` beside it.

## gemini-cookie-probe.js

**The run that decides whether the Gemini import route is worth building at all.**

`gemini-dom-probe.js` answered the login question the expensive way — Google replied 无法登录 /
"此浏览器或应用可能不安全" to a direct sign-in inside the embedded view. That is the third time
this wall has come up (third-party OAuth, then Apple, now a first-party Google sign-in), so the
session has to arrive from outside.

`src/main/session-import.ts` already does that for ChatGPT, but its scheme does not fit: it
imports **one** cookie — a NextAuth bearer token, reassembled from `.0`/`.1` chunks — onto the
platform's own domain. A Google session is a **set** of cookies on `.google.com`, with no chunks
and no single bearer token.

**So before any of that is written, this answers the only question that matters:** do copied
Google cookies actually produce a signed-in session here, or does Google reject them the way it
rejects the embedded sign-in? If they are rejected, the feature is dead and nothing should be
built.

### Run it

You need a text file holding your Google cookies. Easiest source — DevTools:

> Network tab → click any `gemini.google.com` request → Headers → Request Headers → copy the
> whole `cookie:` line.

```powershell
$env:PROBE_COOKIE_FILE='C:\path\to\google-cookies.txt'
node_modules\electron\dist\electron.exe tools\diag\gemini-cookie-probe.js
```

**"Copy as cURL" works too**, and so does a bare `name=value; name=value` string — the parser
finds the cookie header inside all three, because asking the user to reformat is asking for a
failed run.

Optional proxy: `$env:PROBE_PROXY='http://127.0.0.1:7897'`

**Cookie values are never logged.** Only names and lengths are written — that is the rule for
every probe here, and this log is a file that gets pasted around. A Google session cookie is a
full account credential.

### Reading the log

| Line | Meaning |
| --- | --- |
| `cookie names present (value lengths in brackets)` | what was parsed — names and lengths only |
| `present` / `MISSING` against the Google auth list | `SID` / `__Secure-1PSID` / `__Secure-3PSID` missing means Google will almost certainly ignore the rest |
| `wrote N/M cookie(s) onto .google.com` | `.google.com` on purpose: the session must cover whatever `accounts.google.com` hop the page makes, and a cookie scoped to `gemini.google.com` would be absent on exactly the request that matters |
| `jar now holds …` + `<-- SESSION COOKIE` | **read this line.** A session cookie is present in this process and gone in the next one |
| `WARNING: N of them are SESSION cookies` | the run will look like it worked and the app will find nothing |
| `hasComposer=` / `looksLikeWall=` | the verdict, decided from the DOM, not the URL: Google serves the wall **on** `gemini.google.com`, so the hostname says nothing |
| `=== VERDICT ===` | `IMPORTED COOKIES WORK` / `REJECTED` / `INCONCLUSIVE`, and what each means for the import feature |

### `expirationDate` is not optional — it cost a whole run

The first version of this probe wrote 25 cookies, reported `wrote 25/25` and `jar now holds 25`,
and loaded Gemini **fully signed in**. The next process found an empty jar and a signed-out page.

Cause: without `expirationDate`, Electron creates a **session cookie**, and Chromium never writes
session cookies to disk. So the write succeeded, the session was real, and nothing was persisted.
Measured afterwards in the on-disk store (`Partitions/gemini/Network/Cookies`): all nine
`SID`/`__Secure-*` cookies absent, while every cookie **Google had re-set during the page load**
was there with `has_expires=1, is_persistent=1`.

Two lessons worth keeping:

- A raw `cookie:` header carries no attributes, so the real expiry is unknowable from the input
  this probe accepts. Thirty days is a deliberate stand-in — the server validates the VALUE, not
  the client's expiry.
- **"The write succeeded" and "the write persisted" are different facts.** The read-back now
  names session cookies explicitly, because this failure is invisible from inside one process.

Reading the on-disk store needs the app closed: Chromium holds `Network/Cookies` with a lock that
blocks even a file copy (`EBUSY`). Once it is closed, copy the file somewhere writable and open
the copy — a read-only open fails, because SQLite still needs to touch the WAL.

Log: `%TEMP%\gpt-login-diag\gemini-cookie-<timestamp>.log`

## aistudio-focus-probe.cjs

用户在探针中采集 AI Studio 的附件、模型与工具、回答内容、历史和临时对话结构。
默认用 `WebContentsView`、`app` 身份和 `persist:aistudio` 分区，并读取 Web2Term 的 AI Studio 代理设置。
普通采集记录网络状态和上传协议字段。`PROBE_NET_CAPTURE=1` 用于单独开启 403 网络诊断。
步骤、环境变量和日志字段见同目录 [`aistudio-focus-probe.md`](aistudio-focus-probe.md)。

```powershell
.\node_modules\electron\dist\electron.exe .\tools\diag\aistudio-focus-probe.cjs
```

Log: `%TEMP%\gpt-login-diag\aistudio-focus-<timestamp>-<pid>.log`

## aistudio-thinking-probe.cjs

用于诊断原始视图能展开 `Thought`，专注对话的「查看过程」却没有思考摘要。先从托盘退出运行中的 Web2Term，再从项目根目录启动开发版：

```powershell
$env:WEB2TERM_AISTUDIO_THINKING_DIAG = '1'
npm run dev
```

1. 选 AI Studio，在「专注对话」里发一句「通过终端查询本机 PowerShell 版本，只查询一次，最后用一句话报告版本」。等命令结果回传和回复结束。
2. 切到「原始」，滚到含 `Thought` 的回复。折叠和展开一次 `Thought`，如有内层步骤，也将步骤展开。每个状态留约 3 秒。
3. 切回「专注对话」，打开「查看过程」。如果出现「思考过程」，也展开它。停约 3 秒，然后发启动终端里「正在采集」后面的日志路径。

探针使用 Web2Term 当前的 AI Studio 页面、登录分区和代理设置，观察用户手动操作。日志同步追加到 `%TEMP%\gpt-login-diag\aistudio-thinking-<时间>-<PID>.log`，采完可以直接读取。单个视图最多采 8 分钟，整个日志最多 2 MiB。关闭后删除启动终端里的环境变量即可恢复普通启动。

- `NATIVE` 记录原网页最近回合、思考区的节点层级、开合状态和文字长度。
- `READER` 记录注入脚本实际返回的思考条数及长度，`REASONING-EVENT` 记录命令和回复处理时送到主进程的思考摘要。
- `FOCUS` 记录专注对话状态里保存的段落及其与命令的对应关系。各阶段用同一组脱敏的回合标识对照。
- `RENDERER` 记录专注对话实际挂载的「查看过程」和「思考过程」折叠块。

日志不含聊天正文、思考正文、终端命令内容或输出、账号、Cookie 和网络请求。

## deepseek-probe.js

Records what the embed needs to know about `chat.deepseek.com` before an adapter can be
written: composer structure, send/stop buttons, which element holds one assistant turn,
whether a stable per-message id exists, and the conversation URL shape.

Selectors cannot be guessed here. A selector list that matches nothing fails SILENTLY —
no error, no log — so a wrong guess looks like a feature that was never built.

**Run (from the repo root):**

```powershell
node_modules\electron\dist\electron.exe tools\diag\deepseek-probe.js
```

A window opens on chat.deepseek.com. **Send one message** (anything that gets a text
reply), leave it on screen ~15 seconds, close the window. The probe only reads the DOM —
it never types, clicks, or sends.

Log: `%TEMP%\gpt-login-diag\deepseek-<timestamp>.log`

### What to look for in the log

| Line | Meaning |
| --- | --- |
| `composer=` | tag + attributes of the input. A `textarea` means the write path must use the native-setter approach, not `execCommand` |
| `sendButton=` | the send control, and whether it carries a stable attribute |
| `stopButton=` | whether a stop-generating button exists — its disappearance is the only reliable "reply finished" signal |
| `data-* histogram` | every `data-` attribute on the page, counted; the per-turn attribute is usually visible here |
| `idLike=` | elements with id-ish attributes. A stable per-message id is what makes execution idempotent across reloads |
| `message containers:` | candidate thread containers with child tag/class and text length |
| `sidebar links` | conversation links, for the "sync conversations" feature |

## deepseek-theme-probe.js

**The run that answers: what actually controls `chat.deepseek.com`'s light/dark appearance?**

The app has one theme setting (`应用主题`); the page inside it is a third-party site with a
theme of its own, and until now nothing connected the two — switching the app to dark left
every chat page light. Two mechanisms could carry the setting across, and they are not
interchangeable:

| Mechanism | Where it lives | Covers |
| --- | --- | --- |
| `nativeTheme.themeSource` | the main process | a site whose own appearance is "follow the system" — it changes what `prefers-color-scheme` answers |
| a DOM hook (`html.dark`, `body[theme-mode=dark]`, …) | the page | a site whose appearance is PINNED to an explicit light/dark in its own account settings |

**Which one DeepSeek needs is a fact about DeepSeek, and it is not knowable from here.** A
hook that matches nothing changes nothing, silently — the page simply stays as it was, which
looks exactly like the feature never having been built. So it gets measured.

```powershell
node_modules\electron\dist\electron.exe tools\diag\deepseek-theme-probe.js
```

Optional proxy: `$env:PROBE_PROXY='http://127.0.0.1:7897'`
Uses the app's real **`persist:deepseek`** partition, so it opens whatever session the app has.

### What the user does

1. **Wait ~45 seconds and touch nothing.** The window changes theme, reloads, changes theme
   again, then has its DOM replayed — all of it automatic, and interrupting it wastes the run.
2. **Then switch DeepSeek's OWN theme once** (its settings → 外观/主题). The probe prints a
   `CHANGE` block naming exactly what moved.
3. Leave it ~10 seconds, then close the window. The verdict is written at that moment.

The probe **never clicks and never types in the page, and never writes storage** — the site's
own preference is recorded in the log and left alone. It **does** write the DOM during the
replay phase (the three `<body>` changes in `DESCRIPTOR`, dark then light, ending where the
page already was): that phase exists to test the shipped rules against the live page rather
than trust them. It also changes its own process's theme preference, on a timer, on purpose.

### Reading the log

| Line | Meaning |
| --- | --- |
| `BASELINE` / `AFTER-PHASE-*` / `AFTER-BOOT-*` / `REPLAY-*` / `FINAL` | forced snapshots; `TICK`s log **only when something changed** |
| `CHANGE <field>: before -> after` | **the answer.** Which attribute, class or storage entry moved — printed as a diff, so a theme switch does not have to be spotted across twenty identical dumps |
| `scheme=` + `prefers-color-scheme=` + `(evidence)` | what the page is painted, what the page *believes* the OS wants, and the computed colour that decided it |
| `html attrs=` / `html classes=` / `body attrs=` / `body classes=` | the hooks, in full — not a candidate list, the actual document |
| `localStorage=` / `sessionStorage=` | theme-shaped entries only (`theme`, `appearance`, `scheme`, `color-mode`, or an exact `dark`/`light`/`system` value) |
| `CSS MAP` | **the site's own contract.** Selector prefixes from DeepSeek's stylesheets that mention dark/light/theme, with a count each |
| `FOLLOWS LIVE` | did the page react to a preference flip on an **already-open** page. `false` on DeepSeek — it reads the query at boot only |
| `FOLLOWS AT BOOT` | did it react when the preference was set and the page **reloaded**, which is what the app does. `true` means a fresh load needs no DOM work at all |
| `DESCRIPTOR REPLAY` + `WORKS` / `FAILED` | **the shipped rules, tested.** `DEEPSEEK_THEME` is duplicated in this probe and replayed against the live page in both directions; `FAILED` means the descriptor and the page have drifted apart |
| `cross-origin sheets skipped` | sheets whose `.cssRules` threw; their rules are not in the map and their absence is not evidence of anything |
| `layers=` | computed `bg` / `fg` / `colorScheme` for html, body, `#root`, `#app`, `main` |

### Rules

- **Nothing in the page is clicked, typed into, or written outside the replay phase**, and
  storage is never written: a key this probe has not seen control the theme is a key it has no
  business setting — and even the one it *has* seen is only reported, because it is the site's
  own preference and would follow the user into their real browser.
- **`FOLLOWS AT BOOT` is only meaningful next to the site's own preference**, which the
  `localStorage` line carries. Measured: while DeepSeek is pinned to `light` or `dark` in its
  own settings, the media query reaches the page (`prefers-color-scheme` flips correctly) and
  the page ignores it — at boot as well as live. That pinned case is exactly what the DOM
  replay exists for. With the site set to 跟随系统 the answer can differ, and the log says which
  case the run was.
- **The descriptor is duplicated inside the probe on purpose.** A probe that read
  `src/shared/platforms.ts` would pass whatever that file says, including a value mistyped into
  it. **Keep the two in sync**, the same way the ChatGPT probe duplicates its selector list.
- **The log is the deliverable.** The adapter values are written from it, not before it.
- The verdict is captured on the window's `close`, not its `closed`: `closed` fires after the
  webContents is gone and every capture inside it fails with `Object has been destroyed` — the
  first run of this probe lost its `FINAL` snapshot that way.
- The page scripts are template literals, so the two traps in `chatgpt-dom-probe.js` apply
  here too: **one backtick inside ends the string**, and **a backslash escape is consumed by
  the literal before the page sees it** (`\s` arrives as `s`). Both are avoided — string
  concatenation instead of interpolation, `[ ]` instead of `\s`.
- **`node --check` does not check the page scripts** — they are strings inside the file. They
  were verified by slicing each literal **by line range** and parsing the result, which is
  also the only way to catch the backtick problem: "the first backtick after the opener" finds
  an inner one and reports a clean bill of health for a broken file.

Log: `%TEMP%\gpt-login-diag\deepseek-theme-<timestamp>.log`

## analyse-net-log.mjs

**The question this answers:** Chromium keeps printing

```
handshake failed; returned -1, SSL error code 1, net_error -100
```

every 2–4 seconds from the same process, and the message **names no host**. Two platforms
are embedded at once (`chatgpt.com`, `chat.deepseek.com`), so the line alone cannot be
acted on — it does not even say whether the failure is in the embed, in an OAuth hop, or
in an update check.

The net log does have the answer — but **not in the place it looks like**. See "Why it does not
read the event-type table" below.

### Run it

Record a run with the net log on (see the README's "Recording a run to a file"), reproduce
the problem, then:

```powershell
node tools\diag\analyse-net-log.mjs "$env:APPDATA\GPT Web to Codex Terminal\logs\netlog-<timestamp>.json"
```

The app prints the exact path at startup when `DSH_NET_LOG=1` is set.

**The app does not have to be closed first.** The `constants` block (the event-type table) is
written **last, when Chromium closes the log**, so a running app's file contains no type names
at all — but host attribution does not need them. Analysing a live file is therefore fine, and
usually better: you see the failure while it is still happening.

Output:

```
events: 7020   destinations seen: 197   failures: 86
note: the event-type table is still being written (the app is running, or was killed),
      so rows are labelled by numeric type. Host attribution is unaffected — it is
      structural, not table-driven.

failures by host:

  hif-dliq.deepseek.com   (18 failures over 46.5s)   net_error -100
      events: type117, type134, type2
      repeating every ~2.7s
```

A full per-failure list is also written to `%TEMP%\net-log-failures-<timestamp>.txt`.

### Why it does not read the event-type table

The obvious design — parse `constants.logEventTypes`, then match on names — **produces a silent
wrong answer on any file from a running app**, which is the normal case: the block is an
unterminated JSON object until the log is closed, `JSON.parse` throws, and the first version of
this script fell back to placeholder type names and reported

```
events: 6289   url requests: 0   failures: 0
```

against a file that was in fact full of failures. A diagnostic that reports "nothing wrong"
because it could not read its own input is worse than no diagnostic at all.

So the host is recovered **structurally**: a connection's destination rides on the
`HTTP_STREAM_JOB` event as `params.destination` (a full URL), and every event of that
connection names its owning source by `source.id`. Matching any event with a negative
`params.net_error` against that map attributes each failure to a host without decoding a
single type id.

Rows reading `(no destination recorded for this connection)` are printed rather than dropped —
those are DNS/socket-level failures with no URL yet, and silently hiding them would repeat
exactly the mistake above.

### Notes

- **`net_error -100` is `ERR_CONNECTION_CLOSED`**, and `SSL error code 1` means the TLS
  handshake was cut off mid-flight. It is not a certificate problem (that would be
  `-200`–`-299`). The usual cause is the peer — or a proxy — closing the tunnel, which is why
  the *host* matters: it says whether everything is failing or one destination is.
- **One host failing while the rest work is not a proxy misconfiguration.** In the run above,
  `chat.deepseek.com` and `chatgpt.com` both completed TLS through the same proxy while
  `hif-dliq.deepseek.com` was reset every time — including when dialled **directly, with no
  proxy in the path**. Read the other rows before touching the proxy settings.
- **It reads the file and prints the summary; it never writes into the repo.**
- **Delete the log afterwards.** With `net-log-capture-mode=IncludeSensitive` it holds full
  URLs, and some of them carry tokens.

## Cleanup

Delete `%TEMP%\gpt-login-diag` when the investigation is over — the logs name the
sites visited and the cookie names in the session.
