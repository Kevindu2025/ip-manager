# IP-Manager 内网管理平台 — 规划文档

## 1. 项目概述

基于 React + Fluent Design 2 的内网主机与文件管理系统，提供主机注册/SSH/VNC/连通性检查、文件加密上传/分享、全操作日志审计等功能。

## 2. 技术栈

| 层级     | 技术                                           |
| -------- | ---------------------------------------------- |
| 前端框架 | React 18 + TypeScript                          |
| UI 库    | `@fluentui/react-components` (Fluent Design 2) |
| 构建工具 | Vite                                           |
| 路由     | React Router v6                                |
| 后端框架 | Express + TypeScript                           |
| 数据库   | PostgreSQL (`pg`)                              |
| SSH      | `ssh2` + `xterm` (前端终端)                    |
| VNC      | `@novnc/novnc` + WebSocket 代理                |
| 文件加密 | Node.js `crypto` (AES-256-GCM)                 |
| 实时通信 | `ws` (WebSocket)                               |

## 3. 目录结构

```
ip-manager/
├── docker-compose.yml
├── .env
├── package.json
├── tsconfig.json
├── vite.config.ts
├── src/
│   ├── client/                         # 前端
│   │   ├── main.tsx
│   │   ├── App.tsx
│   │   ├── api/
│   │   │   ├── client.ts              # axios 实例封装
│   │   │   ├── hosts.ts
│   │   │   ├── files.ts
│   │   │   └── logs.ts
│   │   ├── components/
│   │   │   ├── Layout/
│   │   │   │   ├── AppLayout.tsx
│   │   │   │   ├── SideNav.tsx
│   │   │   │   └── FAB.tsx
│   │   │   ├── Host/
│   │   │   │   ├── HostList.tsx
│   │   │   │   ├── HostForm.tsx
│   │   │   │   ├── HostCard.tsx
│   │   │   │   ├── SshTerminal.tsx
│   │   │   │   └── VncViewer.tsx
│   │   │   ├── File/
│   │   │   │   ├── FileList.tsx
│   │   │   │   ├── FileUpload.tsx
│   │   │   │   └── FileCard.tsx
│   │   │   └── Log/
│   │   │       └── LogViewer.tsx
│   │   ├── pages/
│   │   │   ├── Dashboard.tsx
│   │   │   ├── HostsPage.tsx
│   │   │   ├── FilesPage.tsx
│   │   │   └── LogsPage.tsx
│   │   ├── hooks/
│   │   ├── styles/
│   │   └── types.ts
│   ├── server/                         # 后端
│   │   ├── server.ts
│   │   ├── db.ts
│   │   ├── schema.sql
│   │   ├── routes/
│   │   │   ├── hosts.ts
│   │   │   ├── files.ts
│   │   │   ├── ssh.ts
│   │   │   ├── vnc.ts
│   │   │   └── logs.ts
│   │   ├── services/
│   │   │   ├── sshService.ts
│   │   │   ├── vncProxy.ts
│   │   │   ├── fileService.ts
│   │   │   ├── cryptoService.ts
│   │   │   ├── hostCheckService.ts
│   │   │   └── logService.ts
│   │   ├── middleware/
│   │   │   ├── sshGuard.ts
│   │   │   ├── errorHandler.ts
│   │   │   └── validate.ts
│   │   └── types.ts
│   └── shared/
│       └── types.ts
└── uploads/
```

## 4. 标准 API 响应格式

所有 REST 接口统一返回以下 JSON 结构：

### 成功响应

```json
{
  "code": 200,
  "message": "success",
  "data": { ... }
}
```

### 列表分页响应

```json
{
  "code": 200,
  "message": "success",
  "data": [ ... ],
  "pagination": {
    "page": 1,
    "pageSize": 20,
    "total": 156,
    "totalPages": 8
  }
}
```

### 错误响应

```json
{
  "code": 400,
  "message": "参数错误: IP 格式不正确",
  "data": null
}
```

| HTTP 状态码 | code | 含义                   |
| ----------- | ---- | ---------------------- |
| 200         | 200  | 成功                   |
| 400         | 400  | 请求参数错误           |
| 401         | 401  | 未授权（预留）         |
| 403         | 403  | 禁止操作（如危险命令） |
| 404         | 404  | 资源不存在             |
| 409         | 409  | 资源冲突（如 IP 重复） |
| 500         | 500  | 服务器内部错误         |

