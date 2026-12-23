# Web2Term 管理接口：用户、概览与机器

管理员就是 `user_account.role = 'ADMIN'` 的普通登录账号，用自己的登录 JWT 调用（`Authorization: Bearer <token>`）。
未登录或凭据失效返回 `401`，普通账号返回 `403 ADMIN_REQUIRED`。反馈管理接口见 [feedback.md](feedback.md)，更新说明管理见 [release-notes.md](release-notes.md)。

第一个管理员需要在服务器上手动设置：

```sql
UPDATE user_account SET role = 'ADMIN' WHERE email = 'admin@example.com';
```

## 数据库（schema 8）

- `user_account.last_login_at` 记录最后一次成功登录的 Unix 毫秒时间。没有登录记录时为空。
- `user_account.last_online_at` 记录客户端最近一次成功登录或通过 `GET /api/user/me` 确认账号的 Unix 毫秒时间。已登录的客户端启动时会确认账号。后端启动时会用更新的最后登录时间回填此列，包括回退期间由旧版后端记录的登录。新增列兼容上一版后端，数据库版本保持为 8。
- `admin_audit_log`：管理员对账号的操作记录（操作人、目标账号、动作、改动前后的值、时间），不设外键，账号行即使被删也保留记录。

## 用户

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/api/v1/admin/users?q=&role=&enabled=&limit=20&offset=0` | 账号列表，按注册先后倒序 |
| `GET` | `/api/v1/admin/users/{publicId}` | 账号详情：设备、最近 5 条反馈、最近 20 条操作记录 |
| `PATCH` | `/api/v1/admin/users/{publicId}` | 修改 `enabled` 和／或 `role` |
| `POST` | `/api/v1/admin/users/{publicId}/revoke-sessions` | 让该账号所有登录失效 |

- 账号用 `publicId` 标识，内部数字 ID 和 `token_version` 不会出现在响应里。
- `q` 模糊匹配邮箱或昵称（也可以是完整的 `publicId`）；`role` 为 `USER` / `ADMIN`；`enabled` 为 `1` / `0`。
- 列表每项包含 `publicId`、`email`、`nickname`、`role`、`enabled`、`createdAt`、`updatedAt`、`lastLoginAt`、`lastOnlineAt`、`deviceCount`、`feedbackCount`，时间均为 Unix 毫秒。
- 详情响应为 `{"user": {...列表字段, "devices": [...], "recentFeedback": [...], "audit": [...]}, "onlineDeviceIds": [...]}`，在线状态以当前 WebSocket 连接为准。
- `PATCH` 请求体如 `{"enabled": false}` 或 `{"role": "ADMIN"}`。**禁用账号会同时让它的所有登录失效**，重新启用后也必须重新登录。
- 保护规则（违反时返回 `409`）：
  - `SELF_CHANGE_FORBIDDEN`：不能禁用自己或取消自己的管理员身份；
  - `LAST_ADMIN`：不能禁用或降级最后一个启用中的管理员（在同一事务中检查）。
- `revoke-sessions` 让 `token_version` 加 1，返回 `{"user": {...}, "disconnectedConnections": n, "self": bool}`。
- 禁用和吊销都会立即断开该账号已连接的设备 WebSocket；之后的重连会因登录失效被拒绝。
- 每次修改和吊销都会写入 `admin_audit_log`。

## 概览

`GET /api/v1/admin/stats` 返回：

| 字段 | 内容 |
| --- | --- |
| `users` | `total`、`new7d`（近 7 天注册）、`online7d`（近 7 天上线）、`active7d`（近 7 天登录，供旧客户端使用）、`disabled`、`admins` |
| `feedback` | `pending`、`inProgress`、`new7d`、`total` |
| `releaseNotes` | `published`（已到发布时间）、`scheduled`（预约中）、`drafts`、`offline` |
| `machines` | `total`、`read7d`、`read30d`、`dailyNew`（近 30 天每日新增，北京时间）、`noteReach`（最近 10 条已发布说明的平台、版本、标题、发布时间和已读机器数） |
| `onlineDesktopDevices` | 正在运行并连接到后端的 Web2Term 桌面端设备数。按客户端随机设备 ID 去重 |
| `onlineDevices` | 连接到后端的远程终端 Agent 数，供旧客户端使用 |

桌面端运行期间通过 `/ws/client-presence` 维持在线连接，关闭到托盘时继续在线。该连接使用客户端自报的随机设备 ID，无需账号密码或登录凭据。后端收到首次 WebSocket Pong 后才计入统计，之后每 20 秒发送一次 Ping，每次等待 Pong 最多 10 秒。检测到连接关闭或心跳超时后，设备从在线统计中移除。同一设备 ID 有多个连接时，任一连接仍在线即计为一台。

后端在升级连接前预留名额，握手中和已建立的连接都占用名额。每个 IPv4 来源或 IPv6 `/64` 网段上限为 128 条，超限返回 HTTP 429。每个后端进程上限为 512 条，超限返回 HTTP 503。来源以 TCP 对端为准，经同一反向代理转发的连接共享该代理的来源配额。

## 机器

机器统计**只来自更新说明的已读记录**（`app_release_note_read`）：只包含打开过“版本更新说明”的客户端，不是全部安装量；机器 ID 是客户端本地生成的随机 UUID，不关联账号。

- `machines.total`：表中不同 `machine_id` 的数量；`read7d` / `read30d`：最近一次已读在该时间范围内的机器数。
- `dailyNew`：按每台机器**第一次**已读的日期（UTC+8）计数，固定返回 30 天，没有新增的日期计为 0。
- `GET /api/v1/admin/machines?q=&limit=20&offset=0`：按最近已读时间倒序列出机器，含 `firstReadAt`、`lastReadAt`、`readCount`（读过几条说明）和 `feedbackCount`（同一机器 ID 提交的反馈数）。`q` 只能包含十六进制字符和连字符，按机器 ID 片段匹配。
- 更新说明管理列表（`GET /api/v1/admin/release-notes`）支持按 `platform` 精确筛选。每项返回 `platform` 和 `readCount`。顶层 `machineCount` 仍为全部有过已读记录的机器数，百分比的分母不随平台筛选变化。

## DeepSeek 模型配置

数据库通过 `CREATE TABLE IF NOT EXISTS` 创建 `deepseek_model_config` 单行配置表，并默认写入 `DeepSeek-V4.1-Flash-1017` / `high`（`updated_at = 0`），数据库版本保持为 8 以兼容回滚。

| 方法 | 路径 | 权限 | 用途 |
| --- | --- | --- | --- |
| `GET` | `/api/v1/deepseek-model` | 公开 | 客户端读取当前 `modelName`、`thinkingEffort`、`updatedAt` |
| `GET` | `/api/v1/admin/deepseek-model` | `ADMIN` | 管理后台读取当前配置 |
| `PUT` | `/api/v1/admin/deepseek-model` | `ADMIN` | 替换 `modelName`（1～120 字符单行文本）和 `thinkingEffort`（0～64 字符单行文本，可为空），并写入 `admin_audit_log`（`action = 'deepseek_model.update'`，`target_user_id` 为空） |

## 定时统计在线机器数量与后端管理页

后端通过 `CREATE TABLE IF NOT EXISTS` 创建 `online_machine_snapshot` 表（并在缺少 `device_ids` 列时自动补充，保持 `PRAGMA user_version = 8` 兼容回滚），在后台按整点／半点（每 30 分钟：`00:00`、`00:30`、`01:00`……）自动统计当前通过 `/ws/client-presence` 连接到后端的桌面端去重设备数（`desktopOnlineCount`）与对应的有序设备 UUID 列表（`device_ids`）并持久化保存。

| 方法 | 路径 | 权限 | 用途 |
| --- | --- | --- | --- |
| `GET` | `/admin`、`/admin/` | 页面公开、数据接口需 `ADMIN` | 后端内嵌的完整管理后台 HTML 页面（默认打开“运营概览”），复刻客户端全部 7 个管理模块：概览、反馈管理、更新说明（含沙盒 HTML 预览）、用户、机器、在线统计（含操作系统分布与双快照对比）、模型配置；登录沿用管理员账号（邮箱 + 6 位验证码），校验 `user_account.role = 'ADMIN'` 的 JWT |
| `GET` | `/admin/{overview,feedback,release-notes,users,machines,online-machines,deepseek-model}` | 页面公开、数据接口需 `ADMIN` | 直接打开管理后台对应模块（例如 `/admin/online-machines` 直接进入“在线统计”） |
| `GET` | `/api/v1/admin/online-machines?from=&to=&source=&q=&includeDeviceIds=1&limit=2000&offset=0` | `ADMIN` | 返回当前实时在线数（`currentOnline`）、实时在线设备 ID（`currentDeviceIds`）、下次统计时间（`nextSampleAt`）、区间汇总（`summary`）及采样明细（`items`）；`source` 支持 `all` / `auto` / `manual`，`q` 按设备 UUID 片段筛选，`includeDeviceIds=0` 可省略列表项中的 `deviceIds` |
| `GET` | `/api/v1/admin/online-machines/unique-devices?from=&to=` | `ADMIN` | 必填 `to` 为结束时间（Unix 毫秒），可选 `from` 为开始时间（Unix 毫秒，省略时不限开始时间）。返回 `to`、可选 `from`、`uniqueDeviceCount` 及 `osCounts`，对区间内（含起止时刻）所有快照中保存的设备 ID 去重 |
| `GET` | `/api/v1/admin/online-machines/{id}` | `ADMIN` | 读取单条快照完整详情（含 `deviceIds`） |
| `POST` | `/api/v1/admin/online-machines/snapshot` | `ADMIN` | 立即手动采集并保存一条含实时设备 ID 的快照（`source = 'manual'`），同时记录 `admin_audit_log`（`online_machine_snapshot.create`） |
| `DELETE` | `/api/v1/admin/online-machines/{id}` | `ADMIN` | 删除指定采样记录，并写入 `admin_audit_log`（`online_machine_snapshot.delete`） |
