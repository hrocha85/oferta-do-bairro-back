import { criarApp } from './app.js';
import { conectar } from './data/conexao.js';
import { migrar } from './data/migrations.js';
import { JoinhasEmMemoria, JoinhasPostgres, type JoinhaRepository } from './data/joinhas.js';
import { CatalogoMysql } from './data/mysql/catalogo.js';
import { conectarMysql, ehUrlMysql } from './data/mysql/conexao.js';
import { JoinhasMysql } from './data/mysql/joinhas.js';
import { migrarMysql } from './data/mysql/migrations.js';
import { OfertasCatalogoMysql } from './data/mysql/ofertasCatalogo.js';
import { semearSeVazio } from './data/mysql/seed.js';
import { CatalogoPostgres } from './data/postgres.js';
import { CatalogoEmMemoria, type CatalogoRepository } from './data/repository.js';
import { CacheCepMemoria, criarResolvedorCep } from './services/cep.js';

const port = Number(process.env.PORT ?? 3333);
const host = process.env.HOST ?? '0.0.0.0';
const corsOrigins = (process.env.CORS_ORIGINS ?? 'http://localhost:5173,http://localhost:4173').split(',').map((s) => s.trim());

// CEP não muda: o resultado fica salvo em disco para não repetir chamadas aos provedores externos.
const resolvedorCep = criarResolvedorCep({
  cache: new CacheCepMemoria(process.env.CEP_CACHE_FILE ?? '.cache/cep.json'),
  // O Nominatim exige um User-Agent que identifique a aplicação; informe um contato real em produção.
  userAgent: process.env.GEOCODER_USER_AGENT ?? 'oferta-do-bairro-api/0.1 (https://github.com/hrocha85/oferta-do-bairro-back)',
});

// Com DATABASE_URL os dados vêm do Postgres (e a escrita persiste); sem ela, do seed em memória.
let repo: CatalogoRepository = new CatalogoEmMemoria();
let joinhas: JoinhaRepository = new JoinhasEmMemoria();
let banco = 'memoria';
let ofertasCatalogo: OfertasCatalogoMysql | undefined;
let fecharBanco: (() => Promise<void>) | undefined;
const databaseUrl = process.env.DATABASE_URL;
if (ehUrlMysql(databaseUrl)) {
  // MySQL/MariaDB (hospedagem compartilhada): migra e, na primeira vez, carrega o seed
  const db = conectarMysql(databaseUrl);
  const aplicadas = await migrarMysql(db);
  if (aplicadas.length) console.log(`migrations aplicadas (mysql): ${aplicadas.join(', ')}`);
  const seed = await semearSeVazio(db);
  if (seed) console.log(`seed carregado: ${seed.mercados} mercados, ${seed.ofertas} ofertas`);
  banco = 'mysql';
  repo = new CatalogoMysql(db);
  joinhas = new JoinhasMysql(db);
  ofertasCatalogo = new OfertasCatalogoMysql(db);
  fecharBanco = () => db.fechar();
} else if (databaseUrl) {
  const db = conectar(databaseUrl);
  const aplicadas = await migrar(db);
  if (aplicadas.length) console.log(`migrations aplicadas: ${aplicadas.join(', ')}`);
  banco = 'postgres';
  repo = new CatalogoPostgres(db);
  joinhas = new JoinhasPostgres(db);
  fecharBanco = () => db.fechar();
} else {
  console.warn('DATABASE_URL não definida: usando dados do seed em memória (escritas não são persistidas).');
}

const app = await criarApp({ repo, corsOrigins, logger: true, resolvedorCep, apiKey: process.env.API_KEY, joinhas, banco, ofertasCatalogo, trustProxy: process.env.TRUST_PROXY === '1' });
if (!process.env.API_KEY) console.warn('API_KEY não definida: endpoints de escrita (POST/PATCH/DELETE) desabilitados.');
app.addHook('onClose', async () => { await fecharBanco?.(); });
// Atrás do Passenger (CloudLinux "Setup Node.js App"), quem escolhe o socket é ele.
const passenger = (globalThis as { PhusionPassenger?: unknown }).PhusionPassenger;
if (passenger) {
  await app.ready();
  app.server.listen('passenger');
} else {
  await app.listen({ port, host });
}
