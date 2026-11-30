# Claude 思考过程 · 结构采集

用于在真实 `claude.ai` 会话中采集思考块（含流式思考中、完成态展开/收起、思考步骤内层标签）和正文 `.standard-markdown` 的实际 DOM 结构，为 `src/shared/platforms.ts` 的 `CLAUDE_PAGE.focus` 补充准确的选择器与展示方式。

由用户运行并手动操作，智能体只读日志。**无需截图。**

## 操作步骤

1. 先完全退出正在运行的 Web2Term（含系统托盘图标），避免共用资料目录导致锁冲突。
2. 在项目根目录的 PowerShell 运行：

```powershell
Set-Location 'C:\codes\gpt-web-to-codex-terminal'
.\node_modules\electron\dist\electron.exe .\tools\diag\claude-thinking-probe.cjs
```

3. 启动时会弹出**账号分区选择框**（如未通过 `PROBE_PARTITION` 指定）：
   - 若 Web2Term 中已有其他 Claude 账号（`persist:claude-<ID>`），可直接点选对应账号；
   - 若想临时登录另一个号而不覆盖默认账号，可选**「新建独立登录分区（persist:claude-probe-alt）」**并手动登录。
4. 登录并进入页面后，请覆盖**实时流式思考**（关键）：
   1. 确认底部模型设置已开启思考 / Extended thinking / 较高 Effort，新建对话并发送一条需要思考的问题，例如：
      `请先思考再回答：一个三位数，各位数字之和是 15，百位比个位大 3，十位是个位的 2 倍，求这个数。`
   2. **思考与回答流式输出期间不要点击页面**，让日志完整记录 `data-is-streaming="true"` 下的状态切换、思考标题与面板挂载情况。
   3. 等回答彻底停止生成后再等 3 秒。
   4. 然后点一次思考标题切换展开/收起，等 3 秒；若展开后里面还有子步骤行，也点开其中一个等 3 秒，再收起等 3 秒（必要时可按 `F8` 手动补充采集）。
5. 直接关闭窗口。终端会打印日志路径，将该路径发给智能体即可。

## 常用环境变量

- `PROBE_PROXY`：默认 `http://127.0.0.1:7897`；直连可设 `$env:PROBE_PROXY = 'direct'`。
- `PROBE_PARTITION`：跳过启动弹窗，直接指定分区（如 `persist:claude`、`persist:claude-probe-alt` 或 `persist:claude-<uuid>`）。
- `PROBE_START_URL`：直接打开某个已有 `https://claude.ai/chat/<id>` 会话（只接受同源 URL）。
- `PROBE_USER_DATA` / `PROBE_LOG_DIR`：分别覆盖用户数据目录与日志输出目录。

## 数据边界

- 探针只在隔离世界 `1001` 只读采样，不点击、不输入、不发送消息。
- 不读取或记录对话正文、思考文本、草稿内容、Cookie、存储、账号备注或网络请求/响应体。
- 只原样保留固定界面短语（如 `Thinking`、`Thought for 6m 3s`、`Show more`），其余文本与模型思考标题均脱敏为字数长度（`[text chars=N]`）；会话 ID 替换为摘要。
- 日志通过 `fs.appendFileSync` 同步写入 `%TEMP%\gpt-login-diag\claude-thinking-<timestamp>-<pid>.log`（不落仓库），启动时用 `vm.Script` 校验注入脚本语法。
