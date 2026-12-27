import { Request, Response, NextFunction } from 'express';

const SUSPICIOUS_UA = [
  'curl',
  'wget',
  'python-requests',
  'go-http-client',
  'java/',
  'libwww-perl',
  'scanner',
  'masscan',
  'nmap',
  'sqlmap',
  'nikto',
  'nessus',
  'openvas',
];

export function headerFilter(req: Request, res: Response, next: NextFunction) {
  if (req.method === 'OPTIONS') return next();

  const ua = (req.headers['user-agent'] || '').toLowerCase();

  // Must have User-Agent
  if (!ua) {
    return res.status(403).json({ code: 403, message: '请求被拒绝', data: null });
  }

  // Reject scanning tools
  for (const pattern of SUSPICIOUS_UA) {
    if (ua.includes(pattern)) {
      return res.status(403).json({ code: 403, message: '请求被拒绝', data: null });
    }
  }

  // Reject double Content-Type
  const ct = req.headers['content-type'];
  if (ct && typeof ct === 'string' && ct.includes(',')) {
    return res.status(403).json({ code: 403, message: '请求被拒绝', data: null });
  }

  next();
}
