require('dotenv').config();

const mysql = require('mysql2/promise');

function requiredEnv(name, trim = true) {
  const value = process.env[name];
  if (!value || !value.trim()) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return trim ? value.trim() : value;
}

function readPort() {
  const value = (process.env.DB_PORT || '3306').trim();
  if (!/^\d+$/.test(value)) {
    throw new Error('DB_PORT must be a valid port number');
  }

  const port = Number(value);
  if (port < 1 || port > 65535) {
    throw new Error('DB_PORT must be between 1 and 65535');
  }
  return port;
}

if (process.env.NODE_ENV === 'production' && process.env.DB_SSL !== 'true') {
  throw new Error('DB_SSL=true is required for production MySQL connections');
}

const poolOptions = {
  host: requiredEnv('DB_HOST'),
  user: requiredEnv('DB_USER'),
  password: requiredEnv('DB_PASSWORD', false),
  database: requiredEnv('DB_NAME'),
  port: readPort(),
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 100,
  connectTimeout: 10000,
  decimalNumbers: true
};

if (process.env.DB_SSL === 'true') {
  poolOptions.ssl = {
    rejectUnauthorized: true,
    ...(process.env.DB_SSL_CA ? { ca: process.env.DB_SSL_CA.replace(/\\n/g, '\n') } : {})
  };
}

const pool = mysql.createPool(poolOptions);

module.exports = pool;
