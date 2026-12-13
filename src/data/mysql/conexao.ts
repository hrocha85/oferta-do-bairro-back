import { readFileSync } from 'node:fs';
import mysql, { type Pool, type PoolConnection, type ResultSetHeader } from 'mysql2/promise';

/**
 * Menor interface de MySQL/MariaDB que os repositórios precisam. Placeholders são `?`.
 * Um adaptador para o `mysql2` (produção) e, nos testes, qualquer objeto com estes métodos.
 */
export interface DbMy {
  query<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<T[]>;
  /** INSERT/UPDATE/DELETE: devolve quantas linhas foram afetadas */
  run(sql: string, params?: readonly unknown[]): Promise<{ afetadas: number; insertId: number }>;
  exec(sql: string): Promise<void>;
  /** roda `fn` numa transação (COMMIT se resolver, ROLLBACK se lançar); `tx` usa uma conexão só */
  transacao<T>(fn: (tx: DbMy) => Promise<T>): Promise<T>;
  /** roda `fn` segurando um lock de nome (vários processos do Passenger podem iniciar juntos) */
  comTrava<T>(nome: string, fn: () => Promise<T>, esperaSegundos?: number): Promise<T>;
  fechar(): Promise<void>;
}

/** Outro processo/requisição já segura o lock pedido (GET_LOCK devolveu 0 dentro da espera). */
export class TravaOcupada extends Error {
  constructor(readonly nome: string) { super(`não consegui o lock "${nome}" do banco`); }
}

export const ehUrlMysql = (url: string | undefined): url is string => /^mysql(2)?:\/\//i.test(url ?? '');


/** CA gerada pelo próprio MySQL (fica no datadir, legível). */
const CA_MYSQL_LOCAL_PADRAO = '/var/lib/mysql/ca.pem';

/**
 * TLS para o MySQL local.
 *
 * Desde o MySQL 8.4 o usuário `caching_sha2_password` exige, numa conexão TCP sem TLS e sem a senha em cache,
 * a chave pública RSA do servidor; o mysql2 recusa buscá-la (PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED) para evitar MITM.
 * Com TLS a senha vai dentro do túnel e a chave não é necessária.
 *
 * - `MYSQL_SSL_CA=/caminho/ca.pem`: usa essa CA (erro se não der para ler).
 * - `MYSQL_SSL_CA=off`: desliga.
 * - sem a variável: se o host da URL é local (localhost/127.0.0.1/::1) e `/var/lib/mysql/ca.pem` existe e é legível,
 *   usa essa CA; senão, mantém o comportamento anterior (sem TLS).
 * A cadeia do certificado é verificada contra a CA (`rejectUnauthorized` padrão do mysql2 = true).
 */
export function sslMysql(url: string, env: NodeJS.ProcessEnv = process.env): { ca: Buffer } | undefined {
  const cfg = (env.MYSQL_SSL_CA ?? '').trim();
  if (/^(off|0|false|nao|não)$/i.test(cfg)) return undefined;
  if (cfg) return { ca: readFileSync(cfg) };
  let host = '';
  try { host = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase(); } catch { return undefined; }
  if (!['localhost', '127.0.0.1', '::1'].includes(host)) return undefined;
  try { return { ca: readFileSync(CA_MYSQL_LOCAL_PADRAO) }; } catch { return undefined; }
}

export function opcoesPool(url: string) {
  const ssl = sslMysql(url);
  return {
    uri: url,
    ...(ssl ? { ssl } : {}),
    // Hospedagem compartilhada limita conexões por usuário: poucas conexões, e ociosas fecham logo.
    connectionLimit: 4,
    maxIdle: 2,
    idleTimeout: 30_000,
    charset: 'utf8mb4',
    timezone: 'Z',
    decimalNumbers: true,
    dateStrings: true,
    supportBigNumbers: true,
    enableKeepAlive: true,
  };
}

export function dbDoPoolMysql(pool: Pool): Db {
  return new Db(pool);
}

class Db implements DbMy {
  constructor(private readonly pool: Pool) {}

  async query<T>(sql: string, params: readonly unknown[] = []) {
    const [rows] = await this.pool.query(sql, [...params]);
    return rows as T[];
  }

  async run(sql: string, params: readonly unknown[] = []) {
    const [r] = await this.pool.query<ResultSetHeader>(sql, [...params]);
    return { afetadas: r.affectedRows, insertId: Number(r.insertId) };
  }

  async exec(sql: string) {
    await this.pool.query(sql);
  }

  async comTrava<T>(nome: string, fn: () => Promise<T>, esperaSegundos = 60) {
    const c: PoolConnection = await this.pool.getConnection();
    try {
      const [rows] = await c.query('SELECT GET_LOCK(?, ?) AS ok', [nome, esperaSegundos]);
      if (Number((rows as Array<{ ok: number | string | null }>)[0]?.ok) !== 1) throw new TravaOcupada(nome);
      try { return await fn(); } finally { await c.query('SELECT RELEASE_LOCK(?)', [nome]); }
    } finally {
      c.release();
    }
  }

  async transacao<T>(fn: (tx: DbMy) => Promise<T>): Promise<T> {
    const c = await this.pool.getConnection();
    const tx = new DbTransacao(c);
    try {
      await c.beginTransaction();
      const r = await fn(tx);
      await c.commit();
      return r;
    } catch (e) {
      await c.rollback().catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  }

  fechar() { return this.pool.end(); }
}

/** Mesma interface, presa a uma conexão (dentro de uma transação). */
class DbTransacao implements DbMy {
  constructor(private readonly c: PoolConnection) {}
  async query<T>(sql: string, params: readonly unknown[] = []) {
    const [rows] = await this.c.query(sql, [...params]);
    return rows as T[];
  }
  async run(sql: string, params: readonly unknown[] = []) {
    const [r] = await this.c.query<ResultSetHeader>(sql, [...params]);
    return { afetadas: r.affectedRows, insertId: Number(r.insertId) };
  }
  async exec(sql: string) { await this.c.query(sql); }
  transacao<T>(fn: (tx: DbMy) => Promise<T>): Promise<T> { return fn(this); }
  comTrava<T>(_nome: string, fn: () => Promise<T>, _esperaSegundos?: number) { return fn(); }
  async fechar() { /* a conexão volta ao pool no fim da transação */ }
}

/** Abre o pool a partir de `DATABASE_URL` (ex.: mysql://usuario:senha@localhost:3306/banco). */
export function conectarMysql(url: string): DbMy {
  const pool = mysql.createPool(opcoesPool(url));
  // tudo em UTC, para os DEFAULT CURRENT_TIMESTAMP baterem com as datas que o app envia
  pool.pool.on('connection', (c) => { c.query("SET time_zone = '+00:00'"); });
  return dbDoPoolMysql(pool);
}
