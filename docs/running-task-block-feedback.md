# 任务进行中操作受限的提示改进

状态：已实现，等待用户测试。现状分析基于 `a2aa212`（v0.1.258）。文中旧行号用于说明原问题，定位新代码时以符号名为准。

## 1. 目标

任务进行中点了不能用的操作时，用户能立刻知道三件事：**为什么不能用、什么时候能用、现在可以做什么**。

本次只改反馈，不放宽限制：现在不允许的操作，改完仍不允许。唯一的例外是账号管理弹窗可以打开查看（见 4.4）。

不在范围内：

- ChatGPT、Claude 等网页自身的按钮。
- 与任务无关的禁用，例如表单未填完、没有可后退的页面、终端未连接。
- MySQL、Redis、Nacos、管理后台等独立工具窗口。

## 2. 现状

### 2.1 按钮禁用后点击无反应

原生 `disabled` 按钮不触发点击，键盘也聚焦不到。多数按钮的 `title` 仍是平时的功能说明，没有解释原因。

| 位置 | 操作 | 当前条件 | 当前提示 |
| --- | --- | --- | --- |
| `App.tsx:2525` 起，顶部工具栏 | 后退、前进、重新加载、回到首页 | `taskRunning`，另有各自条件 | 无原因 |
| `App.tsx:2585` | 切换模型平台 | `taskRunning` 且没有 `recorded` 的 computer use 任务 | 仅悬停：「任务运行中不能切换模型」 |
| `App.tsx:2639` | Google 登录受限提示里的「重新登录」 | `taskRunning` | 无 |
| `App.tsx:2921`，控制面板 | 重新执行指令 | `taskRunning` 等 | 无原因 |
| `FocusChatView.tsx:1454`，专注对话顶部 | 账号管理 | `taskRunning`、`working`、发送、编辑、压缩、队列 | 仅悬停：「当前操作结束后可切换…」 |
| `FocusChatView.tsx:1462` | 新建对话 | `newChatDisabled`、`working` 等 | 无原因 |
| `FocusChatView.tsx:1473` | 模型、思考强度、刷新 | `modelSettingsBlocked` 或 `sending` | 无原因 |
| `FocusChatView.tsx:1695`，输入框下方 | 深度思考、智能搜索、Gemini 模式、AI Studio 工具 | `modeChangeBlocked` | 无原因 |
| `FocusChatView.tsx:1255`，用户消息 | 编辑消息 | `working`、发送等 | 无原因 |

### 2.2 点击后被静默丢弃

这些比禁用更让人困惑，因为按钮看起来是可用的：

1. `SessionRuntime.sendEmbedCommand` 和 `navigateEmbed`：`taskRunning()` 为真时直接 `return`。主进程的 `taskRunning()` 还包含 `focusSending`，渲染层的 `taskRunning` 不包含，所以发送期间按钮可点但没有结果。
2. `SessionRuntime.switchPlatform` 在受限时返回 `false`，`App.tsx` 的 `switchPlatform` 忽略返回值，还吞掉了异常。
3. `App.tsx` 的 `submitAddress`：地址栏虽为只读，聚焦后按回车仍会提交，任务中直接返回。
4. `App.tsx:1405`：任务开始时自动关闭「选择历史指令」弹层，没有说明。

### 2.3 可沿用的做法

- GitHub 面板用 `loginDisabledReason` 传递原因，不只传布尔值。
- 专注对话的 `compactionDisabled` / `skillDisabled` 返回原因文本，并直接显示在技能列表里。
- Google 登录受限提示条（`stage__sign-in-notice`）：占据布局空间，原生网页随之缩小，不会盖住它。

### 2.4 硬约束

**原始视图里的网页是原生 `WebContentsView`，始终绘制在 DOM 之上。** 伸到网页区域的 DOM 浮层、Toast、Tooltip 都会被盖住。也不要为了一条提示隐藏网页。

## 3. 交互设计

### 3.1 两层反馈

1. **悬停**：受限时，`title` 改为原因。系统原生提示不受网页遮挡。
2. **点击或按回车、空格**：显示一条可见提示，不执行原操作。

受限按钮保持置灰，但用 `aria-disabled="true"` 代替 `disabled`，这样可以聚焦和响应点击。

**不要把所有 `disabled` 都改掉。** 按以下规则判断：

