# AI Studio 专注对话与 Computer Use：未接入项与实施任务

> **macOS 维护说明（2026-12-12）**：下表保留原基线的排查记录，不是当前 Mac 版的待办清单。T4 的文件回传、T7 的压缩与交接、T8 的账号隔离、额度和跨账号交接均有源码入口；实际站点和不同会话类型仍需用户验收。以 [README 能力表](../README.md) 和对应发布提交为准，勿据此推断已发布或全部实测通过。

给 Codex 的任务文档，分两部分：

- **T1–T15**：对照 ChatGPT、DeepSeek、Gemini、Claude，列出 Google AI Studio 在专注对话里还缺什么、改哪里、做到什么算完成。
- **T16–T19**：把 Computer Use 接入 Gemini、Claude、AI Studio。源码已启用三个平台的入口，待用户实测真实网页和桌面操作。各任务下的差距清单保留接入前的排查记录。

- 代码基线：`6b4a0d7`（`main`，已推送，但没有发版）。行号以此为准，动手前先按符号名重新定位。
- 证据标记：
  - **【代码】** 从当前代码直接读出。
  - **【实测】** 来自 2026-12-02 的探针或应用日志（`%TEMP%\gpt-login-diag\aistudio-*.log`）。
  - **【推断】** 由代码推出，没有在真实页面上见过。
  - **【待测】** 没有证据，需要用户先跑探针，不能猜选择器。

## 1. 现在已经有的（不要重做）

- 平台描述 `AISTUDIO_PAGE` / `AISTUDIO_PLATFORM`（`src/shared/platforms.ts:1473`、`:1527`），独立分区 `persist:aistudio`。
- 文字输入、发送、停止、回答识别。独立思考轮和同轮思考摘要都归入对应回复的「查看过程 → 思考过程」。命令回传后的补读按原网页消息 ID 归档。
- 2026-12-03 思考探针第 74、78、79、84、89 行记录到新的 `ms-agent-activity-steps .natural-trace` 独立 Model 轮。展开 `button.steps-header` 后才挂载 `ms-conversation-markdown.thought-detail-text`，打开的两个摘要分别为 838 和 800 字符。专注对话会在页面空闲时临时展开、读取并恢复原网页的开合状态。旧 `ms-thought-chunk` 结构仍可读取。专注视图内的实际显示待实跑。
- `command` 执行与结果回传、`questions` 提问。最近两次应用日志里 16 条命令全部走完 `received → delivery`。
- 临时对话（`ephemeralChat`，用首轮 UUID 作标识）。
- 403「权限遭拒」自动重新运行（`failedReplyRetry`），不设上限，间隔每次加 0.5 秒。**这是用户定的策略，不要改。**
- AI Studio 的列表结构转 Markdown。
- 新建会话、按平台代理设置、诊断日志。`//` 菜单里的「审查 Git 提交」没有平台限制，但没有在 AI Studio 上的运行记录。

## 2. 差距总表

| # | 能力 | ChatGPT | DeepSeek | Gemini | Claude | AI Studio | 优先级 | 要先探针吗 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| T1 | 识别网页报错并提示（专门规则） | — | 发送过频 | — | — | **只认 403，其余会一直等待** | P0 | 否 |
| T2 | 对话标题正确 | ✓ | ✓ | ✓ | ✓ | **存成 “Google AI Studio”** | P0 | 否 |
| T3 | 工具目录、`background_task`、`scheduled_task`、`send_email` | ✓ | ✓ | ✓ | ✓ | **全部关闭** | P0 | 否 |
| T4 | 专注对话附件、`read_files` | ✓ | ✓ | ✓ | ✓ | **按钮可点但必定失败** | P1 | 是（A） |
| T5 | 顶部切换模型与思考等级 | ✓ | 固定展示 | ✓ | ✓ | 无 | P1 | 是（B） |
| T6 | 侧边聊天、选区「询问 AI」 | ✓ | ✓ | ✓ | ✓ | 无 | P1 | 依赖 T4 |
| T7 | 会话压缩、交接文档 | ✓ | ✓ | ✓ | ✓ | 无 | P1 | 依赖 T4、T6 |
| T8 | 多账号、额度标记、跨账号交接 | ✓ | ✓ | ✓ | ✓ | 无 | P1 | 依赖 T6、T7 |
| T9 | 输入框工具开关 | — | 深度思考、搜索 | 对话／任务模式 | — | 无 | P2 | 部分（B） |
| T10 | 搜索来源、代码执行、图片等回答内容 | 专门适配 | 通用读取 | 通用读取 | 通用读取 | 通用读取，未核对 | P2 | 是（C） |
| T11 | 历史对话同步到侧栏 | ✓ | ✓ | ✓ | ✓ | `sidebarScript: ''` | P2 | 是（D） |
| T12 | 提示词重发预算、自有图标、屏蔽网页通知 | 前两项 | 前两项 | ✓ | 前两项 | 都没有 | P2 | 否 |
| T13 | Cookie 导入 | ✓ | — | ✓ | — | 无 | P3 | 否 |
| T14 | 自动化测试 | ✓ | ✓ | ✓ | ✓ | **0 个** | 随各任务 | 否 |
| T15 | README、官网、PRODUCT.md | ✓ | ✓ | ✓ | ✓ | 未提及 | 推送前 | 否 |
| T16 | Computer Use 公共改造 | 已接入 | 已接入 | 前置 | 前置 | 前置 | P1 | 否 |
| T17 | Computer Use：Gemini | — | — | 对话模式待实测 | — | — | P1 | 是（E） |
| T18 | Computer Use：Claude | — | — | — | 待实测 | — | P1 | 是（F） |
| T19 | Computer Use：AI Studio | — | — | — | — | 待实测 | P1 | 是（A、C） |

**不算差距，本次不做**，除非用户另外要求：

- 只有 ChatGPT 有的：历史消息编辑、智能单选卡片、网页生成文件预览、引用悬浮层。
- 把系统提示词写进 AI Studio 的 System instructions、结构化输出、函数调用、Get code。
- Gemini 专属的用量面板、任务模式、拒答恢复。AI Studio 会不会出现「我只是语言模型」这类拒答还不知道（日志不记回答正文），等用户遇到再做，不要先照搬。

