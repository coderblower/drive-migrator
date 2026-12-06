import mysql from 'mysql2/promise';
import { config } from './config.js';

export const pool = mysql.createPool({
  ...config.db,
  waitForConnections: true,
  connectionLimit: 10,
  charset: 'utf8mb4',
});

// Returns rows for SELECT, or the result header (affectedRows, insertId) for writes.
export async function q(sql, params = []) {
  const [rows] = await pool.query(sql, params);
  return rows;
}

// MySQL returns JSON columns parsed, MariaDB returns them as strings.
export const parseJson = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