- 因任务、回答、发送、编辑、压缩或队列受限：软禁用，可点击查看原因。
- 因自身条件不成立（没有可后退的页面、平台未就绪、正在切换、正在保存）：保留原生 `disabled`。
- 两类同时成立：保留原生 `disabled`。例如 `!embed.canGoBack` 优先于任务受限。

### 3.2 提示显示在哪里

| 触发位置 | 显示位置 |
| --- | --- |
| 顶部工具栏、Google「重新登录」、专注对话顶部 | 舞台提示条：地址栏下方、`stage__slot` 上方，占布局空间 |
| 输入框下方的模式按钮、消息编辑按钮 | 专注对话底部，沿用 `focus-chat__notice` 样式 |
| 控制面板「重新执行指令」 | 该按钮行下方的行内提示 |

原则是提示靠近点击处，并且绝不被原生网页盖住。不新增全局 Toast。

### 3.3 提示条行为

- 每个显示位置同时只有一条。再次点击时替换内容并重新计时，不堆叠。
- 8 秒后自动收起；鼠标悬停或焦点在提示内时暂停计时。提供「关闭」按钮。
- 受限原因消失、切换会话、平台或对话时立即收起。
- 不抢焦点。不自动重试或补做刚才的操作，避免任务结束后页面突然跳转。
- 播报容器始终留在 DOM 中，使用 `role="status"`，只更新其中文字。不用 `alert`。
- 琥珀色样式与 Google 登录提示一致，支持深色主题。如有动画，遵守 `prefers-reduced-motion`。
- 可与 Google 登录提示同时出现。没有提示时不得留下多余间距。

### 3.4 提示里的按钮

最多一个主要操作，加一个「关闭」：

| 状态 | 按钮 | 行为 |
| --- | --- | --- |
| 模型在等用户回答 | 回答问题 | 与状态栏「待回答」快捷按钮相同；提取共用函数 |
| 任务运行中或已暂停 | 查看任务 | 展开右侧栏并切到控制面板 |
| 发送、停止、编辑、压缩、队列 | 无 | 仅说明原因 |

**提示里不放「结束任务」。** 用户刚点的是别的按钮，旁边紧接着出现终止操作容易误触。控制面板里已有「结束任务」和「暂停」。

### 3.5 文案

格式为「原因。下一步。」不写「操作失败」「非法操作」，也不使用感叹号。

原因按从上到下的顺序取第一个成立的。**只检查该控件原本就受其限制的条件**：

| 原因 | 文案 |
| --- | --- |
| 等待回答 | 模型正在等你回答问题。回答并等任务结束后，可{操作}。 |
| 正在编辑消息 | 正在编辑消息。发送或取消编辑后，可{操作}。 |
| 正在发送 | 消息正在发送。发送完成后，如果没有任务在运行，可{操作}。 |
| 正在停止 | 正在停止生成。停止后可{操作}。 |
| 压缩或交接 | 正在压缩会话或生成交接文档。完成或取消后，可{操作}。 |
| 队列有消息 | 发送队列中还有消息。处理完后可{操作}。 |
| 任务已暂停 | 任务已暂停，但尚未结束。恢复并等它完成，或结束任务后，可{操作}。 |
| 任务运行中 | 任务正在运行。等它完成或结束任务后，可{操作}。 |
| 正在回答 | 模型正在回答。回答结束后可{操作}。 |

`{操作}` 使用具体动词，例如「切换模型平台」「刷新页面」「回到首页」「新建对话」「切换账号」「调整模型设置」「切换回答模式」「编辑消息」「重新执行指令」。

「新建对话」在任务运行中时追加一句：「也可以在左侧新建聊天。」左侧入口不受当前任务限制。

## 4. 实现方案

### 4.1 统一计算原因

新增 `src/shared/operation-block.ts`，只放纯函数，不依赖 React 或 Electron：

```ts
export type OperationBlockReason =
  | 'question' | 'editing' | 'sending' | 'stopping'
  | 'compaction' | 'queue' | 'paused' | 'task' | 'answering'

export interface OperationBlock {
  reason: OperationBlockReason
  message: string
  action: 'question' | 'control' | null
}

/** 按固定优先级取第一个成立的原因；都不成立时返回 null。 */
export function operationBlock(
  active: Partial<Record<OperationBlockReason, boolean>>,
  operation: string
): OperationBlock | null
```

