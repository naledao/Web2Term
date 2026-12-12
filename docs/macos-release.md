# macOS 独立发版指南

Mac 维护者负责提交代码和提请发版，发布负责人从 [手动发布工作流](../.github/workflows/publish-macos.yml) 选择审核过的提交。普通推送和 Issue 事件都不会启动这个工作流。

| 平台 | 版本来源 | GitHub Release | 下载与更新 |
| --- | --- | --- | --- |
| Windows 安装版、便携版和 Linux Agent | `main` 自动递增 | `vX.Y.Z`，占用 Latest | 原有安装包、ZIP 和 Linux 下载地址 |
| macOS Apple Silicon | 发布负责人选定的新版本 | `mac-vX.Y.Z`，独立正式版 | 只从该标签下载 `Web2Term.dmg` |

版本号只在同一平台内比较。例如 Windows 仍为 `v0.1.265` 时，Mac 可以先后发布 `mac-v0.2.0` 和 `mac-v0.2.1`。这两个示例版本都不会修改 Windows 的版本文件。Mac 的用户更新说明写入对应的 GitHub Release，避免与现有按版本号唯一的 Windows 更新说明冲突。

## 首次切换

1. 将手动工作流和下载逻辑放到默认分支 `main`，确认 Actions 出现 **Publish macOS from an approved commit**。新入口只接受从 `main` 发起的手动运行，沿用仓库已有的 `naledao` 身份限制，包括重新运行。若负责人换账号，需要先调整授权。
2. 由 Mac 维护者处理 [#16](https://github.com/naledao/Web2Term/issues/16)。在 `mac` 分支移除旧的 `.github/workflows/macos-release.yml`，更新该分支的协作约定。切换前仍要防止旧工作流随推送向 Windows Release 上传 DMG。
3. 在同一批 Mac 改动中，引入 [版本选择逻辑](../src/shared/macos-release.ts)、[更新检查和下载逻辑](../src/main/updater.ts) 对应的 Mac 部分以及 [回归用例](../tests/macos-updater.test.mjs)。保留 `mac` 分支的 `npm run test:mac` 入口、终端适配和打包配置。先评审差异，避免覆盖 Mac 专有实现。
4. 首版号必须高于旧版已发布的最高 Mac 版本（目前为 `0.1.265`）。旧客户端不认识新标签，请在发布说明中提醒用户从[发布列表](https://github.com/naledao/Web2Term/releases)手动下载一次。官网在独立版出现前仍能找到旧 DMG。

## 推送后的申请

每次推送 `mac` 后判断用户是否需要换包。需要时新建或补充同一批次的申请，正文保留唯一一行 `候选 SHA：`，后面直接填写 40 位小写提交 SHA。历史比较链接可以保留。候选提交进入发布流程后，后续变更另开申请。

```text
标题
[mac] 申请发版 · <主要变化>

正文
候选 SHA：<40 位小写提交 SHA>
推送范围与比较链接
用户可见的变化和发版理由
构建结果、真机验证和待验证项
升级注意事项、已知风险和关联 Issue
```

## 专人发布

1. 审核申请及对应代码，确认候选提交已进入 `mac`。在 GitHub Actions 打开 **Publish macOS from an approved commit**，选择 **Run workflow**，运行分支选 `main`。
2. 填写申请编号（仅数字）、候选 SHA、版本号（如 `0.2.0`，不加前缀）及给用户的更新说明。只在本次构建中设置应用版本。工作流在构建前和上传前都会复核申请仍开放、候选 SHA 一致、提交属于 `mac` 历史、版本递增且标签未使用。
3. 只读构建任务在指定提交运行 Mac 回归用例、打包并校验应用版本、签名、DMG 和 blockmap。发布任务只接收构建产物，使用 `--latest=false` 新建独立正式版。标签指向选定的 Mac 提交。
4. 核对新版本的 `Web2Term-Setup-X.Y.Z.dmg`、对应的 `.dmg.blockmap` 和 `Web2Term.dmg`，确认官网下载和 Mac 更新指向该标签，Windows 的 Latest 仍提供 EXE。回填版本、实际 SHA、Release 链接和验收情况，再关闭申请。

构建失败时保持申请开放。若上传中断或发布后的检查失败，先检查同名草稿、标签、正式版和 Latest，避免重复发布。已发布的版本不覆盖，修复后使用更高的 Mac 版本号。Mac 版本不参与 Windows 历史清理。