## 3. 建议顺序

1. **第一批（不需要探针）**：T1 → T2 → T3 → T12，附带测试。
2. **用户跑一次探针**（第 5 节，现有探针就能用，不用改）。
3. **第二批**：T4、T5、T9、T10、T11。
4. **第三批（依赖 T4）**：T6 → T7 → T8。
5. **Computer Use**：T16 → T17 → T18 → T19。前三项不依赖 AI Studio 的任何任务，可以先做；T19 要等 T1、T3、T4 完成。
6. **推送前**：T15。

每个任务构建通过后记录待验证项。有足够证据的任务继续实施，缺真实网页数据时请用户操作探针。

## 4. 任务

### T1 非 403 的生成错误（P0）

**现状【代码】**

- `failedReplyRetry.retryTexts` 只认「权限遭拒 / permission denied」（`platforms.ts:1512`）。
- 其他错误（限流、额度用完、内部错误、内容被拦截）同样会留下一个只有 `.model-error`、答案块为空的 Model 轮。`settleAssistantReply` 开头 `if (!text.trim() …) return`（`send-interceptor.js`），于是 `awaitingReplySince` 永远不清零。`replyWatchdog` 只写日志，不结束等待。
- 结果【推断】：专注对话没有回答也没有错误提示，任务一直显示进行中。找不到重新运行按钮时（`failed-reply-retry-missing`）也是同样结局。
- 现有 `focusSendFailureOf` 用不了：它只看最新的**用户**行，AI Studio 的错误在 **Model** 行。

**要做**

1. 在 `PageAdapter` 加一条描述驱动的规则，例如 `replyError: { errorSelector: '.model-error' }`，不要在注入脚本里判断平台 id。
2. 最新一轮是本次等待的回复、已停止生成、答案为空、有可见错误文字，并且不归 `failedReplyRetry` 处理时：结束等待和任务，把错误文字（截断到 500 字）交给专注对话显示。
3. 专注对话显示错误原文和「查看原始视图」按钮。可以复用 `FocusSendFailure` 的样式，但「重试」必须点该轮自己的重新运行按钮。**不能重新输入原文**：【实测】AI Studio 会把被拒的问题和下一条合并进同一个用户轮，模型会读到两遍。
4. 去掉错误文字前面的图标字（【实测】原文是 `error 权限遭拒。…`，`error` 是图标名）。
5. 这类错误不自动重试。只有 403 自动重试。

**完成标准**：错误出现后专注对话几秒内显示原因、任务结束、可以继续发消息；403 的自动重试行为与现在完全一致；`reply-log.ts` 的 `reasons` 加上新原因。

### T2 对话标题（P0）

**现状**

- 【实测】页面标题是 `Google AI Studio`（没有对话名，共 146 次快照）或 `<对话名> | Google AI Studio`。
- 【代码】`captureCurrentConversation`（`embed.ts`）只过滤「等于 `label`」「以 `label:` 开头」「以 `label -` 开头」。`label` 是 `AI Studio`，三条都不命中。`db.ts:864` 起，非空的新标题会覆盖旧标题。
- 结果：临时对话永远叫「Google AI Studio」；已保存对话带着 ` | Google AI Studio` 后缀。

**要做**

1. 参照 `cleanGeminiConversationTitle`，写 AI Studio 的清理函数：整串等于 `Google AI Studio` 时返回空；去掉末尾的 ` | Google AI Studio`；再套用现有的提示词前缀清理。
2. 接到 `normalizeConversationTitle`（`db.ts:41`）和 `getState()` 的 `title`（`embed.ts`）。读取时也会经过前者，所以已存的坏标题能一并修好，不需要数据迁移。
3. 临时对话存的 URL 是 `/prompts/new_chat`，按 URL 判断平台时要包含它。

**完成标准**：标题为空时侧栏按其他平台的现有规则回退；已存的「Google AI Studio」不再显示。

### T3 工具目录与按需技能（P0）

**现状【代码】**：`fileReadingPlatform()`（`types.ts:1115`）同时管两件事：能不能上传附件，以及能不能使用**任何**工具。AI Studio 不在里面，所以：

- `toolCatalogPrompt` 返回空（`tool-prompts.ts:51`），模型不知道有 `background_task`。
- `toolPromptForPlatform` 返回空（`types.ts:1140`）。
- `fullToolPrompt` 对所有工具返回「当前平台不支持该工具」（`session-runtime.ts:4276`）。
- `getConversationTools` 把后台任务、定时任务、邮件都标成不可用（`:4227`），`//` 菜单里的这几个技能因此点不了。

后台任务的执行链路本身没有平台限制，只是模型拿不到说明。

**要做**

1. 拆成两个判断：新增 `supportsToolPrompts(platformId)`（五个平台都为真），`fileReadingPlatform` 只表示附件。
2. 上面四处改用新判断。**仍用 `fileReadingPlatform`** 的：`embed.ts:2129`、`:2212`、`:2306`、`:3011`，`session-runtime.ts:725`、`:852`、`:853`、`:3542`。
3. `toolPrompt()` 的 `entries`、`fullToolPrompt('read_files')`、工具设置里的「文件读取」要单独判断附件能力。T4 完成前，AI Studio 的目录里**不能出现 `read_files`**。
4. `toolPromptForPlatform` 的 `fileReading` 同样要与附件能力取交集。
5. **定时任务要拒绝临时对话**：临时对话离开页面后打不开，任务永远等不到「回到原对话」。加一个共用判断（`ephemeralChat` 存在且 id 是 UUID），创建时回复模型和用户「临时对话不能创建定时任务，请在已保存的对话中创建」。注意 `isConversationId` 对 UUID 返回真，不能靠它区分。

**完成标准**：AI Studio 新对话的注入提示词含 `background_task` 摘要、不含 `read_files`；`//` 可选定时任务和邮件；临时对话创建定时任务得到明确拒绝；其他四个平台的提示词逐字不变（用测试固定住）。

### T4 附件与 `read_files`（P1，需要探针 A）

**现状【代码】**

- `sendFocusFiles` 在 AI Studio 直接返回 `upload-failed`（`embed.ts:2129`）。「＋ 附件」按钮仍可点，失败后提示「请到原始视图检查是否留有上传草稿」，会误导用户。
- `AISTUDIO_PAGE` 只配了 `fileComposerRootSelector` 和 `fileDraftIgnoreSelector`。

