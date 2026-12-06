import cors from '@fastify/cors';
import Fastify from 'fastify';
import { ZodError } from 'zod';
import { JoinhasEmMemoria, type JoinhaRepository } from './data/joinhas.js';
import { CatalogoEmMemoria, type CatalogoRepository } from './data/repository.js';
import { ErroApi } from './domain/erros.js';
import { registrarRotas } from './routes/api.js';
import { registrarRotasEscrita } from './routes/escrita.js';
import type { OfertasCatalogoMysql } from './data/mysql/ofertasCatalogo.js';
import { registrarRotasOfertasCatalogo } from './routes/ofertasCatalogo.js';
import { registrarRotasJoinhas, type OpcoesJoinhas } from './routes/joinhas.js';
import { criarResolvedorCep, type ResolvedorCep } from './services/cep.js';
import type { ComunidadeMysql } from './data/mysql/comunidade.js';
import type { UsuariosMysql } from './data/mysql/usuarios.js';
import type { ArmazemFotos } from './services/armazemFotos.js';
import type { Sessoes, VerificadorGoogle } from './services/auth.js';
import { criarAutenticador } from './routes/autenticacao.js';
import { criarServicoComunidade, registrarRotasComunidade } from './routes/comunidade.js';
import { registrarRotasUsuarios } from './routes/usuarios.js';
import { registrarRotasContas } from './routes/contas.js';
import type { ContasMysql } from './data/mysql/contas.js';
import type { Mailer } from './services/email.js';
import type { AdminMysql } from './data/mysql/admin.js';
import { registrarRotasAdmin } from './routes/admin.js';
import { criarGuardaAdmin } from './routes/autenticacao.js';
import type { RegistroErros } from './services/registroErros.js';

export interface AppOptions {
  repo?: CatalogoRepository;
  corsOrigins?: string[];
  logger?: boolean;
  /** troque nos testes para não chamar ViaCEP/Nominatim de verdade */
  resolvedorCep?: ResolvedorCep;
  agora?: () => Date;
  /** chave dos endpoints de escrita (header `x-api-key`); sem ela a escrita responde 503 */
  apiKey?: string | undefined;
  /** joinhas por oferta (memória por padrão; Postgres no servidor) */
  joinhas?: JoinhaRepository;
  limitesJoinha?: OpcoesJoinhas;
  /** fonte da verdade das ofertas (só com MySQL); sem ela as rotas /api/admin e /api/v2 respondem 503 */
  ofertasCatalogo?: OfertasCatalogoMysql;
  /** atrás de proxy (Apache/Passenger/nginx) para que `req.ip` seja o IP real do cliente */
  trustProxy?: boolean;
  /** rótulo do armazenamento, mostrado em /health */
  banco?: string;
  /** login e dados do usuário (só com MySQL) */
  usuarios?: UsuariosMysql;
  /** cadastro/login com e-mail e senha (precisa do banco MySQL e do JWT_SECRET) */
  contas?: ContasMysql;
  /** envio dos e-mails de confirmação e redefinição de senha; sem ele a conta é criada mas nenhum e-mail sai */
  mailer?: Mailer;
  /** endereço do site usado nos links dos e-mails */
  appUrl?: string;
  /** postagens, fotos e pedidos (só com MySQL) */
  comunidade?: ComunidadeMysql;
  /** valida o ID token do Google (troque nos testes) */
  verificarGoogle?: VerificadorGoogle;
  /** sessões do app (JWT_SECRET); sem elas o login responde 503 */
  sessoes?: Sessoes;
  /** pasta das fotos enviadas; sem ela o envio de fotos responde 503 */
  fotos?: ArmazemFotos;
  /** painel de administração (só MySQL) */
  admin?: AdminMysql;
  /** para onde `GET /` leva (o painel) */
  painelUrl?: string;
  fotoMaxBytes?: number;
  raioPertoM?: number;
  /** grava os erros 500 (rota, data, stack) num arquivo */
  registroErros?: RegistroErros;
  /** `SELECT 1` no banco, para o /health (sem isso, /health só diz qual armazenamento está em uso) */
  pingBanco?: () => Promise<unknown>;
}