### 标准错误体 middleware (`errorHandler.ts`)

```typescript
class AppError extends Error {
  constructor(
    public statusCode: number,
    public code: number,
    message: string,
  ) {
    super(message);
  }
}
```

---

## 5. 完整 API 端点规范

> 基础路径：`/api/v1`

### 5.1 主机管理 (`/api/v1/hosts`)

---

#### `GET /api/v1/hosts` — 获取主机列表

**Query 参数：**

| 参数     | 类型   | 必填 | 说明                      |
| -------- | ------ | ---- | ------------------------- |
| page     | number | 否   | 页码，默认 1              |
| pageSize | number | 否   | 每页条数，默认 20         |
| search   | string | 否   | 搜索 IP/名称              |
| status   | string | 否   | 过滤状态 (online/offline) |
| tag      | string | 否   | 过滤标签                  |

**响应 `data`：**

```json
[
  {
    "id": "uuid",
    "name": "Web服务器-01",
    "ip": "192.168.1.100",
    "webuiPort": 8080,
    "webuiDomain": "admin.internal.com",
    "vmIp": "10.0.0.50",
    "hasVnc": true,
    "vncPort": 5900,
    "sshPort": 22,
    "sshUsername": "admin",
    "status": "online",
    "tags": ["web", "production"],
    "lastCheckedAt": "2026-06-01T10:00:00Z",
    "createdAt": "2026-05-01T08:00:00Z"
  }
]
```

---

#### `POST /api/v1/hosts` — 注册主机

**请求体：**

```json
{
  "name": "Web服务器-01",
  "ip": "192.168.1.100",
  "webuiPort": 8080,
  "webuiDomain": "admin.internal.com",
  "vmIp": "10.0.0.50",
  "hasVnc": true,
  "vncPort": 5900,
  "sshPort": 22,
  "sshUsername": "admin",
  "sshPassword": "encrypted_or_plain",
  "tags": ["web", "production"]
}
```

**响应 `data`：** 创建后的完整主机对象

---

#### `GET /api/v1/hosts/:id` — 获取主机详情

**响应 `data`：** 完整主机对象（密码不返回）

---

#### `PUT /api/v1/hosts/:id` — 更新主机

**请求体：** 同 POST，字段均为可选

**响应 `data`：** 更新后的完整主机对象

---

#### `DELETE /api/v1/hosts/:id` — 删除主机

**响应：** `{ "code": 200, "message": "success", "data": null }`

> 实际为软删除（设置 `deleted_at`），日志记录操作

---

#### `GET /api/v1/hosts/:id/check` — 连通性检查

**响应 `data`：**

```json
{
  "hostId": "uuid",
  "ping": true,
  "sshPort": true,
  "webuiPort": false,
  "vncPort": true,
  "vmIpReachable": true,
  "latencyMs": 12,
  "checkedAt": "2026-06-01T10:00:00Z"
}
```

---

#### `POST /api/v1/hosts/:id/webui-url` — 获取 WebUI 访问地址

**请求体（可选）：**

```json
{
  "useDomain": true
}
```

**响应 `data`：**

```json
{
  "url": "http://admin.internal.com:8080",
  "ipUrl": "http://192.168.1.100:8080",
  "domainUrl": "http://admin.internal.com:8080",
  "webuiPort": 8080
}
```

---

### 5.2 SSH 终端 (WebSocket)

#### `WS /api/v1/ssh/:hostId` — 直连 SSH

**连接后消息格式 (JSON)：**

```json
// 客户端 → 服务端
{ "type": "input", "data": "ls -la\n" }
{ "type": "resize", "cols": 80, "rows": 24 }

// 服务端 → 客户端
{ "type": "output", "data": "\u001b[32mtotal..." }
{ "type": "blocked", "reason": "命令 'rm -rf /' 已被拦截" }
{ "type": "error", "message": "SSH 连接失败: Connection refused" }
{ "type": "close", "code": 0 }
```

#### `WS /api/v1/ssh/:hostId/vm/:vmIp` — 跳板 SSH

