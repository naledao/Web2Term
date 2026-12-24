# ChatGPT 专注页：模型与思考强度

顶部的新建对话按钮右侧提供“当前模型”和“思考强度”两个下拉框，另有小型刷新按钮。
ChatGPT 的模型选项来自当前网页菜单；DeepSeek 仍使用用户指定的固定信息。
进入空闲且尚无已确认模型的专注页后，先通过被动快照等待模型控件就绪，再自动读取一次；
输入框就绪不代表模型控件已经挂载。刷新按钮可以重新读取；普通会话轮询不打开网页菜单。
同一路径内，发送或生成导致模型按钮重建、暂时消失时，保留最近确认的模型、强度与选项。
首次文字或附件发送使首页变为新会话时，设置随这次发送移交到新路径，覆盖同一任务代次内的临时会话地址及最终地址。
任务结束、模型按钮重建和专注组件重新挂载后保留已确认设置，不再次自动打开菜单。
首次发送的路径移交在空闲、任务代次变化或显式恢复历史时结束；主动导航、切换其他会话仍清空设置，等待重新读取。
原生菜单明确给出新选择或无效结构时仍按现场结果更新，不用缓存覆盖。

## 实测依据

用户运行 `chatgpt-model-settings-probe.cjs`，日志均在 `%TEMP%/gpt-login-diag/`：

- `chatgpt-model-settings-2026-10-24T16-38-51-146Z-28460.log` 第 5 行：
  触发器为 `button[data-codex-intelligence-trigger][aria-label="选择 ChatGPT 模型"]`。
  同一个原生 Radix 菜单包含强度视图和模型列表视图。
- 第 6 行：未激活的模型视图仍挂载在 `aria-hidden="true"` 的轨道中，
  因而读取模型列表和选中项不必先切换菜单视图。
- 第 9/20 行：`GPT-6`、`GPT-5.6 Sol` 为 `role="menuitemradio"`，
  选择前后的 `aria-checked` 从一项转移到另一项。
- `chatgpt-model-settings-2026-10-24T16-43-10-281Z-35468.log` 第 5/10/15 行：
  触发器的 `data-selected-reasoning-effort` 分别显示 `medium`、`none`、`high`；
  菜单标题对应 Medium、Instant、High。关闭菜单后属性仍可读。
- 第 9/12/16 行 `SLIDER-INPUT`：原生 `[data-reasoning-slider]` 内的
  `[role="slider"]` 为 `aria-valuemin="0"`、`aria-valuemax="2"`，
  左端为 none，中档为 medium，右端为 high。滑动过程的数值可能是小数，
  确认结果读取选中强度属性，不依赖动画帧、颜色或小数坐标。

菜单通过触发器的 `aria-controls` 和菜单的 `aria-labelledby` 双向关联。
读取隐藏模型轨道时保留单选语义；真正点击前要求选项可见且未处于隐藏轨道。
未确认模型、重复模型项、未知滑杆范围均不生成默认选择。

## 切换流程

渲染层请求经过工作区/平台/会话归属校验，与发送、上传、执行、提问等待和编辑互斥。
页面使用独立操作 token、任务代次和路径检查，菜单输入每步只派发一次。
主进程重新检查归属、URL、窗口焦点，页面重新检查目标、遮挡和坐标后，
才发送原生 `mouseMove / mouseDown / mouseUp`；坐标计入页面缩放。
只操作模型按钮、对应菜单项或实测滑杆，不写草稿、不提交消息、不调用或重放第三方 API。

选择模型时按需展开列表，点击当前页面中唯一匹配的单选项；
选择强度时在原生滑杆的对应位置点击。两种操作均回读确认，显示来源状态；
更换模型后重新读取其强度与可用控件。只关闭本次操作自己打开的菜单。
切换期间发送和其他设置按钮暂时禁用，失败显示检查原始视图的入口。

自动诊断进入现有 `chatgpt-focus-ui-*.log`，事件为 `model-setting-request/outcome`，
记录设置类型、固定原因和结果，不记录草稿、请求体或凭据。

## 2026-10-28：新建对话后必须切到原始视图

用户运行的 `chatgpt-focus-ui-2026-10-28T07-37-17-765Z-39584-1.log` 提供了本次证据：

- 第 31 行：07:47:53.833Z 新首页 `conversationId: null`、`ready: true`、`generating: idle`。
- 第 32 行：9ms 后开始 `model-setting-request`。
- 第 33 行：07:47:55.012Z 返回 `control-missing` / `unavailable`，说明本次读取没有找到模型触发器。
- 第 34、35 行：07:48:39 再次读取，约 99ms 后成功。日志本身不记录视图切换，用户说明此时已去过原始视图。

原自动读取条件只看输入框是否就绪，并在请求之前永久标记已经尝试。首页输入框先挂载、模型触发器
稍后挂载时，页面只等待约 1.1 秒便失败；后续被动轮询不会主动打开菜单，因此停留在“尚未读取”。

