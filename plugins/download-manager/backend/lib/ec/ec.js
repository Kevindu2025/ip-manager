// Minimal aMule EC (External Connections) client built on ECProtocol.
// Talks the binary EC protocol over TCP (default 127.0.0.1:4712) — no
// amulecmd subprocess, no command injection surface, and we get real
// per-download progress, pause/resume and cancel.
//
// ECProtocol/ECDefs are from https://github.com/got3nks/amule-ec-node (MIT),
// tested against aMule 2.3.3.

const ECProtocol = require('./ECProtocol');
const { EC_OPCODES, EC_TAGS, EC_TAG_TYPES } = require('./ECDefs');

const EC_PORT = parseInt(process.env.AMULE_EC_PORT || '4712', 10);

function sanitizeTagName(s) {
  const m = /^[\w\-. ]{1,255}$/.exec(String(s || '').trim());
  return m ? m[0] : 'unknown';
}

class AmuleEC {
  constructor(password, { host = '127.0.0.1', port = EC_PORT, timeoutMs = 6000 } = {}) {
    this.password = password;
    this.host = host;
    this.port = port;
    this.timeoutMs = timeoutMs;
    this.session = null;
  }

  async connect() {
    if (this.session) this.close();
    const session = new ECProtocol(this.host, this.port, this.password, {
      requestTimeout: this.timeoutMs,
    });
    try {
      await session.connect();
      await session.authenticate();
    } catch (e) {
      try {
        session.close();
      } catch {
        /* ignore */
      }
      const msg = String(e.message || e);
      if (/ECONNREFUSED|connect ECONNREFUSED|Cannot find/i.test(msg)) {
        throw new Error('aMule EC 端口 ' + this.port + ' 拒绝连接(amuled 未运行)');
      }
      if (/Authentication failed/i.test(msg)) {
        throw new Error('aMule EC 认证失败 — ECPassword 与 amule.conf 不一致,请重启组件');
      }
      throw new Error('aMule EC 连接失败: ' + msg.slice(0, 200));
    }
    this.session = session;
    return this;
  }

  close() {
    if (this.session) {
      try {
        this.session.close();
      } catch {
        /* ignore */
      }
      this.session = null;
    }
  }

  // Reusable request helper — opens a short-lived connection per call so a
  // crashed daemon can never wedge the plugin.
  async _withSession(fn) {
    if (this.session) {
      try {
        return await fn(this.session);
      } catch {
        this.close();
      }
    }
    const session = new ECProtocol(this.host, this.port, this.password, {
      requestTimeout: this.timeoutMs,
    });
    try {
      await session.connect();
      await session.authenticate();
    } catch (e) {
      try {
        session.close();
      } catch {
        /* ignore */
      }
      const msg = String(e.message || e);
      throw new Error(
        /Authentication failed/i.test(msg) ? 'aMule EC 认证失败' : 'aMule EC 不可用(' + msg.slice(0, 120) + ')',
      );
    }
    this.session = session;
    return fn(session);
  }

  async addLink(link) {
    const r = await this._withSession((s) => {
      const reqTags = [
        s.createTag(EC_TAGS.EC_TAG_STRING, EC_TAG_TYPES.EC_TAGTYPE_STRING, link, [
          {
            tagId: EC_TAGS.EC_TAG_PARTFILE_CAT,
            tagType: EC_TAG_TYPES.EC_TAGTYPE_UINT32,
            value: 0,
          },
        ]),
      ];
      return s.sendPacket(EC_OPCODES.EC_OP_ADD_LINK, reqTags);
    });
    if (r.opcode !== EC_OPCODES.EC_OP_NOOP && r.opcode !== EC_OPCODES.EC_OP_STRINGS) {
      throw new Error('aMule 拒绝添加链接 (opcode 0x' + r.opcode.toString(16) + ')');
    }
    return true;
  }

  _parsePartFile(tag) {
    const out = { name: null, hash: null, size: 0, done: 0, speed: 0, status: 0, stopped: 0 };
    for (const sub of tag.children || []) {
      const v = sub.humanValue;
      switch (sub.tagId) {
        case EC_TAGS.EC_TAG_PARTFILE_NAME:
          out.name = sanitizeTagName(v);
          break;
        case EC_TAGS.EC_TAG_PARTFILE_HASH:
          out.hash = String(v || '').toLowerCase();
          break;
        case EC_TAGS.EC_TAG_PARTFILE_SIZE_FULL:
          out.size = Number(v) || 0;
          break;
        case EC_TAGS.EC_TAG_PARTFILE_SIZE_DONE:
          out.done = Number(v) || 0;
          break;
        case EC_TAGS.EC_TAG_PARTFILE_SPEED:
          out.speed = Number(v) || 0;
          break;
        case EC_TAGS.EC_TAG_PARTFILE_STATUS:
          out.status = Number(v) || 0;
          break;
        case EC_TAGS.EC_TAG_PARTFILE_STOPPED:
          out.stopped = Number(v) || 0;
          break;
        default:
          break;
      }
    }
    return out;
  }

  async getDownloadQueue() {
    const r = await this._withSession((s) => s.sendPacket(EC_OPCODES.EC_OP_GET_DLOAD_QUEUE, []));
    const parts = [];
    for (const tag of r.tags || []) {
      if (tag.tagId !== EC_TAGS.EC_TAG_PARTFILE) continue;
      parts.push(this._parsePartFile(tag));
    }
    return parts;
  }

  async _fileCommand(opcode, hash) {
    const r = await this._withSession((s) => {
      const reqTags = [s.createTag(EC_TAGS.EC_TAG_PARTFILE, EC_TAG_TYPES.EC_TAGTYPE_HASH16, hash)];
      return s.sendPacket(opcode, reqTags);
    });
    return r.opcode === EC_OPCODES.EC_OP_NOOP;
  }

  async pause(hash) {
    return this._fileCommand(EC_OPCODES.EC_OP_PARTFILE_PAUSE, hash);
  }

  async resume(hash) {
    return this._fileCommand(EC_OPCODES.EC_OP_PARTFILE_RESUME, hash);
  }

  async cancel(hash) {
    return this._fileCommand(EC_OPCODES.EC_OP_PARTFILE_DELETE, hash);
  }
}

module.exports = { AmuleEC, EC_PORT };
