import express from 'express';
import { createServer } from 'http';
import path from 'path';
import fs from 'fs';
import multer from 'multer';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { Pool } from 'pg';
import { config } from './db';
import {
  getMainScriptPath,
  isProcessAlive,
  killProcess,
  spawnDetached,
  getNodeCommand,
  IS_WIN,
} from './services/platform';

const dbPool = new Pool(config);

const APP_ROOT = path.resolve(__dirname, '..', '..');
const SSL_DIR = path.join(APP_ROOT, 'ssl');
const CONSOLE_PORT = parseInt(process.env.CONSOLE_PORT || '3001', 10);
const MAIN_PORT = parseInt(process.env.SERVER_PORT || '3000', 10);
const upload = multer({ dest: path.join(APP_ROOT, 'uploads'), limits: { fileSize: 2 * 1024 * 1024, files: 2 } });
const PID_FILE = path.join(APP_ROOT, '.main.pid');
const CONSOLE_KEY_FILE = path.join(APP_ROOT, '.console-key');

function loadConsoleKey(): string {
  if (fs.existsSync(CONSOLE_KEY_FILE)) return fs.readFileSync(CONSOLE_KEY_FILE, 'utf8').trim();
  const key = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(CONSOLE_KEY_FILE, key, { encoding: 'utf8', mode: 0o600 });
  return key;
}
const CONSOLE_KEY = loadConsoleKey();

function getMainPid(): number | null {
  try {
    if (fs.existsSync(PID_FILE)) {
      const pid = parseInt(fs.readFileSync(PID_FILE, 'utf-8').trim(), 10);
      if (!isNaN(pid)) return pid;
    }
  } catch {}
  return null;
}

function isMainRunning(): boolean {
  const pid = getMainPid();
  if (!pid) return false;
  if (!isProcessAlive(pid)) {
    try {
      fs.unlinkSync(PID_FILE);
    } catch {}
    return false;
  }
  return true;
}

const app = express();
const server = createServer(app);

app.use(express.json({ limit: '64kb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Cache-Control', 'no-cache');
  next();
});

app.use('/api/console', (req, res, next) => {
  const origin = req.headers.origin;
  if (origin) {
    try {
      const u = new URL(origin);
      if (!['127.0.0.1', 'localhost', '::1'].includes(u.hostname)) {
        return res.status(403).json({ code: 403, message: 'Origin rejected', data: null });
      }
    } catch {
      return res.status(403).json({ code: 403, message: 'Origin rejected', data: null });
    }
  }
  const supplied = String(req.headers['x-ipm-console-key'] || '');
  const expected = Buffer.from(CONSOLE_KEY);
  const actual = Buffer.from(supplied);
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    return res.status(401).json({ code: 401, message: 'Console authentication required', data: null });
  }
  next();
});