页面快照现在独立携带 `modelSettingsReady`：只有当前页面存在唯一、可见且可用的模型触发器时为真。
该布尔值经过主进程校验，传到专注页，并写入去重后的 `view-state` 日志。等待期间不消耗初始化机会，
不持有发送锁，顶部显示“正在等待模型控件…”。模型设置错误独立于发送错误；被动读取确认模型后
清除原有模型错误。已经确认的设置继续保留，不因触发器重建或组件重新挂载而打开菜单。

如果控件在快照与请求之间暂时消失，或真正操作开始前被判忙，仅允许初始化在控件就绪、页面空闲后
恢复，总共最多三次。人工刷新不走自动恢复；`native-input-failed`、`menu-unavailable` 等已经可能派发
输入的未知结果不会自动重试。既有焦点、会话归属、原生输入和草稿保护继续生效。
点击新建时同时重置初始化记录；已经在首页、对话 ID 仍为 `null` 时再次新建，也不会沿用上次的尝试标记。

隐藏页面的渲染保持处理提前到 `dom-ready`，并在页面内导航时重新应用，沿用现有
`setBackgroundThrottling(false)`；不显示网页、不切换视图或抢占焦点，减少新文档依赖首帧渲染时的等待。

新增用户运行用例覆盖：输入框先就绪而触发器迟到、只读快照不派发输入、初始化恢复、恢复次数上限、
未知输入结果不重试、已确认设置不重复读取、隐藏页面的加载/导航处理，以及新布尔字段的边界校验。

## 2026-10-29：模型按钮已移除旧属性

用户运行的 `chatgpt-model-settings-2026-10-29T06-21-36-018Z-45080.log` 明确了本次持续等待的原因：

- 第 4 行：模型按钮已经启用，仍有 `aria-label="选择 ChatGPT 模型"`、`aria-haspopup="menu"` 和
  `data-selected-reasoning-effort="high"`，但完整的 `dataNames` 中没有 `data-codex-intelligence-trigger`。
- 第 5 行：按钮的 `aria-controls` 和菜单的 `aria-labelledby` 仍双向关联，隐藏轨道保留模型单选项。
- 第 9 行：模型列表为 `GPT-6`、`GPT-5.6 Sol`，沿用 `role="menuitemradio"` 与 `aria-checked`。
- 第 15、19、24 行：强度属性依次为 `medium`、`none`、关闭菜单后的 `none`；第 21 行滑杆范围仍是 `0..2`。

旧选择器强制要求已经移除的 `data-codex-intelligence-trigger`，导致输入框就绪后仍一直返回
`modelSettingsReady: false`，人工刷新也只能得到 `control-missing`。
现改为按本次实测的按钮标签、菜单语义和强度属性定位，继续要求唯一、可见且可用的按钮，并保留菜单双向关联核对。
回归夹具按按钮实际属性匹配选择器，覆盖旧属性缺失时的首次读取；不再直接放行任意已配置选择器。
构建通过，等待用户测试。

## 2026-11-23：英文界面下一直「正在等待模型控件…」

用户在另一台机器上使用英文界面的 ChatGPT（原始视图显示 `Ask ChatGPT`，输入框内是 `High ⌄` 按钮）。
`chatgpt-focus-ui-2026-11-23T16-08-42-490Z-1296-1.log` 第 3、4 行为 `"ready":true,"modelSettingsReady":false`：
输入框已找到，模型触发器始终未匹配。

原触发器选择器要求 `aria-label="选择 ChatGPT 模型"`，这个标签随账号语言本地化，英文页面不存在。
现改为 `button[aria-haspopup="menu"][data-selected-reasoning-effort]`：属性名不随语言变化，
定位时仍要求唯一、可见、可用，打开后仍核对 `aria-controls` / `aria-labelledby` 双向关联。
`fileDraftIgnoreSelector` 同时保留中文标签与该属性组合。

同一平台中其他依赖中文的匹配一并补充英文候选，**均未实测**，排在已实测的中文项之后：
发送 `Send prompt` / `Send`（限定输入框底栏）、停止 `Stop` / `Stop streaming`（裸 `Stop` 只在底栏内匹配，
避免全页误判让自动化静默停止）、编辑 `Edit message`、取消 `Cancel`、文件预览 `Download` / `Close`。
`downloadLabel`、`closeLabel`、`cancelLabel` 改为接受字符串或多语言数组。

英文模型菜单内部结构（`menuitemradio`、滑杆、强度属性）沿用中文页面的实测，未在英文页面单独验证。
如英文页面仍读取失败，请在英文界面下运行 `chatgpt-model-settings-probe.cjs` 并提供日志。
构建通过，等待用户测试。

## 2026-12-16：新版合并模型菜单、旧版子菜单与 4/5 档思考强度

`chatgpt-focus-ui-2026-12-16T05-14-11-695Z-31956-1.log` 与用户实测探针日志 `chatgpt-model-settings-2026-12-16T05-47-50-110Z-17424.log` 确认 ChatGPT 网页更新了模型菜单：

