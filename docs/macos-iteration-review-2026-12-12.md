# Web2Term macOS 迭代分析报告

2026 年 12 月 12 日 · 工作树 `mac` · HEAD `e5e5546` · `package.json` 版本 `0.1.264`

**建议先解决 7 项 P1，再把「项目工作台」作为 macOS 默认布局。** 本次按用户入口盘点了 18 个功能域，列出 14 项需处理的问题：7 项 P1、6 项 P2、1 项 P3。优先级依据是潜在影响和可恢复性，不代表线上发生频率。

- **先防止误操作和数据丢失（D01–D03、D05）。** 让用户能确认 SSH 目标，移除项目前看到会删除的本地说明，删除账号前看到受影响的定时计划，切换会话后取回未保存的草稿。
- **恢复 Mac 目录说明，纠正容易误判的结果（D04、D06、D07）。** 未分组会话应能编辑目录说明；代理设置要区分保存和生效；MySQL 查询要按列展示原值。
- **界面换代先验证一个问题：用户能否看懂一次执行？** 批准前要能指出机器和目录，执行后要能分别判断命令是否成功、原对话是否收到结果。三种布局用同一任务比较，首版只实现一种。

## 1. 范围和证据

本报告以 Mac 桌面用户能到达的入口为主，沿 React → preload/IPC → 主进程 → SQLite、网页分区或执行目标核对。后端、网站、Linux Agent、Windows 客户端列出与 Mac 的交界和产品约束。这里的“已接入”指工作树中存在实现路径。真实账号、真实主机、耗时、资源使用和签名后的安装体验，由用户验收。

盘点开始时已有 23 个已跟踪文件含未提交改动，另有 `src/main/project-rule-migration.ts` 尚未跟踪。项目说明附件和迁移项目约束按工作树中的在制功能评估。发布包中是否包含这些改动，需要对照发布提交。仓库截图标有 **v0.1.172**，其 Windows 路径和旧布局只用于理解界面沿革。当前界面结构以源码为准。[版本][pkg] · [会话入口][workspace] · [旧截图][screen]

## 2. 用户功能清单