`question` 和 `paused` 用来细化 `task`，不能独立造成新的限制：自动执行处于暂停、但没有任务时，后退等操作仍应可用。调用方传 `paused: taskRunning && automation?.paused === true`，`question` 同理，只在原条件已经受限时传入。

### 4.2 舞台提示条

新增 `src/renderer/src/components/OperationBlockNotice.tsx` 及其 CSS，负责显示、计时、关闭和播报。三个位置复用此组件，用属性区分外观。

`App.tsx` 保存当前提示，并提供稳定的 `showOperationBlock(block)` 回调。`FocusChatView` 是 `memo` 组件，回调要用 `useCallback`，不要让它无谓重渲染。

提示条放在 `<main className="stage">` 内、`stage__slot` 之前。`slotRef` 的 `ResizeObserver` 已负责上报网页边界，不要另写定位逻辑。`stage--with-sign-in-notice` 目前只有两行网格，需改为能容纳零到两条提示的布局。

### 4.3 软禁用按钮

```tsx
<button
  type="button"
  title={block?.message ?? '重新加载'}
  aria-disabled={block ? true : undefined}
  disabled={hardDisabled}
  onClick={() => block ? showOperationBlock(block) : run()}
>
```

- 图标按钮补上固定的 `aria-label`，避免 `title` 变成原因后丢失名称。
- 重新加载按钮在 `embed.isLoading` 时是「停止加载」，任务中仍须可用，不得软禁用。
- 切换模型平台要保留 `recorded` 例外：computer use 任务处于 `recorded` 时可以切换，并保留原有的中断说明。
- CSS 中涉及的 `:disabled` 置灰规则，同步加上 `[aria-disabled='true']`；对应的 `:hover:not(:disabled)` 也要排除它。`main.css` 有多层主题覆盖，请搜索每个相关类名的全部规则。
- 处理函数内部原有的守卫（`sendLock`、`modeChangeBlocked`、`modelSettingsBlocked` 等）全部保留。

### 4.4 各控件的特殊处理

**模型和思考强度下拉框**：原生 `<select>` 没有可靠的软禁用，继续使用 `disabled`。受限时给 `select` 加 `pointer-events: none`，由外层 `focus-chat__model-select` 接收点击并显示提示，原因同时写在外层 `title`。旁边的刷新按钮改为软禁用，键盘用户可以从这里得到同一原因。

**账号管理**：`PlatformAccountPicker` 的 `disabled: boolean` 改为 `block: OperationBlock | null`。

- 受限时仍可打开弹窗。当前额度按钮本来就不受 `disabled` 限制，只是入口打不开。
- 弹窗顶部用 `role="status"` 显示原因；选择、删除、添加仍为原生 `disabled`，额度标记可用。
- `pending` 时入口仍为原生 `disabled`。
- 主进程的 `checkAccountSwitch` 等校验不变，错误继续显示在弹窗内。

**回答模式**：`FocusComposerModes` 保留 `disabled`，新增可选的 `block` 和 `onBlocked`。只有 `block` 存在，且 `pending`、状态未知、网页自身禁用都不成立时，才软禁用。`block` 缺省时行为与现在一致。

**编辑消息**：入口按钮软禁用。编辑框已打开时受限，「重新发送」仍为原生 `disabled`，并在编辑框内显示原因。

**专注对话未就绪**（`!ready`、`nativeDraft`、`sendFailure`）：这些不属于任务受限，保留原生 `disabled` 和现有提示。

**重新执行指令**：任务受限时软禁用；没有对话或正在启动指令时保留原生 `disabled`。`App.tsx:1405` 因任务开始而收起弹层时，在原位置显示原因；但用户自己通过弹层启动的指令（`recentCommandRunning !== null`），以及切换标签、折叠侧栏时不提示。

**地址栏回车**：任务中显示与「刷新页面」相同的提示。

**结束任务**：没有任务时保留原生 `disabled`，`title` 改为「当前没有正在运行的任务」。

### 4.5 消除主进程的静默丢弃

渲染层状态可能滞后，主进程守卫必须保留，并把结果告诉渲染层：

