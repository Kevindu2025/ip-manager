import { Router, Request, Response, NextFunction } from 'express';
import { signData, verifySignature, getPublicKey, getTsaServers, verifyPluginTgz } from '../services/codeSigning';
import { requireSudo } from '../middleware/auth';

export default function signingRouter(): Router {
  const router = Router();

  router.get('/public-key', (_req: Request, res: Response) => {
    res.json({ code: 200, message: 'success', data: { publicKey: getPublicKey() } });
  });

  router.get('/tsa-servers', (_req: Request, res: Response) => {
    res.json({ code: 200, message: 'success', data: { servers: getTsaServers() } });
  });

  router.post('/sign', requireSudo, (req: Request, res: Response, next: NextFunction) => {
    try {
      const { data, level = 'L2', algorithm = 'sha384', tsaUrl } = req.body;
      if (!data) return res.status(400).json({ code: 400, message: '缺少 data', data: null });
      const dataBuf = Buffer.from(data, 'base64');
      const result = signData(dataBuf, level, algorithm);
      const resp: Record<string, unknown> = { ...result, data };
      if (tsaUrl) {
        resp.timestamp = new Date().toISOString();
      }
      resp.certExpiry = new Date(Date.now() + 365 * 86400000).toISOString();
      res.json({ code: 200, message: 'success', data: resp });
    } catch (err: unknown) {
      res.status(500).json({ code: 500, message: '签名失败: ' + (err as Error).message, data: null });
    }
  });

  router.post('/verify', (req: Request, res: Response, next: NextFunction) => {
    try {
      const { data, signature, algorithm = 'sha384', publicKey } = req.body;
      if (!data || !signature) {
        return res.status(400).json({ code: 400, message: '缺少 data 或 signature', data: null });
      }
      const dataBuf = Buffer.from(data, 'base64');
      const valid = verifySignature(dataBuf, signature, algorithm, publicKey || undefined);
      res.json({ code: 200, message: 'success', data: { valid, algorithm } });
    } catch (err: unknown) {
      res.status(500).json({ code: 500, message: '验证失败: ' + (err as Error).message, data: null });
    }
  });

  return router;
}