**已有证据【实测】**

- 输入框内有常驻的 `ms-add-media-button input[type=file]`，支持 `multiple`。12 月 3 日的采集记录了 241 个 `accept` 项，包含 `.md` 和 `.ts`。
- 入口按钮：`button[data-test-id="add-media-button"]`，`aria-haspopup="menu"`，`aria-label="Insert images, videos, audio, or files"`。
- 用户轮：`ms-chat-turn:has([data-turn-role="User"])`，稳定 `id="turn-<uuid>"`。
- 12 月 3 日日志 `aistudio-focus-2026-12-03T06-45-11-820Z-27248.log` 的第 189、228、458、616 行记录了首次上传确认、图片和文件草稿，以及 Drive 授权弹窗。背景的 `ms-drive-permission-nudge` 也可能在回复之后出现。

**要做**

1. 优先走常驻 input 的通用路径（`findAttachmentInput` + `DOM.setFileInputFiles`），不走 Gemini 的文件选择器分支。只有探针证明直接塞文件无效时才走菜单。
2. 按探针结果填 `fileDraftCardSelector`、`fileDraftImageSelector`、`fileUploadProgressSelector`、`fileAttachmentCardSelector`、`fileSentImageSelector`。`fileUserTurnSelector`、`fileUserTurnKeyAttr: 'id'`、`fileAssistantSelectors` 可按上面的实测写。
3. `page-files.ts` 的 `resumable` / `uploadCommand` 判断写死了 `platformId === 'gemini'`。看探针 `NET` 行确认 AI Studio 用的上传协议后再决定是否加入。
4. 在 `FileReadingPlatform`、`fileReadingPlatform()` 加入 `aistudio`，跟着类型错误改完所有调用点；T3 的目录随之放开 `read_files`。
5. 出现 Drive 授权提示时返回明确的失败原因，提示用户到原始视图处理。**不要自动点授权。**
6. T4 完成前的临时处理：AI Studio 的附件按钮禁用并写明「AI Studio 暂不支持附件」，粘贴文件同样拦住。可以和第一批一起交付。

**必须核对的两个风险**

- 【实测】被 403 拒绝的问题会和下一条合并到**同一个用户轮**。附件发送靠「出现新用户轮」确认，合并时会误判为未发送，接着重试就会重复发送。要有对应的确认规则和测试。
- 【实测】图片和文字拆成两个 User 轮。`.md`、`.ts` 和文字拆成三个连续的 User 轮，每个 `ms-prompt-chunk` 都有自己的 id（12 月 3 日日志第 274、487 行）。按连续轮次确认本次提交。

**完成标准**：专注对话发送图片、`.md`、源码文件成功并留在本地记录；`read_files` 在本机和 SSH 会话都能回传；`accept` 不接受的类型返回 `unsupported-file-type`；403 重试后不重复上传。

### T5 模型与思考等级（P1，需要探针 B）

**实施进度【代码】**：专注对话可读取与切换模型及思考等级。模型列表使用原网页的 Gemini、Gemma 筛选，保留当前模型，最多展示 20 项。需要时临时打开运行设置，读完或切换完后恢复。已展开的用户弹层保留。专注视图内的切换、Gemma 列表及窄窗口仍待实跑验证。

**已有证据【实测】**

- 模型入口：`ms-model-selector button.model-selector-card`，文字形如 `Gemini 4 Hydrogen gemini-4-hydrogen <简介>`。
- 思考等级：`mat-select[aria-label="Thinking Level"]`，`role="combobox"`，`aria-haspopup="listbox"`，见过 `High`、`Extra High`。
- 两者都在 `ms-right-side-panel ms-run-settings` 内。面板可以关闭（`button[aria-label="Close run settings panel"]`）。`ms-thinking-level-setting` 在 217 次快照里出现 196 次，不是每个状态都有。
- 2026-12-03 探针 B（`aistudio-focus-2026-12-03T06-58-27-042Z-16424.log`）第 123 行记录了模型卡片的 `.title` 与 `[data-test-id="model-name"]`。第 149–150 行记录 `mat-select-0` 及配对的 `mat-select-0-panel`，四项为 Low、Medium、High、Extra High；第 159–172 行记录了三次选项点击和当前值的变化。快照中的模型始终是 Gemini 4 Hydrogen，视口始终为 1347×925。
- 补采 B（`aistudio-focus-2026-12-03T08-01-31-017Z-14920.log`）第 139–144 行记录模型选择卡片开启 `mat-dialog-container`，里面是 `ms-model-carousel.in-model-selector`。模型按钮为 `ms-model-carousel-row button.content-button`，用按钮 ID 的模型段和值域中的 `.model-title-text`。第 172–174 行记录切到 Gemini 4 Neon，URL 只增加 `model` 查询参数。第 193 行记录 Gemini 筛选激活，也看见 Gemma 等筛选入口。
- 同一份补采第 232、246、249 行记录 `Close run settings panel`、`Toggle run settings panel` 的点击以及面板重开后的快照。第 284–291 行记录 Gemini 4 Neon 的思考等级切到 Extra High。
- 17:07 的专注日志 `aistudio-focus-ui-2026-12-03T09-07-48-216Z-15636-1.log` 第 3 行记录模型菜单控件在可视区外。思考等级现在单独先读，模型筛选会在原生点击前处理移出可视区的控件。一个筛选失败时会保留另一个筛选读到的模型。

**要做**

1. 在 `FocusPageRules.modelSettings` 加 `kind: 'aistudio'` 分支，并补 `focusModelPickerParts`、`focusModelSettingsOf`、`updateModelSettings` 的对应实现。它与现有三种都不同：模型和思考等级是**两个独立控件**，选项在 `cdk-overlay` 里，可能没有 `aria-controls` 配对。
2. 选项值用模型 id（`gemini-4-hydrogen`），显示用模型名。
3. `validFocusModelSettings` 限制最多 20 个选项。AI Studio 的列表可能更长且含图像、语音、视频模型，只保留能用于聊天的。确需放宽上限时同步改校验和测试。
4. 没有 `ms-thinking-level-setting` 的模型返回 `effortSupported: false`。
5. 面板关闭时先打开，读完恢复原状。读取时不得改变选择，不得关闭用户自己打开的弹层。
6. `focusModelCache` 的首次发送逻辑按 `newChatPath` 匹配，这里是 `/prompts/new_chat`，首次发送后变成 `/prompts/<33 位 id>`；**临时对话不变路径**，两种都要覆盖。