| 功能域 | 用户能做什么 | macOS 上的条件与边界 | 实现入口 |
|---|---|---|---|
| 项目和会话 | 新建、重命名、按项目分组、移动、删除对话，绑定项目目录，恢复上次工作区 | 项目目录用于新建本机会话。移除项目后，会话回到「本电脑」，项目说明另有删除影响，见 D02 | [导航][nav] · [项目目录][projects] |
| 网页与视图 | 在原始网页、专注对话、本地会话摘要间切换，按需加载、释放未选中空闲会话的网页 | ChatGPT、DeepSeek、Gemini、Claude、AI Studio 有专注入口。摘要依赖本地已采集的内容。原始网页承担登录及原生操作 | [视图][views] · [适配器][platforms] |
| 平台和账号 | 管理隔离账号、标记额度、切换账号，保留各账号的会话位置。通过设置导入受支持的网页登录资料 | 五个平台均有账号登记与独立分区路径。每站登录及导入方式需分别验收。Web2Term 后端账号另管设备、同步和反馈 | [账号配置][accounts] · [账号选择][picker] · [登录导入][loginimport] |
| 对话和富内容 | 模型/思考设置、流式回答、思考过程、搜索、附件和粘贴图片、代码、数学公式、Mermaid、HTML 沙箱预览 | 各站控件不同。ChatGPT 另有已发消息编辑、引用、文件预览和原生交互卡。Gemini 区分任务/对话，DeepSeek 有深度思考/搜索，AI Studio 有临时会话 | [专注对话][focus] · [模型能力][focuscaps] · [HTML 预览][htmlprev] |
| ChatGPT Dot、侧边聊天与追问 | Dot 可打开已有会话、处理原生确认卡。侧边聊天与选区追问可转入独立上下文 | Dot 与普通 ChatGPT 的新建、网页停止和编辑能力不同。边聊使用独立页面，原终端任务仍有自己的归属 | [Dot 与侧聊说明][dotdoc] · [侧聊实现][sidechat] |
| 发送和上下文 | 用户消息、工具结果、定时投递按队列发送，可处理草稿与未确认项。`//` 提供压缩、导出交接文档、换有额度的账号继续工作 | 回传需核对平台、账号与对话。临时网页和 Dot 有独立限制。界面区分待发、发送中、需核对和已投递 | [发送队列][queue] · [交接][compact] · [技能列表][skills] |
| 本机命令与执行控制 | 手动逐条运行，或自动执行、暂停、恢复、结束，查看输出、退出码、目录、历史指令、澄清问题和任务进度 | Mac 主终端使用持久的非交互登录 zsh，命令从空标准输入读取。额外终端独立。结束本轮、停止后台进程、取消投递是三个操作 | [本机 Shell][shell] · [执行器][runner] · [任务控制][control] |
| SSH、SFTP 与传输 | 连接/重连、手动交互通道和模型执行通道、附加 PTY、目录浏览、上传下载/取消、PDF 预览、远端文本编辑 | 编辑器支持不超过 1 MiB 的 UTF-8 文本。写入前核对内容和部分元数据，经服务器支持的原子替换保存。主机身份见 D01 | [SSH][ssh] · [文件保存][sshwrite] · [编辑器][sshedit] |
| Web2Term 设备 | 登录自建或默认后端、列出/重命名设备、连接在线设备、开额外终端、查看连接状态 | Mac 是连接方。Linux Agent 提供远端 PTY，Windows 可选择作为 PowerShell 设备服务端。该通路接入命令与后台任务，文件面板、`read_files` 和 Git 面板有明确限制 | [设备入口][devices] · [远端终端][devicepty] · [Linux Agent][agent] |
| AI 读取文件 | 在本机或 SSH 读取指定文件快照，作为完整附件回传，并以执行时的机器/目录归属处理重试 | 每批 1–3 个非空普通文件，单个 20 MiB、合计 25 MiB。真实上传受网站类型和额度限制。要向用户显示接收附件的模型账号 | [文件读取][fileaccess] · [工具接线][filewire] |
| 项目补充说明和同步 | 在控制面板编辑 Markdown、预览、保存、上传关联账号、导入、处理同步冲突。项目内共享，未分组时按机器/目录存储 | Mac 项目说明附件按版本提供给模型。在制的「迁移项目约束」限绑定本地目录的 Mac 项目，可按原文行选择、标记出处、确认冲突。D02/D04/D05 涉及这些数据 | [说明编辑][notesui] · [规则迁移][rules] · [迁移入口][ruleentry] |
| Git 查阅、提交审查和修复 | Git 工具窗查分支、历史、文件与统一/并排 diff。专注对话可审查本机提交、查看依据、追问、明确指定发现进行修复 | 工具窗读取本机或 SSH 仓库。提交审查/批准修复使用本机仓库，有基线核对。两者权限和效果需在界面区分 | [Git 读取][gitread] · [审查与修复][review] |
| GitHub 仓库 | 用本机 `gh` 检测登录、协助登录、退出、搜索、筛选、排序、选择目的目录并克隆、查看进度 | GitHub 身份和克隆目录在客户端机器上。AI 协助登录有本机终端及提示词条件 | [仓库面板][ghpane] · [克隆][ghclone] |
| 后台进程、定时任务、通知 | 后台进程可查看 PID、就绪状态、stdout/stderr、退出码，单独停止。定时计划支持间隔和带时区的 Cron，可启停、编辑、立即运行、看投递记录。任务可发系统通知或 QQ 邮件 | 睡眠/退出影响准点投递，恢复后合并错过的周期。「已投递」只说明消息已发。SMTP 接受和收件箱到达是两个观察点，发信始终从客户端发起 | [后台面板][bgpane] · [计划][scheduler] · [邮件][mail] · [系统通知][notify] |
| MySQL、Redis、Nacos | MySQL 查数据与 DDL、改字段、按主键删行、建删表、执行单条 SQL、导出结构。Redis 分页只读浏览各类键、TTL。Nacos 在独立网页打开控制台 | 三项均从客户端电脑联网。SSH 会话中的 `127.0.0.1` 对这些工具仍是 Mac。MySQL 写操作直接生效，200 行是自由 SQL 结果的显示上限 | [工具能力][toolbox] · [MySQL][mysql] · [Redis][redis] · [Nacos][nacos] |
| 设置、账号及诊断 | 搜索七个设置页，选择主题、头像、默认平台/视图、启动加载策略。分开配置网页、Web2Term、SSH、更新代理，管理邮箱与设备，导出近期日志 | 模型网站登录与后端登录独立。本机/SSH 核心流程可在后端退出状态下使用。代理应用结果和日志完整性见 D06、D11 | [设置搜索][settings] · [代理界面][proxyui] · [导出][logs] |
| 服务和管理 | 版本说明、已读标记、反馈及处理进度。管理员可处理反馈、维护版本说明、管理用户/会话和查看设备与统计。服务端提供设备路由、账号说明同步和发布说明 MCP | 后端鉴权和部署、管理员服务、Linux 守护进程仅盘点接口与客户端依赖。对生产可用性尚缺部署日志 | [后台接口][server] · [管理 UI][admin] · [发布说明 MCP][mcp] |
| 分发与平台专属能力 | 桌面端检查更新，网站提供下载及安装指引。Mac 从浏览器下载 DMG 并手动覆盖。Windows 另有安装内更新、便携 ZIP 和本机远程终端 | Mac 发布目标为 Apple Silicon，配置为 ad-hoc 签名、公证关闭。Computer Use 的点击、截图、接管与急停属于 Windows x64 本机能力。Mac 新版优先展示可用操作 | [打包配置][pack] · [更新][updater] · [平台门槛][cu] · [网站][site] |

