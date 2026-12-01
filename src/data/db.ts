import type { Pool } from 'pg';
import type { PGlite } from '@electric-sql/pglite';

/**
 * Menor interface de banco que o repositório precisa. Existem dois adaptadores: `pg` (produção)
 * e PGlite (Postgres em WASM, usado nos testes e para rodar sem instalar nada).
 * Placeholders são sempre `$1, $2...`.
 */
export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<T[]>;
  /** executa vários comandos de uma vez (migrations); sem parâmetros */
  exec(sql: string): Promise<void>;
  fechar(): Promise<void>;
}

export function dbDoPool(pool: Pool): Db {
  return {
    async query<T>(sql: string, params: readonly unknown[] = []) {
      return (await pool.query(sql, [...params])).rows as T[];
    },
    async exec(sql) { await pool.query(sql); },
    fechar: () => pool.end(),
  };
}

export function dbDoPglite(pg: PGlite): Db {
  return {
    async query<T>(sql: string, params: readonly unknown[] = []) {
      return (await pg.query<T>(sql, [...params])).rows;
    },
    async exec(sql) { await pg.exec(sql); },
    fechar: () => pg.close(),
  };
}
