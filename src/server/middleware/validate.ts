import { Request, Response, NextFunction } from 'express';
import { AppError } from './errorHandler';

type ValidationRule = {
  field: string;
  type: 'string' | 'number' | 'boolean' | 'ip';
  required?: boolean;
  min?: number;
  max?: number;
};

const IP_REGEX = /^(\d{1,3}\.){3}\d{1,3}$/;

export function validate(rules: ValidationRule[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    for (const rule of rules) {
      const value = req.body[rule.field];

      if (rule.required && (value === undefined || value === null || value === '')) {
        throw new AppError(400, 400, `缺少必填字段: ${rule.field}`);
      }

      if (value === undefined || value === null || value === '') {
        continue;
      }

      if (rule.type === 'ip' && !IP_REGEX.test(value)) {
        throw new AppError(400, 400, `字段 ${rule.field} 不是有效的 IP 地址`);
      }

      if (rule.type === 'number' && typeof value !== 'number') {
        throw new AppError(400, 400, `字段 ${rule.field} 必须是数字`);
      }

      if (rule.type === 'string' && typeof value !== 'string') {
        throw new AppError(400, 400, `字段 ${rule.field} 必须是字符串`);
      }

      if (rule.type === 'boolean' && typeof value !== 'boolean') {
        throw new AppError(400, 400, `字段 ${rule.field} 必须是布尔值`);
      }
    }
    next();
  };
}