> 先 SSH 到主机，在主机内执行 `ssh user@vmIp`，所有输入输出双向转发

---

### 5.3 VNC 代理 (WebSocket)

#### `WS /api/v1/vnc/:hostId` — VNC 到主机

> 服务端通过 SSH 隧道或直连建立到主机 VNC 端口的 TCP 连接，通过 WebSocket 传输 RFB 协议数据（noVNC 标准格式）

#### `WS /api/v1/vnc/:hostId/vm/:vmIp` — 跳板 VNC

> 先 SSH 到主机，在主机上建立到 VM:VNC_PORT 的 TCP 隧道，再通过 WebSocket 代理转发

---

### 5.4 文件管理 (`/api/v1/files`)

---

#### `POST /api/v1/files/upload` — 上传文件

**请求格式：** `multipart/form-data`

| 字段           | 类型   | 必填 | 说明                       |
| -------------- | ------ | ---- | -------------------------- |
| file           | file   | 是   | 文件内容                   |
| password       | string | 否   | 加密密码（不提供则不加密） |
| expiresInHours | number | 否   | 过期小时数（默认 72）      |

**处理流程：**

1. 接收文件 → 流式计算 SHA256
2. 如有 password：生成随机 AES-256 密钥 → 用 password 加密该密钥（存入 `encrypted_key`）→ 用 AES-256-GCM 加密文件本体
3. 无 password：直接存储明文，`sha256` 为明文哈希

**响应 `data`：**

```json
{
  "id": "uuid",
  "originalName": "report.pdf",
  "size": 1048576,
  "sha256": "abc123def...",
  "hasPassword": true,
  "expiresAt": "2026-06-04T10:00:00Z",
  "createdAt": "2026-06-01T10:00:00Z"
}
```

---

#### `GET /api/v1/files` — 获取文件列表

**Query 参数：**

| 参数     | 类型   | 必填 | 说明       |
| -------- | ------ | ---- | ---------- |
| page     | number | 否   | 页码       |
| pageSize | number | 否   | 每页条数   |
| search   | string | 否   | 搜索文件名 |

> 默认只返回 `is_hidden = false` 且未过期的文件

**响应 `data`：**

```json
[
  {
    "id": "uuid",
    "originalName": "report.pdf",
    "size": 1048576,
    "sha256": "abc...",
    "hasPassword": true,
    "expiresAt": "2026-06-04T10:00:00Z",
    "downloadCount": 3,
    "createdAt": "2026-06-01T10:00:00Z"
  }
]
```

---

#### `POST /api/v1/files/:id/download-token` — 生成下载令牌

**请求体：**

```json
{
  "password": "user_provided_password"
}
```

**处理流程：**

1. 验证文件存在且未过期、未隐藏
2. 如有密码：用提供的 password 解密 `encrypted_key`，解密失败返回 403
3. 生成唯一 token，有效期 12 小时，存入 `download_tokens` 表
4. 记录日志

**响应 `data`：**

```json
{
  "token": "unique_download_token_string",
  "expiresAt": "2026-06-02T10:00:00Z",
  "downloadUrl": "/api/v1/files/download/unique_download_token_string"
}
```

---

#### `GET /api/v1/files/download/:token` — 下载文件（流式）

**处理流程：**

1. 查找 token → 验证未过期、未使用
2. 标记 token 为 `used = true`
3. 从 `uploads/` 读取加密文件
4. 如文件已加密：用存储在数据库的 `encrypted_key` 解密（密码已在生成 token 时验证）
5. 以原始文件名流式返回
6. 记录日志

**响应：** 文件二进制流 (`Content-Disposition: attachment; filename="..."`)

---

#### `POST /api/v1/files/:id/delete` — 软删除文件

**响应：** `{ "code": 200, "message": "success", "data": null }`

> 设置 `hidden_at = NOW()`, `is_hidden = true`，前台不可见。48h 后定时任务物理删除。

---

#### `GET /api/v1/files/:id/sha256` — 获取文件哈希

**响应 `data`：**

```json
{
  "id": "uuid",
  "originalName": "report.pdf",
  "sha256": "abc123def..."
}
```

---

### 5.5 日志查询 (`/api/v1/logs`)

---