## 3. 建议登记的缺陷

下列 14 项来自当前工作树。P1 表示优先保护数据、身份或结果正确性，以及恢复明确不可用的主功能。P2 表示在对应功能迭代中修复。P3 表示可随界面或文案发布修正。“条件触发”说明在哪种输入、系统错误或并发变化下会走到该分支，并不表示已经在真机观察到一次故障。

| 编号 / 优先级 | 入口与触发条件 | 源码能说明的后果 | 建议改动与验收 |
|---|---|---|---|
| D01 · P1 | SSH 首次连接、保存主机后重连 | 当前连接流程没有让用户确认首次连接的主机身份，也没有提供身份发生变化时的核对提示。保存了主机配置不等于已确认主机身份。[连接流程][ssh] | 在产品中区分首次确认、已确认、需重新核对。验收时覆盖已有主机记录、手动连接和自动重连；身份变化时应暂停并提示核对。 |
| D02 · P1 | 侧栏「移除项目」，项目含只保存在本地的补充说明 | 确认框只说会话会保留。事务同时删除项目行中的说明正文和本地账号关联。只存本地的规则会随之丢失。已同步的远端副本是另一份数据。[确认框][delprojectui] · [存储事务][delproject] | 有正文或关联时在确认页说明实际影响，提供复制/导出正文的入口。用空项目、有私有说明、有同步关联三个副本验收，检查会话、正文、关联分别如何处理。 |
| D03 · P1 | 专注对话 → 删除模型账号 | 弹窗承诺清除本地登录态。分区清理用 `allSettled`，未检查各项失败。主进程先移除账号，还会删除该账号的定时计划。用户可能得到成功结果，却留有未清理数据，或事后才发现计划消失。[确认文案][delaccountui] · [清理][cleardata] · [删除顺序][delaccount] · [计划删除][delsched] | 确认时列出受影响的计划数。标识并保存清理未完成的状态，确保仍能完成清理。以替身分区分别模拟成功和拒绝，验收界面回执及其他账号的计划不受影响。 |
| D04 · P1 | 「本电脑」→ 本地会话 → 控制 → 补充说明 | 普通 Mac 目录如 `/Users/demo/work` 以 `local` 传入，只有 `ssh` 分支接受 POSIX 绝对路径。返回的目录键为空，编辑器持续显示「目录确定后即可编辑」。有项目 ID 的会话走另一条可编辑路径。旧目录说明继承也调用该函数。[调用方][notescall] · [目录键][noteskey] · [编辑条件][canedit] · [继承][inherit] | 为本机 POSIX 路径建立稳定的键。覆盖根目录、尾斜杠、含空格路径和大小写，复查 Windows 盘符/UNC、SSH POSIX，以及已保存与明确清空的项目说明。 |
| D05 · P1 | 在项目说明中输入尚未保存的文本，随后从左侧打开另一会话 | 草稿只放在当前 `App` 状态。会话 ID 变化会卸载该组件，侧栏直接切会话。在同一个组件内切换说明归属也会以新正文替换草稿。用户回到原会话时先前的输入丢失。[侧栏打开][switchrow] · [组件重建][workspace] · [草稿更新][notesdraft] | 按说明归属保留草稿，或在离开前让用户选择保存、放弃或取消切换。验收跨项目的 A 编辑 → B → A，检查原草稿仍可恢复且从未写到 B。 |
| D06 · P1 | 设置 → 网络代理 → 保存网页代理或更新代理，底层应用配置失败 | 网页分区失败仅告警，随后仍保存配置并刷新页面。更新代理先持久化，再在应用函数内捕获错误。两条路径均可令 UI 显示「已保存」。部分分区可能仍采用原路由。[网页分区][embedproxy] · [设置写入][proxysave] · [更新代理][updateproxy] · [UI 回执][proxyok] | 区分「已保存」与「已生效」。将底层错误和受影响分区返回给界面，明确部分应用的结果。验收单分区失败、多账号部分失败、恢复后成功，以及现有任务阻止改网页代理。 |
| D07 · P1 | 工具箱 → MySQL → 自由 SQL，结果中有同名列 | 自由查询取对象行，并按 `record[column]` 渲染每一列。两列同名时共享一个对象键，界面可把右列的值显示两次，查询本身仍显示成功。[查询与取值][mysql] · [本机驱动解析][mysqlparser] | 自由查询按列下标取值，保留原列名与字段类型。用户用 `SELECT 1 AS n, 2 AS n` 验收，应看到 `1`、`2` 两列，再检查普通 `SELECT`、空结果以及写语句的影响行数。 |
| D08 · P2 | 同一项目说明正在编辑，后台迁移或其他写入先发布新版本 | 推送会保留用户正在输入的草稿，同时更新当前快照。普通手工保存只在「从账号导入」时才带预期正文，其他情况下可以把旧草稿直接覆盖到新的已保存说明上。[接收推送][notesdraft] · [手工保存][notessave] · [写前核对][notescheck] | 草稿保留开始编辑时的版本，保存前比对。验收先保存新版 B，再提交基于 A 的草稿时出现冲突，用户能查看两份内容。 |
| D09 · P2 | Git 面板打开尚无首次提交的新仓库 | 状态可以列出文件，差异与统计固定比较 `HEAD`。首次提交前没有这个基线，diff 直接抛错，用户看得到文件却打不开首批改动。[Git 统计][gitstats] · [Git diff][gitdiff] · [文件面板][gitview] | 识别首次提交前的仓库，分别展示暂存和未跟踪文件。验收无提交、已有提交、非仓库三个状态，保留真实权限和 Git 错误。 |
| D10 · P2 | Git 面板打开大文本补丁，或读取未跟踪文件失败 | 已跟踪的大补丁按字符串长度切掉后半段，再用剩余部分计算 diff 详情，返回值无截断标记。另一路径中，未跟踪文件读取失败转为空串，当 `git diff` 为空时会显示「没有可显示的差异」。[差异合成][gitdiff] · [截断][gitcut] · [渲染][gitdisplay] | 区分完整、已截断、读取失败和确实无变化。验收大补丁尾部、不可读的未跟踪文件、真正的空文件。局部统计要标明范围。 |
| D11 · P2 | 设置 → 导出诊断日志，某个应该可读的来源目录或文件读失败 | `readdir`、`stat`、`readFile` 的错误被忽略，仍返回 `saved` 和成功读取的数量。支持人员无法从包或界面分辨「没有日志」和「日志没读出来」。[收集器][logs] · [导出回执][logreturn] | 区分可选日志目录尚未创建和访问失败。将缺失来源/失败数写入清单并提示部分导出。验收正常、无日志、一个来源拒绝读取三种结果。 |
| D12 · P2 | 本机 `read_files` 请求一个合法 POSIX 文件名，例如 `notes:meeting.md` | 本机路径校验无条件套用 Windows 备用数据流规则，冒号后跟普通字符就拒绝，文件快照阶段无法开始。SSH POSIX 分支另行处理。[路径检查][fileaccess] · [读取入口][filewire] | 只在 Windows 路径方言用这一规则。用 Mac 普通文件、Windows 受限路径、SSH 相对路径分别验收。 |
| D13 · P2 | 用户依 README / 历史能力差距文档决定下一轮做什么 | README 的 AI Studio 多账号、交接、附件等标成空缺，当前工作树已登记账号分区、附件和压缩路径。README 还说后台面板不能停止进程，但 UI 和主进程已实现按任务停止。照文档排期会重复开发，也可能误以为后台进程无法停止。[能力表][matrix] · [账号][accounts] · [附件][filecaps] · [交接][compactcap] · [后台说明][bgdoc] · [停止按钮][bgstop] | 按「已接入、用户实测通过、条件限制」分列，用发布提交复核 README、官网和历史差距清单。后台文案明确区分「结束本轮」与「停止这个进程」。 |
| D14 · P3 | Mac 设置里的更新代理、SSH 文本编辑器的保存提示 | 设置说代理用于检查与下载。Mac 只通过应用分区查版本，DMG 下载交给外部浏览器。SSH 编辑器已接受 `metaKey`，按钮和页脚仍只显示 `Ctrl+S`。[更新文案][updateui] · [浏览器下载][macdownload] · [编辑器][sshedit] | Mac 文案改为「检查更新使用应用代理，DMG 由浏览器下载」，按钮说明显示 `⌘S`。验收 Mac 手动下载和两平台的按键提示。 |