export async function criarApp({ repo = new CatalogoEmMemoria(), corsOrigins = ['http://localhost:5173'], logger = false, resolvedorCep = criarResolvedorCep(), agora, apiKey, joinhas = new JoinhasEmMemoria(), limitesJoinha, trustProxy = false, banco, ofertasCatalogo, usuarios, contas, mailer, appUrl, comunidade, verificarGoogle, sessoes, fotos, admin, painelUrl = 'https://ofertadobairro.upbase.com.br/admin', fotoMaxBytes, raioPertoM, registroErros, pingBanco }: AppOptions = {}) {
  const app = Fastify({ logger, trustProxy });

  await app.register(cors, { origin: corsOrigins, methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'], allowedHeaders: ['Content-Type', 'Authorization', 'x-api-key'] });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) {
      return reply.code(400).send({ erro: 'Parâmetros inválidos', detalhes: err.issues.map((i) => ({ campo: i.path.join('.'), mensagem: i.message })) });
    }
    if (err instanceof ErroApi) {
      return reply.code(err.statusCode).send({ erro: err.message, codigo: err.codigo });
    }
    app.log.error(err);
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) registroErros?.registrar({ metodo: req.method, rota: req.routeOptions?.url ?? '(sem rota)', status, erro: err, reqId: String(req.id) });
    return reply.code(status).send({ erro: status >= 500 ? 'Erro interno' : (err as Error).message });
  });

  const relogio = agora ?? (() => new Date());
  await registrarRotas(app, repo, { resolvedorCep, agora: relogio, ...(banco ? { banco } : {}), ...(pingBanco ? { pingBanco } : {}) });
  await registrarRotasEscrita(app, repo, { apiKey, agora: relogio });
  const auth = criarAutenticador(sessoes, usuarios);
  const agoraMs = () => relogio().getTime();
  await registrarRotasJoinhas(app, joinhas, {
    agora: agoraMs,
    // token vencido não impede o joinha anônimo
    usuarioDe: (req) => auth.opcional(req).catch(() => undefined),
    ...(comunidade ? { geoMercado: (id: string) => comunidade.geoMercado(id) } : {}),
    ...(raioPertoM ? { raioPertoM } : {}),
    ...limitesJoinha,
  });
  const guarda = criarGuardaAdmin(auth, apiKey);
  await registrarRotasOfertasCatalogo(app, {
    repo: ofertasCatalogo, apiKey, agora: relogio, adminPorSessao: (req) => auth.ehAdmin(req),
    porQuem: async (req) => ((await auth.ehAdmin(req)) ? (await auth.opcional(req))?.email : undefined),
    ...(admin ? { registrar: (q: string, a: string, alvo: string | null, d?: unknown) => admin.registrar(q, a, alvo, d) } : {}),
  });
  await registrarRotasAdmin(app, { admin, guarda, agora: relogio });
  // quem abre o endereço da API cai no painel
  app.get('/', async (_req, reply) => reply.redirect(painelUrl, 302));
  const depsComunidade = { comunidade, fotos, auth, apiKey, agora: agoraMs, ...(fotoMaxBytes ? { fotoMaxBytes } : {}), ...(raioPertoM ? { raioPertoM } : {}) };
  const servico = criarServicoComunidade(depsComunidade);
  await registrarRotasUsuarios(app, { usuarios, comunidade, verificarGoogle, sessoes, auth, agora: agoraMs, ...(comunidade ? { criarPostagem: servico.criarPostagem } : {}) });
  await registrarRotasContas(app, { contas, sessoes, auth, mailer, agora: agoraMs, ...(appUrl ? { appUrl } : {}) });
  await registrarRotasComunidade(app, depsComunidade);
  return app;
}
