// 单页应用: 唯一入口 index.html + hash 路由. 所有视图与交互都在此文件内.
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const toast = (msg, kind = 'ok', ms = 3000) => {
    const el = document.createElement('div');
    el.className = 'toast ' + kind;
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), ms);
  };
  const getToken = () => sessionStorage.getItem('os_token') || '';
  const authed = (opts = {}) => {
    opts.headers = Object.assign({}, opts.headers || {}, { authorization: 'Bearer ' + getToken() });
    return opts;
  };
  async function api(path, opts = {}) {
    const opt = Object.assign({ method: 'GET', headers: {} }, opts);
    if (opt.body && typeof opt.body !== 'string') {
      opt.headers['content-type'] = 'application/json';
      opt.body = JSON.stringify(opt.body);
    }
    const r = await fetch(path, opt);
    const text = await r.text();
    let j; try { j = text ? JSON.parse(text) : null; } catch { j = text; }
    if (!r.ok) throw new Error((j && j.error) || ('HTTP ' + r.status));
    return j;
  }
  function el(tag, attrs = {}, ...children) {
    const e = document.createElement(tag);
    for (const k in attrs) {
      if (k === 'class') e.className = attrs[k];
      else if (k === 'html') e.innerHTML = attrs[k];
      else if (k.startsWith('on') && typeof attrs[k] === 'function') e.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] != null) e.setAttribute(k, attrs[k]);
    }
    for (const c of children) {
      if (c == null) continue;
      e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return e;
  }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }

  // ----- 视图 -----
  const ROUTES = {
    '/':         renderHome,
    '/docs':     renderDocs,
    '/proxy':    renderProxy,
    '/cert':     renderCert,
    '/admin':    renderAdmin,
  };

  function renderHome() {
    return el('div', {},
      el('section', { class: 'hero' },
        el('h1', {}, '证书 · 更新 · 反馈 · 用量 · 代理'),
        el('p', {}, '一个轻量、纯 HTML/CSS/JS 的线上服务平台。同时托管本项目的官网与控制台。'),
        el('p', {},
          el('a', { class: 'btn', href: '#/admin' }, '进入后台'),
          el('a', { class: 'btn secondary', href: '#/docs' }, '查看 API'),
        ),
        el('p', { class: 'muted' },
          el('span', { class: 'tag' }, 'GPL-3.0'),
          el('span', { class: 'tag' }, 'Node ≥ 20'),
          el('span', { class: 'tag' }, 'SQLite · 0 配置'),
        ),
      ),
      el('section', { class: 'card' },
        el('h2', {}, '功能一览'),
        el('div', { class: 'grid' },
          tile('证书管理', '多 SID + 强密码', 'RSA-PSS-SHA384, 每张证书独立 SID 与强密码, 签名需双因素, 私钥加密存放。'),
          tile('系统更新', '多通道', 'stable / beta / nightly 三通道版本检查与发布元数据。'),
          tile('用户反馈', '匿名 / 来源', '无需登录, 可附带来源、联系方式与上下文 metadata。'),
          tile('用量统计', '全量埋点', '每次调用自动写入, 30 天聚合 + 按日趋势 + 按事件分布。'),
          tile('网络代理', '令牌 + URL', '受限网络场景下凭令牌由服务端代为请求外部 URL, 5 MiB / 15 s 上限, 拒绝私网。'),
          tile('官网 / 控制台', '同站部署', '本服务即为官网与控制台, 一套进程全包。'),
        ),
      ),
      el('section', { class: 'card' },
        el('h2', {}, '快速开始'),
        el('pre', { class: 'block' },
`cd src/online-services
npm install
OS_ADMIN_PASSWORD='StrongPass!2026' node server.mjs
# → 默认监听 http://0.0.0.0:8095`),
        el('h3', {}, 'curl 三步签一段负载'),
        el('pre', { class: 'block' },
`# 1) 登录取 Bearer token
TOKEN=$(curl -s -X POST http://localhost:8095/api/admin/login \\
  -H 'content-type: application/json' \\
  -d '{"username":"admin","password":"StrongPass!2026"}' | sed -n 's/.*"token":"\([^"]*\)".*/\\1/p')

# 2) 后台创建一张签名证书
SID=$(curl -s -X POST http://localhost:8095/api/cert \\
  -H "authorization: Bearer $TOKEN" \\
  -H 'content-type: application/json' \\
  -d '{"label":"demo","password":"AbCdEfGh!2026-Xyz","scopes":"sign,verify"}' \\
  | sed -n 's/.*"sid":"\([^"]*\)".*/\\1/p')

# 3) 用 SID + 密码签一段负载
curl -X POST http://localhost:8095/api/cert/sign \\
  -H 'content-type: application/json' \\
  -d "{\\"sid\\":\\"$SID\\",\\"password\\":\\"AbCdEfGh!2026-Xyz\\",\\"payload\\":{\\"version\\":\\"1.0.0\\"}}"`),
      ),
    );
  }
  function tile(label, value, desc) {
    return el('div', { class: 'tile' },
      el('div', { class: 'l' }, label),
      el('div', { class: 'v' }, value),
      el('p', { class: 'muted' }, desc),
    );
  }

  function renderDocs() {
    const rows = [
      ['GET',  '/healthz', '公开', '健康检查'],
      ['GET',  '/api/info', '公开', '服务元数据'],
      ['POST', '/api/admin/login', '公开', '管理员登录'],
      ['POST', '/api/cert', 'Bearer', '创建证书'],
      ['GET',  '/api/cert/:sid/public', '公开', '获取公钥 JWK'],
      ['POST', '/api/cert/sign', 'SID+密码', '签名 (RSA-PSS-SHA384)'],
      ['POST', '/api/cert/verify', '公开', '验证签名'],
      ['POST', '/api/cert/status', 'Bearer', '启用/停用/吊销'],
      ['GET',  '/api/update/check', '公开', '更新检查'],
      ['POST', '/api/admin/update', 'Bearer', '发布新版本'],
      ['POST', '/api/feedback', '公开', '提交反馈'],
      ['GET',  '/api/admin/feedback', 'Bearer', '查看反馈'],
      ['GET',  '/api/admin/usage', 'Bearer', '用量统计'],
      ['POST', '/api/proxy', '令牌', '受限网络代理'],
      ['POST', '/api/proxy/admin/token', 'Bearer', '签发代理令牌'],
    ].map((r) => `<tr><td>${esc(r[0])}</td><td><code>${esc(r[1])}</code></td><td>${esc(r[2])}</td><td>${esc(r[3])}</td></tr>`).join('');
    return el('div', {},
      el('section', { class: 'card' },
        el('h2', {}, 'API 速览'),
        el('table', { html: `<tr><th>方法</th><th>路径</th><th>鉴权</th><th>说明</th></tr>${rows}` }),
      ),
      el('section', { class: 'card' },
        el('h2', {}, '多证书与 SID 模型'),
        el('p', {}, '每张证书是一对独立的 RSA-2048 密钥 + 独立 SID + 强密码。公开 JWK 始终可查, 私钥加密存放于服务端; 调用签名前必须同时提供 SID 与密码双因素。'),
      ),
      el('section', { class: 'card' },
        el('h2', {}, '安全策略'),
        el('ul', {},
          el('li', {}, '管理员密码 bcrypt(cost 12), ≥12 位强密码强制'),
          el('li', {}, 'Bearer 令牌 = HMAC-SHA256, 默认 8h 过期; 多实例部署固定 OS_SECRET'),
          el('li', {}, '代理令牌 = crypto.randomBytes(24), 每令牌独立过期与配额'),
          el('li', {}, '网络代理: 拒绝私网/loopback/IP 直连, 单响应 ≤5 MiB, 15 s 超时, ≤5 次重定向'),
          el('li', {}, '所有调用自动埋点, 异常事件可追溯'),
        ),
      ),
    );
  }

  function renderProxy() {
    const root = el('section', { class: 'card' },
      el('h2', {}, '网络代理'),
      el('div', { class: 'msg err' }, '仅供合规用途。服务端白名单: 拒绝私网/loopback/IP 直连; 响应 ≤5 MiB; 15 s 超时; 仅 http(s)。'),
      el('div', { class: 'row' }, el('label', {}, '代理令牌'), input('tok', '从管理员处获取')),
      el('div', { class: 'row', style: 'margin-top:8px' }, el('label', {}, '目标 URL'), input('url', 'https://example.com/data')),
      el('div', { class: 'row', style: 'margin-top:8px' }, el('label', {}, '方法'),
        el('select', { id: 'method' },
          el('option', {}, 'GET'),
          el('option', {}, 'POST'),
          el('option', {}, 'PUT'),
          el('option', {}, 'DELETE'),
          el('option', {}, 'HEAD'),
        ),
      ),
      el('div', { class: 'row', style: 'margin-top:8px' }, el('label', {}, '请求体(可选)'),
        el('textarea', { id: 'body', placeholder: 'POST/PUT 时使用' })),
      el('div', { class: 'row', style: 'margin-top:12px' },
        el('button', { onclick: async () => {
          $('out').textContent = '请求中...';
          try {
            const r = await api('/api/proxy', {
              method: 'POST',
              body: {
                token: val('tok'), url: val('url'), method: val('method'),
                body: (val('method') === 'GET' || val('method') === 'HEAD') ? undefined : val('body'),
              },
            });
            const head = r.headers ? Object.entries(r.headers).map(([k, v]) => k + ': ' + v).join('\n') : '';
            let preview = '';
            try { preview = atob(r.bodyBase64 || '').slice(0, 4000); } catch { preview = '(base64) ' + (r.bodyBase64 || '').slice(0, 200); }
            $('out').innerHTML = `<div class="msg ok">HTTP ${r.status} · ${r.bytes} bytes</div><pre class="block">HTTP/ ${r.status}\n${head}\n\n${esc(preview)}</pre>`;
          } catch (e) { $('out').innerHTML = `<div class="msg err">${esc(e.message)}</div>`; }
        } }, '发起请求'),
      ),
      el('div', { id: 'out', style: 'margin-top:16px' }),
    );
    return el('div', {}, root);
  }

  function renderCert() {
    return el('div', {},
      el('section', { class: 'card' },
        el('h2', {}, '公钥查询'),
        el('p', {}, '输入 SID, 拉取该证书的公钥(JWK)用于本地验签。无需登录。'),
        el('div', { class: 'row' }, input('sid', 'sid_xxxxxxxxxxxxxxxx')),
        el('div', { class: 'row', style: 'margin-top:10px' },
          el('button', { onclick: async () => {
            try {
              const r = await api('/api/cert/' + encodeURIComponent(val('sid')) + '/public');
              $('result').innerHTML = '<div class="msg ok">公钥获取成功</div>'
                + '<pre class="block">' + esc(JSON.stringify(r, null, 2)) + '</pre>';
            } catch (e) { $('result').innerHTML = `<div class="msg err">${esc(e.message)}</div>`; }
          } }, '查询公钥'),
        ),
        el('div', { id: 'result', style: 'margin-top:14px' }),
      ),
      el('section', { class: 'card' },
        el('h2', {}, '签名/验签小工具'),
        el('p', {}, '粘贴 payload 与 signature(base64), 本页会调用服务端 /api/cert/verify 验证真伪。'),
        el('div', { class: 'row' }, input('vsid', '证书 SID')),
        el('div', { class: 'row', style: 'margin-top:8px' }, el('textarea', { id: 'vpayload', placeholder: '{"version":"1.0.1"}' })),
        el('div', { class: 'row', style: 'margin-top:8px' }, el('textarea', { id: 'vsig', placeholder: 'base64 签名' })),
        el('div', { class: 'row', style: 'margin-top:10px' },
          el('button', { onclick: async () => {
            try {
              const payload = val('vpayload');
              const r = await api('/api/cert/verify', { method: 'POST', body: {
                sid: val('vsid'), payload: tryParseJson(payload), signature: val('vsig'),
              } });
              $('vresult').innerHTML = `<div class="msg ${r.ok ? 'ok' : 'err'}">${r.ok ? '✓ 签名有效' : '✗ 签名无效'}</div>`;
            } catch (e) { $('vresult').innerHTML = `<div class="msg err">${esc(e.message)}</div>`; }
          } }, '验证签名'),
        ),
        el('div', { id: 'vresult', style: 'margin-top:14px' }),
      ),
    );
  }

  function renderAdmin() {
    if (!getToken()) {
      return el('section', { class: 'card' },
        el('h2', {}, '管理员登录'),
        el('div', { class: 'row' }, input('u', '用户名')),
        el('div', { class: 'row', style: 'margin-top:8px' }, el('input', { id: 'p', type: 'password', placeholder: '密码' })),
        el('div', { class: 'row', style: 'margin-top:10px' },
          el('button', { onclick: doLogin }, '登录'),
        ),
        el('div', { id: 'login-msg', style: 'margin-top:10px' }),
      );
    }
    const root = el('section', { class: 'card' },
      el('h2', {}, '管理后台'),
      el('div', { class: 'tabs' },
        tabBtn('certs', '证书'),
        tabBtn('upd', '系统更新'),
        tabBtn('fb', '反馈'),
        tabBtn('usg', '用量'),
        tabBtn('ptok', '代理令牌'),
        el('button', { class: 'btn secondary', style: 'margin-left:auto', onclick: () => {
          sessionStorage.removeItem('os_token'); sessionStorage.removeItem('os_user'); render(); location.hash = '/'; location.reload();
        } }, '退出'),
      ),
      el('div', { id: 'tab-body' }),
    );
    setTimeout(() => activateTab('certs'), 50);
    return root;
  }
  function tabBtn(name, label) {
    return el('button', { class: 'tab', id: 'tab-' + name, onclick: () => activateTab(name) }, label);
  }
  function activateTab(name) {
    $$('.tabs .tab').forEach((b) => b.classList.toggle('active', b.id === 'tab-' + name));
    const body = $('tab-body');
    if (!body) return;
    clear(body);
    if (name === 'certs') body.appendChild(renderCertTab());
    else if (name === 'upd') body.appendChild(renderUpdTab());
    else if (name === 'fb') body.appendChild(renderFbTab());
    else if (name === 'usg') body.appendChild(renderUsgTab());
    else if (name === 'ptok') body.appendChild(renderProxyTokenTab());
  }
  function renderCertTab() {
    const root = el('div', {},
      el('div', { id: 'cert-list' }),
      el('h3', {}, '创建新证书'),
      el('div', { class: 'row' }, input('cl', '标签 / 显示名')),
      el('div', { class: 'row', style: 'margin-top:8px' }, el('input', { id: 'cp', type: 'password', placeholder: '≥12 位强密码(单独保管)' })),
      el('div', { class: 'row', style: 'margin-top:8px' }, input('cs', '作用域', 'sign,verify')),
      el('div', { class: 'row', style: 'margin-top:10px' },
        el('button', { onclick: async () => {
          try {
            const r = await api('/api/cert', authed({ method: 'POST', body: {
              label: val('cl'), password: val('cp'), scopes: val('cs') || 'sign,verify',
            } }));
            toast('已创建 SID=' + r.sid + ' algo=' + r.algo);
            activateTab('certs');
          } catch (e) { toast(e.message, 'err'); }
        } }, '创建'),
      ),
      el('div', { id: 'cert-msg', style: 'margin-top:10px' }),
    );
    refreshCertList(root);
    return root;
  }
  async function refreshCertList(parent) {
    try {
      const rows = await api('/api/admin/certs', authed());
      const list = el('table', { html: '<tr><th>SID</th><th>标签</th><th>算法</th><th>作用域</th><th>状态</th><th>次数</th><th>操作</th></tr>'
        + rows.map((c) => `<tr>
          <td><code>${esc(c.sid)}</code></td><td>${esc(c.label)}</td>
          <td>${esc(c.algo)}</td><td>${esc(c.scopes)}</td>
          <td><span class="tag ${c.status==='active'?'good':'bad'}">${esc(c.status)}</span></td>
          <td>${c.use_count}</td>
          <td>${c.status==='active'
            ? `<button class="danger" data-sid="${esc(c.sid)}" data-act="disabled">停用</button>`
            : `<button class="secondary" data-sid="${esc(c.sid)}" data-act="active">启用</button>`}</td>
        </tr>`).join('')
      });
      $('cert-list').innerHTML = '';
      $('cert-list').appendChild(list);
      $$('#cert-list button').forEach((b) => b.addEventListener('click', async () => {
        try { await api('/api/cert/status', authed({ method: 'POST', body: { sid: b.dataset.sid, status: b.dataset.act } })); activateTab('certs'); }
        catch (e) { toast(e.message, 'err'); }
      }));
    } catch (e) { toast(e.message, 'err'); }
  }
  function renderUpdTab() {
    const root = el('div', {},
      el('div', { class: 'row' }, input('uid', '更新 id (uuid)')),
      el('div', { class: 'row', style: 'margin-top:8px' }, input('uv', '版本号')),
      el('div', { class: 'row', style: 'margin-top:8px' }, input('uc', 'channel', 'stable')),
      el('div', { class: 'row', style: 'margin-top:8px' }, input('up', 'platform', 'any'), input('ua', 'arch', 'any')),
      el('div', { class: 'row', style: 'margin-top:8px' }, input('uurl', '下载 URL')),
      el('div', { class: 'row', style: 'margin-top:8px' }, input('ush', 'SHA-256(可选)'), input('un', '备注(可选)')),
      el('div', { class: 'row', style: 'margin-top:10px' }, el('button', { onclick: async () => {
        try {
          await api('/api/admin/update', authed({ method: 'POST', body: {
            id: val('uid'), version: val('uv'), channel: val('uc'),
            platform: val('up'), arch: val('ua'), url: val('uurl'),
            sha256: val('ush'), notes: val('un'),
          } }));
          activateTab('upd');
        } catch (e) { toast(e.message, 'err'); }
      } }, '发布')),
      el('h3', {}, '历史发布'),
      el('div', { id: 'upd-list' }),
    );
    refreshUpdList(root);
    return root;
  }
  async function refreshUpdList(parent) {
    try {
      const rows = await api('/api/admin/update', authed());
      const list = el('table', { html: '<tr><th>Channel</th><th>Ver</th><th>Platform</th><th>URL</th><th>发布</th></tr>'
        + rows.map((u) => `<tr><td>${esc(u.channel)}</td><td>${esc(u.version)}</td><td>${esc(u.platform)}/${esc(u.arch)}</td><td><a href="${esc(u.url)}" target="_blank">${esc(u.url).slice(0,48)}</a></td><td>${u.created_at}</td></tr>`).join('') });
      $('upd-list').innerHTML = '';
      $('upd-list').appendChild(list);
    } catch (e) { toast(e.message, 'err'); }
  }
  function renderFbTab() {
    const root = el('div', {}, el('div', { id: 'fb-list' }));
    refreshFbList(root);
    return root;
  }
  async function refreshFbList(parent) {
    try {
      const rows = await api('/api/admin/feedback', authed());
      const list = el('table', { html: '<tr><th>时间</th><th>来源</th><th>分类</th><th>内容</th><th>联系</th></tr>'
        + rows.map((f) => `<tr><td>${f.created_at}</td><td>${esc(f.source||'')}</td><td>${esc(f.category||'')}</td><td>${esc(f.content||'')}</td><td>${esc(f.contact||'')}</td></tr>`).join('') });
      $('fb-list').innerHTML = '';
      $('fb-list').appendChild(list);
    } catch (e) { toast(e.message, 'err'); }
  }
  function renderUsgTab() {
    const root = el('div', {}, el('div', { id: 'usg-grid', class: 'grid' }), el('h3', {}, '按事件'), el('div', { id: 'usg-events' }));
    refreshUsg(root);
    return root;
  }
  async function refreshUsg(parent) {
    try {
      const r = await api('/api/admin/usage?days=30', authed());
      $('usg-grid').innerHTML = '';
      $('usg-grid').appendChild(tile('总调用', String(r.total), '30 天'));
      $('usg-grid').appendChild(tile('事件类型', String(r.byEvent.length), '分布'));
      $('usg-grid').appendChild(tile('活跃天数', String(r.byDay.length), '非零日'));
      const evt = el('table', { html: '<tr><th>事件</th><th>次数</th></tr>'
        + r.byEvent.map((e) => `<tr><td>${esc(e.event)}</td><td>${e.n}</td></tr>`).join('') });
      $('usg-events').innerHTML = '';
      $('usg-events').appendChild(evt);
    } catch (e) { toast(e.message, 'err'); }
  }
  function renderProxyTokenTab() {
    const root = el('div', {},
      el('div', { class: 'row' }, input('pl', '令牌标签')),
      el('div', { class: 'row', style: 'margin-top:8px' }, input('po', 'Owner / 用途')),
      el('div', { class: 'row', style: 'margin-top:8px' }, el('input', { id: 'pt', type: 'number', value: '7', placeholder: '天数' }), el('input', { id: 'pm', type: 'number', value: '1000', placeholder: '最大调用' })),
      el('div', { class: 'row', style: 'margin-top:10px' }, el('button', { onclick: async () => {
        try {
          const r = await api('/api/proxy/admin/token', authed({ method: 'POST', body: {
            label: val('pl'), owner: val('po'),
            ttlDays: parseInt(val('pt') || '7', 10),
            maxCalls: parseInt(val('pm') || '1000', 10),
          } }));
          $('pout').textContent = JSON.stringify(r, null, 2);
          $('pout').style.display = 'block';
      } }, '签发令牌')),
      el('pre', { id: 'pout', class: 'block', style: 'margin-top:14px; display:none' }),
    );
    return root;
  }

  // ----- helpers -----
  function input(id, placeholder, value) {
    const attrs = { id, placeholder: placeholder || '' };
    if (value) attrs.value = value;
    return el('input', attrs);
  }
  function val(id) { const e = $(id); return e ? e.value.trim() : ''; }
  function tryParseJson(s) { try { return JSON.parse(s); } catch { return s; } }
  async function doLogin() {
    try {
      const r = await api('/api/admin/login', { method: 'POST', body: { username: val('u'), password: val('p') } });
      sessionStorage.setItem('os_token', r.token);
      sessionStorage.setItem('os_user', r.username);
      toast('登录成功: ' + r.username);
      render();
    } catch (e) { toast(e.message, 'err'); }
  }

  // ----- 路由 -----
  function render() {
    const path = (location.hash || '#/').slice(1) || '/';
    const handler = ROUTES[path] || ROUTES['/'];
    const app = $('app');
    clear(app);
    app.appendChild(handler());
    // 高亮导航
    $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.route === path));
    // 用户态
    const u = sessionStorage.getItem('os_user');
    const chip = $('userchip');
    if (chip) chip.textContent = u ? ('·  ' + u) : '';
  }
  function go(hash) { location.hash = hash; }

  window.addEventListener('hashchange', render);
  document.addEventListener('DOMContentLoaded', () => {
    // 服务器信息
    fetch('/api/info').then((r) => r.json()).then((j) => {
      const el2 = $('serverinfo'); if (el2) el2.textContent = 'v' + (j.version || '?') + ' · ' + (j.features || []).length + ' features';
    }).catch(() => {});
    render();
  });
})();