import dotenv from 'dotenv';
dotenv.config();

export const config = {
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT || '5432', 10),
  database: process.env.DB_NAME || 'ip_manager',
  user: process.env.DB_USER || 'ipmanager',
  password: process.env.DB_PASSWORD || 'ipmanager_secret',
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
};