**完成标准**：顶部显示当前模型和思考等级；切换后原始页面一致；换到没有思考等级的模型时该控件隐藏；生成中和有任务时不能切换。

### T6 侧边聊天与选区「询问 AI」（P1，依赖 T4）

**实施进度【代码】**：已开放空白侧边聊天和已保存对话的选区追问，复用 T4 的 Markdown 附件发送。临时对话显示选区追问不可用的明确提示。侧边聊天的真实发送、附件确认及 403 恢复待用户验证。

**要做**

1. 四处加入 `aistudio`：origin `https://aistudio.google.com`，homePath `/prompts/new_chat`，会话路径 `^/prompts/<33 位>/?$`。33 位 id 的判断复用 `isConversationId` 那一条，不要再写一份正则。
2. `QuestionChatPanel`、`App.tsx`、`embed.ts:718` 跟随 `supportsSelectionQuestion` 自动放开，逐个确认。
3. 来源是临时对话时，`selectionQuestionConversation` 从 URL 得不到 id。`sourcePath` 的校验链要接受临时对话，或者明确提示不支持，不能静默失败。
4. 侧边页也会遇到 403。`retryFailedReply` 不检查 `state.enabled`，发送后会进入等待，理论上能重试【推断】，需要用户实测确认。

**完成标准**：右侧「＋ → 侧边聊天」可用；选中回答里的文字能在新聊天追问；侧边聊天不执行终端命令。

### T7 会话压缩与交接文档（P1，依赖 T4、T6）

**实施进度【代码】**：已开放 AI Studio 压缩、承接及交接文档生成。后台页根据相邻附件行和任务标识定位 403，只在当前任务持有的已保存地址重新运行原回答。后台页读取已有的临时对话标记，命中时给出处理提示。真实压缩、403 和临时模式是否跨新对话保留仍待用户验证。

**要做**

1. 403 处理。后台页 `CompactionPage.read()` 在 URL 变化后重新 `configure({ armBaseline: true })`，会把等待清零（`configured-baseline`），而 AI Studio 首次发送恰好从 `/prompts/new_chat` 跳到 `/prompts/<id>`。等待清零后 `retryFailedReply` 直接返回，403 就没人重试，直到 15 分钟超时【推断】。需要让压缩页在「已发送、尚无回答」时继续重试，规则仍是 0.5 秒递增、不设上限，但要受压缩任务的取消和总超时约束。
2. `CompactionPageSnapshot.sendFailure` 接上 T1 的错误识别。
3. 承接会话必须是已保存的对话。后台页落在临时对话时拿不到会话 id，要直接报错说明。【待测】「临时对话」开关是否会跨新对话保留。
4. 源对话是临时对话时：压缩读的是本地历史，可以做。确认 `conversation-continuity.ts` 能处理 UUID 到 33 位 id 的承接。
5. `FocusChatView.tsx` 的平台按钮里有一段 `if (!supportsCompaction(platformId)) return` 的类型收窄，完成后检查是否还需要。

**完成标准**：AI Studio 会话能压缩并切到承接会话；AI Studio 能作为其他平台交接文档的生成平台；403 连续出现时能自动恢复；取消立即生效。

### T8 多账号（P1，依赖 T6、T7）

**实施进度【代码】**：已接入账号增删、切换、额度标记、按分区代理、工作区恢复和跨账号交接入口。默认账号沿用 `persist:aistudio`。切离临时对话时保存新对话地址并保留本地记录，账号管理会提前提示。真实登录隔离和交接待用户验证。

**要改的地方**（`Record<AccountPlatformId, …>` 的缺项会由类型检查报出；标 ★ 的文件里有类型检查报不出的部分，逐个核对）

| 位置 | 内容 |
| --- | --- |
| `src/shared/platform-accounts.ts` | `ACCOUNT_PLATFORMS` 加 `aistudio` |
| `src/main/platform-accounts.ts` | `PLATFORM_CONFIG`：`settingsKey: 'aistudioAccounts'`，`partitionPrefix: 'persist:aistudio-'` |
| `src/main/db.ts` ★ | `managed_sessions` 加列 `aistudio_workspace`（建表语句、迁移列表、读、写四处）；`migratePlatformAccounts` 平台列表；`platformAccountLabel` |
| `src/main/session-runtime.ts` ★ | `initialAistudioWorkspace`、恢复映射（`:643`）、序列化（`:2037`）、`accountIds`（`:2219`，类型是 `Partial`，漏了不会报错） |
| `src/main/index.ts` ★ | 恢复会话时传入新字段（`:1112`） |
| `src/renderer/src/App.tsx` | `accountIds` 的 `useMemo`（`:762`） |

`platformConversationLocation` 通过 `selectionQuestionConversation` 认对话地址，所以依赖 T6。临时对话切走后无法恢复，切换账号前要提示，或者按新对话保存位置。已有用户的默认账号必须继续用 `persist:aistudio`，不能丢登录态。

**完成标准**：添加、切换、删除、额度标记可用；登录态互不影响；重启后恢复账号和对话位置；代理对新账号分区生效；「交给下一个号工作」可用。

### T9 Google 搜索和 URL 上下文（P2）

**接入范围**：专注对话的 AI Studio 工具栏提供 Google 搜索和 URL 上下文两个开关。

**实施进度【代码】**：优先使用已打开的网页「工具」菜单，也支持右侧运行设置。需要时临时打开运行设置，确认开关状态后恢复面板。菜单和面板都关闭时，显示当前会话最近确认的开关状态。专注视图内的实际切换仍待验证。

两个入口均通过 `mat-slide-toggle button[role="switch"]` 的 `aria-checked` 读取状态。

| 专注对话 | 网页「工具」菜单 `aria-label` | 运行设置 `aria-label` |
| --- | --- | --- |
| Google 搜索 | `Grounding with Google Search` | `Grounding with Google Search` |
| URL 上下文 | `URL context` | `Browse the url context` |

