// Ponto de entrada para o Passenger (CloudLinux "Setup Node.js App"), que carrega o arquivo com require().
// O servidor é ESM com top-level await, então aqui só carregamos o .env e importamos o dist.
const path = require('node:path');
// No Passenger, o servidor chama `listen('passenger')` explicitamente depois do `ready()` (veja src/server.ts).
if (typeof PhusionPassenger !== 'undefined') PhusionPassenger.configure({ autoInstall: false });
try { process.loadEnvFile(path.join(__dirname, '.env')); } catch { /* sem .env: usa as variáveis do ambiente */ }
import(path.join(__dirname, 'release', 'dist', 'server.js')).catch((err) => {
  console.error('Falha ao iniciar a API:', err);
  process.exit(1);
});
