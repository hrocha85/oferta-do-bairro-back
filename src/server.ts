import { criarApp } from './app.js';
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

const app = await criarApp({ corsOrigins, logger: true, resolvedorCep });
await app.listen({ port, host });