#### `GET /api/v1/logs` — 查询日志

**Query 参数：**

| 参数       | 类型   | 必填 | 说明                     |
| ---------- | ------ | ---- | ------------------------ |
| page       | number | 否   | 页码                     |
| pageSize   | number | 否   | 每页条数，默认 50        |
| actionType | string | 否   | 过滤操作类型             |
| targetType | string | 否   | 过滤目标类型 (host/file) |
| startTime  | string | 否   | 开始时间 ISO             |
| endTime    | string | 否   | 结束时间 ISO             |

**响应 `data`：**

```json
[
  {
    "id": "uuid",
    "actionType": "host_create",
    "targetType": "host",
    "targetId": "uuid",
    "details": {
      "ip": "192.168.1.100",
      "name": "Web服务器-01"
    },
    "userIp": "10.0.0.5",
    "createdAt": "2026-06-01T10:00:00Z"
  }
]
```

**`actionType` 枚举：**

| 值              | 含义         |
| --------------- | ------------ |
| `host_create`   | 注册主机     |
| `host_update`   | 更新主机     |
| `host_delete`   | 删除主机     |
| `host_check`    | 连通性检查   |
| `ssh_connect`   | SSH 连接     |
| `ssh_command`   | 执行命令     |
| `ssh_blocked`   | 拦截危险命令 |
| `vnc_connect`   | VNC 连接     |
| `webui_access`  | 访问 WebUI   |
| `file_upload`   | 上传文件     |
| `file_download` | 下载文件     |
| `file_delete`   | 软删除文件   |
| `file_purge`    | 物理删除文件 |

---

## 6. SSH 危险命令拦截规则 (`sshGuard.ts`)

### 拦截策略

每条命令发送到服务端后，先经过 `sshGuard` 中间件匹配黑名单，命中则**不发送到 SSH 会话**，直接返回 `blocked` 消息并记录日志。

### 黑名单规则

| 规则       | 匹配模式                                           | 示例                          |
| ---------- | -------------------------------------------------- | ----------------------------- |
| 删除根目录 | `rm\s+[-]?[rf]*\s+/`                               | `rm -rf /`, `rm -rf /*`       |
| 格式化磁盘 | `mkfs\.\w+`                                        | `mkfs.ext4 /dev/sda`          |
| 覆写块设备 | `dd\s+if=.*of=/dev/`                               | `dd if=/dev/zero of=/dev/sda` |
| 权限破坏   | `chmod\s+.*777\s+/`                                | `chmod -R 777 /`              |
| 系统关机   | `^(reboot\|shutdown\|poweroff\|halt\|init\s+[06])` | `reboot`, `shutdown -h now`   |
| 用户管理   | `^(userdel\|groupdel\|passwd)`                     | `userdel -r test`             |
| Fork 炸弹  | `:\(\)\s*\{`                                       | `:(){ :\|:& };:`              |
| 危险写内存 | `>\s*/dev/(sda\|mem\|kmem\|port)`                  | `echo 1 > /dev/sda`           |
| 防火墙关停 | `iptables\s+.*-F`                                  | `iptables -F`                 |
| 下载并执行 | `curl.*\|\s*(bash\|sh)`                            | `curl http://x.sh \| bash`    |

### 匹配结果

```json
{
  "type": "blocked",
  "reason": "命令 'rm -rf /' 已被系统安全策略拦截",
  "command": "rm -rf /",
  "matchedRule": "删除根目录"
}
```

---

## 7. 数据库 Schema (`schema.sql`)