## 4. 仍需要使用者提供的证据

| 场景 | 当前能判断什么 | 什么结果会改变排期 |
|---|---|---|
| 五个平台的登录、附件、流式读回及 Dot | 有站点适配和平台开关。静态代码无法说明生产页面今天是否仍匹配 | 每站用一个临时会话，记录手动运行一条只读命令的原网页回执、会话归属、退出码。出现串号、重复执行或错误地报成功时，优先于换肤修复 |
| Mac 睡眠唤醒、页面忙和网络切换 | 有唤醒钩子、计划投递记录和发送队列 | 同一计划错过多个周期后，只应按合并策略投递一次。草稿占用时应有等待原因。结果不明时应引导核对原对话。保留时间线与任务 ID |
| SSH/SFTP 和设备服务 | SFTP 已实现摘要对比和原子替换。其最终摘要复核与重命名是两次服务器操作，缺少跨客户端原子比较并交换的保证 | 用用户控制的副本验证双人编辑、断线、服务器不支持替换时的提示与草稿去向。设备端另验掉线恢复、名额占用、重新连接原设备 |
| 大查询、长任务和内存 | 自由 SQL 等完整结果到达主进程后才裁成 200 行。Git 未跟踪文件也会整份读取。本轮没有基于真实工作负载的资源数字 | 用固定数据集记录查询规模、主进程内存峰值和输入响应。若工具会拖慢聊天，再优先做有界读取。数据库写语义需保持原约定 |
| 在制项目规则迁移 | 工作树有按行引用、版本核对、冲突确认和本地回执 | 在有测试规则的项目核对首次追加、冲突保留/替换、源文件中途变化、项目切换、未保存草稿及最后一条回执。以用户的原对话和本地正文作为依据 |
| macOS 安装与辅助功能 | Mac 包及最低窗口尺寸有配置。窗口化网页、原生菜单、键盘焦点与读屏体验需要实际使用 | 用打包的 arm64 应用验首次打开和覆盖安装。用键盘走完确认、取消和回到输入框，用 VoiceOver 辨认运行目标与回传状态。记录最先卡住的一步 |

