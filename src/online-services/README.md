# Online-Services

轻量自托管的**线上服务平台**(纯 HTML/CSS/JS + Node 后端),同时承担本项目官网与控制台。集成:

| 功能 | 说明 |
|---|---|
| 多证书管理 | RSA-PSS-SHA384, 每张证书独立 SID + 强密码, 签名需双因素; 提供公开验签 |
| 系统更新 | 多通道(stable/beta/nightly)版本检查与发布元数据 |
| 用户反馈 | 匿名 / 来源分类提交, 后台查看 |
| 用量统计 | 全量调用埋点 + 30 天聚合 + 按日趋势 |
| 网络代理 | 受限出口, 凭令牌请求外部 URL(白名单 / 5 MiB / 15 s) |
| 项目官网 | `/`、`/docs.html`、`/proxy.html`、`/cert.html` 均由本服务承载 |

## 启动

```bash
cd src/online-services
npm install
node server.mjs               # 端口由 OS_PORT 决定, 默认 8095

# 自定义管理员账号(首次启动前)
OS_ADMIN_USER=admin OS_ADMIN_PASSWORD='StrongPass!2026' node server.mjs
```

服务默认监听 `0.0.0.0:8095`,数据库文件 `data/online-services.sqlite`。

## 快速上手

打开 <http://localhost:8095/admin.html> 登录后:

1. **证书管理** → 创建新证书, 设置 ≥12 位强密码, 记下返回的 SID(只显示一次)
2. **更新通道** → 发布新版本(填入 `id/version/channel/url`)
3. **代理令牌** → 签发一个代理令牌给用户/脚本, 用户凭此调用 `/api/proxy`

公开 API 文档见 <http://localhost:8095/docs.html>。

## 部署到生产

推荐用 systemd:

```
[Unit]
Description=Online-Services
After=network.target

[Service]
Type=simple
User=ip-services
WorkingDirectory=/opt/online-services
Environment=OS_PORT=8095
Environment=OS_ADMIN_PASSWORD=StrongPass!2026
ExecStart=/usr/bin/node /opt/online-services/server.mjs
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

## 安全说明

- 管理员密码 bcrypt(cost 12); 代理 token 为 `crypto.randomBytes(24)` 不透明串。
- HMAC 管理员令牌密钥来自 `OS_SECRET` 环境变量, 启动时随机; 多实例部署需固定。
- 代理白名单:拒绝私网/loopback/IP 直连;响应 ≤ 5 MiB;15 s 超时;仅允许 http(s)。
- 签名链路兼容 ip-manager 既有的 L2/L3 签名:相同算法 RSA-PSS-SHA384。

## 与 ip-manager 的集成

`sign-dist.js` 与 `sign-plugins-inplace.js` 可改为: 本地私钥可移除, 通过 `<SID>+<password>` 调用 `/api/cert/sign` 替代直接 `crypto.sign`。审计链路更完整(每次签名都进入 `usage` 表)。