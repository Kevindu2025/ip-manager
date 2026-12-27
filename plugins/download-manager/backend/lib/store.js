// Encrypts a downloaded file with AES-256-GCM and inserts it into the `files`
// table with visibility='self', so the owner sees it in 文件管理 and nobody
// else does. Mirrors src/server/routes/files.ts encryption format exactly.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');

const { isWithin } = require('../security');

const UPLOAD_DIR = process.env.UPLOAD_DIR || './uploads';
const AES_KEY_LEN = 32;
const AES_IV_LEN = 16;

function ensureDir(d) {
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
}
ensureDir(UPLOAD_DIR);

// Never read or encrypt a path outside the uploads tree, even if an engine
// returns a manipulated file list.
function assertInsideUploads(srcPath) {
  if (!isWithin(UPLOAD_DIR, srcPath)) {
    throw new Error('拒绝导入下载目录之外的文件: ' + srcPath);
  }
}

function streamSha256(filePath) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(filePath);
    s.on('data', (c) => h.update(c));
    s.on('end', () => resolve(h.digest('hex')));
    s.on('error', reject);
  });
}

async function encryptToStorage(srcPath) {
  const ext = path.extname(srcPath);
  const storedName = uuidv4() + (ext || '');
  const finalPath = path.resolve(UPLOAD_DIR, storedName);
  const encPath = finalPath + '.enc';

  const sha256 = await streamSha256(srcPath);
  const stat = fs.statSync(srcPath);

  const fileKey = crypto.randomBytes(AES_KEY_LEN);
  const iv = crypto.randomBytes(AES_IV_LEN);
  const cipher = crypto.createCipheriv('aes-256-gcm', fileKey, iv);

  await new Promise((resolve, reject) => {
    const input = fs.createReadStream(srcPath);
    const output = fs.createWriteStream(encPath);
    input.on('error', reject);
    cipher.on('error', reject);
    output.on('error', reject);
    output.on('finish', resolve);
    input.pipe(cipher).pipe(output);
  });

  fs.renameSync(encPath, finalPath);

  return {
    storedName,
    sha256,
    size: stat.size,
    encMeta: JSON.stringify({
      method: 'aes-256-gcm',
      iv: iv.toString('hex'),
      key: fileKey.toString('hex'),
      salt: null,
      hasPassword: false,
    }),
  };
}

async function importToFiles(pool, { srcPath, originalName, ownerId, description }) {
  assertInsideUploads(srcPath);
  const { storedName, sha256, size, encMeta } = await encryptToStorage(srcPath);
  const result = await pool.query(
    `INSERT INTO files
       (original_name, stored_path, sha256, size, has_password, encrypted_key,
        description, images, owner_id, visibility, visible_to)
     VALUES ($1, $2, $3, $4, false, $5, $6, '[]', $7, 'self', '[]'::jsonb)
     RETURNING id, original_name, sha256, size`,
    [originalName, storedName, sha256, size, encMeta, description || null, ownerId],
  );
  return result.rows[0];
}

module.exports = { encryptToStorage, importToFiles, UPLOAD_DIR };
