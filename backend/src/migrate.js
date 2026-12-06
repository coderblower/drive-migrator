import fs from 'node:fs';
import mysql from 'mysql2/promise';
import { config } from './config.js';

const sql = fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
const conn = await mysql.createConnection({ ...config.db, multipleStatements: true });
await conn.query(sql);
await conn.end();
console.log('Database schema is up to date.');
