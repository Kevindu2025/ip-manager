import express from 'express';
import { createServer } from 'http';
import path from 'path';
import fs from 'fs';
import multer from 'multer';
import { spawn } from 'child_process';

const APP_ROOT = path.resolve(__dirname, '..', '..', '..');
const SSL_DIR = path.join(APP_ROOT, 'ssl');
const CONSOLE_PORT = parseInt(process.env.CONSOLE_PORT || '3001', 10);
const upload = multer({ dest: path.join(APP_ROOT, 'uploads') });

let _mainPid = process.ppid;

export function startConsoleServer(): void {
  const app = express();
  const server = createServer(app);

  app.use(express.json());
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Cache-Control', 'no-cache');
    next();
  });

  // Console HTML
  app.get('/', (_req, res) => {
    res.send(`<!DOCTYPE html>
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
.btn-danger{background:transparent;color:#d13438;border-color:#d13438}
.btn-danger:hover{background:#2d1a1a}
.btn-success{background:#107c10;color:#fff}
input[type="file"]{margin:8px 0}
.status{font-size:12px;color:#a0a0a0;margin-top:8px}
.status.ok{color:#107c10}
.status.err{color:#d13438}
pre{background:#111;padding:12px;border-radius:4px;font-size:12px;overflow:auto;max-height:200px;margin-top:8px;color:#a0a0a0}
</style>
</head>
<body>
<h1>⚙ IP-Manager 控制台</h1>
<p class="desc">本地管理控制台（仅本机可访问）</p>
<div class="card">
  <h2>系统状态</h2>
  <div id="sysStatus">正在检测...</div>
</div>
<div class="card">
  <h2>SSL 证书</h2>
  <p style="font-size:13px;color:#a0a0a0;margin-bottom:8px">上传 cert.pem + key.pem（或 cert.pfx）启用 HTTPS</p>
  <input type="file" id="sslCertFile" accept=".pem,.crt,.pfx">
  <input type="file" id="sslKeyFile" accept=".pem,.key" style="margin-top:4px">
  <div style="margin-top:12px">
    <button class="btn btn-primary" onclick="uploadSsl()">上传 SSL 证书</button>
  </div>
  <div class="status" id="sslStatus"></div>
</div>
<div class="card">
  <h2>服务控制</h2>
  <div style="display:flex;gap:8px;flex-wrap:wrap">
    <button class="btn btn-primary" onclick="restartService()">重启服务</button>
    <button class="btn btn-danger" onclick="stopService()">停止服务</button>
  </div>
  <div class="status" id="svcStatus"></div>
</div>
<div class="card">
  <h2>日志</h2>
  <pre id="logOutput">控制台就绪</pre>
</div>
<script>
function log(msg){const el=document.getElementById('logOutput');el.textContent+='\\n'+msg;el.scrollTop=el.scrollHeight}
async function uploadSsl(){
  const cert=document.getElementById('sslCertFile').files[0];
  const key=document.getElementById('sslKeyFile').files[0];
  if(!cert){document.getElementById('sslStatus').textContent='请选择证书文件';document.getElementById('sslStatus').className='status err';return}
  const fd=new FormData();fd.append('cert',cert);
  if(key)fd.append('key',key);
  document.getElementById('sslStatus').textContent='上传中...';document.getElementById('sslStatus').className='status';
  try{
    const r=await fetch('/api/console/ssl',{method:'POST',body:fd});const j=await r.json();
    document.getElementById('sslStatus').textContent=j.message;document.getElementById('sslStatus').className='status '+(j.code===200?'ok':'err');
    log(j.message);
  }catch(e){document.getElementById('sslStatus').textContent='请求失败: '+e.message;document.getElementById('sslStatus').className='status err'}
}
async function checkStatus(){
  try{
    const r=await fetch('/api/console/status');const j=await r.json();
    if(j.code===200){
      document.getElementById('sysStatus').innerHTML='<div style="font-size:13px">主进程 PID: '+j.data.mainPid+'</div><div style="font-size:13px">控制台端口: '+j.data.consolePort+'</div><div style="font-size:13px">SSL 已配置: '+(j.data.sslConfigured?'✓':'✗')+'</div><div style="font-size:13px">启动时间: '+new Date(j.data.uptime).toLocaleString()+'</div>';
    }
  }catch(e){document.getElementById('sysStatus').textContent='无法获取状态: '+e.message}
}
async function restartService(){
  document.getElementById('svcStatus').textContent='正在重启服务...';document.getElementById('svcStatus').className='status';
  log('正在重启服务...');
  try{
    const r=await fetch('/api/console/restart',{method:'POST'});const j=await r.json();
    document.getElementById('svcStatus').textContent=j.message;document.getElementById('svcStatus').className='status '+(j.code===200?'ok':'err');
    log(j.message);
  }catch(e){document.getElementById('svcStatus').textContent='请求失败: '+e.message;document.getElementById('svcStatus').className='status err'}
}
async function stopService(){
  document.getElementById('svcStatus').textContent='正在停止服务...';document.getElementById('svcStatus').className='status';
  log('正在停止服务...');
  try{
    const r=await fetch('/api/console/stop',{method:'POST'});const j=await r.json();
    document.getElementById('svcStatus').textContent=j.message;document.getElementById('svcStatus').className='status '+(j.code===200?'ok':'err');
    log(j.message);
  }catch(e){document.getElementById('svcStatus').textContent='请求失败: '+e.message;document.getElementById('svcStatus').className='status err'}
}
checkStatus();setInterval(checkStatus,30000);
</script>
</body>
</html>`);
  });

  // API: Status
  app.get('/api/console/status', (_req, res) => {
    const sslConfigured = fs.existsSync(path.join(SSL_DIR, 'cert.pem'));
    res.json({
      code: 200,
      message: 'success',
      data: {
        mainPid: _mainPid,
        consolePort: CONSOLE_PORT,
        sslConfigured,
        uptime: new Date().toISOString(),
      },
    });
  });

  // API: Upload SSL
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
        if (files['cert'] && files['cert'][0]) {
          const certData = fs.readFileSync(files['cert'][0].path);
          fs.writeFileSync(path.join(SSL_DIR, 'cert.pem'), certData);
        } else {
          return res.status(400).json({ code: 400, message: '请上传证书文件', data: null });
        }
        if (files['key'] && files['key'][0]) {
          const keyData = fs.readFileSync(files['key'][0].path);
          fs.writeFileSync(path.join(SSL_DIR, 'key.pem'), keyData);
        }
        // Cleanup uploaded temp files
        Object.values(files)
          .flat()
          .forEach((f) => {
            try {
              fs.unlinkSync(f.path);
            } catch {}
          });
        res.json({ code: 200, message: 'SSL 证书已保存，重启服务后生效', data: null });
      } catch (err: unknown) {
        res.status(500).json({ code: 500, message: '证书保存失败: ' + (err as Error).message, data: null });
      }
    },
  );

  // API: Restart main service
  app.post('/api/console/restart', (_req, res) => {
    res.json({ code: 200, message: '正在重启主服务...', data: null });
    setTimeout(() => {
      try {
        spawn(process.argv[0], process.argv.slice(1), {
          cwd: process.cwd(),
          stdio: 'inherit',
          detached: true,
        });
        process.exit(0);
      } catch {}
    }, 500);
  });

  // API: Stop main service
  app.post('/api/console/stop', (_req, res) => {
    res.json({ code: 200, message: '正在停止主服务...', data: null });
    setTimeout(() => {
      process.exit(0);
    }, 500);
  });

  server.listen(CONSOLE_PORT, '127.0.0.1', () => {
    console.log(`⚙  控制台已启动: http://127.0.0.1:${CONSOLE_PORT}`);
  });
}
