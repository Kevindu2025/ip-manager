// 共用 vanilla JS — 各页面按 id 调用同名函数.
// 为避免破坏性, 所有钩子用 requestAnimationFrame 等待 DOM 就绪.
(function () {
  function ready(fn) { document.addEventListener('DOMContentLoaded', fn); }

  async function api(path, opts = {}) {
    const r = await fetch(path, {
      headers: { 'content-type': 'application/json', ...(opts.headers || {}) },
      ...opts,
      body: opts.body && typeof opts.body !== 'string' ? JSON.stringify(opts.body) : opts.body,
    });
    const text = await r.text();
    let json; try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    if (!r.ok) throw new Error((json && json.error) || ('HTTP ' + r.status));
    return json;
  }

  function token() { return sessionStorage.getItem('os_token') || ''; }
  function authed(opts = {}) {
    opts.headers = { ...(opts.headers || {}), authorization: 'Bearer ' + token() };
    return opts;
  }

  ready(() => {
    // ---- admin.html ----
    const loginBtn = $('login');
    if (loginBtn) loginBtn.addEventListener('click', async () => {
      try {
        const r = await api('/api/admin/login', { method: 'POST', body: { username: $v('u'), password: $v('p') } });
        sessionStorage.setItem('os_token', r.token);
        sessionStorage.setItem('os_user', r.username);
        showDash();
      } catch (e) { msg('login-msg', e.message, 'err'); }
    });

    function showDash() {
      if (!token()) return;
      ['dash','upd','fb','usg','ptok'].forEach((id) => showBlock(id));
      msg('login-msg', '登录成功: ' + (sessionStorage.getItem('os_user') || ''), 'ok');
      refreshCerts(); refreshUpdates(); refreshFeedback(); refreshUsage();
    }
    function maybeShow() { if (token()) showDash(); }
    maybeShow();

    const createCertBtn = $('create-cert');
    if (createCertBtn) createCertBtn.addEventListener('click', async () => {
      try {
        const r = await api('/api/admin/certs', authed({ method: 'POST', body: {
          label: $v('cl'), password: $v('cp'), scopes: $v('cs') || 'sign,verify',
        } }));
        msg('cert-msg', '已创建 SID=' + r.sid + ' (algo=' + r.algo + ')', 'ok');
        refreshCerts();
      } catch (e) { msg('cert-msg', e.message, 'err'); }
    });

    const publishBtn = $('publish');
    if (publishBtn) publishBtn.addEventListener('click', async () => {
      try {
        await api('/api/admin/update', authed({ method: 'POST', body: {
          id: $v('uid'), version: $v('uv'), channel: $v('uc'),
          platform: $v('up'), arch: $v('ua'), url: $v('uurl'),
          sha256: $v('ush'), notes: $v('un'),
        } }));
        refreshUpdates();
      } catch (e) { alert(e.message); }
    });

    const mintBtn = $('mint');
    if (mintBtn) mintBtn.addEventListener('click', async () => {
      try {
        const r = await api('/api/proxy/admin/token', authed({ method: 'POST', body: {
          label: $v('pl'), owner: $v('po'),
          ttlDays: parseInt($v('pt') || '7', 10),
          maxCalls: parseInt($v('pm') || '1000', 10),
        } }));
        $('pout').textContent = JSON.stringify(r, null, 2);
        $('pout').style.display = 'block';
      } catch (e) { alert(e.message); }
    });

    // ---- cert.html ----
    const lookupBtn = $('lookup');
    if (lookupBtn) lookupBtn.addEventListener('click', async () => {
      try {
        const r = await api('/api/cert/' + encodeURIComponent($v('sid')) + '/public');
        $('result').innerHTML = '<div class="msg ok">公钥获取成功</div>'
          + '<pre class="block">' + JSON.stringify(r, null, 2) + '</pre>';
      } catch (e) { $('result').innerHTML = '<div class="msg err">' + e.message + '</div>'; }
    });
    const verifyBtn = $('verify');
    if (verifyBtn) verifyBtn.addEventListener('click', async () => {
      try {
        const payload = $v('vpayload');
        const r = await api('/api/cert/verify', { method: 'POST', body: {
          sid: $v('vsid'),
          payload: tryParseJson(payload),
          signature: $v('vsig'),
        } });
        $('vresult').innerHTML = '<div class="msg ' + (r.ok ? 'ok' : 'err') + '">'
          + (r.ok ? '✓ 签名有效' : '✗ 签名无效') + '</div>';
      } catch (e) { $('vresult').innerHTML = '<div class="msg err">' + e.message + '</div>'; }
    });

    // ---- proxy.html ----
    const goBtn = $('go');
    if (goBtn) goBtn.addEventListener('click', async () => {
      const tok = $v('tok'), url = $v('url');
      const method = $v('method');
      const body = $v('body');
      $('out').textContent = '请求中...';
      try {
        const r = await api('/api/proxy', { method: 'POST', body: { token: tok, url, method, body: method === 'GET' || method === 'HEAD' ? undefined : body } });
        const head = r.headers ? Object.entries(r.headers).map(([k, v]) => k + ': ' + v).join('\n') : '';
        let preview = '';
        try { preview = atob(r.bodyBase64 || '').slice(0, 4000); }
        catch { preview = '(base64) ' + (r.bodyBase64 || '').slice(0, 200); }
        $('out').innerHTML = '<div class="msg ok">HTTP ' + r.status + ' · ' + r.bytes + ' bytes</div>'
          + '<pre class="block">HTTP/' + ' ' + r.status + '\n' + head + '\n\n' + preview + '</pre>';
      } catch (e) { $('out').innerHTML = '<div class="msg err">' + e.message + '</div>'; }
    });

    // ---- 刷新 ----
    async function refreshCerts() {
      try {
        const rows = await api('/api/admin/certs', authed());
        const html = ['<table><tr><th>SID</th><th>标签</th><th>算法</th><th>作用域</th><th>状态</th><th>次数</th><th>操作</th></tr>'
          + rows.map((c) => `<tr>
              <td><code>${esc(c.sid)}</code></td><td>${esc(c.label)}</td>
              <td>${esc(c.algo)}</td><td>${esc(c.scopes)}</td>
              <td><span class="tag ${c.status==='active'?'good':'bad'}">${esc(c.status)}</span></td>
              <td>${c.use_count}</td>
              <td>${c.status==='active'
                ? `<button class="danger" data-sid="${esc(c.sid)}" data-act="disabled">停用</button>`
                : `<button class="secondary" data-sid="${esc(c.sid)}" data-act="active">启用</button>`}</td></tr>`).join('')
          + '</table>'];
        $('cert-list').innerHTML = html.join('');
        $$('#cert-list button').forEach((b) => b.addEventListener('click', async () => {
          try { await api('/api/admin/certs/status', authed({ method: 'POST', body: { sid: b.dataset.sid, status: b.dataset.act } })); refreshCerts(); }
          catch (e) { alert(e.message); }
        }));
      } catch (e) { msg('cert-msg', e.message, 'err'); }
    }
    async function refreshUpdates() {
      try {
        const rows = await api('/api/admin/update', authed());
        const html = ['<table><tr><th>Channel</th><th>Ver</th><th>Platform</th><th>URL</th><th>发布</th></tr>'
          + rows.map((u) => `<tr><td>${esc(u.channel)}</td><td>${esc(u.version)}</td><td>${esc(u.platform)}/${esc(u.arch)}</td><td><a href="${esc(u.url)}" target="_blank">${esc(u.url).slice(0,48)}</a</td><td>${u.created_at}</td></tr>`).join('')
          + '</table>'];
        $('upd-list').innerHTML = html.join('');
      } catch (e) { /* ignore */ }
    }
    async function refreshFeedback() {
      try {
        const rows = await api('/api/admin/feedback', authed());
        const html = ['<table><tr><th>时间</th><th>来源</th><th>分类</th><th>内容</th><th>联系</th></tr>'
          + rows.map((f) => `<tr><td>${f.created_at}</td><td>${esc(f.source||'')}</td><td>${esc(f.category||'')}</td><td>${esc(f.content||'')}</td><td>${esc(f.contact||'')}</td></tr>`).join('')
          + '</table>'];
        $('fb-list').innerHTML = html.join('');
      } catch (e) { /* ignore */ }
    }
    async function refreshUsage() {
      try {
        const r = await api('/api/admin/usage?days=30', authed());
        $('usg-grid').innerHTML = `<div class="tile"><div class="l">总调用</div><div class="v">${r.total}</div></div>
          <div class="tile"><div class="l">事件类型</div><div class="v">${r.byEvent.length}</div></div>
          <div class="tile"><div class="l">活跃天数</div><div class="v">${r.byDay.length}</div></div>`;
        const html = ['<table><tr><th>事件</th><th>次数</th></tr>'
          + r.byEvent.map((e) => `<tr><td>${esc(e.event)}</td><td>${e.n}</td></tr>`).join('') + '</table>'];
        $('usg-events').innerHTML = html.join('');
      } catch (e) { /* ignore */ }
    }
  });

  function $(id) { return document.getElementById(id); }
  function $$(sel) { return Array.from(document.querySelectorAll(sel)); }
  function $v(id) { const el = $(id); return el ? el.value.trim() : ''; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c])); }
  function msg(elId, text, kind) { const el = $(elId); if (el) el.innerHTML = '<div class="msg ' + kind + '">' + esc(text) + '</div>'; }
  function showBlock(id) { const el = $(id); if (el) el.hidden = false; }
  function tryParseJson(s) { try { return JSON.parse(s); } catch { return s; } }
})();