仓库有 164 个 `*.test.mjs` 文件。Mac 终端、SSH 编辑、发送队列、计划、Git 和项目说明均有用户可运行的用例。上述计数只表示盘点时存在的文件数。可优先复用 `tests/macos-terminal.test.mjs`、`tests/project-terminal-notes.test.mjs`、`tests/claude-accounts.test.mjs`、`tests/git-reader.test.mjs`、`tests/ai-outbound-queue.test.mjs` 和 `tests/scheduled-tasks.test.mjs`。网页登录与附件使用已有 `tools/diag/` 中对应站点的用户驱动探针，提交必要的脱敏关键行即可。

## 5. UI 换代决策

当前 Mac 主窗口默认 1440 × 900，最小 1040 × 620。左栏管理项目/对话，顶部同时选择模型和视图，右栏叠放控制、终端、工具箱和可添加页签。机器、目录、执行模式、命令、结果回传属于同一次用户决定，却位于不同区域。右侧还有补充说明编辑和工具提示词管理。这里最值得改变的是**在点「运行」的位置就能看到目标主机、目录和命令，随后能在原处区分退出码与回传回执**。[窗口][window] · [视图选择][views] · [右栏][tabs] · [执行控制][control]

| 原型 | 布局与交互 | 适用人群 | 代价和取舍 |
|---|---|---|---|
| **项目工作台** | 左侧项目与本机/SSH 对话，中间阅读，右侧检查器汇集运行目标、命令、退出码及回传。点一次即可从对话进入执行 | 日常开发、多个项目间切换、新用户 | 与现有区域最接近。宽度不足时检查器收成按需展开的面板，主机和执行模式留在动作旁。推荐先落地 |
| **终端控制台** | 顶部切目标，终端输出占主区域，以紧凑的命令记录为中心，对话和回传状态置于命令旁 | 高频 SSH、查故障、连续查看输出的人 | 核对命令和错误最快，长文阅读空间少。适合做工作台的终端视图布局 |
| **任务手记** | 以单栏任务叙述为中心，按顺序展示目标、动作与结果，命令回执可展开，边栏保留机器与目录 | 长任务、交接、代码审查和回顾 | 阅读顺序清楚，多终端并排对照较弱。适合先用于专注对话，保留一键查看完整终端 |