- 主列表新增非 `GPT-` 前缀的默认预设单选项，且底部新增“旧版模型”子菜单触发器（`[role="menuitem"][aria-haspopup="menu"]`），选中旧版模型后主列表中没有 `aria-checked="true"` 项，仅由简化视图里的 `[data-model-selection-label]` 展示简写名称。
- 旧版子菜单中部分行（如 `GPT-5.6 Sol`）在 `[data-menu-row-content]` 内附带副标题文本，需取首个文本节点作为模型标签；本地化非 ASCII 预设名映射为 ASCII `u8:<hex>` 值以通过协议校验。
- 切换 `simple` / `advanced` 视图后存在面板过渡动画，立即按节点矩形中心点击可能命中失败（`hit-test-missed`），改为等待 `settleClickTarget` 命中通过后再派发原生点击。
- 思考强度滑杆按模型变为 `0..3`（含 `xhigh`）和 `0..4`（含 `xhigh`、`max`），且内置 `[role="slider"]` 带有 `aria-hidden="true"`，切换视图时会把滑杆标记 `aria-disabled="true"`。现改为按 `aria-valuemax`（`2` / `3` / `4`）识别档位，对 `0` 档在首次观测 `aria-valuenow="0"` 或被动读取低档属性时动态绑定；点击时优先按 `[data-reasoning-slider]` 内可见刻度 `[data-selected]` 的中心坐标点击。

## 2026-12-24：`simple` / `advanced` 改为互斥挂载导致 `model-options-missing`

`chatgpt-focus-ui-2026-12-24T02-55-32-429Z-31528-3.log` 连续 11 次读取在 `stage: "locate"`、`target: "root-menu"` 报 `model-options-missing`；用户实测探针日志 `chatgpt-model-settings-2026-12-24T03-00-14-585Z-33488.log` 确认 ChatGPT 将两个视图改为了互斥挂载：

- `data-model-picker-view="simple"`（`SNAP#3`、`#10`、`#13`、`#15`、`#19`、`#22`、`#23`、`#26`）：只挂载 `[data-model-picker-view-toggle]`（含 `[data-model-selection-label]`）、`[data-explicit-model]` 与 `[data-reasoning-slider]`，不再保留 `[data-model-picker-list]` 或 `[role="menuitemradio"]`。
- `data-model-picker-view="advanced"`（`SNAP#11`、`#20`）：只挂载 `[data-model-picker-list]`、`[role="menuitemradio"]` 与 `旧版模型` 子菜单入口，卸载了 `[data-model-picker-view-toggle]`、`[data-model-selection-label]` 和 `[data-reasoning-slider]`。
- 点选模型后会立即自动切回 `simple` 视图并卸载模型列表（`SNAP#13`、`#22`），因此同时影响 `read`、`model`、`effort` 三条链路以及选完模型后的回读确认。

现按视图挂载状态做局部更新、互不清空，并保留对旧版双轨同时挂载结构的兼容：

- `simple` 视图只更新滑块档位并缓存 `[data-model-selection-label]` 与 `[data-explicit-model]`，不清空已读模型列表；若简化标签能唯一匹配已缓存模型（或已知为当前内联默认预设 `data-explicit-model="false"`）则同步当前 `model`。
- `advanced` 视图只更新模型列表与 `旧版模型` 子菜单，不清空已读滑块档位；若主列表无勾选且未开子菜单，可沿用切视图前缓存的简化标签匹配。
- `read` / `model` 发现当前菜单未挂载模型列表时，先通过 `[data-model-picker-view-toggle]` 切换到 `advanced` 并等待首个可见 `[role="menuitemradio"]` 后再读取或选择；从显式模型切回未缓存的内联默认模型时，以菜单回到 `simple`、`data-explicit-model` 从 `true` 变为 `false` 且简化标签不再匹配其他显式模型作为确认依据。

## 用户验收

智能体只完成静态检查和 `npm run build`，不执行测试、启动 Electron 或访问真实页面。
以下离线测试由用户运行：

```powershell
node --test tests/focus-model-settings.test.mjs tests/focus-page.test.mjs
```

测试使用实际页面方法、原生输入派发器和 React 组件，配合合成 DOM/时钟，
覆盖隐藏模型轨道、三档强度、原生坐标缩放、单次输入、已有菜单保留、草稿保留、
未知/重复结构、跨会话失效、归属检查以及表单选中/禁用状态。
另覆盖按钮重建与短暂缺失、首次发送经过临时会话地址、任务结束保留设置、原生刷新失败保留设置、
专注组件重新挂载后避免重复读取，以及空闲/任务代次/历史导航后的会话隔离；这些回归测试未由智能体执行。

用户重启 `npm run dev` 后在 ChatGPT 专注页检查：

1. 顶部显示原网页的当前模型与强度，两项都可下拉选择。
2. 修改模型，切回原始视图核对单选项；修改强度并核对滑杆，再返回专注页检查同步。
3. 输入草稿后切换设置，确认草稿保留；任务运行时两项禁用。
4. 检查明暗主题与较窄聊天面板，刷新按钮能重新读取原网页设置。
5. 始终留在专注视图，连续新建对话：控件加载期间显示等待，之后自动显示模型与强度，无需切到原始视图。
   等待期间可以输入草稿；先发送第一条消息、再回到空闲时也不应重复打开菜单。

交付状态为“构建通过，等待测试”，日志结构实测不等于专注页切换链路已验收。