**已有证据【实测】**：`aistudio-focus-2026-12-03T08-15-45-229Z-37736.log` 第 137 行中，Google 搜索已开启、URL 上下文关闭。第 142–143 行记录从网页「工具」菜单开启 URL 上下文，两处控件随后都显示开启。

### T10 回答内容完整性（P2，需要探针 C）

**采集进度【实测】**：12 月 3 日探针 A 的 24 份末轮及前一轮结构中，已加载的 Model 轮最多只有一个正文块，未采到代码块或搜索来源。探针已在 `turns[].answerShape` 增加正文块、来源、代码和公式的结构记录，等 C 轮采集。

先核对，确认有问题再改：

1. **搜索来源**。【实测】带搜索的回答里有编号链接（`ms-cmark-node` 内的 `a`，文字 `1`、`2`…），同一轮还有 `ms-grounding-sources`、`ms-search-entry-point`。不知道后两者在 `ms-text-chunk` 里面还是外面。在里面会混进正文，在外面则由 `buildReplyParts` 当作来源链接显示。
2. **多个答案块**。`replyRootOf` 只取第一个 `ms-prompt-chunk > ms-text-chunk`，且没有设 `assistantReplyHasSections`。一轮里有多个文字块时（例如中间夹代码执行），后面的正文会丢【推断】。
3. **没有文字块的轮**。只含代码执行、图片或文件的 Model 轮不命中 `assistantSelectors`，等待可能不结束【推断】。
4. **代码块与公式**。【实测】出现过 `ms-code-block`、`ms-katex`，没有核对转成 Markdown 后的结果。命令 JSON 就在代码块里，尤其要看语言标签和按钮文字有没有混进正文。
5. **屏幕外卸载**。【实测】离开视口的轮只剩外壳，正文被卸载。依赖 `:has(ms-text-chunk)` 的选择器会漏掉它们。核对长回答刚结束时是否仍在视口内，以及用户在原始视图向上滚动时，回答读取和发送基线是否正确。

### T11 历史对话同步（P2，需要探针 D）

**实施进度【代码】**：已接入可见的 `a.flyout-item-link` 历史条目和 `conversationLinkSelectors`。页内打开弹层会触发同步，条目变化时重新读取。弹层历史实际同步及完整历史页仍待探针 D 验证。

**已有证据【实测】**：历史只在导航弹层里出现，`a.flyout-item-link`，`href` 为 `/prompts/<33 位>`，弹层关闭时页面上没有这些链接。

**要做**：脚本只在弹层或历史页已打开时读取，不主动点开。同时设 `conversationLinkSelectors`。历史页 `/library` 的结构【待测】。标题经过 T2 的清理。

### T12 小项（P2，不需要探针）

1. `BUDGETS`（`prompt-injection.ts:66`）没有 `aistudio`，用默认 40,000。按 Gemini 设为 60,000。
2. 网页通知：只有 Gemini 分区调用 `blockGeminiWebNotifications`。AI Studio 分区没有权限处理。改成按平台的通用函数并覆盖 `aistudio`，保留麦克风等其他权限的现状。
3. 图标【代码】：`FOCUS_ICONS` 已为 AI Studio 接入用户提供的 `svg/AIStudio.svg`，用于专注对话和交接平台列表。
4. 临时对话的侧栏入口：`conversationUrl` 对 UUID 返回新对话地址，点击旧临时对话会打开空白页而没有说明【代码】。提示「临时对话已无法在网页中打开，可查看本地记录」。

### T13 Cookie 导入（P3）

在设置的「网页登录导入」中选择 AI Studio，调用现有 `importCookieSet('aistudio', …)`。嵌入页内直接登录已经可用，这只是备用入口。

顺带发现的旧问题【代码】：`isEmbedSignedIn`（`session-import.ts:420`）写死了 `https://chatgpt.com/`，所以 Gemini 导入后总是报告「仍未登录」，还要白等 25 秒。做 T13 时必须改成按平台判断，否则 AI Studio 同样误报。这会改变 Gemini 的提示，交付时说明。

### T14 测试（随各任务）

`tests/` 下没有任何 `aistudio` 用例，也没有 Gemini、Claude 的 Computer Use 用例。每个任务补自己的，优先扩展现有文件：

| 测试文件 | 覆盖 |
| --- | --- |
| `focus-page.test.mjs` | 思考轮与正文轮合并、空 Model 轮不当作回答、403 重试节奏、非 403 错误结束等待（T1） |
| `focus-chat.test.mjs` | 标题清理（T2）、`replyRetry` 校验 |
| `prompt-injection.test.mjs`、`conversation-tools.test.mjs` | 五个平台的工具目录（T3）、预算（T12） |
| `scheduled-tasks.test.mjs` | 临时对话被拒绝（T3） |
| `attachment-send.test.mjs`、`file-access.test.mjs` | 附件草稿与确认、合并用户轮（T4） |
| `focus-model-settings.test.mjs`、`focus-composer-modes.test.mjs` | T5、T9 |
| `deepseek-question.test.mjs`、`compaction-page.test.mjs`、`conversation-compaction.test.mjs` | T6、T7 |
| `claude-accounts.test.mjs` | 多账号与会话恢复（T8） |
| `computer-use-capabilities.test.mjs` | 支持平台名单、提示文字（T16–T19）。`:103` 起的用例现在断言 Claude、Gemini 不支持，要随接入逐个改 |
| `deepseek-computer-requests.test.mjs` | 各平台的新回答判定、请求读取、新对话首条请求（T16–T19）。现有用例不许改断言 |
| `claude-command.test.mjs` | Claude 分段回答里的桌面请求（T18） |

夹具按实测标记写（见 `aistudio-focus-probe.md` 和日志的 `MARKUP` 行），不要自己编 DOM。

### T15 文档与官网（推送前）