```sql
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE TABLE hosts (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    name VARCHAR(255) NOT NULL DEFAULT '',
    ip VARCHAR(45) NOT NULL,
    webui_port INTEGER,
    webui_domain VARCHAR(255),
    vm_ip VARCHAR(45),
    has_vnc BOOLEAN DEFAULT FALSE,
    vnc_port INTEGER DEFAULT 5900,
    ssh_port INTEGER DEFAULT 22,
    ssh_username VARCHAR(255) DEFAULT 'root',
    ssh_password TEXT,
    tags JSONB DEFAULT '[]',
    status VARCHAR(20) DEFAULT 'unknown',
    last_checked_at TIMESTAMPTZ,
    deleted_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE files (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    original_name VARCHAR(512) NOT NULL,
    stored_path TEXT NOT NULL,
    sha256 VARCHAR(64) NOT NULL,
    size BIGINT NOT NULL DEFAULT 0,
    has_password BOOLEAN DEFAULT FALSE,
    encrypted_key TEXT,
    expires_at TIMESTAMPTZ,
    is_hidden BOOLEAN DEFAULT FALSE,
    hidden_at TIMESTAMPTZ,
    deleted_at TIMESTAMPTZ,
    download_count INTEGER DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE download_tokens (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    file_id UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    token VARCHAR(64) UNIQUE NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    used BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE activity_logs (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    action_type VARCHAR(50) NOT NULL,
    target_type VARCHAR(20),
    target_id UUID,
    details JSONB DEFAULT '{}',
    user_ip VARCHAR(45),
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_logs_action_type ON activity_logs(action_type);
CREATE INDEX idx_logs_created_at ON activity_logs(created_at);
CREATE INDEX idx_logs_target ON activity_logs(target_type, target_id);
CREATE INDEX idx_hosts_ip ON hosts(ip);
CREATE INDEX idx_hosts_deleted ON hosts(deleted_at);
CREATE INDEX idx_files_hidden ON files(is_hidden);
CREATE INDEX idx_files_expires ON files(expires_at);
CREATE INDEX idx_download_tokens_token ON download_tokens(token);
```

## 8. FAB 浮动按钮交互设计

```
默认状态：              悬浮(hover)状态：

    ┌──────┐            ┌──────────────────────────────┐
    │  +   │     ──▶    │ 注册主机          │  +  │
    └──────┘            └──────────────────────────────┘
     右下角              向左扩展 + 按钮旋转 45°
                         (点击展开更多选项)
```

### 实现要点

- 右下角 `position: fixed; bottom: 24px; right: 24px; z-index: 1000`
- 使用 Fluent UI 的 `Button` 组件 + 自定义 CSS
- hover 时：`transform: rotate(45deg)` + `width` 动画展开
- 点击展开两个选项：**注册主机** / **上传文件**
- 选中后弹出对应的 Dialog（`Fluent Dialog` 组件）

---

## 9. 前端页面规划

### 页面路由

| 路径         | 组件             | 说明                                        |
| ------------ | ---------------- | ------------------------------------------- |
| `/`          | `Dashboard.tsx`  | 仪表盘：主机状态概览、近期日志、文件统计    |
| `/hosts`     | `HostsPage.tsx`  | 主机列表 + 搜索/过滤                        |
| `/hosts/:id` | `HostDetailPage` | 主机详情：基本信息、操作面板(SSH/VNC/WebUI) |
| `/files`     | `FilesPage.tsx`  | 文件列表 + 上传入口                         |
| `/logs`      | `LogsPage.tsx`   | 日志查看器                                  |

### 左侧菜单

使用 Fluent UI 的 `Navigation`/`Nav` 组件：

```
┌─────────────────────┐
│  ☰ IP-Manager       │
│                     │
│  📊 仪表盘          │
│  🖥  主机管理        │
│  📁  文件管理        │
│  📋  操作日志        │
│                     │
│  ───────            │
│  设置               │
└─────────────────────┘
```

---

## 10. 实施阶段

| 阶段             | 任务                                                | 预计文件数 |
| ---------------- | --------------------------------------------------- | ---------- |
| **P1 脚手架**    | Vite + React + Express + PostgreSQL 建表 + 基础布局 | ~15        |
| **P2 主机 CRUD** | FAB + 注册/列表/编辑/删除 + 主机详情页              | ~10        |
| **P3 SSH 终端**  | WebSocket SSH + xterm.js + 危险命令拦截 + 跳板 SSH  | ~8         |
| **P4 VNC 代理**  | WebSocket VNC 代理 + noVNC 嵌入 + 跳板 VNC          | ~5         |
| **P5 文件管理**  | 上传/加密/SHA256/列表/下载 token/软删除             | ~8         |
| **P6 日志系统**  | 统一日志记录 + 日志查询页 + 定时清理任务            | ~5         |
| **P7 仪表盘**    | 状态概览 + 连通性检查 + UI 打磨                     | ~5         |
