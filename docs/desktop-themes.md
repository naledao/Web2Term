# 桌面端外观主题

用户保存的是 `mac.palette`，可以是指定配色或 `system`。主进程负责解析系统明暗和同步窗口设置。工作区、管理窗口和更新说明文档都接收确定的配色。

| 信息 | 所在位置 | 用途 |
| --- | --- | --- |
| 配色 ID、名称、顺序、明暗 | [shared/mac-appearance.ts](../src/shared/mac-appearance.ts) | 主题选择器、设置搜索、跟随系统和窗口同步 |
| 配色、文字、交互和状态色 | [mac-palette.css](../src/renderer/src/assets/mac-palette.css) | 工作区、管理窗口、更新说明和预览卡片共享 |
| 材质、字号和透明度 | [mac-appearance.css](../src/renderer/src/assets/mac-appearance.css) | 工作区及可读性偏好 |
| 编辑器颜色和语法高亮 | [editor-theme.ts](../src/renderer/src/components/editor-theme.ts) | SQL、JSON、完整指令和 SSH 文件编辑器 |

## 新组件如何跟随主题

组件从最近的主题根节点继承 CSS 变量。根节点的 `data-palette` 确定具体颜色，`data-theme` 用于原生控件、明暗模式和只支持两种模式的第三方库。Mist 切到 Forge 时两者都是浅色，只有 `data-palette` 变化。不要只依赖 `theme` 重新计算组件颜色。

- 背景用 `--bg`、`--bg-elevated`、`--bg-chrome`，正文和辅助说明用 `--text`、`--text-muted`。
- 实心主按钮用 `--accent` 和 `--on-accent`，选中项用 `--accent-soft` 和 `--accent`。状态色用 `--ok`、`--busy`、`--danger` 及各自的浅底色和边框色。
- SVG 线条和填充可以用 `currentColor`。例如 [SSH 任务管理器](../src/renderer/src/components/SshTaskManager.css) 让 CPU、内存、GPU 和显存分别使用主色、辅助色、成功色和忙碌色。切换配色无需重建图表或重启采样。
- 弹窗和菜单挂到工作区内的容器。需要脱离滚动区时使用工作区根节点。独立窗口和独立文档要引入共享样式并设置两个属性。
- 需要覆盖原始网页或由主进程发起的确认，使用 [AppDialogs.show](../src/main/app-dialog.ts)。该窗口复用配色，独立于内嵌网页。按钮按取消、确认、可选的第三个操作排列。窗口关闭、Esc、加载失败和请求中止都返回取消。系统文件选择器和保存对话框仍由操作系统提供。
- 新增配色时，在 `MAC_PALETTE_INFO` 注册，并在 `mac-palette.css` 补齐对应变量。预览卡片复用同一套变量。

## 检查方法

开发和构建中的 [PostCSS 检查](../build/palette-css.ts) 会指出渲染端 CSS 中常见的固定色值。它跳过配色定义、挂载前的根节点默认色、独立悬浮层、遮罩、阴影和 HTML 文件预览的白底。它不分析 TSX 内联颜色、外部库或运行时样式优先级。

可手动运行 `npm run test:theme` 检查注册表、系统配色解析、任务管理器曲线绑定、CSS 规则、弹窗和 SSH 指纹确认。实际界面由用户运行 `npm run dev` 后检查。

1. 打开 SSH 任务管理器并等待出现采样，依次切换 Mist → Forge、Orbit → Pulse 和 Forge → Orbit。确认曲线和数值标记一起变色，已有历史仍保留。有 GPU 的主机还可检查显存曲线。
2. 检查工具窗口、编辑器的选区和行号、按钮悬停和错误提示。对会阻止切换主题的模态弹窗，分别在不同主题下打开检查。
3. 查看已打开的管理窗口，检查降低透明度、放大文字和跟随系统外观。重启后确认保留原偏好。
4. 在未保存修改的管理窗口尝试关闭，选择继续编辑应保留草稿。首次连接 SSH 主机时，确认指纹可复制，按 Esc 后再次连接仍需核对。
