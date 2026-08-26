import { Request, Response, NextFunction } from 'express';
import { ApiResponse } from '../../shared/types';

export class AppError extends Error {
  constructor(
    public statusCode: number,
    public code: number,
    message: string
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export function errorHandler(
  err: Error,
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof AppError) {
    const body: ApiResponse = {
      code: err.code,
      message: err.message,
      data: null,
    };
    res.status(err.statusCode).json(body);
    return;
  }

  const msg = err.message || '服务器内部错误';
  console.error('Unhandled error:', err);
  const body: ApiResponse = {
    code: 500,
    message: msg,
    data: null,
  };
  res.status(500).json(body);
}
