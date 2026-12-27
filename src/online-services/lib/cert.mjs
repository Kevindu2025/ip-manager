// 证书管理 — RSA-PSS-SHA384(与 ip-manager 签名链路兼容)
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { openDb } from './db.mjs';

export const SUPPORTED_ALGOS = new Set(['RSA-PSS-SHA384', 'RSA-PSS-SHA256', 'RSA-PKCS1-SHA256']);

export function genSid() {
  return 'sid_' + crypto.randomBytes(8).toString('hex'); // 20 字符
}

export function genKeyPair(algo = 'RSA-PSS-SHA384') {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  return {
    algo,
    publicJwk: publicKey.export({ format: 'jwk' }),
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }),
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}

export async function createCert({ label, password, algo = 'RSA-PSS-SHA384', scopes = 'sign,verify', createdBy }) {
  if (!label || !password || password.length < 12) {
    throw new Error('label 与 ≥12 位的强密码必填');
  }
  const db = openDb();
  const sid = genSid();
  const kp = genKeyPair(algo);
  const pwdHash = await bcrypt.hash(password, 12);
  db.prepare(`INSERT INTO certs (sid, label, algo, public_jwk, private_pem, pwd_hash, scopes, created_by)
             VALUES (?,?,?,?,?,?,?,?)`)
    .run(sid, label, kp.algo, JSON.stringify(kp.publicJwk), kp.privatePem, pwdHash, scopes, createdBy || 'admin');
  return { sid, label, algo: kp.algo, publicJwk: kp.publicJwk, createdAt: new Date().toISOString() };
}

export function listCerts() {
  const db = openDb();
  return db.prepare(`SELECT sid, label, algo, scopes, status, created_by, created_at, last_used_at, use_count,
                            NULL AS private_pem, NULL AS pwd_hash, public_jwk
                     FROM certs ORDER BY created_at DESC`).all()
    .map((c) => ({ ...c, publicJwk: JSON.parse(c.public_jwk) }));
}

export function getCertPublic(sid) {
  const db = openDb();
  const row = db.prepare(`SELECT sid, label, algo, scopes, public_jwk, status FROM certs WHERE sid=?`).get(sid);
  if (!row) return null;
  return { ...row, publicJwk: JSON.parse(row.public_jwk) };
}

// 校验 SID + 密码, 通过后返回私钥 PEM(供签名用); 同时登记 use_count
export async function unlockCert(sid, password) {
  const db = openDb();
  const row = db.prepare(`SELECT sid, label, status, pwd_hash, private_pem FROM certs WHERE sid=?`).get(sid);
  if (!row) throw new Error('证书不存在');
  if (row.status !== 'active') throw new Error('证书已停用');
  const ok = await bcrypt.compare(password || '', row.pwd_hash);
  if (!ok) throw new Error('SID 或密码错误');
  db.prepare(`UPDATE certs SET last_used_at=datetime('now'), use_count=use_count+1 WHERE sid=?`).run(sid);
  return { sid: row.sid, label: row.label, privatePem: row.private_pem, algo: 'RSA-PSS-SHA384' };
}

export function setCertStatus(sid, status) {
  const db = openDb();
  db.prepare(`UPDATE certs SET status=? WHERE sid=?`).run(status, sid);
}

export function signPayload(privatePem, algo, payload) {
  const key = crypto.createPrivateKey(privatePem);
  const data = Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload));
  // 使用 createSign 显式 PSS 选项: 兼容所有 Node 主版本,
  // 与现有 ip-manager sign-dist.js 的 RSA-PSS-SHA384 输出位级一致
  const sign = crypto.createSign('RSA-SHA384');
  sign.update(data);
  sign.end();
  const sig = sign.sign({
    key,
    padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
    saltLength: crypto.constants.RSA_PSS_SALT_LENGTH_DIGEST,
  });
  return sig.toString('base64');
}

export function verifyPayload(publicJwk, algo, payload, signatureB64) {
  const key = crypto.createPublicKey({ key: publicJwk, format: 'jwk' });
  const data = Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload));
  const verify = crypto.createVerify('RSA-SHA384');
  verify.update(data);
  verify.end();
  return verify.verify(
    {
      key,
      padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
      saltLength: crypto.constants.RSA_PSS_SALT_LENGTH_DIGEST,
    },
    Buffer.from(signatureB64, 'base64'),
  );
}