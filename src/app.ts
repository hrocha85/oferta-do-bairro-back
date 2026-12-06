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
}

export async function criarApp({ repo = new CatalogoEmMemoria(), corsOrigins = ['http://localhost:5173'], logger = false, resolvedorCep = criarResolvedorCep(), agora, apiKey, joinhas = new JoinhasEmMemoria(), limitesJoinha, trustProxy = false, banco, ofertasCatalogo }: AppOptions = {}) {
  const app = Fastify({ logger, trustProxy });

  await app.register(cors, { origin: corsOrigins, methods: ['GET', 'HEAD', 'POST', 'PATCH', 'DELETE', 'OPTIONS'] });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ZodError) {
      return reply.code(400).send({ erro: 'Parâmetros inválidos', detalhes: err.issues.map((i) => ({ campo: i.path.join('.'), mensagem: i.message })) });
    }
    if (err instanceof ErroApi) {
      return reply.code(err.statusCode).send({ erro: err.message, codigo: err.codigo });
    }
    app.log.error(err);
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    return reply.code(status).send({ erro: status >= 500 ? 'Erro interno' : (err as Error).message });
  });

  const relogio = agora ?? (() => new Date());
  await registrarRotas(app, repo, { resolvedorCep, agora: relogio, ...(banco ? { banco } : {}) });
  await registrarRotasEscrita(app, repo, { apiKey, agora: relogio });
  await registrarRotasJoinhas(app, joinhas, { agora: () => relogio().getTime(), ...limitesJoinha });
  await registrarRotasOfertasCatalogo(app, { repo: ofertasCatalogo, apiKey, agora: relogio });
  return app;
}
