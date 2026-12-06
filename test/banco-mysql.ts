import { randomBytes } from 'node:crypto';
import { conectarMysql, type DbMy } from '../src/data/mysql/conexao.js';
import { migrarMysql } from '../src/data/mysql/migrations.js';
import { CatalogoMysql } from '../src/data/mysql/catalogo.js';
import { semearBancoMysql } from '../src/data/mysql/seed.js';

/**
 * MySQL/MariaDB de verdade para os testes: defina MYSQL_TEST_URL (usuário com permissão de CREATE DATABASE,
 * ex.: mysql://root:senha@127.0.0.1:3306). Sem ela, os testes de MySQL são pulados.
 * Cada chamada cria um schema novo e vazio e o remove ao fechar.
 */
export const URL_MYSQL_TESTE = process.env.MYSQL_TEST_URL;
export const temMysql = !!URL_MYSQL_TESTE;

export async function criarBancoMysqlDeTeste(opcoes: { semear?: boolean } = {}): Promise<{ db: DbMy; repo: CatalogoMysql; fechar: () => Promise<void> }> {
  const base = new URL(URL_MYSQL_TESTE!);
  const nome = `odbt_${randomBytes(5).toString('hex')}`;
  const admin = conectarMysql(base.toString());
  await admin.exec(`CREATE DATABASE \`${nome}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  const alvo = new URL(base.toString());
  alvo.pathname = `/${nome}`;
  const db = conectarMysql(alvo.toString());
  await migrarMysql(db);
  if (opcoes.semear !== false) await semearBancoMysql(db);
  return {
    db,
    repo: new CatalogoMysql(db),
    fechar: async () => { await db.fechar(); await admin.exec(`DROP DATABASE \`${nome}\``); await admin.fechar(); },
  };
}
