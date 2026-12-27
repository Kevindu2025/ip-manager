const crypto = require('crypto');
const fs = require('fs');
const pem = fs.readFileSync('.keys/signing-key.pem', 'utf8');

function encryptPEM(pem, password) {
  const salt = crypto.randomBytes(16);
  const key = crypto.pbkdf2Sync(password, salt, 100000, 32, 'sha256');
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  let enc = cipher.update(pem, 'utf8', 'hex');
  enc += cipher.final('hex');
  const authTag = cipher.getAuthTag().toString('hex');
  return { salt: salt.toString('hex'), iv: iv.toString('hex'), data: enc, authTag };
}

const l2pw = "jadF+$mwS8PE7CDZbd-ZvWKeJ!S$KAsR@Ed7bUmY;F=#$tzp$E3x@ErNbbBCR!s6?a6=vmBRudNTtH'jT?z'@bNnU-abtQpBmf|ff'N";
const l3pw = '5=UAnU6C?AdJ6HNF#2:#jN5EtPe-Vx3ps6@VEFVZNUN=HDRtrX$Mr?DX-n2!?rny-e7';

const l2 = encryptPEM(pem, l2pw);
const l3 = encryptPEM(pem, l3pw);

const out = {
  L2: l2,
  L3: l3,
};

console.log(JSON.stringify(out, null, 2));
