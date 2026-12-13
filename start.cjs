// Ponto de entrada para o Passenger (CloudLinux "Setup Node.js App"), que carrega o arquivo com require().
// O servidor é ESM com top-level await, então aqui só carregamos o .env e importamos o dist.
const path = require('node:path');
const fs = require('node:fs');
// No Passenger, o servidor chama `listen('passenger')` explicitamente depois do `ready()` (veja src/server.ts).
if (typeof PhusionPassenger !== 'undefined') PhusionPassenger.configure({ autoInstall: false });
try { process.loadEnvFile(path.join(__dirname, '.env')); } catch { /* sem .env: usa as variáveis do ambiente */ }

// Tira o que parece segredo (senha em URL de banco, chave de API, Bearer) antes de gravar.
function limparSegredos(texto) {
  return String(texto)
    .replace(/\b([a-z][a-z0-9+.-]*):\/\/[^\s@/]+@/gi, '$1://***@')
    .replace(/(x-api-key["':=\s]+)[^\s"',}]+/gi, '$1***')
    .replace(/(bearer\s+)[a-z0-9._~+/=-]+/gi, '$1***');
}

// Falha na inicialização (ex.: banco inacessível durante as migrations) derruba o processo; o Passenger só mostra
// "Web application could not be started" e os logs dele ficam escondidos pelo CageFS. Por isso gravamos o erro em
// tmp/api-error.log (mesmo arquivo dos erros 500) antes de sair.
function registrarFalhaInicio(err) {
  try {
    const arquivo = path.join(__dirname, process.env.ERROR_LOG_FILE || 'tmp/api-error.log');
    const e = err || {};
    const linha = JSON.stringify({
      ts: new Date().toISOString(), metodo: '-', rota: '(inicialização)', status: 0,
      erro: e.name || 'Error', mensagem: limparSegredos(e.message != null ? e.message : err),
      ...(e.code ? { code: e.code } : {}), ...(e.errno ? { errno: e.errno } : {}), ...(e.sqlState ? { sqlState: e.sqlState } : {}),
      stack: limparSegredos(e.stack || ''),
    });
    fs.mkdirSync(path.dirname(arquivo), { recursive: true });
    fs.appendFileSync(arquivo, linha + '\n', { mode: 0o600 });
  } catch { /* falha de log não muda o resultado */ }
}

import(path.join(__dirname, 'release', 'dist', 'server.js')).catch((err) => {
  console.error('Falha ao iniciar a API:', limparSegredos(err && err.stack ? err.stack : err));
  registrarFalhaInicio(err);
  process.exit(1);
});