三个原型使用同一模拟任务“核对发布前的改动”。选择本机或 SSH，点击「运行一次」，查看 `git status --short --branch` 的示例输出，再点「模拟回执缺失」。此时 `exit 0` 仍成立，但无法确认原对话是否收到结果。也可在执行前后结束本轮。各目标独立保留演示进度，不连接真实主机、不执行命令、不发送消息。

建议在接入桌面应用后，以 **1040 × 620 和 1440 × 900** 两个窗口尺寸评审。让使用者完成四件事：指出将运行命令的机器和目录，批准一次命令，判断输出有没有回到原对话，找回完整终端。记录误选主机、错判回传和找不到入口的次数。只要有人把「命令成功」误读为「原对话已收到」，或误认运行主机，就先调整状态提示和操作位置，再决定默认布局。

## 6. 迭代顺序与验收门槛

| 顺序 | 建议交付 | 达到什么状态再推进 |
|---|---|---|
| 第一批 · 用户数据和连接 | 优先 D01–D06，把项目删除、账号清理、草稿和代理故障的回执做准确。D07 的 MySQL 结果修复可独立交付 | 用测试项目、替身分区和只读查询验证相应缺陷行。用户能分清哪些数据会删除、哪些配置已生效，也能回到原草稿 |
| 第二批 · 新工作台首屏 | 先接项目导航、对话正文、目标与执行检查器。复用已有会话归属、发送队列和任务状态。在同一轮中覆盖手动、自动、暂停与未知回执 | 两个窗口尺寸、键盘及明暗外观均能走完手动闭环。切换本机/SSH 后绝不沿用上一个会话的待运行项。覆盖原始网页、弹窗、文件预览的遮挡和焦点返回 |
| 第三批 · 工具与说明 | 按功能域修 D08–D14。后台停止、计划投递、附件与账号能力以同一份发布矩阵更新。根据首轮任务比较决定是否加入终端控制台或任务手记布局 | 用户运行与功能相符的现有回归、必要的补充用例及真机流程。发布范围只写已验收的平台与条件 |

实现时可以从现有 `WorkspaceApp`、会话 `App` 和 `FocusChatView` 拆出“执行目标摘要”和“命令回执”两个视图组件。当前会话 `App.tsx` 有 3,753 行，`session-runtime.ts` 有 5,897 行，页面注入脚本有 10,338 行。三者已有投递、归属和原生网页可见性逻辑。第一批 UI 改动限制在展示与入口，可减少同时修改网页适配和终端协议带来的回归面。[会话界面][tabs] · [原始网页可见性][visibility] · [队列][queue]

