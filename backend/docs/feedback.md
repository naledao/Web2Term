# Web2Term 意见反馈 API

意见反馈与登录、设备、版本更新说明共用同一个 Go 后端、HTTP 监听和 SQLite 文件（`app_feedback` 和 `feedback_upload`）。
用户接口都**必须登录**：请求头携带邮箱登录得到的 `Authorization: Bearer <accessToken>`，否则返回 `401 UNAUTHORIZED`。
每个账号只能看到自己提交的反馈。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `POST` | `/api/v1/feedback/attachments` | 预上传一个附件，获取临时 ID |
| `POST` | `/api/v1/feedback` | 提交文字和可选的附件 ID |
| `GET` | `/api/v1/feedback?limit=20&offset=0` | 分页查看当前账号自己的反馈，按提交时间倒序 |

## 预上传附件

桌面端选文件、拖入文件或粘贴截图后立即上传，最多同时上传两个文件。上传完成前可以继续写反馈。上传失败后可以单独重试或移除。纯文字反馈无需文件服务。

- 使用群聊和头像共用的文件服务配置，文件前缀为 `feedback/YYYY/MM/DD`。未配置文件服务时返回 `503 FEEDBACK_UPLOAD_DISABLED`。
- `POST /api/v1/feedback/attachments` 使用 `multipart/form-data`，字段 `files`，每次一个非空文件，最大 20 MiB。每账号 10 分钟最多请求 30 次。反向代理需允许包含 multipart 头的请求体。
- 成功返回 `200` 和 `{"attachments":[{"id":"…"}]}`。加上 `?stream=1` 时按 NDJSON 返回进度（`type=progress`，含 `loaded` 和 `total`），最后一条为 `type=done` 和 `attachments` 或 `type=error` 和 `status`、`code`、`message`。开始传输进度前的错误仍返回常规 HTTP 状态和 JSON。
- 预上传不会建立反馈记录或发送管理员邮件。ID 仅上传账号可用，24 小时后过期。提交成功后 ID 失效，提交事务失败时仍可重试。后续预上传会清理过期的临时记录。
- **文件链接可直接访问**，上传前请移除敏感信息。移除附件、关闭草稿或临时 ID 过期不会删除文件服务中已上传的文件。

## 提交

```http
POST /api/v1/feedback
Authorization: Bearer <accessToken>
Content-Type: application/json

{
  "machineId": "f15f800e-0123-4123-8123-123456789abc",
  "category": "bug",
  "content": "第一行\n第二行",
  "email": "",
  "appVersion": "0.1.242",
  "platform": "win32-x64"
}
```

| 字段 | 规则 |
| --- | --- |
| `category` | 必填，`bug` / `feature` / `improvement` / `other` |
| `content` | 必填，去掉首尾空白后 1～5000 个字符；保留换行和制表符，拒绝其他控制字符 |
| `attachmentIds` | 选填，按展示顺序传入最多 6 个预上传 ID，不能重复。失效或不属于本账号的 ID 返回 `400 INVALID_FEEDBACK_ATTACHMENT` |
| `email` | 选填联系邮箱，≤254 字符；留空时保存为账号的登录邮箱。桌面端不提供该输入，始终留空 |
| `machineId` | 选填，客户端本机 UUID，统一转为小写；只做排查用，不返回给客户端 |
| `appVersion` / `platform` | 选填，单行文本，分别 ≤32 / ≤64 字符 |

提交反馈的 JSON 请求体上限 64 KB。成功返回 `201`，响应体与列表中的单条记录相同。有附件时，用户和管理员接口均返回 `attachments` 数组，包含文件名、大小（字节）、类型和文件服务链接。客户端提交时只传 ID，链接由后端从预上传记录中读取。

```json
{
  "category": "bug",
  "content": "打开窗口时出现报错，见截图。",
  "attachmentIds": ["预上传返回的ID"]
}
```

### 管理员邮件提醒

