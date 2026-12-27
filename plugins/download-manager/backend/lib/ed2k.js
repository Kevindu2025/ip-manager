// ed2k:// URL parser + ed2k hash computation (RFC 1320 MD4 in pure JS).
// Node.js >=17 dropped MD4 from crypto.createHash, so we implement it inline.

const fs = require('fs');

const CHUNK_SIZE = 9728000; // 9500 KB exact per eDonkey spec

// ===== MD4 (RFC 1320) =====
function md4(buf) {
  const F = (x, y, z) => ((x & y) | (~x & z)) >>> 0;
  const G = (x, y, z) => ((x & y) | (x & z) | (y & z)) >>> 0;
  const H = (x, y, z) => (x ^ y ^ z) >>> 0;
  const rotl = (x, n) => ((x << n) | (x >>> (32 - n))) >>> 0;

  let a = 0x67452301,
    b = 0xefcdab89,
    c = 0x98badcfe,
    d = 0x10325476;
  const len = buf.length;
  const bitLen = len * 8;

  // Pad: 0x80 then zeros until length % 64 == 56, then 8-byte LE bit-length.
  const padded = Buffer.alloc(((len + 9 + 63) >> 6) << 6);
  buf.copy(padded, 0);
  padded[len] = 0x80;
  padded.writeUInt32LE(bitLen & 0xffffffff, padded.length - 8);
  padded.writeUInt32LE(Math.floor(bitLen / 0x100000000), padded.length - 4);

  const X = new Array(16);
  for (let i = 0; i < padded.length; i += 64) {
    for (let j = 0; j < 16; j++) X[j] = padded.readUInt32LE(i + j * 4);
    const AA = a,
      BB = b,
      CC = c,
      DD = d;

    // Round 1
    a = rotl((a + F(b, c, d) + X[0]) >>> 0, 3);
    d = rotl((d + F(a, b, c) + X[1]) >>> 0, 7);
    c = rotl((c + F(d, a, b) + X[2]) >>> 0, 11);
    b = rotl((b + F(c, d, a) + X[3]) >>> 0, 19);
    a = rotl((a + F(b, c, d) + X[4]) >>> 0, 3);
    d = rotl((d + F(a, b, c) + X[5]) >>> 0, 7);
    c = rotl((c + F(d, a, b) + X[6]) >>> 0, 11);
    b = rotl((b + F(c, d, a) + X[7]) >>> 0, 19);
    a = rotl((a + F(b, c, d) + X[8]) >>> 0, 3);
    d = rotl((d + F(a, b, c) + X[9]) >>> 0, 7);
    c = rotl((c + F(d, a, b) + X[10]) >>> 0, 11);
    b = rotl((b + F(c, d, a) + X[11]) >>> 0, 19);
    a = rotl((a + F(b, c, d) + X[12]) >>> 0, 3);
    d = rotl((d + F(a, b, c) + X[13]) >>> 0, 7);
    c = rotl((c + F(d, a, b) + X[14]) >>> 0, 11);
    b = rotl((b + F(c, d, a) + X[15]) >>> 0, 19);

    // Round 2
    a = rotl((a + G(b, c, d) + X[0] + 0x5a827999) >>> 0, 3);
    d = rotl((d + G(a, b, c) + X[4] + 0x5a827999) >>> 0, 5);
    c = rotl((c + G(d, a, b) + X[8] + 0x5a827999) >>> 0, 9);
    b = rotl((b + G(c, d, a) + X[12] + 0x5a827999) >>> 0, 13);
    a = rotl((a + G(b, c, d) + X[1] + 0x5a827999) >>> 0, 3);
    d = rotl((d + G(a, b, c) + X[5] + 0x5a827999) >>> 0, 5);
    c = rotl((c + G(d, a, b) + X[9] + 0x5a827999) >>> 0, 9);
    b = rotl((b + G(c, d, a) + X[13] + 0x5a827999) >>> 0, 13);
    a = rotl((a + G(b, c, d) + X[2] + 0x5a827999) >>> 0, 3);
    d = rotl((d + G(a, b, c) + X[6] + 0x5a827999) >>> 0, 5);
    c = rotl((c + G(d, a, b) + X[10] + 0x5a827999) >>> 0, 9);
    b = rotl((b + G(c, d, a) + X[14] + 0x5a827999) >>> 0, 13);
    a = rotl((a + G(b, c, d) + X[3] + 0x5a827999) >>> 0, 3);
    d = rotl((d + G(a, b, c) + X[7] + 0x5a827999) >>> 0, 5);
    c = rotl((c + G(d, a, b) + X[11] + 0x5a827999) >>> 0, 9);
    b = rotl((b + G(c, d, a) + X[15] + 0x5a827999) >>> 0, 13);

    // Round 3
    a = rotl((a + H(b, c, d) + X[0] + 0x6ed9eba1) >>> 0, 3);
    d = rotl((d + H(a, b, c) + X[8] + 0x6ed9eba1) >>> 0, 9);
    c = rotl((c + H(d, a, b) + X[4] + 0x6ed9eba1) >>> 0, 11);
    b = rotl((b + H(c, d, a) + X[12] + 0x6ed9eba1) >>> 0, 15);
    a = rotl((a + H(b, c, d) + X[2] + 0x6ed9eba1) >>> 0, 3);
    d = rotl((d + H(a, b, c) + X[10] + 0x6ed9eba1) >>> 0, 9);
    c = rotl((c + H(d, a, b) + X[6] + 0x6ed9eba1) >>> 0, 11);
    b = rotl((b + H(c, d, a) + X[14] + 0x6ed9eba1) >>> 0, 15);
    a = rotl((a + H(b, c, d) + X[1] + 0x6ed9eba1) >>> 0, 3);
    d = rotl((d + H(a, b, c) + X[9] + 0x6ed9eba1) >>> 0, 9);
    c = rotl((c + H(d, a, b) + X[5] + 0x6ed9eba1) >>> 0, 11);
    b = rotl((b + H(c, d, a) + X[13] + 0x6ed9eba1) >>> 0, 15);
    a = rotl((a + H(b, c, d) + X[3] + 0x6ed9eba1) >>> 0, 3);
    d = rotl((d + H(a, b, c) + X[11] + 0x6ed9eba1) >>> 0, 9);
    c = rotl((c + H(d, a, b) + X[7] + 0x6ed9eba1) >>> 0, 11);
    b = rotl((b + H(c, d, a) + X[15] + 0x6ed9eba1) >>> 0, 15);

    a = (a + AA) >>> 0;
    b = (b + BB) >>> 0;
    c = (c + CC) >>> 0;
    d = (d + DD) >>> 0;
  }

  const out = Buffer.alloc(16);
  out.writeUInt32LE(a, 0);
  out.writeUInt32LE(b, 4);
  out.writeUInt32LE(c, 8);
  out.writeUInt32LE(d, 12);
  return out;
}

