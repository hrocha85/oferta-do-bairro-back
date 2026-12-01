/**
 * Comandos do banco (Postgres). Precisa de DATABASE_URL.
 *   npm run db:migrar   aplica as migrations pendentes
 *   npm run db:semear   migra e carrega mercados/ofertas do seed (idempotente)
 */
import { conectar } from '../src/data/conexao.js';
import { migrar } from '../src/data/migrations.js';
import { semearBanco } from '../src/data/seed-db.js';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('Defina DATABASE_URL (ex.: postgres://oferta:oferta@localhost:5432/oferta). Veja .env.example.');
  process.exit(1);
}

const comando = process.argv[2];
const db = conectar(url);
try {
  const aplicadas = await migrar(db);
  console.log(aplicadas.length ? `migrations aplicadas: ${aplicadas.join(', ')}` : 'banco já está atualizado');
  if (comando === 'semear') {
    const r = await semearBanco(db);
    console.log(`seed carregado: ${r.mercados} mercados, ${r.ofertas} ofertas`);
  } else if (comando !== 'migrar') {
    console.error('Use: migrar | semear');
    process.exitCode = 1;
  }
} finally {
  await db.fechar();
}
