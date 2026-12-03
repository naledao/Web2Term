# AI Studio 专注对话接入探针

`aistudio-focus-probe.cjs` 采集 AI Studio 网页里的附件、模型与工具、回答内容、历史和临时对话结构。用户在探针里操作网页，智能体读取日志。

## 运行及本轮采集步骤

先完全退出 Web2Term。探针与应用共享同一资料目录和 AI Studio 登录分区。在项目根目录的 PowerShell 中运行：

```powershell
.\node_modules\electron\dist\electron.exe .\tools\diag\aistudio-focus-probe.cjs
```

默认用 `WebContentsView` 显示网页、用 `app` 浏览器身份，并读取 Web2Term 的 AI Studio 代理设置和 `persist:aistudio` 分区。网页弹出新窗口时交给系统浏览器。探针独立启动，不加载 Web2Term 的专注对话和工具执行脚本。

按需要采集 A、B、C、D 中的对应项。每个状态保持约 3 秒，可按 **F8** 即时采集。PowerShell 会显示当时的运行设置状态和模型侧板、弹层数量。遇到 403 时，点失败轮次自己的「重新运行」。

1. **A 附件**。打开输入区的媒体菜单，停 3 秒后关闭。选一张临时 PNG，等上传完后停 3 秒，再发送并等答完。换一个临时 `.md` 和一个 `.ts` 再做一次。遇到 Drive 授权提示时，先停 3 秒采集现场，再自行决定是否授权。若文件选择器拒绝某种类型，记下扩展名即可。
2. **B 模型与工具**。点右侧显示当前模型名的卡片，模型列表展开时按 F8。换到没有思考等级的聊天模型，按 F8 再换回来。打开 Thinking Level 列表，按 F8。按一次运行设置的关闭按钮，关闭后按 F8。重开运行设置，再按 F8。将窗口缩到约 900 像素宽后也可采一次。
3. **C 回答内容**。开 Google 搜索，问一个一句话能回答的实时问题。开代码执行，提一个简短计算题。另发一条让模型输出一段短代码和一个公式。生成后向上滚到最早一条消息，再返回最新回复。短回复更容易保留完整结构。
4. **D 历史与临时对话**。打开历史弹层，停 3 秒，再打开完整历史页并停 3 秒。开启临时对话发一条短消息，然后点新对话，观察临时模式是否保留。

关闭探针窗口后出现「日志已保存」。告诉智能体完成了哪些项即可。日志位于 `%TEMP%\gpt-login-diag\aistudio-focus-*.log`。

若窗口停在「网页未初始化」，日志会记录主页面、脚本与样式请求的结果，以及 `app-root` 下是否挂载了页面组件。直连时遇到这种情况，可关掉探针，用 Web2Term 同一登录分区经代理重开一轮。代理由 `PROBE_PROXY` 指定。

### 运行选项

| 变量 | 默认 | 作用 |
| --- | --- | --- |
| `PROBE_PROXY` | 读取 Web2Term 的 AI Studio 代理设置 | 可指定代理地址，或设为 `direct` / `system` 覆盖 |
| `PROBE_PARTITION` | `persist:aistudio` | 诊断需要时选其他分区 |
| `PROBE_START_URL` | `https://aistudio.google.com/prompts/new_chat` | 可指定 AI Studio 同源地址 |
| `PROBE_USER_DATA` | 自动找 Web2Term 资料目录 | 可指定其他资料目录 |
| `PROBE_INLINE_GOOGLE_POPUPS` | 关闭 | 设为 `1` 时让 Google 弹窗在探针内继续，便于单独观察 Drive 流程 |
| `PROBE_UA_ON_REDIRECT` | 关闭 | 设为 `1` 时在重定向进 Google 登录主机时也切换 UA |
| `PROBE_IDENTITY` | `app` | 浏览器身份对照可选 `chromium` 或 `cdp` |
| `PROBE_CHROME_OBJECT` | 关闭 | 设为 `1` 时加载 `aistudio-chrome-object-preload.cjs`，单独观察 `window.chrome` 对照 |
| `PROBE_NET_CAPTURE` | 关闭 | 专门诊断 403 时设为 `1` 开启 CDP Network。普通采集已有 `NET` 和上传协议事件 |

## 第一轮已经确定的（2026-12-02，不必再测）

