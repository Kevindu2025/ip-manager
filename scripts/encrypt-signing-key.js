// Encrypt .keys/signing-key.pem -> plugins/git-manager/backend/signing-key.enc
// AES-256-GCM, key = sha256(password). Output: base64(iv + tag + ciphertext)
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const KEY_SRC = path.join(ROOT, '.keys', 'signing-key.pem');
const OUT = path.join(ROOT, 'plugins', 'git-manager', 'backend', 'signing-key.enc');
const PASSWORD = '1a2s3d@f';

const pem = fs.readFileSync(KEY_SRC);
const key = crypto.createHash('sha256').update(PASSWORD).digest();
const iv = crypto.randomBytes(12);
const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
const ciphertext = Buffer.concat([cipher.update(pem), cipher.final()]);
const tag = cipher.getAuthTag();
const payload = Buffer.concat([iv, tag, ciphertext]);
fs.writeFileSync(OUT, payload.toString('base64'));

const keyFromSha = crypto.createHash('sha256').update(PASSWORD).digest();
console.log('encrypted key written:', OUT, payload.length, 'bytes');
console.log('sha256(pw) as hex   :', keyFromSha.toString('hex').slice(0, 16) + '...');

// self test: decrypt
const buf = Buffer.from(fs.readFileSync(OUT, 'utf8'), 'base64');
const iv2 = buf.subarray(0, 12);
const tag2 = buf.subarray(12, 28);
const ct2 = buf.subarray(28);
const d = crypto.createDecipheriv('aes-256-gcm', keyFromSha, iv2);
d.setAuthTag(tag2);
const pem2 = Buffer.concat([d.update(ct2), d.final()]);
console.log('decrypt round-trip OK:', pem2.equals(pem));