- `README.md`：中英文介绍、能力表加 AI Studio 一列、登录步骤、按需技能的平台说明。
- Computer Use 的平台范围（T17–T19 每接入一个改一次）：`README.md` 能力表（`:95`、`:494`）、故障排查（`:361`）、两处 Computer Use 章节；`website/app/page.tsx:394`、`:402` 和 `modelPlatforms` 卡片。`:402` 现在明确写着 Claude、Gemini 不支持。
- `PRODUCT.md:27`、`:41`。
- `website/app/layout.tsx`、`website/app/page.tsx`：「四平台」相关文案、`modelPlatforms` 卡片、`website/public/models/` 图标。
- 只写已经实现并经用户测试的能力。要写明 AI Studio 的 403 会自动重试，以及临时对话的限制。

### T16 Computer Use 公共改造（P1，T17–T19 的前置）

**先看这条：不能先把平台加进名单，再慢慢补页面规则。**【代码】新对话的 `computerUseEnabled` 默认是**开**的（`DEFAULT_CONVERSATION_TOOLS`）。平台一旦同时加进 `COMPUTER_USE_PLATFORM_IDS` 并打开 `computerUseRequests`，该平台在 Windows x64 本机会话里的**普通命令、提问、任务完成**也会改走任务路径：

- 识别不出「这是本次发送的新回答」时，`legacyTaskSource` 返回空，`【任务完成】` 在 `embed.ts:2930` 以 `missing-source` 被丢弃，任务计时不会结束。
- 识别出来但会话 id 对不上时，`routeTaskCommand` 以 `task-conversation-mismatch` 跳过，命令**不执行也没有提示**。
- 本机会话会按需启动 Windows 桌面助手（`setDemand`）。

所以每个平台都要等自己的页面规则和测试齐了，再在同一次改动里打开这两个开关。

**可以直接照抄的先例**：`000bdb0`（ChatGPT 接入）和 `1b63a07`（新对话路由修正）。桌面执行、截图、步骤令牌、急停、浮层都与平台无关，**不用改**。

**要做**

1. **新对话路径不再写死 `/`。** `computerWaitRebindable`、`computerTurnIsNew`、`computerLiveDiagnostics`（`send-interceptor.js:4593`、`:4612`、`:4619`、`:4665`、`:4673`）都只认 `/`。Gemini 是 `/app`，Claude 是 `/new`，AI Studio 是 `/prompts/new_chat`，新对话的第一条请求必定被判为 `empty-baseline`。在 `PageAdapter` 加 `newChatPathPattern`，默认 `^/$`。不要改成「凡是不像会话的路径都算新对话」，那会放过没识别出来的旧会话。
2. **用什么判定新回答。** `computerTurnIsNew` 和 `computerBaselineOf` 现在是「有 `fileTurnPositionAttr` 就用位置，否则用消息 id」。Gemini 两者都有，会走错分支。改成「`messageIdAttrs()` 非空就用 id，否则用位置」。ChatGPT（有 id）和 DeepSeek（没有 id）的结果不变。
3. **id 基线只收消息元素。** 基线用 `[属性名]` 全页查询。Gemini、AI Studio 的属性名就是 `id`，会把页面上所有带 id 的元素都收进来，于是「基线为空说明历史还没渲染」这道保护永远不生效。属性名是 `id` 时，只收 `messageSelectors` 和 `assistantSelectors` 命中的元素；ChatGPT 仍按原样收全页。
4. **位置要能从外层行读取。** `node.getAttribute(fileTurnPositionAttr)` 只读回答元素自己。Claude 的 `data-rs-index` 在外层 `[data-testid="transcript-row"]` 上，读到的永远是空。复用 `fileTurnPositionNode`。DeepSeek 的回答元素就是那一行，结果不变。
5. **运行时用同一套会话 id 解析。** `session-runtime.ts` 有五处直接调用 `platform.conversationIdFromPath(...)`（`:1481`、`:3474`、`:3603`、`:3683`、`:3742`），临时对话得到 `null`。`embed.ts:2422` 的 `conversationIdAtPath` 已经能处理临时对话，把它公开并改用它。其他平台没有 `ephemeralChat`，结果不变。
6. **日志**。`computerLiveDiagnostics` 的 `conversationOf` 只认 UUID 和 16 位 id，补上 AI Studio 的 33 位 id，`reply-log.ts:46` 的 `identifier()` 已经接受这种 id，不用改。
7. **平台文案从名单生成。** `computer-use.ts:146–148` 的三条提示和 `ComputerUseSettings.tsx` 的「支持范围」写死了「DeepSeek 和 ChatGPT」。`computer-use.ts` 要保持无依赖（测试用 VM 加载），名称表放在同一文件里。
8. `computer-use.ts:332`、`:355` 那句「DeepSeek 网页视觉理解能力已由用户确认」只给 DeepSeek，**不要**替其他平台写，除非用户确认过。

**完成标准**：T16 单独交付时名单仍只有 ChatGPT、DeepSeek，两者行为不变，`deepseek-computer-requests.test.mjs` 的现有断言一条不改。

### T17 Computer Use：Gemini（P1，依赖 T16，需要探针 E）

**实施进度【代码】**：已启用「对话」模式的桌面入口，复用 `message-content` 正文读取、`/app` 新对话路径及命令结果和截图的拒答恢复。识别到「任务」模式时会提示切换到「对话」模式。真实代码块和桌面操作待验收。

**已经具备【代码】**：附件上传已接好（`read_files` 在用），回答元素 `message-content` 自带消息 id，`conversationPathPattern` 已配置。

**要做**

1. **请求读不出来。** `readComputerText` 只从 `assistantReplySelectors` 找正文，Gemini 这里是空数组，返回空字符串。`checkComputerRequest` 随后记下 `computer-quoted-content` 并返回 `true`：请求被认领却不执行，任务一直等。改成「`assistantReplySelectors` 为空时，用命中 `assistantSelectors` 的回答元素本身」。Gemini 的思考面板在 `message-content` 外面，不会混进来。
   - **不要**用给 `assistantReplySelectors` 填值来解决。那会改变 `isAssistantTurn` 对 `user-query` 的判断，进而影响 `userTurns()`。
