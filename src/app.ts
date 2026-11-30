import cors from '@fastify/cors';
import Fastify from 'fastify';
import { ZodError } from 'zod';
import { CatalogoEmMemoria, type CatalogoRepository } from './data/repository.js';
import { registrarRotas } from './routes/api.js';

export interface AppOptions {
  repo?: CatalogoRepository;
  corsOrigins?: string[];
  logger?: boolean;
}

export async function criarApp({ repo = new CatalogoEmMemoria(), corsOrigins = ['http://localhost:5173'], logger = false }: AppOptions = {}) {
  const app = Fastify({ logger });

  await app.register(cors, { origin: corsOrigins });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ZodError) {
      return reply.code(400).send({ erro: 'Parâmetros inválidos', detalhes: err.issues.map((i) => ({ campo: i.path.join('.'), mensagem: i.message })) });
    }
    app.log.error(err);
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    return reply.code(status).send({ erro: status >= 500 ? 'Erro interno' : (err as Error).message });
  });

  await registrarRotas(app, repo);
  return app;
}