- `persist:gemini` 里原本没有 Google 登录态；在探针里登录成功后，这个分区现在是登录状态。
- 直连可以访问，没有地区限制，也没有弹窗。
- 输入框是 `ms-prompt-box textarea`。**只有 Ctrl+Enter 发送**，单独按 Enter 是换行。
- 发送和停止是同一个按钮 `ms-run-button button`，没有 aria-label，只能看文字：`Run …` / `… Stop`。
- 轮次是 `ms-chat-turn`（`id="turn-<uuid>"`），角色在 `[data-turn-role]`。
- 一次回答拆成两个 model 轮：先是一个只有思考的轮（`ms-thought-chunk`），再是正文轮（`ms-text-chunk`）。
- 屏幕外轮次的内容会被卸载。
- 已保存对话的路由是 `/prompts/<33 位 base64url>`。
- 生成请求是 `alkalimakersuite-pa.clients6.google.com/$rpc/.../GenerateContent`。

## 第二轮的历史采集目标

1. **停止**：生成中点一次停止，按钮和轮次怎么变。（第一轮这次点击丢了：AI Studio 开了 Trusted Types，
   探针给 `innerHTML` 赋值就抛异常，整份快照连同其中的操作事件都没了。已修，并且以后快照失败也会保留事件。）
2. **报错提示**：第一轮出现过两次 `GenerateContent 403`，页面弹了 `ms-toast`，但没记下文字。现在会记 200 字以内的界面提示。
3. **一次回答的两轮**：每一轮都记角色、是否已加载、思考长度、正文长度、是否在生成、底部耗时标签，记在 `PROGRESS.turnMap`。
4. **屏幕外卸载**：往上滚到最早的消息再滚回来，看各轮 `loaded` 和 `inView` 怎么变。
5. **模型名和思考等级**：现在记模型选择器和 Thinking Level 的文字。
6. **可选：首次登录被拒的原因。** 第一轮第一次登录被拒时，请求头已经是 Firefox，页面自身的 UA 却还是 Chrome。
   现在 `FOREIGN-PAGE.pageUa` 会记登录页实际看到的 UA。用全新的分区，再加 `PROBE_UA_ON_REDIRECT=1`，
   可以验证「重定向时也切换 UA」能不能让第一次登录就通过（见下文）。

## 身份对照：403 是不是浏览器身份造成的

前两轮 `GenerateContent` 分别有 2/8 和 3/5 返回 403（"permission denied"）；同一账号在真实 Chrome 里没有这个问题。
日志里请求头说自己是 `"Google Chrome"`，页面脚本里的 `navigator.userAgentData` 却只有 `Not?A_Brand` / `Chromium`。
网上用 UA 切换扩展、指纹防护扩展的人报过同一个错误。所以用三种身份各跑一次，比较 403 的比例：

| 模式 | 请求头 | 页面脚本看到的 | 说明 |
| --- | --- | --- | --- |
| `app` | Google Chrome | Chromium | 应用现在的做法，前后不一致 |
| `chromium` | Chromium | Chromium | 不改品牌，前后一致 |
| `cdp` | Google Chrome | Google Chrome | 用 DevTools 协议同时改两边，前后一致；页面会挂上调试器 |

每种模式单独开一次探针，在同一个模型（Gemini 4 Hydrogen）里把**同样的 5 条短问题**各发一次，用 Ctrl+Enter。
报错了不用重试，直接发下一条。窗口标题会实时显示 `生成 200×n 403×m`，发完 5 条就关窗：

```powershell
$env:PROBE_IDENTITY = 'chromium'
.\node_modules\electron\dist\electron.exe .\tools\diag\aistudio-focus-probe.cjs
```

```powershell
$env:PROBE_IDENTITY = 'cdp'
.\node_modules\electron\dist\electron.exe .\tools\diag\aistudio-focus-probe.cjs
```

```powershell
$env:PROBE_IDENTITY = 'app'
.\node_modules\electron\dist\electron.exe .\tools\diag\aistudio-focus-probe.cjs
```

跑完执行 `Remove-Item Env:PROBE_IDENTITY`。三份日志的路径都发给智能体。
相关日志行：`WIRE-IDENTITY`（AI Studio 页面、生成请求、`waa` 校验请求实际发出的身份）、
`PAGE-EVENT type=ua-data`（页面自己看到的品牌、版本和平台）、`CDP-IDENTITY`、`VERDICT.generateContentStatus`。

**结果（2026-12-02）：品牌不是原因。** 只算 POST：`chromium` 1/1 次 403，`cdp` 2/2 次 403（页面确实看到了 Google Chrome），
`app` 4 次里 3 次 403。旧版标题里的「200」是 OPTIONS 预检，现在只计 POST。