// RFC 1320 test vectors — sanity check on first require.
(function selfTest() {
  const vectors = [
    ['', '31d6cfe0d16ae931b73c59d7e0c089c0'],
    ['a', 'bde52cb31de33e46245e05fbdbd6fb24'],
    ['abc', 'a448017aaf21d8525fc10ae87aa6729d'],
    ['message digest', 'd9130a8164549fe818874806e1c7014b'],
    ['abcdefghijklmnopqrstuvwxyz', 'd79e1c308aa5bbcdeea8ed63df412da9'],
    ['ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789', '043f8582f241db351ce627e153e7f0e4'],
    [
      '12345678901234567890123456789012345678901234567890123456789012345678901234567890',
      'e33b4ddc9c38f2199c3e7b164fcc0536',
    ],
  ];
  for (const [input, expected] of vectors) {
    const actual = md4(Buffer.from(input)).toString('hex');
    if (actual !== expected) {
      throw new Error(`MD4 self-test failed for "${input}": expected ${expected}, got ${actual}`);
    }
  }
})();

// ===== ed2k file hash =====
async function ed2kHashFile(filePath) {
  const fd = await fs.promises.open(filePath, 'r');
  try {
    const stat = await fd.stat();
    if (stat.size === 0) return md4(Buffer.alloc(0)).toString('hex');

    if (stat.size <= CHUNK_SIZE) {
      const buf = Buffer.alloc(stat.size);
      await fd.read(buf, 0, stat.size, 0);
      return md4(buf).toString('hex');
    }

    const chunks = [];
    let pos = 0;
    while (pos < stat.size) {
      const toRead = Math.min(CHUNK_SIZE, stat.size - pos);
      const buf = Buffer.alloc(toRead);
      const { bytesRead } = await fd.read(buf, 0, toRead, pos);
      if (bytesRead === 0) break;
      const slice = bytesRead === toRead ? buf : buf.subarray(0, bytesRead);
      chunks.push(md4(slice));
      pos += bytesRead;
    }
    // eD2k spec: when file size is exact multiple of CHUNK_SIZE, append MD4(empty).
    if (stat.size % CHUNK_SIZE === 0) {
      chunks.push(md4(Buffer.alloc(0)));
    }
    if (chunks.length === 1) return chunks[0].toString('hex');
    return md4(Buffer.concat(chunks)).toString('hex');
  } finally {
    await fd.close();
  }
}

// ===== ed2k:// URL parsing =====
function parseEd2k(url) {
  const trimmed = String(url || '').trim();
  let rest = trimmed;
  let scheme = 'ed2k';
  if (/^ed2ks:\/\//i.test(rest)) {
    scheme = 'ed2ks';
    rest = rest.slice(8);
  } else if (/^ed2k:\/\//i.test(rest)) {
    rest = rest.slice(7);
  } else throw new Error('不是有效的 ed2k/ed2ks 链接');

  const parts = rest.split('|');
  if (parts.length < 3) throw new Error('ed2k 链接格式错误');
  const type = parts[1];

  if (type === 'file') {
    if (parts.length < 6) throw new Error('ed2k 文件链接字段不足');
    const name = decodeURIComponent(parts[2] || '');
    const size = parseInt(parts[3], 10);
    const hash = (parts[4] || '').toLowerCase();
    if (!/^[a-f0-9]{32}$/.test(hash)) throw new Error('ed2k 哈希必须是 32 位十六进制');
    if (!Number.isFinite(size) || size < 0) throw new Error('ed2k 大小无效');
    return { scheme, type: 'file', name, size, hash };
  }
  if (type === 'server') {
    if (parts.length < 4) throw new Error('ed2k 服务器链接字段不足');
    return { scheme, type: 'server', host: parts[2] || '' };
  }
  if (type === 'search') {
    if (parts.length < 4) throw new Error('ed2k 搜索链接字段不足');
    return { scheme, type: 'search', query: decodeURIComponent(parts[2] || '') };
  }
  throw new Error('不支持的 ed2k 链接类型: ' + type);
}

function makeEd2kLink({ name, size, hash, scheme = 'ed2k' }) {
  const h = (hash || '').toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(h)) throw new Error('ed2k 哈希必须是 32 位十六进制');
  const sz = Number.isFinite(Number(size)) ? Number(size) : 0;
  const prefix = scheme === 'ed2ks' ? 'ed2ks://' : 'ed2k://';
  const encName = encodeURIComponent(name || 'unknown');
  return `${prefix}|file|${encName}|${sz}|${h}|/`;
}

module.exports = { parseEd2k, ed2kHashFile, makeEd2kLink, md4, CHUNK_SIZE };