1. `sendEmbedCommand`、`navigateEmbed` 返回 `'ok' | 'busy' | 'unavailable'`。对应 IPC 从 `send/on` 改为 `invoke/handle`，同步修改 `src/shared/types.ts`、`src/preload/index.ts`、`src/main/index.ts`。没有对应会话时返回 `unavailable`。
2. `switchPlatform` 的布尔返回值有其他调用方（`session-runtime.ts` 约 2007 行的通知跳转，以及测试），不要改变。渲染层收到 `false` 时显示提示。
3. 渲染层收到 `busy` 时：能算出具体原因就用具体原因；算不出则显示「当前有操作正在进行，请稍后再试。」
4. 切换平台返回 `false` 或抛出异常时，若没有已知的受限原因，显示「未能切换模型平台，请稍后再试。」不要误报为任务运行中。
5. `openPlatformHome` 同时供工具栏、Google 提示和专注对话使用，统一在这里处理返回值。所有调用处都要处理 Promise 拒绝。

## 5. 实施顺序

每一步完成后都应能通过构建：

1. `operation-block.ts`、提示组件、样式及单元测试。
2. 顶部工具栏、地址栏、Google「重新登录」、控制面板。
3. 专注对话：新建对话、账号、模型设置、回答模式、编辑消息。
4. 主进程返回值和 IPC 调整。

## 6. 测试与验收

### 6.1 自动化测试

按 `AGENTS.md`，**Codex 只写测试，不运行测试，也不启动 Electron**，由用户运行。Codex 只运行 `npm run build`。

新增 `tests/operation-block.test.mjs`：

- 各原因的文案、动作和优先级；没有原因时返回 `null`。
- 组件静态渲染：受限时有 `aria-disabled="true"`，没有原生 `disabled`；自身条件不成立时相反。
- `sendEmbedCommand` 在任务中返回 `busy` 且不调用页面；`stop` 仍可执行。

在仓库根目录运行这些离线用例：

```powershell
node --test tests/operation-block.test.mjs tests/focus-composer-modes.test.mjs tests/focus-model-settings.test.mjs
```

修改时注意现有测试的写法：

- `tests/focus-composer-modes.test.mjs` 和 `tests/focus-model-settings.test.mjs` 直接编译 TSX，并手工注入依赖，未注入的导入会得到空对象。因此 `FocusComposerModes`、`FocusModelSettings` 尽量不要新增运行时导入，只用 `import type`。
- 它们还按名称提取 `updateModelSettings`、`changeMode` 等函数在独立上下文中执行。不要改名，也不要在其中引用新的外部变量；必须引用时同步更新测试上下文。
- 原有的 `disabled=""` 数量断言应继续成立。

### 6.2 用户手动验收

启动一个持续几分钟的任务，然后检查：

- [ ] 原始视图点重新加载、首页、切换平台：网页上方出现提示，没有被遮挡，网页正常缩放，收起后恢复。
- [ ] 连点多次只有一条提示；8 秒后收起；鼠标停在上面时不收起。
- [ ] 任务结束时提示立即消失，之前点的操作没有自动执行。
- [ ] 页面加载中仍可点「停止加载」。
- [ ] computer use 任务处于可切换状态时，仍能切换平台。
- [ ] 专注对话里点新建对话、模型、思考强度、刷新、回答模式、编辑消息，都能看到原因。
- [ ] 任务中可打开账号管理并标记额度，不能切换、添加或删除账号。
- [ ] 模型提问时提示「回答问题」，点击能打开问题；暂停时文案说明任务已暂停。
- [ ] 仅暂停自动执行、没有任务时，各操作正常可用。
- [ ] 消息发送瞬间点首页或刷新，有提示，不再毫无反应。
- [ ] 只用键盘能聚焦受限按钮，按回车能看到原因。
- [ ] 浅色、深色主题和窄窗口下，提示文字不溢出。
- [ ] 没有任务时，所有操作与改动前一致。

## 7. 给 Codex 的执行约束

- 先读根目录 `AGENTS.md`。直接在 `main` 上开发，不建分支；未经用户要求不提交、不推送。
- 不改 `AGENTS.md` 和 `tools/`。
- 不引入新依赖，不放宽主进程的任何任务校验。
- 不顺手重构 `App.tsx`、`FocusChatView.tsx` 或 `main.css` 的无关部分。
- 交付结论写「构建通过，等待测试」，并列出未完成或与本文不同的地方。
- 改动包含 `src/**`，推送到 `main` 会触发桌面端发版。推送前告知用户，并检查 `README.md` 和 `website/` 是否需要更新。