本次交付采用源码走查、已有素材核对和独立模拟原型。项目运行、构建与功能测试均未执行。真实登录、远程连接、邮件送达、性能数字以及新版可用性仍待用户验收。

[pkg]: /Users/query/Documents/web2term/package.json
[workspace]: /Users/query/Documents/web2term/src/renderer/src/WorkspaceApp.tsx:465
[screen]: /Users/query/Documents/web2term/docs/screenshots/workspace.png
[nav]: /Users/query/Documents/web2term/src/renderer/src/components/WorkspaceNavigation.tsx:98
[projects]: /Users/query/Documents/web2term/src/main/workspace-projects.ts:27
[views]: /Users/query/Documents/web2term/src/renderer/src/App.tsx:2391
[platforms]: /Users/query/Documents/web2term/src/shared/platforms.ts:1717
[accounts]: /Users/query/Documents/web2term/src/main/platform-accounts.ts:35
[picker]: /Users/query/Documents/web2term/src/renderer/src/components/FocusChatView.tsx:1560
[loginimport]: /Users/query/Documents/web2term/src/main/session-import.ts
[focus]: /Users/query/Documents/web2term/src/renderer/src/components/FocusChatView.tsx:690
[focuscaps]: /Users/query/Documents/web2term/src/shared/focus-chat.ts:18
[htmlprev]: /Users/query/Documents/web2term/src/main/focus-html-preview.ts
[dotdoc]: /Users/query/Documents/web2term/README.md:48
[sidechat]: /Users/query/Documents/web2term/src/main/question-chat.ts
[queue]: /Users/query/Documents/web2term/src/main/ai-outbound-queue.ts:104
[compact]: /Users/query/Documents/web2term/src/main/conversation-compaction.ts
[skills]: /Users/query/Documents/web2term/src/shared/focus-skills.ts:15
[shell]: /Users/query/Documents/web2term/src/main/posix-shell.ts:6
[runner]: /Users/query/Documents/web2term/src/main/commands.ts:429
[control]: /Users/query/Documents/web2term/src/renderer/src/App.tsx:2612
[ssh]: /Users/query/Documents/web2term/src/main/ssh.ts:311
[sshwrite]: /Users/query/Documents/web2term/src/main/ssh-file-edit.ts:89
[sshedit]: /Users/query/Documents/web2term/src/renderer/src/components/SshFileEditor.tsx:90
[devices]: /Users/query/Documents/web2term/src/renderer/src/components/Web2termDeviceDialog.tsx
[devicepty]: /Users/query/Documents/web2term/src/main/web2term-shell.ts
[agent]: /Users/query/Documents/web2term/agents/linux/README.md
[fileaccess]: /Users/query/Documents/web2term/src/main/file-access.ts:58
[filewire]: /Users/query/Documents/web2term/src/main/session-runtime.ts:889
[notesui]: /Users/query/Documents/web2term/src/renderer/src/components/TerminalNotesPanel.tsx:129
[rules]: /Users/query/Documents/web2term/src/main/project-rule-migration.ts:101
[ruleentry]: /Users/query/Documents/web2term/src/main/session-runtime.ts:2330
[gitread]: /Users/query/Documents/web2term/src/main/git.ts:265
[review]: /Users/query/Documents/web2term/src/main/focus-review.ts:385
[ghpane]: /Users/query/Documents/web2term/src/renderer/src/components/GithubRepositoriesPane.tsx
[ghclone]: /Users/query/Documents/web2term/src/main/github-clone.ts
[bgpane]: /Users/query/Documents/web2term/src/renderer/src/components/BackgroundTasksPane.tsx:95
[scheduler]: /Users/query/Documents/web2term/src/main/scheduled-tasks.ts
[mail]: /Users/query/Documents/web2term/src/main/mail-notifications.ts
[notify]: /Users/query/Documents/web2term/src/main/desktop-notifications.ts:30
[toolbox]: /Users/query/Documents/web2term/src/shared/toolbox.ts:4
[mysql]: /Users/query/Documents/web2term/src/main/session-runtime.ts:5176
[redis]: /Users/query/Documents/web2term/src/main/redis-reader.ts
[nacos]: /Users/query/Documents/web2term/src/main/nacos-view.ts
[settings]: /Users/query/Documents/web2term/src/renderer/src/components/settings/settings-search.ts:12
[proxyui]: /Users/query/Documents/web2term/src/renderer/src/components/settings/ProxySection.tsx
[logs]: /Users/query/Documents/web2term/src/main/log-export.ts:56
[server]: /Users/query/Documents/web2term/backend/internal/httpapi/server.go:88
[admin]: /Users/query/Documents/web2term/src/renderer/src/components/admin/AdminApp.tsx
[mcp]: /Users/query/Documents/web2term/backend/mcp/README.md
[pack]: /Users/query/Documents/web2term/electron-builder.yml
[updater]: /Users/query/Documents/web2term/src/main/updater.ts:104
[cu]: /Users/query/Documents/web2term/src/shared/computer-use.ts:236
[site]: /Users/query/Documents/web2term/website/app/site-config.ts
[delprojectui]: /Users/query/Documents/web2term/src/renderer/src/WorkspaceApp.tsx:600
[delproject]: /Users/query/Documents/web2term/src/main/db.ts:1993
[delaccountui]: /Users/query/Documents/web2term/src/renderer/src/components/PlatformAccountPicker.tsx:104
[cleardata]: /Users/query/Documents/web2term/src/main/platform-accounts.ts:130
[delaccount]: /Users/query/Documents/web2term/src/main/index.ts:1744
[delsched]: /Users/query/Documents/web2term/src/main/scheduled-tasks.ts:184
[notescall]: /Users/query/Documents/web2term/src/main/session-runtime.ts:4799
[noteskey]: /Users/query/Documents/web2term/src/main/terminal-notes.ts:27
[canedit]: /Users/query/Documents/web2term/src/shared/types.ts:2198
[inherit]: /Users/query/Documents/web2term/src/main/db.ts:1978
[switchrow]: /Users/query/Documents/web2term/src/renderer/src/components/WorkspaceNavigation.tsx:110
[notesdraft]: /Users/query/Documents/web2term/src/renderer/src/App.tsx:1953
[embedproxy]: /Users/query/Documents/web2term/src/main/index.ts:850
[proxysave]: /Users/query/Documents/web2term/src/main/index.ts:2517
[updateproxy]: /Users/query/Documents/web2term/src/main/updater.ts:50
[proxyok]: /Users/query/Documents/web2term/src/renderer/src/components/settings/ProxySection.tsx:62
[mysqlparser]: /Users/query/Documents/web2term/node_modules/mysql2/lib/parsers/text_parser.js:184
[notessave]: /Users/query/Documents/web2term/src/renderer/src/App.tsx:1997
[notescheck]: /Users/query/Documents/web2term/src/main/session-runtime.ts:4855
[gitstats]: /Users/query/Documents/web2term/src/main/git.ts:277
[gitdiff]: /Users/query/Documents/web2term/src/main/git.ts:361
[gitview]: /Users/query/Documents/web2term/src/renderer/src/components/GitFilesView.tsx:280
[gitcut]: /Users/query/Documents/web2term/src/main/git.ts:391
[gitdisplay]: /Users/query/Documents/web2term/src/renderer/src/components/GitFilesView.tsx:137
[logreturn]: /Users/query/Documents/web2term/src/main/index.ts:2696
[matrix]: /Users/query/Documents/web2term/README.md:93
[filecaps]: /Users/query/Documents/web2term/src/shared/types.ts:1171
[compactcap]: /Users/query/Documents/web2term/src/shared/conversation-compaction.ts:55
[bgdoc]: /Users/query/Documents/web2term/README.md:206
[bgstop]: /Users/query/Documents/web2term/src/renderer/src/components/BackgroundTasksPane.tsx:172
[updateui]: /Users/query/Documents/web2term/src/renderer/src/components/settings/UpdatesSection.tsx:77
[macdownload]: /Users/query/Documents/web2term/src/main/updater.ts:151
[window]: /Users/query/Documents/web2term/src/main/index.ts:1292
[tabs]: /Users/query/Documents/web2term/src/renderer/src/App.tsx:1014
[visibility]: /Users/query/Documents/web2term/src/renderer/src/App.tsx:1902
