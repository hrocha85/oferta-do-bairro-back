import { criarApp } from './app.js';
import { conectar } from './data/conexao.js';
import { migrar } from './data/migrations.js';
import { JoinhasEmMemoria, JoinhasPostgres, type JoinhaRepository } from './data/joinhas.js';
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
let fecharBanco: (() => Promise<void>) | undefined;
if (process.env.DATABASE_URL) {
  const db = conectar(process.env.DATABASE_URL);
  const aplicadas = await migrar(db);
  if (aplicadas.length) console.log(`migrations aplicadas: ${aplicadas.join(', ')}`);
  repo = new CatalogoPostgres(db);
  joinhas = new JoinhasPostgres(db);
  fecharBanco = () => db.fechar();
} else {
  console.warn('DATABASE_URL não definida: usando dados do seed em memória (escritas não são persistidas).');
}

const app = await criarApp({ repo, corsOrigins, logger: true, resolvedorCep, apiKey: process.env.API_KEY, joinhas, trustProxy: process.env.TRUST_PROXY === '1' });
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
