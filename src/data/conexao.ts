import pg from 'pg';
import { dbDoPool, type Db } from './db.js';

/** Abre o pool do Postgres a partir de `DATABASE_URL` (ex.: postgres://oferta:oferta@localhost:5432/oferta). */
export function conectar(url: string): Db {
  const pool = new pg.Pool({ connectionString: url, max: 10, idleTimeoutMillis: 30_000 });
  pool.on('error', (e) => console.error('[pg] conexão ociosa falhou:', e.message));
  return dbDoPool(pool);
}
