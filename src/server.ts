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
import { ComunidadeMysql } from './data/mysql/comunidade.js';
import { UsuariosMysql } from './data/mysql/usuarios.js';
import { ContasMysql } from './data/mysql/contas.js';
import { criarMailer, REMETENTE_PADRAO } from './services/email.js';
import { AdminMysql } from './data/mysql/admin.js';
import { ArmazemFotos } from './services/armazemFotos.js';
import { criarRegistroErros } from './services/registroErros.js';
import { criarSessoes, criarVerificadorGoogle, GOOGLE_CLIENT_ID_PADRAO } from './services/auth.js';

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
let usuarios: UsuariosMysql | undefined;
let contas: ContasMysql | undefined;
let comunidade: ComunidadeMysql | undefined;
let admin: AdminMysql | undefined;
let fecharBanco: (() => Promise<void>) | undefined;
let pingBanco: (() => Promise<unknown>) | undefined;
const databaseUrl = process.env.DATABASE_URL;
// Login: e-mails que entram como admin e client ids OAuth aceitos (audiência do ID token do Google)
const adminEmails = (process.env.ADMIN_EMAILS ?? 'hrocha85@gmail.com').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const googleClientIds = (process.env.GOOGLE_CLIENT_IDS ?? GOOGLE_CLIENT_ID_PADRAO).split(',').map((s) => s.trim()).filter(Boolean);
const sessoes = process.env.JWT_SECRET ? criarSessoes(process.env.JWT_SECRET) : undefined;
// fotos ficam fora do release (trocado a cada deploy)
const fotos = new ArmazemFotos(process.env.UPLOADS_DIR ?? 'uploads');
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
  usuarios = new UsuariosMysql(db, adminEmails);
  contas = new ContasMysql(db, adminEmails);
  comunidade = new ComunidadeMysql(db);
  admin = new AdminMysql(db);
  fecharBanco = () => db.fechar();
  pingBanco = () => db.query('SELECT 1');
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

// E-mails (confirmar e-mail, redefinir senha): SMTP_URL se definida; senão o sendmail da hospedagem.
const mailer = criarMailer({ smtpUrl: process.env.SMTP_URL, remetente: process.env.EMAIL_REMETENTE ?? REMETENTE_PADRAO, sendmail: process.env.SENDMAIL_PATH });
console.log(mailer ? `e-mail de saída: ${mailer.descricao}` : 'e-mail de saída desligado (sem SMTP_URL nem sendmail): cadastros não recebem link.');
const app = await criarApp({ repo, corsOrigins, logger: true, resolvedorCep, apiKey: process.env.API_KEY, joinhas, banco, ofertasCatalogo, trustProxy: process.env.TRUST_PROXY === '1',
  usuarios, contas, mailer, appUrl: process.env.APP_URL, comunidade, admin, sessoes, fotos, ...(pingBanco ? { pingBanco } : {}),
  // erros 500 (rota, data, stack) ficam em tmp/api-error.log dentro da pasta do app (o Passenger roda com ela como cwd); gira em 1 MB
  registroErros: criarRegistroErros({ arquivo: process.env.ERROR_LOG_FILE ?? 'tmp/api-error.log' }), ...(process.env.PAINEL_URL ? { painelUrl: process.env.PAINEL_URL } : {}), verificarGoogle: criarVerificadorGoogle(googleClientIds),
  ...(process.env.FOTO_MAX_BYTES ? { fotoMaxBytes: Number(process.env.FOTO_MAX_BYTES) } : {}),
  ...(process.env.PERTO_RAIO_M ? { raioPertoM: Number(process.env.PERTO_RAIO_M) } : {}),
});
if (!sessoes) console.warn('JWT_SECRET não definida: login (/api/auth/google) desabilitado.');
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
