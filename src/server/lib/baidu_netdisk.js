'use strict';
/**
 * Baidu Netdisk Node.js library - download & dlink resolution
 * Reverse-engineered from BaiduPCS-Go (v4.0.1) protocol.
 *
 * Zero-dependency (uses only built-in https/http/crypto modules).
 *
 * Usage:
 *   const { BaiduNetdisk } = require('./baidu_netdisk');
 *   const pan = new BaiduNetdisk({ bduss, stoken });
 *
 *   // resolve direct links (multiple CDN URLs)
 *   const urls = await pan.locateDownload('/我的资源/file.zip');
 *
 *   // resolve web dlink
 *   const dlink = await pan.getDlink([fsId]);
 *
 *   // download by fs_id or path (multi-section, resume-capable)
 *   await pan.download({ fsid, path, output, threads: 8, onProgress });
 */

const https = require('https');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const NETDISK_UA = 'netdisk;P2SP;3.0.0.8;netdisk;11.12.3;ANG-AN00;android-android;10.0;JSbridge4.4.0;jointBridge;1.1.0;';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36';
const APP_ID = '250528';
const PCS_HOST = 'd.pcs.baidu.com';
const PAN_HOST = 'pan.baidu.com';
const SIGN_SECRET = 'ebrcUYiuxaZv2XGu7KIYKxUrqnfOpDF'; // from netdisksign/locatedownloadsign.go

function devuid(feature) {
  return crypto.createHash('md5').update(feature).digest('hex').toUpperCase() + '|0';
}

function locateSign(uid, bduss, timeUnix) {
  const d = devuid(bduss);
  const r1 = crypto.createHash('sha1').update(bduss).digest('hex');
  const r = crypto.createHash('sha1').update(r1 + String(uid) + SIGN_SECRET + String(timeUnix) + d).digest('hex');
  return `time=${timeUnix}&rand=${r}&devuid=${encodeURIComponent(d)}&cuid=${encodeURIComponent(d)}`;
}

/** RC4 variant from netdisksign.Sign2(j=key, r=data); returns Buffer XOR'd with keystream */
function sign2(key, data) {
  const a = new Array(256);
  const p = [];
  const v = key.length;
  if (v === 0) return Buffer.alloc(data.length);
  for (let q = 0; q < 256; q++) {
    a[q] = key.charCodeAt((q % v + v) % v);
    p[q] = q;
  }
  let u = 0;
  for (let q = 0; q < 256; q++) {
    u = (u + p[q] + a[q]) % 256;
    const t = p[q]; p[q] = p[u]; p[u] = t;
  }
  u = 0;
  let i = 0;
  const out = Buffer.alloc(data.length);
  for (let q = 0; q < data.length; q++) {
    i = (i + 1) % 256;
    u = (u + p[i]) % 256;
    const t = p[i]; p[i] = p[u]; p[u] = t;
    const k = p[(p[i] + p[u]) % 256];
    out[q] = data.charCodeAt(q) ^ k;
  }
  return out;
}

/**
 * Minimal HTTP client. Options:
 *  - method, headers (object), body (Buffer|string)
 * Resolves { status, headers, body(Buffer) } following redirects.
 */
function httpRequest(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? https : http;
    const headers = Object.assign({}, opts.headers);
    if (opts.body) {
      headers['Content-Length'] = Buffer.byteLength(opts.body);
    }
    const req = mod.request(u, {
      method: opts.method || 'GET',
      headers,
      timeout: opts.timeout || 60000,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks);
        // decompress
        let data = body;
        const enc = (res.headers['content-encoding'] || '').toLowerCase();
        if (enc === 'gzip') { try { data = zlib.gunzipSync(body); } catch (e) {} }
        else if (enc === 'deflate') { try { data = zlib.inflateSync(body); } catch (e) {} }
        resolve({ status: res.statusCode, headers: res.headers, body: data });
      });
    });
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