（更正：当时根据 `WIRE-IDENTITY` 里 `sec-ch-ua` 为 null，推测应用改品牌的代码对生成请求没有作用。
`WIRE-IDENTITY` 每个主机只记第一个请求，而那是不带 `sec-ch-ua` 的 OPTIONS 预检。第三轮的 `NETCAP-WIRE` 显示，
`app` 模式下真正的 POST 发出去时 `sec-ch-ua` 已经是 `"Google Chrome"`，改写是生效的。）

## 补 window.chrome 对照（PROBE_CHROME_OBJECT）

Electron 页面里的 `window.chrome` 是空对象，真 Chrome 里有 `loadTimes`、`csi`、`app`。
[maestrly-app#315](https://github.com/antonioducs/maestrly-app/pull/315) 在 Electron 44 上测到：在页面脚本之前补上这三个成员，
Google 登录页的「此浏览器可能不安全」就放行了。`PROBE_CHROME_OBJECT=1` 时探针注册会话 preload
`aistudio-chrome-object-preload.cjs`，只对 google.com 的页面补这三个成员，已有的成员不动。

用默认身份（`app`），在 Gemini 4 Hydrogen 里发最多 5 条短问题。**见到一次 403 就可以停**；5 条全过才算有效：

```powershell
Remove-Item Env:PROBE_IDENTITY -ErrorAction SilentlyContinue
$env:PROBE_CHROME_OBJECT = '1'
.\node_modules\electron\dist\electron.exe .\tools\diag\aistudio-focus-probe.cjs
```

跑完执行 `Remove-Item Env:PROBE_CHROME_OBJECT`。窗口标题会显示「+ chrome 对象」和 `生成 200×n 403×m`（只计 POST）。

| 日志行 | 含义 |
| --- | --- |
| `CHROME-OBJECT` | preload 在每个页面注入时报的结果：主机、注入前已有的成员、注入后的成员、当时的 `readyState` 和已有脚本数（`loading` + 0 说明赶在页面脚本之前） |
| `MAIN-WORLD-CHROME` | 页面加载完后从主世界读回的 `Object.keys(window.chrome)`。对照组应为 `[]`，注入组应为 `["loadTimes","csi","app"]` |
| `VERDICT.chromeObjectInjected` / `mainWorldChrome` / `generateContentStatus` | 汇总 |

注意：补上的是普通 JS 函数，页面如果对它们调 `toString()` 能看出不是原生实现。

**结果（2026-12-02）：没有改善**，2 次都是 403。

## 第三轮：成功和 403 的请求到底差在哪

前两轮加上应用里的两次会话，一共 15 次以上的生成，记下来的条件没有一个能把成功和 403 分开：
输入方式（手打、粘贴、应用代发）、问题内容、对话第几轮、页面加载后多久、身份模式、模型和思考等级，两边都出现过。
`Waa/Create` 每次加载页面只调一次，都是 200。唯一稳定的规律是 403 在发出后约 0.4 秒就返回，
成功的要流式输出 4 到 27 秒，说明请求在模型开始生成前就被拦下了。

还没看过的是**请求本身和 403 的错误正文**。第三轮默认用 DevTools 协议只开 Network 域（不开 Runtime，页面脚本看不到调试器），记：

- 每次 `GenerateContent` 和 `waa-pa` 校验请求的请求头：名字和长度；不含凭据的头（`content-type`、`x-goog-authuser`、`x-browser-channel` 等）记值；
  `Authorization` 只记方案名和时间戳与本机时钟差几秒。
- 网络栈实际发出的头（`NETCAP-WIRE`，含浏览器自己加的头和 Cookie 名字、长度、被拦原因）。
- 请求体结构：数组、对象键、小数字和布尔照记，字符串换成 `<s 长度>`，没有空白的长串换成 `<tok 长度 字符集>`。**不记文字。**
- 响应状态、耗时、响应头；**403 的错误正文原样记**（邮箱和长令牌换掉），里面通常有具体的原因代码。成功响应只记结构。
- 页面上每次发送（Ctrl+Enter 或点 Run）前收到了多少次真实的鼠标移动、点击、按键、滚轮，窗口有没有焦点（`PAGE-EVENT type=activity`）。

### 步骤

先完全退出 Web2Term。在项目根目录的 PowerShell 运行（先清掉前几轮的变量）：

```powershell
Remove-Item Env:PROBE_IDENTITY, Env:PROBE_CHROME_OBJECT -ErrorAction SilentlyContinue
$env:PROBE_NET_CAPTURE = '1'
```

```powershell
.\node_modules\electron\dist\electron.exe .\tools\diag\aistudio-focus-probe.cjs
```

窗口标题会显示「抓包」和 `生成 200×n 403×m`。

1. 用 Gemini 4 Hydrogen，在新对话里一条一条发短问题，Ctrl+Enter 发送，每条等它答完或报错再发下一条。报错了不用重试同一条，直接发下一条。
2. **单数条**（第 1、3、5…条）：发之前在页面上来回晃几秒鼠标，再打字发送。
   **双数条**（第 2、4、6…条）：打完字直接 Ctrl+Enter，期间不碰鼠标。
3. 标题里至少有 **2 次 200 和 2 次 403** 就可以关窗；发满 10 条还凑不齐也关窗。
4. 把终端打印的日志路径发给智能体。

可选对照：`PROBE_NET_CAPTURE=0` 再跑一次同样的步骤，看挂调试器本身会不会改变 403 的比例：

```powershell
$env:PROBE_NET_CAPTURE = '0'
.\node_modules\electron\dist\electron.exe .\tools\diag\aistudio-focus-probe.cjs
```

跑完执行 `Remove-Item Env:PROBE_NET_CAPTURE`。

| 日志行 | 含义 |
| --- | --- |
| `NETCAP` / `NETCAP-FAILED` / `NETCAP-DETACHED` | 抓包是否开起来了 |
| `NETCAP-REQUEST` | 要抓的请求：`n` 序号、`kind`（`generate` / `waa` / `rpc`，`rpc` 只记每个接口第一次）、请求头摘要、请求体结构、距上一次 `waa` 请求多少毫秒 |
| `NETCAP-REQUEST-BODY` | 请求体太大没随请求事件给出时，单独补取的结构 |
| `NETCAP-WIRE` | 网络栈实际发出的头；`blockedCookies` 非空说明有 Cookie 被拦下 |
| `NETCAP-RESPONSE` | 状态、耗时、响应头；`status ≥ 400` 时 `error` / `errorText` 是错误正文，成功时是结构 |
| `NETCAP-LOAD-FAILED` | 请求没有完成（取消、CORS、网络错误） |
| `PAGE-EVENT type=activity` | 每次发送前的真实输入次数（`sinceLastSend`）、`hasFocus`、`visibility` |
| `VERDICT.generateOutcomes` | 每次生成：状态、耗时、距 `waa` 多久，配上发送前那次 activity |

**结果（2026-12-02，`app` 身份，抓包开着）：成功和 403 的请求，除了认证令牌的内容，完全一样。** 6 次生成里 2 次 200、4 次 403。

- **403 的正文**只有 `[,[7,"The caller does not have permission"]]`：通用的 PERMISSION_DENIED，没有原因代码。
- **请求头**：JS 层和网络栈实际发出的头，名字、长度、值都一样，包括 `Authorization`（三种 SAPISID 哈希，时钟差 0～-1 秒）、
  `x-goog-api-key`、`x-goog-authuser=0`、`x-aistudio-visit-id`、`x-goog-ext-519733851-bin`。两边都没有 `x-client-data` 和 `x-browser-*`。
- **Cookie**：两边都发出同样的 13 个；被拦下的 15 个也一样，都是 `DomainMismatch`（只属于登录主机的 Cookie，正常）。
- **请求体**：模型、生成配置、工具配置的结构逐项相同。第 5 项是一个以 `!` 开头、约 2.6 KB 的令牌（`<tok … mixed bang>`），
  每次请求都重新生成，成功和 403 都有，长度也分不开（200：2620、2616；403：1800、2623、2612、2619）。
- **页面活动**：发送前晃过鼠标的被拒过（137 次移动），完全没碰鼠标的成功过（0 次移动）。行为信号对不上。
- **同一页面几秒之内结果也会变**：第 31 号 `GenerateContent` 刚返回 200（发出后 3.4 秒），页面紧接着自动发的 `GenerateTitle`（同样带令牌）就被 403。
- `Waa/Create` 整个页面生命周期只调了一次。
- 另外：被拒的那条问题不会丢，AI Studio 会把它和下一条合并进同一个用户轮次一起发。重试时如果重新输入，模型会看到重复的内容。

结论：放不放行完全由令牌内容决定，也就是 BotGuard 在页面里采集、打包进令牌的环境信号。请求的其他部分里找不到可以调整的差别。
令牌是加密的，探针看不到里面的内容，也不应该去解或伪造它。

## 第二轮的历史操作步骤

窗口标题会实时显示当前页面类型和快照数。菜单「诊断 → 立即采集」或 **F8** 可手动补一次快照。

1. 打开后应该直接是登录状态。如果又出现登录页，照常走完。
2. 选一个**会思考的模型**，Thinking Level 保持现状。打开模型选择，停 2 秒再关掉。
3. 打一句需要想一会儿的问题，**Ctrl+Enter** 发送。思考和正文都在生成时保持 3 秒以上不动，让它自然结束。
4. 再发一条较长的问题，正文开始输出后**点一次停止**，停 3 秒。
5. 如果页面弹出报错提示，先别关它，停 3 秒。
6. 把思考块**展开再收起**一次。
7. 对话里至少有 6 轮后，**往上滚到最早的消息**，停 3 秒，再**滚回底部**，停 3 秒。
8. 按 **Ctrl+R** 刷新一次，停 3 秒。
9. 关闭窗口，把终端打印的日志路径发给智能体。

没做到的步骤不用补跑，`VERDICT.missingEvidence` 会列出缺了哪些证据。

### 可选：验证首次登录被拒的原因

需要重新走一次 Google 登录（含两步验证），不想登录就跳过。用一个全新的分区，不影响应用：

```powershell
$env:PROBE_PARTITION = 'persist:aistudio-login-test'
$env:PROBE_UA_ON_REDIRECT = '1'
.\node_modules\electron\dist\electron.exe .\tools\diag\aistudio-focus-probe.cjs
```

只走登录：进到 AI Studio 对话页就关窗。看 `FOREIGN-PAGE.pageUa`，以及第一次输完密码后有没有出现 `/v3/signin/rejected`。
跑完在同一个 PowerShell 里执行 `Remove-Item Env:PROBE_PARTITION, Env:PROBE_UA_ON_REDIRECT`。

## 日志

位置：`%TEMP%\gpt-login-diag\aistudio-focus-<UTC 时间>-<PID>.log`，每行一个 JSON。上限 16 MiB。

| 事件 | 含义 |
| --- | --- |
| `START` / `COOKIES-AT-START` | 版本、分区、代理、身份模式；Google 会话 Cookie 的名字、长度、是否持久（不记值）。`missingCritical` 非空说明分区里没有 Google 登录态 |
| `IDENTITY` / `PAGE-IDENTITY` | 请求头和页面 UA 的身份补丁已生效：Google 登录主机用 Firefox，其余用 Chrome，与 `embed.ts` 一致 |
| `START-NAV` / `REDIRECT` / `NAVIGATE` / `IN-PAGE` | 主框架每一跳：`AISTUDIO` / `GOOGLE-AUTH` / `OTHER-GOOGLE` / `EXTERNAL`，只记 origin、路径形状和查询参数名 |
| `POPUP` | 新窗口请求与处置方式。默认把 HTTP(S) 地址交给系统浏览器 |
| `FOREIGN-PAGE` | 不在 AI Studio 上时停在什么页：`google-identifier` / `google-password` / `google-rejected` / `google-consent` / `other`；`pageUa` 是登录页自身看到的 UA |
| `LOAD-FAILED` / `NET-ERROR` / `CONSOLE-ERROR` | 加载失败、请求失败、页面错误输出前 120 字 |
| `NET` | Google 主机上的页面请求和 XHR，按「方法 主机 路径 状态」首次出现记一次；路径像生成请求的每次都记 |
| `NET-ASSET` | Google 主机上脚本与样式资源的状态、缓存命中或网络错误，用于定位网页启动时的白屏 |
| `UPLOAD-REQUEST` / `UPLOAD-RESULT` | 带上传协议或指令头的请求和结果。只记协议白名单、指令、路径形状、请求编号和状态 |
| `SNAPSHOT` | 结构有变化时的完整快照，见下表 |
| `PROGRESS` | `turnMap`（每一轮：序号、角色、是否已加载、思考长度、正文长度、是否生成中、耗时标签、是否在视口内）、页面提示文字、主按钮标签，变化时记，节流 1 秒 |
| `SNAPSHOT-ERROR` | 页面脚本出错的消息（第 1 次和每 20 次记一行）。这一次的操作事件不会丢 |
| `PAGE-EVENT` | 用户操作：`key`（只记 Enter/Escape/Tab 和修饰键、输入框字数）、`key-after`（页面是否拦截默认行为）、`key-after-600ms`（输入框是否清空）、`click`（控件短标签）、`input`、`file-input`（个数、扩展名、字节数）、`paste`、`drop`、`toggle` |
| `MARKUP` | 最后两轮、输入框、弹层、模型选择侧板、运行设置面板及开关、历史页的脱敏结构。每类最多 24 份。自动记录需要结构连续两次一致。F8 可记录当前状态 |
| `MANUAL-CAPTURE` | F8 当时的运行设置开关状态、模型侧板与弹层数量 |
| `VERDICT` | 汇总：见过的页面类型、路由形状、Enter 是否发送、主按钮出现过的标签、思考块、弹窗标题、网络请求排行、缺失的证据 |

`SNAPSHOT` 里最有用的字段：

| 字段 | 用途 |
| --- | --- |
| `kind` | `aistudio` / `google-password` / `google-identifier` / `region-unavailable` / `unknown`，由 DOM 判断而不是 URL |
| `startup` | 文档加载状态、`app-root` 子元素数、网页脚本与样式引用数 |
| `route.segments` | URL 形状。长 id 只记 `ref-N`、长度和字符集，用来写 `conversationIdFromPath`，并决定 `isConversationId` 要不要放宽 |
| `customElements` / `dataAttrs` / `testIds` | 页面结构直方图。AI Studio 是 Angular，`ms-*` 组件标签通常比类名稳定 |
| `editors` / `composer.chain` / `toolbar` / `primary` | 输入框候选、祖先链、工具栏控件；`primary` 是标签像 Run/Stop/Send 的控件，**生成前后对比它就是发送/停止按钮的证据** |
| `turnGuess` / `turns` | 猜测的 `ms-chat-turn` 命中数，最后 8 轮的属性、内层元素、自定义标签、思考块、控件 |
| `scrollers` | 最大的滚动容器及其首尾子元素。**猜测落空时就用这里写轮次选择器** |
| `overlays` / `panels` | 弹层（条款、授权、模型列表、菜单）和模型/运行设置面板里的控件及当前值（控件文字最多 160 字） |
| `modelPanels` / `settings` | 模型选择侧板、运行设置的可见状态、匹配的设置按钮及按钮祖先结构 |
| `notices` / `model` | 页面提示（toast、snack bar、`role=alert`）的文字；模型选择器和 Thinking Level 的文字 |
| `turns[].reply` | 最后 8 轮的回答结构：角色、`ms-prompt-chunk` 的 id 形状和子组件、思考/正文长度、是否生成中、耗时标签、思考块是否展开、轮内报错文字 |
| `turns[].answerShape` | 已加载的 Model 轮里，正文块的数量，搜索来源在正文内外的位置，代码块的 `pre` 和 `code` 结构，以及公式数量 |
| `busy` | `aria-busy` 和进度条个数，作为生成中的辅助信号 |
| `files` / `theme` / `promptLinks` | 文件输入框的 `accept` 扩展名和 MIME 列表、主题信息、历史对话链接的形状和祖先结构 |
| `temporaryMarkers` | 对话和弹层以外可见的临时对话标签及其祖先，可比较新建对话前后的状态 |

## 规则

- 只记长度、结构和界面控件自身的短标签（≤40 字，弹层和设置面板里 ≤160 字；更长只记字数）。页面提示和模型选择器记 200 字以内的界面文字。对话正文、输入内容、文件名、账号信息一律不落日志。
- 抓包同样只记结构：请求体和成功响应里的字符串只记长度，`Authorization` 只记方案名和时钟差，`x-goog-api-key`、`x-client-data` 等只记长度。只有 4xx/5xx 的错误正文记文字，邮箱和长令牌会被换掉。
- 登录页（`accounts.google.com` 等）不装页面监听，只判断页面类型和标题。
- Cookie 只记名字、长度、是否持久，从不记值。
- 每个 session 只注册一次 `onBeforeSendHeaders`；网络观察用 `onCompleted` / `onErrorOccurred`，不占那个槽位。
- 页面脚本是自包含函数，经 `toString()` 注入隔离世界 1001，所以 `node --check` 能检查它们的语法。
- AI Studio 开了 Trusted Types：页面脚本里不能给 `innerHTML` 之类赋值，连脱敏用的克隆节点也不行。
- **猜测的选择器 MISS 不是证据。** 只有在元素应该存在的状态下（输入框有字、正在生成）没命中，才说明选错了。
- 默认分区 `persist:aistudio` 复用应用的登录态。Google 网页会照常更新自身 Cookie。