2. **代码块外壳【待测】**。桌面请求要求整条回答只有一个 JSON，多一个字就是 `ambiguous-request`。`readComputerText` 会跳过按钮，以及 `json`、`复制`、`下载` 这类单独的文字；Gemini 代码块的标题、图标字、底部提示没有证据，按探针 E 的结构排除。排除规则写成描述字段，不要继续往公共正则里加词。
3. **拒答恢复会失效。**【代码】Gemini 命令结果后的「我只是语言模型」恢复，靠 `sendRawToPage` 在**没有任务上下文**时传 `commandResult: true`（`session-runtime.ts:822`）。接入后命令有了任务上下文，改走 `enqueueTaskResult` → `sendTaskResult`，这个标记就没了。要让 `sendTaskResult` 在 Gemini 上同样标记；带截图的结果走 `file-send-submitted`，也要覆盖。恢复语的发送规则和次数不变。
4. **任务模式**。`composerModes` 的「任务」模式是否会输出我们的 JSON 没有证据【待测】。没测之前，任务模式下不提供「电脑操作」，并说明原因。
5. 打开开关：`GEMINI_PAGE.computerUseRequests = true`、`newChatPathPattern: '^/app/?$'`，名单加 `gemini`。

**完成标准**：新对话第一条就能发起 `list_windows`；截图作为图片回到同一对话，模型能据此点击；连续 10 步不丢步、不重复执行；普通命令、提问、`read_files`、任务完成、拒答恢复与接入前一致。

### T18 Computer Use：Claude（P1，依赖 T16，需要探针 F）

**实施进度【代码】**：已启用桌面入口，复用 `/new` 新对话路径、新用户行与最新回答的顺序校验、多段回答和纯代码回答读取。真实代码块和桌面操作待验收。

**已经具备【代码】**：附件上传已接好，`conversationPathPattern` 已配置，流式状态 `data-is-streaming` 可靠。

**要做**

1. **位置判定**。Claude 没有稳定消息 id，只能用 `data-rs-index`（T16 第 4 条）。它是虚拟列表的位置，用户向上滚动后，没渲染的旧回答会显得「比基线更新」。除了序号更大，还要求回答排在**本次发送产生的用户行之后**，并且是最新一条。步骤令牌会挡住过期的桌面请求，但普通命令没有令牌，不能只靠它。
2. **分段回答**。【代码】一轮里可以有多个 `[data-perf-reply-text]`，先说明、后给 JSON。`readComputerText` 只读第一段，后面的桌面请求会被当作普通回答，任务就此结束。规则与 `readCommandText` 保持一致：最后一个可见答案段的末尾代码块是桌面请求时读那一段；前面的段里也有桌面请求时按 `ambiguous-request` 回执。隐藏、引用、思考段照旧排除。
3. **只有代码的回答**。现有测试里有 `assistant-message > pre`、没有 `[data-perf-reply-text]` 的形态（`claude-command.test.mjs:232`）。这时 `readComputerText` 返回空，请求被认领却不执行，与 T17 第 1 条同样的结局。仅当该轮命中 `assistantRoleSelectors` 时退回整轮，并排除 `.sr-only`、思考面板（`reasoningSelectors`）、按钮和工具栏。
4. **`.sr-only` 文字**。`readComputerText` 目前不排除 `.sr-only`。正常的 `[data-perf-reply-text]` 段里没有播报文字，但按第 3 条退回整轮时，`Claude responded:` 会混进来，整条变成 `ambiguous-request`。
5. **代码块外壳【待测】**：按探针 F 的结构排除语言标签和复制按钮。
6. **模型行为【待测】**：Claude 可能自己改用网页内置工具或文件，而不输出 JSON；长任务每步一张截图，可能碰到网页的用量或附件数限制。出现时要有明确提示，不能无限等。
7. 打开开关：`CLAUDE_PAGE.computerUseRequests = true`、`newChatPathPattern: '^/new/?$'`，名单加 `claude`。

**完成标准**：与 T17 相同（拒答恢复除外），另加：先说明后给 JSON 的回答能执行；用户在任务中向上滚动时，不会重新执行旧命令。

### T19 Computer Use：AI Studio（P1，依赖 T1、T3、T4、T16）

**实施进度【代码】**：已启用桌面入口，检查同一回答内全部可见正文块。已保存会话沿用 33 位网页 id，临时会话沿用首轮 UUID。首次工具回复早于定时采样时立即读取临时对话标识，再检查任务归属。已关闭的临时会话可查看本地记录，并在已保存的新对话中继续。真实代码块、截图回传和 403 场景待验收。

**要做**

1. **截图依赖 T4。** `sendTaskObservation` 在 `fileReadingPlatform` 为空时直接返回 `failed`（`embed.ts:2211`）。没有 T4 就只能发文字结果，模型看不到屏幕，**不要先上半成品**。
2. **说明依赖 T3。** `fullToolPrompt('computer')` 在函数开头就被平台判断拦住。
3. **临时对话要能用。**【实测】用户最近一次 AI Studio 使用就是临时对话（会话 id 是 UUID）。T16 第 5 条没做时，临时对话里的桌面请求会被拒，**普通命令也会被静默跳过**。临时对话离开页面后打不开，「继续原任务」要明确拒绝并说明原因。
4. **首次发送的路由**：已保存的对话从 `/prompts/new_chat` 跳到 `/prompts/<id>`，临时对话不跳，两种都要测。`newChatPathPattern: '^/prompts/new_chat/?$'`。
5. **403 与截图**。被拒后点重新运行，不会重新上传截图，等待也不会重置，这是对的，保持现状。风险与 T4 相同：被拒的问题会和下一条合并进同一个用户轮，截图回执可能误判为未发送。一次桌面动作**只能执行一次**，重试的只能是结果发送。
6. **不看图的模型【待测】**：有的模型可能不接受图片。T5 完成后按所选模型判断；在那之前，上传失败要返回明确原因。
7. **代码块外壳**。【实测】代码块标题是 `mat-expansion-panel-header[role="button"]`，里面有下载、复制、折叠按钮，`readComputerText` 会整个跳过。【待测】代码块底部是否还有文字，正文是不是 `pre > code`（探针 C）。
8. **结构化输出**开着时模型不会按协议回答，复用 T9 的提示。
9. 打开开关：`AISTUDIO_PAGE.computerUseRequests = true`，名单加 `aistudio`。

**完成标准**：与 T17 相同（拒答恢复除外），并且已保存对话和临时对话各跑一遍；403 连续出现时桌面动作不重复执行。

## 5. 需要用户采集的证据

