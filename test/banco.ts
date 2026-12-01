import { PGlite } from '@electric-sql/pglite';
import { dbDoPglite, type Db } from '../src/data/db.js';
import { migrar } from '../src/data/migrations.js';
import { CatalogoPostgres } from '../src/data/postgres.js';
import { semearBanco } from '../src/data/seed-db.js';

/** Postgres de verdade (PGlite, em memória), já migrado e com o seed carregado. */
export async function criarBancoDeTeste(opcoes: { semear?: boolean } = {}): Promise<{ db: Db; repo: CatalogoPostgres }> {
  const db = dbDoPglite(new PGlite());
  await migrar(db);
  if (opcoes.semear !== false) await semearBanco(db);
  return { db, repo: new CatalogoPostgres(db) };
}
