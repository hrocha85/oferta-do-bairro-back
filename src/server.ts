import { criarApp } from './app.js';

const port = Number(process.env.PORT ?? 3333);
const host = process.env.HOST ?? '0.0.0.0';
const corsOrigins = (process.env.CORS_ORIGINS ?? 'http://localhost:5173,http://localhost:4173').split(',').map((s) => s.trim());

const app = await criarApp({ corsOrigins, logger: true });
await app.listen({ port, host });
