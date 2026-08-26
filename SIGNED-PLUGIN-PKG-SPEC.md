# ip-manager 签名更新包 标准结构规范 v1.0

```
═══════════════════════════════════════════════════════════════════
  ip-manager 签名更新包 标准结构规范  v1.0
═══════════════════════════════════════════════════════════════════
```

## 1. 文件名

    {name}-v{version}-{level}-signed.tgz

示例：
    ip-manager-update-v1.0.1-L2-signed.tgz

## 2. 顶层布局

tgz 解压后**必须有且只有一个根目录**（根名 = name-vversion）：

    ip-manager-update-v1.0.1/          ← 根目录
    ├── plugin.json                    ← 必须
    ├── plugin.sig.json                ← 必须（自动生成）
    ├── frontend/                      ← 可选
    │   └── ...
    ├── backend/                       ← 可选
    │   └── ...
    └── (其它任意文件/目录)

## 3. plugin.json（必填元数据）

    {
      "name":          "ip-manager-update",
      "displayName":   "IP-Manager Update",
      "version":       "1.0.1",
      "level":         "L2",
      "frontendEntry": "frontend/index.html",
      "backendEntry":  "backend/index.js"
    }

## 4. plugin.sig.json（自动生成，不可手改）

字段顺序无关，verify 端按名字取值：

    {
      "version":     1,
      "files":       { "<relpath>": "<sha256-hex>", ... },
      "archiveHash": "",
      "level":       "L2",
      "timestamp":   "2026-07-17T06:55:01.403Z",
      "signer":      "ipm-signing-key",
      "signature":   "<base64 raw r||s, P-384 = 96 bytes>",
      "algorithm":   "sha384"
    }

## 5. 签名覆盖范围（关键）

签名字节 = `JSON.stringify({ version, archiveHash, level, timestamp, signer })`，**不含 `files`**。
算法：ECDSA P-384 + SHA-384；输出原始 r||s（96 bytes）base64。

## 6. 不可违反的约束

- 只接受单一根目录
- 文件路径 POSIX 风格（`/`），不允许 `\`
- 不能含符号链接、绝对路径、`../` 越界
- SHA-256 为 lowercase hex（64 字符）
- signature 为 base64 原始 ECDSA 输出

## 7. 校验流程（installer = codeSigning.js `verifyEmbeddedPluginSignature`）

1. 解包到临时目录
2. 读 plugin.sig.json
3. 解构 `rest = 除去 signature, algorithm, files 的所有字段`
4. `JSON.stringify(rest)` 字节 → SHA-384 → ECDSA verify
5. 逐文件 SHA-256 比对

签名 mismatch → "清单签名不匹配"
文件 hash 不对 → "哈希不匹配"