配置了 SMTP（`SMTP_HOST` 等，与登录验证码共用）时，每条反馈保存成功后，后端会给所有**启用中的管理员**（`role = 'ADMIN'` 且未禁用的账号）各发一封邮件。邮件标题为 `Web2Term 新反馈 #编号：类型`，正文包括编号、类型、提交账号及昵称、与登录邮箱不同的联系邮箱、客户端版本和平台、提交时间（UTC+8），以及反馈全文。带附件时会提示附件数量，管理员可在反馈详情打开附件，邮件不包含文件链接。

- 邮件在返回 `201` 之后异步发送，发送慢或失败都不影响提交结果，也不会重试。日志只记录反馈编号和管理员数量，不记录正文或邮箱地址。
- 每位管理员单独一封，收件人之间互不可见；一位发送失败不影响其他人。
- 没有启用中的管理员时不发送，并在日志中提示。未配置 SMTP 时不启用此功能。
- 服务停止时会等待已开始的提醒发完（最多约 45 秒），停止后提交的反馈不再发送提醒。

## 列表

`limit` 为 1～100，默认 20；`offset` 为 0～1000000，默认 0。

```json
{
  "items": [
    {
      "id": 1,
      "category": "bug",
      "content": "第一行\n第二行",
      "email": "user@example.com",
      "appVersion": "0.1.242",
      "platform": "win32-x64",
      "status": 0,
      "createdAt": 1793145600000,
      "updatedAt": 1793145600000
    }
  ],
  "total": 1,
  "limit": 20,
  "offset": 0
}
```

`status`：0 待处理、1 处理中、2 已解决、3 已关闭。内部备注 `admin_note` 和 `machine_id` 不会出现在任何客户端接口里。

## 限流与错误

- 每个账号 24 小时内最多 20 条，超出返回 `429 FEEDBACK_DAILY_LIMIT`。
- 同一 IP 10 分钟内最多 30 次提交，超出返回 `429 FEEDBACK_TOO_FREQUENT`。
- 参数错误返回 `400`，响应体为 `{"code": "...", "message": "..."}`，`code` 取值：
  `INVALID_FEEDBACK_CATEGORY`、`INVALID_FEEDBACK_CONTENT`、`INVALID_EMAIL`、`INVALID_MACHINE_ID`、`INVALID_CLIENT_INFO`、`INVALID_PAGINATION`。
- 账号被禁用返回 `403 USER_DISABLED`。

## 当前账号

`GET /api/user/me`（需要登录）返回当前账号的 `publicId`、`email`、`nickname`、`avatarUrl` 和 `role`。
客户端用它在不重新登录的情况下得知账号是否已被设为管理员。

## 管理接口

管理员就是 `user_account.role = 'ADMIN'` 的普通登录账号，使用自己的登录 token 调用；普通账号返回 `403 ADMIN_REQUIRED`，未登录返回 `401`。
这与更新说明的 `RELEASE_NOTES_ADMIN_TOKEN` 相互独立。第一个管理员需要在服务器上手动设置：

```sql
UPDATE user_account SET role = 'ADMIN' WHERE email = 'admin@example.com';
```

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/api/v1/admin/feedback?status=&category=&q=&limit=20&offset=0` | 全部用户的反馈，按提交时间倒序 |
| `GET` | `/api/v1/admin/feedback/{id}` | 单条反馈详情 |
| `PATCH` | `/api/v1/admin/feedback/{id}` | 修改处理状态和/或内部备注 |

- `status` 为 0～3，留空表示全部；`category` 同提交接口；`q` 最多 100 字，模糊匹配反馈内容、联系邮箱和提交账号的邮箱（`%`、`_` 按字面匹配）。
- 列表在用户接口字段之外增加 `machineId`、`adminNote` 和 `user`（`publicId`、`email`、`nickname`），并返回 `statusCounts`：在当前类型和搜索条件下各状态的数量，不受 `status` 筛选影响。
- `PATCH` 请求体为 `{"status": 2, "adminNote": "已修复"}`，两个字段都可省略但不能同时省略；`adminNote` 最多 2000 字，传空字符串表示清空。成功返回更新后的详情。
- 不存在的反馈返回 `404 FEEDBACK_NOT_FOUND`。

桌面客户端中，管理员账号的标题栏会出现“管理后台”入口，打开独立窗口处理反馈。