class BaiduNetdisk {
  /**
   * @param {object} creds - { bduss, stoken? } or { cookies: 'BDUSS=..; STOKEN=..' }
   * @param {object} [options] - { appId, timeout }
   */
  constructor(creds = {}, options = {}) {
    this.cred = {};
    if (creds.cookies) {
      for (const pair of creds.cookies.split(';')) {
        const i = pair.indexOf('=');
        if (i > 0) this.cred[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
      }
    } else {
      if (creds.bduss) this.cred.BDUSS = creds.bduss;
      if (creds.stoken) this.cred.STOKEN = creds.stoken;
      if (creds.uk) this.cred.uk = String(creds.uk);
    }
    this.appId = options.appId || APP_ID;
    this.timeout = options.timeout || 60000;
    this._sign = null; // cached { sign, timestamp }
    this._pendingQr = null; // { sign, gid, callback } from getQrCode()
    if (options.debug) this._debug = typeof options.debug === 'string' ? options.debug : '/tmp/ipm-baidu.log';
  }

  get hasAuth() { return !!this.cred.BDUSS; }

  _cookieHeader(host) {
    const parts = [];
    for (const [k, v] of Object.entries(this.cred)) {
      parts.push(`${k}=${v}`);
    }
    return parts.join('; ');
  }

  /**
   * Generic request helper to pan.baidu.com
   */
  async _panRequest(urlPath, { params = {}, method = 'GET', body, ua = NETDISK_UA, referer } = {}) {
    const u = new URL(`https://${PAN_HOST}${urlPath}`);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    const headers = {
      'User-Agent': ua,
      'Accept': 'application/json, text/plain, */*',
      'Cookie': this._cookieHeader(PAN_HOST),
    };
    if (referer) headers['Referer'] = referer;
    const res = await httpRequest(u.toString(), { method, headers, body, timeout: this.timeout });
    let json;
    try { json = JSON.parse(res.body.toString('utf8')); }
    catch (e) { throw new Error(`pan API non-JSON response (${res.status}): ${res.body.toString('utf8').slice(0, 200)}`); }
    if (this._debug) {
      try {
        const fs = require('fs');
        const ck = Object.keys(headers).filter((k) => /cookie/i.test(k));
        const show = Object.assign({}, headers);
        for (const k of ck) show[k] = '<len=' + String(headers[k]).length + '>';
        fs.appendFileSync(this._debug,
          `${new Date().toISOString()} PAN ${method} ${u.pathname}${u.search.slice(0, 120)} HDR=${JSON.stringify(show).slice(0, 400)} ${res.status} errno=${json.errno} body=${JSON.stringify(json).slice(0, 220)}\n`);
      } catch (e) { /* ignore */ }
    }
    if (res.status >= 400 && json.errno === undefined) {
      const err = new Error(`pan API HTTP ${res.status}`);
      err.response = json;
      throw err;
    }
    return json;
  }

  async _getTemplateVariables(fields) {
    return this._panRequest('/api/gettemplatevariable', {
      params: {
        clienttype: 0, app_id: this.appId, web: 1,
        dp_logid: String(Date.now() * 100000 + Math.floor(Math.random() * 100000)),
        fields: JSON.stringify(fields),
      },
    });
  }

  /** Get (and cache) web page sign for /api/download */
  async _getSign() {
    if (this._sign) return this._sign;
    const data = await this._getTemplateVariables(['sign1', 'sign2', 'sign3', 'timestamp']);
    if (data.errno !== 0) throw new Error(`gettemplatevariable errno=${data.errno}`);
    const res = data.result;
    const signed = sign2(res.sign3, res.sign1).toString('base64');
    this._sign = { sign: signed, timestamp: res.timestamp };
    return this._sign;
  }

  /**
   * Resolve direct download links via pan web API (like web page).
   * @param {number[]|number} fidlist - one or more fs_ids
   * @param {object} [opts] - { type: 'dlink'|'...', vip }
   * @returns {Promise<Array<{fs_id, dlink}>>}
   */
  async getDlink(fidlist, opts = {}) {
    const ids = Array.isArray(fidlist) ? fidlist : [fidlist];
    const sig = await this._getSign();
    const data = await this._panRequest('/api/download', {
      params: {
        clienttype: 0, app_id: this.appId, web: 1,
        dp_logid: String(Date.now() * 100000 + Math.floor(Math.random() * 100000)),
        fidlist: JSON.stringify(ids),
        type: opts.type || 'dlink',
        vip: opts.vip || 0,
        sign: sig.sign,
        timestamp: sig.timestamp,
      },
      ua: BROWSER_UA,
      referer: 'https://pan.baidu.com/',
    });
    if (data.errno !== 0) throw new Error(`api/download errno=${data.errno} (sign may be stale; retry)`);
    return data.dlink || [];
  }

  /** Resolve the account's uid (uk) via the pan web API — needed to sign
   *  locatedownload (PCS) links with the REAL user id instead of the fallback. */
  async getUk() {
    const data = await this._panRequest('/api/user/getinfo', {
      params: {
        clienttype: 0, app_id: this.appId, web: 1,
        dp_logid: String(Date.now() * 100000 + Math.floor(Math.random() * 100000)),
      },
      ua: BROWSER_UA,
      referer: 'https://pan.baidu.com/',
    });
    const uk = data && data.uk;
    if (!uk) throw new Error('user/getinfo no uk');
    this.cred.uk = String(uk);
    return String(uk);
  }

  /**
   * Resolve direct links via PCS locatedownload API (Android client method).
   * Returns multiple CDN URLs (encrypt=0 only).
   * @param {string} pcsPath
   * @returns {Promise<string[]>}
   */
  async locateDownload(pcsPath) {
    const ts = Math.floor(Date.now() / 1000);
    const extra = locateSign(this._uid() || 1101291078191, this.cred.BDUSS, ts);
    const params = {
      ant: '1', check_blue: '1', es: '1', esl: '1',
      app_id: this.appId, method: 'locatedownload', path: pcsPath,
      ver: '4.0', clienttype: '17', channel: '0',
      apn_id: '1_0', freeisp: '0', queryfree: '0', use: '0',
      ...Object.fromEntries(extra.split('&').map(s => { const [k, v] = s.split('='); return [k, decodeURIComponent(v)]; })),
    };
    const u = new URL(`https://${PCS_HOST}/rest/2.0/pcs/file`);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    const res = await httpRequest(u.toString(), {
      method: 'POST',
      headers: {
        'User-Agent': NETDISK_UA,
        'Cookie': this._cookieHeader(PCS_HOST),
      },
      timeout: this.timeout,
    });
    let json;
    try { json = JSON.parse(res.body.toString('utf8')); }
    catch (e) { throw new Error(`locatedownload non-JSON (${res.status}): ${res.body.toString('utf8').slice(0, 200)}`); }
    const urls = (json.urls || []).filter(x => x.encrypt === 0).map(x => x.url);
    if (!urls.length) throw new Error(`locatedownload returned no URLs: ${JSON.stringify(json).slice(0, 300)}`);
    return urls;
  }

  /**
   * List files/directories in a directory.
   * @param {string} [dir='/'] - remote directory path
   * @param {object} [opts] - { order:'name'|'time'|'size', desc, num, page, showEmpty }
   * @returns {Promise<Array>} list of FileDirectory entries
   */
  async list(dir = '/', opts = {}) {
    const data = await this._panRequest('/api/list', {
      params: {
        clienttype: 0, app_id: this.appId, web: 1, dp_logid: String(Date.now()),
        dir,
        order: opts.order || 'time',
        desc: opts.desc || 1,
        num: opts.num || 100,
        page: opts.page || 1,
        showempty: opts.showEmpty ? 1 : 0,
      },
    });
    if (data.errno !== 0) throw new Error(`list errno=${data.errno}`);
    return data.list || [];
  }

  /**
   * Search files by keyword.
   * @param {string} key - keyword
   * @param {object} [opts] - { dir='/', recursive, num, page }
   * @returns {Promise<Array>}
   */
  async search(key, opts = {}) {
    const data = await this._panRequest('/api/search', {
      params: {
        clienttype: 0, app_id: this.appId, web: 1, dp_logid: String(Date.now()),
        key,
        dir: opts.dir || '/',
        recursion: opts.recursive ? 1 : 0,
        num: opts.num || 100,
        page: opts.page || 1,
      },
    });
    if (data.errno !== 0) throw new Error(`search errno=${data.errno}`);
    return data.list || [];
  }

  /**
   * Get disk quota / usage.
   * @returns {Promise<{total:number, used:number, remaining:number}>}
   */
  async quota() {
    const data = await this._panRequest('/api/quota', {
      params: { clienttype: 0, app_id: this.appId, web: 1, dp_logid: String(Date.now()) },
    });
    if (data.errno !== 0) throw new Error(`quota errno=${data.errno}`);
    return data;
  }

  /**
   * List share records (created shares).
   * @param {object} [opts] - { page, desc, order }
   * @returns {Promise<Array>}
   */
  async listShares(opts = {}) {
    const data = await this._panRequest('/share/record', {
      params: {
        clienttype: 0, app_id: this.appId, web: 1, dp_logid: String(Date.now()),
        page: opts.page || 1,
        desc: opts.desc || 1,
        order: opts.order || 'time',
      },
    });
    if (data.errno !== 0) throw new Error(`share/record errno=${data.errno}`);
    return data.list || {};
  }

  /**
   * Create a share link for files.
   * @param {string[]} paths - remote paths to share
   * @param {object} [opts] - { password, period, shareType }
   * @returns {Promise<object>} { shareid, link, pwd? }
   */
  async shareCreate(paths, opts = {}) {
    const period = opts.period || 7; // -1 never, 7 days, 30 days
    const data = await this._panRequest('/share/set', {
      method: 'POST',
      body: new URLSearchParams({
        path_list: JSON.stringify(paths),
        schannel: 4,
        channel_list: JSON.stringify([]),
        period,
        pwd: opts.password || '',
        share_type: opts.shareType || 9,
      }).toString(),
      ua: BROWSER_UA,
    });
    if (data.errno !== 0) throw new Error(`share/set errno=${data.errno}`);
    return data;
  }

  /**
   * Cancel shares.
   * @param {number[]} shareIds
   * @returns {Promise<object>}
   */
  async shareCancel(shareIds) {
    const data = await this._panRequest('/share/cancel', {
      method: 'POST',
      body: new URLSearchParams({ shareid_list: JSON.stringify(shareIds) }).toString(),
      ua: BROWSER_UA,
    });
    if (data.errno !== 0) throw new Error(`share/cancel errno=${data.errno}`);
    return data;
  }

  /**
   * Get file metadata (by paths).
   * @param {string[]|string} paths
   * @returns {Promise<Array>}
   */
  async meta(paths) {
    const arr = Array.isArray(paths) ? paths : [paths];
    const data = await this._panRequest('/api/filemetas', {
      method: 'POST',
      body: new URLSearchParams({
        target: JSON.stringify(arr),
        dlink: 0,
      }).toString(),
      ua: BROWSER_UA,
    });
    if (data.errno !== 0) throw new Error(`filemetas errno=${data.errno}`);
    return data.info || [];
  }

  /**
   * Get a QR-code login ticket from Baidu passport (扫码登录).
   * Uses the current passport.v2 getqrcode flow (tpl=mn) which returns JSONP.
   * @returns {Promise<{sign: string, img: string, gid: string, callback: string}>}
   */
  async getQrCode() {
    const gid = this._makeGid();
    const callback = 'tangram_guid_' + Date.now();
    const tt = Date.now();
    const u = 'https://passport.baidu.com/v2/api/getqrcode?lp=pc&qrloginfrom=pc&gid=' + gid +
      '&callback=' + callback + '&apiver=v3&tt=' + tt + '&tpl=mn&_=' + (tt + 2);
    const res = await this._followRedirects(u, { ua: BROWSER_UA, timeout: this.timeout });
    const json = this._parseJsonp(res.body.toString('utf8'));
    if (Number(json.errno) !== 0) throw new Error(`getqrcode errno=${json.errno} (${json.prompt || json.errmsg || json.msg || ''})`);
    if (!json.sign || !json.imgurl) throw new Error(`getqrcode missing sign/imgurl: ${JSON.stringify(json).slice(0, 200)}`);
    const sign = String(json.sign);
    this._pendingQr = { sign, gid, callback };
    const img = /^https?:\/\//.test(json.imgurl) ? json.imgurl : 'https://' + json.imgurl.replace(/^(\/)+/, '');
    return { sign, gid, callback, img };
  }

  /**
   * Poll the QR login state via passport channel/unicast. Once the user scans
   * AND confirms on their phone, unicast reports errno=0 with channel_v.status=0
   * and a temp bduss; this method exchanges it for the real cookies via
   * /v3/login/main/qrbdusslogin.
   * @param {string} sign - from getQrCode()
   * @param {object} [opts] - { intervalMs=2000, timeoutMs=120000, onPoll(json), gid, callback }
   * @returns {Promise<{cookies: Record<string,string>, data: any}>}
   */
  async pollForLogin(sign, opts = {}) {
    const intervalMs = opts.intervalMs || 2000;
    const timeoutMs = opts.timeoutMs || 120000;
    const deadline = Date.now() + timeoutMs;
    const ctx = this._pendingQr && this._pendingQr.sign === sign ? this._pendingQr : null;
    const gid = opts.gid || (ctx && ctx.gid) || this._makeGid();
    const callback = opts.callback || (ctx && ctx.callback) || 'tangram_guid_' + Date.now();
    const base = 'https://passport.baidu.com/channel/unicast?channel_id=' + sign + '&gid=' + gid + '&tpl=mn';
    while (Date.now() < deadline) {
      const tt = Date.now();
      const u = base + '&callback=' + callback + '&apiver=v3&tt=' + tt + '&_=' + (tt + 2) + '&_sdkFrom=1';
      const res = await this._followRedirects(u, { ua: BROWSER_UA, timeout: this.timeout });
      const text = res.body.toString('utf8').trim();
      let json = {};
      try { json = this._parseJsonp(text); } catch (e) { /* transient/empty */ }
      const errno = Number(json.errno);
      let cv = null;
      if (json.channel_v) {
        try { cv = typeof json.channel_v === 'string' ? JSON.parse(json.channel_v) : json.channel_v; } catch (e) { /* ignored */ }
      }
      if (opts.onPoll) opts.onPoll({ errno, channel_v: cv, raw: json });
      if (errno === 0 && cv && Number(cv.status) === 0 && cv.v) {
        const cookies = await this._qrFinalize(cv.v);
        this._pendingQr = null;
        return { cookies, data: json };
      }
      if (errno !== 0 && errno !== 1 && errno !== -1 && errno !== -3) {
        this._pendingQr = null;
        throw new Error(`qrcode errno=${errno} (${json.errmsg || json.msg || '未知状态'})`);
      }
      await sleep(intervalMs);
    }
    this._pendingQr = null;
    throw new Error('扫码登录超时');
  }

  /** Exchange the temp bduss from unicast for the real login cookies. */
  async _qrFinalize(bduss) {
    const tt = Date.now();
    const cb = 'bd__cbs__' + String(tt).slice(-9) + Math.floor(Math.random() * 10);
    const u = 'https://passport.baidu.com/v3/login/main/qrbdusslogin?bduss=' + encodeURIComponent(bduss) +
      '&v=' + tt + '&u=' + encodeURIComponent('https://pan.baidu.com/disk/home') +
      '&loginVersion=v4&qrcode=1&tpl=mn&apiver=v3&tt=' + tt + '&traceid=&time=' + Math.floor(tt / 1000) + '&callback=' + cb;
    const res = await this._followRedirects(u, { ua: BROWSER_UA, timeout: this.timeout });
    const cookies = this._extractCookies(res.headers);
    if (!cookies.BDUSS) {
      throw new Error(`qrbdusslogin failed (${res.status}): ${res.body.toString('utf8').slice(0, 300)}`);
    }
    return cookies;
  }

  /** random GUID in the shape Baidu's frontend uses for gid */
  _makeGid() {
    const chars = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx';
    let out = '';
    for (const z of chars) {
      if (z === 'x') out += Math.floor(Math.random() * 16).toString(16);
      else if (z === 'y') out += (3 & Math.floor(Math.random() * 16) | 8).toString(16);
      else out += z;
    }
    return out.toUpperCase();
  }

  /** parse a JSONP body like tangram_guid_123({...}) or bd__cbs__4({...}) */
  _parseJsonp(body) {
    const m = /^[^(]*\(([\s\S]*)\)\s*;?\s*$/.exec(body);
    if (!m) throw new Error('not JSONP: ' + body.slice(0, 120));
    return JSON.parse(m[1]);
  }

  /** follow redirects up to 5 hops */
  async _followRedirects(url, opts = {}) {
    let cur = url;
    for (let i = 0; i < 5; i++) {
      const res = await httpRequest(cur, {
        method: 'GET',
        headers: { 'User-Agent': opts.ua || BROWSER_UA, 'Accept': 'application/json, text/plain, */*' },
        timeout: opts.timeout || this.timeout,
      });
      if (res.status >= 300 && res.status < 400 && res.headers.location) {
        cur = new URL(res.headers.location, cur).toString();
        continue;
      }
      return res;
    }
    throw new Error('too many redirects');
  }

  _toJson(res, what) {
    try { return JSON.parse(res.body.toString('utf8')); }
    catch (e) { throw new Error(`${what} non-JSON (${res.status}): ${res.body.toString('utf8').slice(0, 200)}`); }
  }

  _extractCookies(headers) {
    const out = {};
    let sc = headers['set-cookie'] || [];
    if (typeof sc === 'string') sc = [sc];
    for (const raw of sc) {
      const first = raw.split(';')[0];
      const i = first.indexOf('=');
      if (i > 0) {
        const k = first.slice(0, i).trim();
        const v = first.slice(i + 1).trim();
        if (['BDUSS', 'STOKEN', 'BAIDUID', 'uk', 'PANPSC'].includes(k)) out[k] = v;
      }
    }
    return out;
  }

  _uid() { return this.cred.uk ? Number(this.cred.uk) : null; }

  /**
   * Download a remote file (by fs_id or path) with multi-section parallelism.
   * @param {object} opts - { fsid?, path?, output, threads=8, chunkSize=1MB, onProgress, overwrite }
   */
  async download(opts) {
    if (!opts.output) throw new Error('output required');
    let urls;
    if (opts.urls) {
      urls = opts.urls;
    } else if (opts.path) {
      urls = await this.locateDownload(opts.path);
    } else if (opts.fsid) {
      const dlinks = await this.getDlink([opts.fsid]);
      if (!dlinks.length) throw new Error('no dlink returned');
      urls = [dlinks[0].dlink];
    } else {
      throw new Error('need fsid, path or urls');
    }

    const threads = opts.threads || 8;
    const chunkSize = opts.chunkSize || (1 << 20);
    const output = opts.output;

    // check size via first URL
    const size = await this._headSize(urls[0]);
    if (size <= 0) throw new Error(`cannot determine file size (got ${size})`);

    // resume: if output exists with .bnd.resume marker, reuse
    const stateFile = output + '.bnd';
    let ranges = [];
    let fd;
    if (fs.existsSync(output) && fs.existsSync(stateFile)) {
      try {
        const st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        if (st.size === size) {
          ranges = st.ranges.filter(r => !r.done);
          fd = fs.openSync(output, 'r+');
        }
      } catch (e) {}
    }
    if (!fd) {
      fd = fs.openSync(output, 'w');
      fs.ftruncateSync(fd, size);
      const n = Math.ceil(size / chunkSize);
      ranges = [];
      for (let i = 0; i < n; i++) {
        const start = i * chunkSize;
        const end = Math.min(start + chunkSize, size) - 1;
        ranges.push({ start, end, done: false, bytes: 0 });
      }
    }
    this._fd = fd;

    const progress = { downloaded: 0, started: Date.now() };
    for (const r of ranges) if (r.done) progress.downloaded += (r.end - r.start + 1);

    const report = () => {
      if (opts.onProgress) {
        const elapsed = (Date.now() - progress.started) / 1000 || 0.001;
        opts.onProgress({
          size, downloaded: progress.downloaded, ranges: ranges.length,
          doneRanges: ranges.filter(r => r.done).length,
          speed: progress.downloaded / elapsed,
        });
      }
    };
    const iv = setInterval(report, 1000);

    let next = 0;
    const lock = Promise.resolve();
    const worker = async (wi) => {
      // pick next incomplete range
      while (true) {
        let idx = -1;
        // simple atomic-ish pick over shared array (single-threaded JS OK)
        for (let i = 0; i < ranges.length; i++) {
          if (!ranges[i].done && !ranges[i]._busy) { idx = i; break; }
        }
        if (idx < 0) return;
        const r = ranges[idx];
        r._busy = true;
        const url = urls[wi % urls.length];
        await this._fetchRangeInto(fd, url, r, size, progress);
        if (r.done) {
          progress.downloaded += (r.end - r.start + 1);
          // periodic state save for resume
          if (idx % 50 === 0) {
            const sav = { size, ranges: ranges.map(rr => ({ start: rr.start, end: rr.end, done: rr.done })) };
            fs.writeFileSync(stateFile, JSON.stringify(sav));
          }
        }
      }
    };

    try {
      const workers = [];
      for (let i = 0; i < Math.min(threads, ranges.length); i++) workers.push(worker(i));
      await Promise.all(workers);
    } finally {
      clearInterval(iv);
      report();
      try { fs.closeSync(fd); } catch (e) {}
      this._fd = null;
      if (fs.existsSync(stateFile)) fs.unlinkSync(stateFile);
    }

    if (opts.onProgress) opts.onProgress({ size, downloaded: size, done: true });
    return output;
  }

  /** Fetch a byte range into file (with reconnect/retry). */
  async _fetchRangeInto(fd, url, r, fileSize, progress) {
    const chunkSize = (1 << 16);
    let cur = r.start + r.bytes;
    let attempts = 0;
    while (cur <= r.end) {
      attempts++;
      if (attempts > 20) { console.error(`range ${r.start}-${r.end} giving up at ${cur}, ${attempts} attempts`); return; }
      try {
        const res = await httpRequest(url, {
          method: 'GET',
          headers: {
            'User-Agent': NETDISK_UA,
            'Range': `bytes=${cur}-${r.end}`,
          },
          timeout: 30000,
        });
        if (res.status === 206 && res.body.length > 0) {
          // stream to file in the recent buffer + then continue range
          const data = res.body;
          fs.writeSync(fd, data, 0, data.length, cur);
          cur += data.length;
          r.bytes = cur - r.start;
          attempts = 0;
        } else if (res.status === 200 && res.body.length > 0) {
          // server ignored range - copy whole buffer
          throw new Error('server returned 200 (no range support)');
        } else {
          // 403/416 etc - backoff & retry
          await sleep(500 * Math.min(attempts, 4));
        }
      } catch (e) {
        await sleep(300 * Math.min(attempts, 5));
      }
    }
    r.done = true;
    r._busy = false;
  }

  /** HEAD/range-0 GET to find Content-Length (or x-bs-file-size) */
  async _headSize(url) {
    const res = await httpRequest(url, {
      method: 'GET',
      headers: { 'User-Agent': NETDISK_UA, 'Range': 'bytes=0-0' },
      timeout: 30000,
    });
    if (res.status === 206 && res.headers['content-range']) {
      const m = /\/\s*(\d+)\s*$/.exec(res.headers['content-range']);
      if (m) return Number(m[1]);
    }
    const bs = res.headers['x-bs-file-size'];
    if (bs) return Number(bs);
    if (res.status === 200) return res.body.length;
    return 0;
  }
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

module.exports = { BaiduNetdisk, sign2, devuid, locateSign, NETDISK_UA, BROWSER_UA }