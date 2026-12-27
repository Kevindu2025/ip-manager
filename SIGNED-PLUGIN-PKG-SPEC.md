# ip-manager 签名更新包 标准结构规范 v2.0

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
      "version":     2,
      "files":       { "<relpath>": "<sha256-hex>", ... },
      "archiveHash": "",
      "level":       "L2",
      "timestamp":   "2026-07-17T06:55:01.403Z",
      "signer":      "ipm-signing-key",
      "signature":   "<base64 raw r||s, P-384 = 96 bytes>",
      "algorithm":   "sha384"
    }

## 5. 签名覆盖范围（关键）

签名字节 = `JSON.stringify({ version, files, archiveHash, level, timestamp, signer })`：

- `files` 的 key 按字典序排序后再序列化（双方必须一致），值是小写 hex 的 SHA-256
- **v2 把文件哈希表纳入签名**；v1 只签名元数据，哈希表可被任意篡改，因此 v2 起安装/更新
  入口一律拒绝 v1 包（仅在已安装插件的启动加载路径上兼容 v1 并打印告警）
- 算法：ECDSA P-384 + SHA-384；输出原始 r||s（96 bytes）base64

字节级实现（三处必须完全一致）：

| 位置                                                                                            | 角色                         |
| ----------------------------------------------------------------------------------------------- | ---------------------------- |
| `src/server/services/codeSigning.ts` → `buildManifestPayload` / `verifyEmbeddedPluginSignature` | 宿主校验                     |
| `scripts/lib/signed-manifest.js` → `buildManifestPayload` / `signManifest`                      | 打包签名                     |
| `plugins/git-manager/backend/index.js`、`scripts/sign-gui.js`                                   | 插件内重签名工具（镜像实现） |

## 6. 不可违反的约束

- 只接受单一根目录
- 文件路径 POSIX 风格（`/`），不允许 `\`
- 不能含符号链接、绝对路径、`../` 越界
- SHA-256 为 lowercase hex（64 字符）
- signature 为 base64 原始 ECDSA 输出

## 7. 校验流程（installer = codeSigning.ts `verifyEmbeddedPluginSignature`）

1. 解包到临时目录
2. 读 plugin.sig.json，检查 `signature` / `files` 字段存在
3. 等级校验（插件安装 L3、系统更新 L2）
4. `version >= 2` → 用 `{version, files(排序), archiveHash, level, timestamp, signer}` 的
   `JSON.stringify` 字节做 ECDSA/SHA-384 验签；`version < 2` → 仅元数据验签并标记 legacy
5. 逐文件 SHA-256 与**已签名**的哈希表比对，且清单中的文件必须全部存在

签名 mismatch → "清单签名不匹配（数字签名验证失败）"
文件 hash 不对 → "哈希不匹配"
v1 包命中安装/更新入口 → "签名清单为 v1（仅签名元数据，文件哈希未被签名），请使用 v2 数字签名重新打包"