使用 `tools/diag/aistudio-focus-probe.cjs` 采集输入框工具栏、附件草稿与上传、弹层、设置面板、最后两轮和历史页的结构。由用户运行，Codex 读取日志。默认使用 Web2Term 的 AI Studio 登录分区和代理设置，具体选项见 [探针说明](../tools/diag/aistudio-focus-probe.md)。

先完全退出 Web2Term，在项目根目录运行：

```powershell
.\node_modules\electron\dist\electron.exe .\tools\diag\aistudio-focus-probe.cjs
```

每一步完成后停 3 秒（自动采集需要结构连续两次不变）。按 F8 会即时采集，PowerShell 会显示运行设置是否打开以及模型侧板、弹层数量。遇到 403 就点该轮的重新运行。

- **A 附件（T4、T19）**：点开「＋」媒体菜单停 3 秒再关；选一张 PNG，等上传完停 3 秒；发送，等答完。换成一个 `.md` 加一个 `.ts` 再做一次。出现 Drive 授权提示时先停 3 秒再处理，由用户自己决定是否授权。
- **B 模型与工具（T5、T9）**：点开模型选择停 3 秒；换一个没有思考等级的模型；换回来；点开 Thinking Level 停 3 秒；关闭再打开运行设置面板；把窗口缩窄到约 900 像素停 3 秒。
- **C 回答内容（T10、T19，暂缓）**：采集短回答里的 Google 搜索来源、代码块和公式，观察向上滚动前后的正文结构。
- **D 历史与临时对话（T7、T11）**：打开历史弹层停 3 秒；进入完整历史页停 3 秒；开启临时对话发一条；再点新对话，看临时模式是否还开着。

**Gemini、Claude 的代码块结构（T17、T18）** 用仓库里现有的探针，同样先完全退出 Web2Term。**一次只开一个**，关掉前一个窗口再开下一个，否则会抢同一个资料目录。应用里用的是非默认账号时，另设 `PROBE_PARTITION`。

两个探针里都新建一个对话，依次发下面两条，每次答完停 20 秒：

1. `只输出一个 json 代码块，不要其他文字：{"type":"demo","version":1,"action":"list_windows"}`
2. `先用一句话说明，再单独输出同样的 json 代码块`

**E Gemini（T17）**。要看的是 `message-content` 里代码块的标题、按钮、图标字、底部提示。

```powershell
$env:PROBE_USER_DATA = "$env:APPDATA\Web2Term"
.\node_modules\electron\dist\electron.exe .\tools\diag\gemini-dom-probe.js
```

这个探针默认找旧的资料目录名，所以必须指定 `PROBE_USER_DATA`，跑完执行 `Remove-Item Env:PROBE_USER_DATA`。默认不走代理，需要时设 `PROBE_PROXY`。结构写在日志旁边的 `.markup.html`，40 字以上的文字会被替换，**短文字会保留**，所以只发上面两条，不要在里面聊别的。

**F Claude（T18）**。要看的是第 1 条有没有 `[data-perf-reply-text]`、第 2 条是一段还是两段（日志里的 `perfReplyTextOutsidePanel`），以及代码块外壳的结构。

```powershell
.\node_modules\electron\dist\electron.exe .\tools\diag\claude-thinking-probe.cjs
```

这个探针会自己找资料目录，并弹窗选账号分区。默认走代理 `http://127.0.0.1:7897`，直连时先设 `$env:PROBE_PROXY = 'direct'`。不要用 `claude-dom-probe.js`：它取「最后一个带 message 的元素」，按已知结构会取到列表末尾的空标记，拿不到整轮回答。

两个探针都是早先写的，页面改版后可能认不出轮次。日志里没有代码块结构时停下来告诉用户，**不要自己改探针**。文字被脱敏，看不到标签原文时，先按结构和属性排除，仍不够再向用户要。

附件探针的 `SNAPSHOT.files.inputs` 记录 `accept` 的扩展名和 MIME 列表、原始长度与省略数。用 `UPLOAD-REQUEST` 和 `UPLOAD-RESULT` 对照上传指令和状态。

## 6. 给 Codex 的约束

以 `AGENTS.md` 为准，这里只列最容易踩的：

- 只在 `main` 上开发，不建分支。提交和推送只在用户要求时做。
- **不要自己启动 Electron，也不要自己跑测试。** 测试只写不跑，由用户运行。唯一允许直接跑的是 `npm run build`。
- 不编辑 `tools/` 和 `AGENTS.md`，除非用户明确要求。
- 交付说法是「构建通过，等待测试」，不是「已验证」。
- 推送会触发桌面端发版（改动含 `src/**`）。推送前告诉用户，并按 `AGENTS.md` 处理更新说明。`6b4a0d7` 已用 `[skip ci]` 推送，没有发版，会随下一次触发桌面端 workflow 的推送一起发布；写那一版更新说明时要包含它。README 和官网也还没提到 AI Studio，见 T15。

实现上的要求：

- **描述驱动**：网页差异写进 `PageAdapter` / `FocusPageRules`，注入脚本里不写 `aistudio`。在 `configure()` 的重置列表里给新增字段补默认值，否则切换平台会残留旧规则。
- 选择器必须有实测依据，并在注释写明日期和日志。没有证据就停下来要日志。
- AI Studio 开了 Trusted Types，页面脚本不能给 `innerHTML` 赋值。
- 界面文字中英文都会出现（【实测】错误提示有英文和简体中文）。优先用结构和 `data-*`、`name`、类名，其次才是多语言标签。
- 不解析、不伪造 AI Studio 请求里的校验令牌，不改浏览器身份。三轮探针已经证明改身份没有用，详见 `tools/diag/aistudio-focus-probe.md`。
- T1–T15 不改变其他四个平台的行为，文档里写明的例外除外（如 T13 的 Gemini 登录提示）。T17、T18 只改 Gemini、Claude 里与 Computer Use 有关的部分，ChatGPT、DeepSeek 始终不变。改到共用函数时，用测试固定它们的现有输出。
- Computer Use 会真实操作用户的电脑。**桌面请求的识别只能更严，不能为了「能识别」放宽**：不从思考、引用、历史回答里取请求，不修补残缺 JSON，不自动重做结果未知的动作。