const CONSOLE_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="color-scheme" content="light dark">
<title>IP-Manager 控制台</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:'Segoe UI',system-ui,sans-serif;background:#1b1b1f;color:#e0e0e0;padding:24px;max-width:720px;margin:0 auto}
h1{font-size:22px;margin-bottom:4px}
.desc{color:#a0a0a0;font-size:13px;margin-bottom:24px}
.card{background:#2b2b2f;border:1px solid #4b4b4f;border-radius:8px;padding:20px;margin-bottom:16px}
.card h2{font-size:15px;font-weight:600;margin-bottom:12px}
.btn{display:inline-flex;align-items:center;gap:6px;padding:8px 20px;border:1px solid transparent;border-radius:4px;font-size:14px;font-weight:500;cursor:pointer;font-family:inherit}
.btn-primary{background:#60a8ff;color:#000;border-color:#60a8ff}
.btn-primary:hover{background:#4090e0}
.btn-danger{background:transparent;color:#d13438;border-color:#d13438;border-color:#d13438}
.btn-danger:hover{background:#2d1a1a}
.btn-success{background:#107c10;color:#fff}
.btn-warning{background:#d97e00;color:#fff}
input[type="file"]{margin:8px 0}
.status{font-size:12px;color:#a0a0a0;margin-top:8px}
.status.ok{color:#107c10}
.status.err{color:#d13438}
pre{background:#111;padding:12px;border-radius:4px;font-size:12px;overflow:auto;max-height:300px;margin-top:8px;color:#a0a0a0}
</style>
</head>
<body>
<h1>⚙ IP-Manager 控制台</h1>
<p class="desc">独立后台管理控制台 — 本机专用</p>
<div class="card">
  <h2>系统状态</h2>
  <div id="sysStatus">正在检测...</div>
</div>
<div class="card">
  <h2>主服务控制</h2>
  <div style="display:flex;gap:8px;flex-wrap:wrap">
    <button class="btn btn-success" onclick="startMain()">启动主服务</button>
    <button class="btn btn-warning" onclick="restartMain()">重启主服务</button>
    <button class="btn btn-danger" onclick="stopMain()">停止主服务</button>
  </div>
  <div class="status" id="mainStatus"></div>
</div>
<div class="card">
  <h2>控制台控制</h2>
  <div style="display:flex;gap:8px;flex-wrap:wrap">
    <button class="btn btn-danger" onclick="restartConsole()">重启控制台</button>
    <button class="btn btn-danger" onclick="stopConsole()">停止控制台</button>
  </div>
  <div class="status" id="consoleStatus"></div>
</div>
<div class="card">
  <h2>SSL 证书</h2>
  <p style="font-size:13px;color:#a0a0a0;margin-bottom:8px">上传 cert.pem + key.pem 启用 HTTPS</p>
  <input type="file" id="sslCertFile" accept=".pem,.crt,.pfx">
  <input type="file" id="sslKeyFile" accept=".pem,.key" style="margin-top:4px">
  <div style="margin-top:12px">
    <button class="btn btn-primary" onclick="uploadSsl()">上传 SSL 证书</button>
  </div>
  <div class="status" id="sslStatus"></div>
</div>
<div class="card">
  <h2>管理员密码</h2>
  <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
    <button class="btn btn-warning" onclick="showPassword()">查看密码信息</button>
    <input type="password" id="newPwd" placeholder="新密码 (至少6位)" style="padding:6px 8px;border:1px solid #4b4b4f;border-radius:4px;background:#1b1b1f;color:#e0e0e0;flex:1;min-width:120px">
    <button class="btn btn-danger" onclick="resetPassword()">重置</button>
  </div>
  <div class="status" id="pwdStatus"></div>
</div>
<div class="card">
  <h2>日志</h2>
  <pre id="logOutput">控制台就绪</pre>
</div>
<script>
const CONSOLE_KEY = '${CONSOLE_KEY}';
const nativeFetch = window.fetch.bind(window);
window.fetch = (input, init = {}) => {
  const url = typeof input === 'string' ? input : input.url;
  if (url.startsWith('/api/console')) {
    const headers = new Headers(init.headers || {});
    headers.set('X-IPM-Console-Key', CONSOLE_KEY);
    init = { ...init, headers };
  }
  return nativeFetch(input, init);
};
function log(msg){const el=document.getElementById('logOutput');el.textContent+='\\n['+new Date().toLocaleTimeString()+'] '+msg;el.scrollTop=el.scrollHeight}
async function api(path,method){
  try{const r=await fetch(path,{method});const j=await r.json();return j}
  catch(e){return {code:500,message:'请求失败: '+e.message}}
}
function setStatus(id,msg,ok){const el=document.getElementById(id);el.textContent=msg;el.className='status'+(ok?' ok':' err')}
async function startMain(){
  setStatus('mainStatus','正在启动主服务...');log('正在启动主服务...');
  const j=await api('/api/console/main/start','POST');setStatus('mainStatus',j.message,j.code===200);log(j.message);checkStatus();
}
async function restartMain(){
  setStatus('mainStatus','正在重启主服务...');log('正在重启主服务...');
  const j=await api('/api/console/main/restart','POST');setStatus('mainStatus',j.message,j.code===200);log(j.message);
  setTimeout(checkStatus,3000);
}
async function stopMain(){
  setStatus('mainStatus','正在停止主服务...');log('正在停止主服务...');
  const j=await api('/api/console/main/stop','POST');setStatus('mainStatus',j.message,j.code===200);log(j.message);
  setTimeout(checkStatus,2000);
}
async function restartConsole(){
  setStatus('consoleStatus','正在重启控制台...');log('正在重启控制台...');
  const j=await api('/api/console/restart','POST');setStatus('consoleStatus',j.message,j.code===200);log(j.message);
}
async function stopConsole(){
  setStatus('consoleStatus','正在停止控制台...');log('正在停止控制台...');
  const j=await api('/api/console/stop','POST');setStatus('consoleStatus',j.message,j.code===200);log(j.message);
}
async function uploadSsl(){
  const cert=document.getElementById('sslCertFile').files[0];const key=document.getElementById('sslKeyFile').files[0];
  if(!cert){setStatus('sslStatus','请选择证书文件',false);return}
  const fd=new FormData();fd.append('cert',cert);if(key)fd.append('key',key);
  setStatus('sslStatus','上传中...',true);
  try{const r=await fetch('/api/console/ssl',{method:'POST',body:fd});const j=await r.json();setStatus('sslStatus',j.message,j.code===200);log(j.message)}
  catch(e){setStatus('sslStatus','请求失败: '+e.message,false)}
}
async function showPassword(){
  setStatus('pwdStatus','查询中...',true);log('查询管理员密码...');
  const j=await api('/api/console/admin/password','GET');
  if(j.code===200){setStatus('pwdStatus','用户: '+j.data.username+' 创建于: '+new Date(j.data.created_at).toLocaleString()+' (密码不明文存储)',true);log('密码信息已获取')}
  else{setStatus('pwdStatus',j.message,false);log('获取失败: '+j.message)}
}
async function resetPassword(){
  const pwd=document.getElementById('newPwd').value;
  if(!pwd||pwd.length<6){setStatus('pwdStatus','密码至少6个字符',false);return}
  setStatus('pwdStatus','重置中...',true);log('正在重置管理员密码...');
  const j=await(await fetch('/api/console/admin/password',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',newPassword:pwd})})).json();
  if(j.code===200){setStatus('pwdStatus','✓ 密码已重置',true);log('密码已重置');document.getElementById('newPwd').value=''}
  else{setStatus('pwdStatus',j.message,false);log('重置失败: '+j.message)}
}
async function checkStatus(){
  try{
    const r=await fetch('/api/console/status');const j=await r.json();
    if(j.code===200){
      document.getElementById('sysStatus').innerHTML=
        '<div style="font-size:13px">主服务: '+(j.data.mainRunning?'<span style="color:#107c10">● 运行中</span> (PID '+j.data.mainPid+')':'<span style="color:#d13438">● 已停止</span>')+'</div>'+
        '<div style="font-size:13px">控制台: <span style="color:#107c10">● 运行中</span> (PID '+j.data.consolePid+')</div>'+
        '<div style="font-size:13px">平台: '+j.data.platform+'</div>'+
        '<div style="font-size:13px">SSL: '+(j.data.sslConfigured?'✓':'✗')+'</div>'+
        '<div style="font-size:13px">启动时间: '+new Date(j.data.uptime).toLocaleString()+'</div>';
    }
  }catch(e){document.getElementById('sysStatus').textContent='无法获取状态'}
}
checkStatus();setInterval(checkStatus,5000);
</script>
</body>
</html>`;

app.get('/', (_req, res) => res.send(CONSOLE_HTML));

app.get('/api/console/status', (_req, res) => {
  res.json({
    code: 200,
    message: 'success',
    data: {
      mainRunning: isMainRunning(),
      mainPid: getMainPid(),
      consolePid: process.pid,
      consolePort: CONSOLE_PORT,
      sslConfigured: fs.existsSync(path.join(SSL_DIR, 'cert.pem')),
      platform: process.platform,
      uptime: new Date().toISOString(),
    },
  });
});

app.post(
  '/api/console/ssl',
  upload.fields([
    { name: 'cert', maxCount: 1 },
    { name: 'key', maxCount: 1 },
  ]),
  (req, res) => {
    try {
      if (!fs.existsSync(SSL_DIR)) fs.mkdirSync(SSL_DIR, { recursive: true });
      const files = req.files as { [fieldname: string]: Express.Multer.File[] };
      if (!files['cert'] || !files['cert'][0]) {
        return res.status(400).json({ code: 400, message: '请上传证书文件', data: null });
      }
      const certPath = path.join(SSL_DIR, 'cert.pem');
      const keyPath = path.join(SSL_DIR, 'key.pem');
      fs.writeFileSync(certPath, fs.readFileSync(files['cert'][0].path));
      if (files['key'] && files['key'][0]) {
        fs.writeFileSync(keyPath, fs.readFileSync(files['key'][0].path));
      }
      Object.values(files)
        .flat()
        .forEach((f) => {
          try {
            fs.unlinkSync(f.path);
          } catch {}
        });
      res.json({ code: 200, message: 'SSL 证书已保存，重启主服务后生效', data: null });
    } catch (err: unknown) {
      res.status(500).json({ code: 500, message: '保存失败: ' + (err as Error).message, data: null });
    }
  },
);

function startMainProcess(): number | null {
  const mainScript = path.join(APP_ROOT, 'dist', 'server', 'server.js');
  if (!fs.existsSync(mainScript)) return null;
  const nodeExe = getNodeCommand();
  const child = spawnDetached(nodeExe, [mainScript], APP_ROOT);
  if (child.pid) {
    fs.writeFileSync(PID_FILE, String(child.pid));
    return child.pid;
  }
  return null;
}

function stopMainProcess(): boolean {
  const pid = getMainPid();
  if (!pid) return true;
  const killed = killProcess(pid, false);
  if (!killed) killProcess(pid, true);
  try {
    fs.unlinkSync(PID_FILE);
  } catch {}
  return true;
}

app.post('/api/console/main/start', (_req, res) => {
  if (isMainRunning()) {
    return res.json({ code: 200, message: '主服务已在运行中', data: null });
  }
  const pid = startMainProcess();
  if (pid) {
    res.json({ code: 200, message: `主服务已启动 (PID ${pid})`, data: null });
  } else {
    res.status(500).json({ code: 500, message: '启动失败，找不到 dist/server/server.js', data: null });
  }
});

app.post('/api/console/main/restart', (_req, res) => {
  stopMainProcess();
  const pid = startMainProcess();
  if (pid) {
    res.json({ code: 200, message: `主服务已重启 (PID ${pid})`, data: null });
  } else {
    res.status(500).json({ code: 500, message: '重启失败', data: null });
  }
});

app.post('/api/console/main/stop', (_req, res) => {
  const pid = getMainPid();
  if (!pid || !isMainRunning()) {
    return res.json({ code: 200, message: '主服务未运行', data: null });
  }
  stopMainProcess();
  res.json({ code: 200, message: `主服务已停止 (PID ${pid})`, data: null });
});

app.post('/api/console/restart', (_req, res) => {
  res.json({ code: 200, message: '控制台正在重启...', data: null });
  setTimeout(() => {
    const script = process.argv[1];
    const nodeExe = getNodeCommand();
    spawnDetached(nodeExe, [script], process.cwd());
    process.exit(0);
  }, 500);
});

app.post('/api/console/stop', (_req, res) => {
  res.json({ code: 200, message: '控制台正在停止...', data: null });
  setTimeout(() => process.exit(0), 500);
});

// ---- Admin password management ---- //

app.get('/api/console/admin/password', async (_req, res) => {
  try {
    const result = await dbPool.query('SELECT username, created_at FROM users WHERE username = $1', ['admin']);
    if (result.rows.length === 0) {
      return res.json({ code: 404, message: '管理员账号不存在', data: null });
    }
    res.json({
      code: 200,
      message: 'success',
      data: {
        username: result.rows[0].username,
        created_at: result.rows[0].created_at,
        note: '密码不会明文存储，如需重置请使用 POST 此接口',
      },
    });
  } catch (err: unknown) {
    res.status(500).json({ code: 500, message: '数据库查询失败: ' + (err as Error).message, data: null });
  }
});

app.post('/api/console/admin/password', async (req, res) => {
  try {
    const { username, newPassword } = req.body;
    const u = (username || 'admin').trim();
    if (!newPassword || newPassword.length < 12) {
      return res.status(400).json({ code: 400, message: '新密码至少 6 个字符', data: null });
    }
    const salt = await bcrypt.genSalt(12);
    const hash = await bcrypt.hash(newPassword, salt);
    const result = await dbPool.query(
      'UPDATE users SET password_hash = $1, updated_at = NOW() WHERE username = $2 RETURNING username, updated_at',
      [hash, u],
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ code: 404, message: `用户 ${u} 不存在`, data: null });
    }
    res.json({
      code: 200,
      message: `用户 ${u} 密码已重置`,
      data: { username: result.rows[0].username, updated_at: result.rows[0].updated_at },
    });
  } catch (err: unknown) {
    res.status(500).json({ code: 500, message: '重置失败: ' + (err as Error).message, data: null });
  }
});

// ---- Cleanup DB pool on exit ---- //
process.on('exit', () => {
  dbPool.end().catch(() => {});
});
process.on('SIGINT', () => {
  dbPool.end().catch(() => {});
  process.exit(0);
});
process.on('SIGTERM', () => {
  dbPool.end().catch(() => {});
  process.exit(0);
});

server.listen(CONSOLE_PORT, '127.0.0.1', () => {
  console.log(`⚙  IP-Manager 控制台已启动`);
  console.log(`   地址: http://127.0.0.1:${CONSOLE_PORT}`);
  console.log(`   平台: ${process.platform}`);
  console.log(`   主服务: ${isMainRunning() ? `运行中 (PID ${getMainPid()})` : '未启动'}`);
});
