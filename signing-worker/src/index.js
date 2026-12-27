function hex(b) {
    return Array.from(new Uint8Array(b)).map(v => v.toString(16).padStart(2, '0')).join('');
}

function pemToBinary(pem) {
    const b64 = pem
        .replace(/-----BEGIN [^-]+-----/g, '')
        .replace(/-----END [^-]+-----/g, '')
        .replace(/\s+/g, '');
    const bin = atob(b64);
    const buf = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
    return buf;
}

function verifyKey(key, level, env) {
    const expected = level === 'L3' ? env.API_KEY_L3 : env.API_KEY_L2;
    return typeof key === 'string' && key.length > 0 && key === expected;
}

const ALLOWED_ORIGINS = ['http://localhost:3000', 'http://127.0.0.1:3000', 'https://square-pond-d248.kevindu2025.workers.dev'];
const MAX_BODY_BYTES = 1024 * 1024;

function corsHeadersFor(request) {
    const origin = request.headers.get('Origin') || '';
    const allowOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : '';
    return {
        'Access-Control-Allow-Origin': allowOrigin,
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Vary': 'Origin',
    };
}

function json(data, status, corsHeaders) {
    return new Response(JSON.stringify(data), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
}

export default {
    async fetch(request, env) {
        const cors = corsHeadersFor(request);
        const url = new URL(request.url);

        if (request.method === 'OPTIONS') {
            return new Response(null, { status: 204, headers: cors });
        }

        if (request.method !== 'POST') {
            return json({ error: 'only POST' }, 405, cors);
        }

        if (url.pathname !== '/auth' && url.pathname !== '/sign') {
            return json({ error: 'not found' }, 404, cors);
        }

        const cl = request.headers.get('Content-Length');
        if (cl && parseInt(cl, 10) > MAX_BODY_BYTES) {
            return json({ error: 'payload too large' }, 413, cors);
        }

        let body;
        try { body = await request.json(); } catch { return json({ error: 'invalid json' }, 400, cors); }

        const { key, level } = body || {};
        if (!level || (level !== 'L2' && level !== 'L3')) return json({ error: 'invalid level' }, 400, cors);
        if (!verifyKey(key, level, env)) return json({ error: 'invalid key' }, 403, cors);

        if (url.pathname === '/auth') return handleAuth(key, level, cors);
        return handleSign(body, env, cors);
    }
};

async function handleAuth(key, level, cors) {
    const aesKey = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const payload = new TextEncoder().encode(JSON.stringify({ level, timestamp: new Date().toISOString() }));

    const aes = await crypto.subtle.importKey('raw', aesKey, { name: 'AES-GCM' }, false, ['encrypt']);
    const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, payload);

    const ct = new Uint8Array(cipher.slice(0, cipher.byteLength - 16));
    const tag = new Uint8Array(cipher.slice(cipher.byteLength - 16));

    return json({ iv: hex(iv), ct: hex(ct), tag: hex(tag) }, 200, cors);
}

async function handleSign(body, env, cors) {
    const { level, files } = body;
    if (!files || typeof files !== 'object' || Array.isArray(files)) {
        return json({ error: 'missing files object' }, 400, cors);
    }

    const pem = env.SIGNING_PEM;
    if (!pem) return json({ error: 'SIGNING_PEM not configured' }, 500, cors);

    const signedPayload = {
        version: 1, archiveHash: '', level,
        timestamp: new Date().toISOString(), signer: 'ipm-signing-key'
    };

    const manifestBytes = new TextEncoder().encode(JSON.stringify(signedPayload));
    const keyData = pemToBinary(pem);
    const privateKey = await crypto.subtle.importKey(
        'pkcs8', keyData, { name: 'ECDSA', namedCurve: 'P-384' }, false, ['sign']
    );
    const signature = await crypto.subtle.sign(
        { name: 'ECDSA', hash: { name: 'SHA-384' } }, privateKey, manifestBytes
    );

    return json({
        version: 1,
        files,
        archiveHash: '',
        level,
        timestamp: signedPayload.timestamp,
        signer: 'ipm-signing-key',
        signature: btoa(String.fromCharCode(...new Uint8Array(signature))),
        algorithm: 'sha384'
    }, 200, cors);
}