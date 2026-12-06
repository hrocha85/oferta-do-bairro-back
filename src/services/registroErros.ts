import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';

export interface InfoErro {
  metodo: string;
  /** padrão da rota (ex.: `/api/v2/meta`), nunca a URL com query string */
  rota: string;
  status: number;
  erro: unknown;
  reqId?: string | undefined;
}

export interface RegistroErros {
  registrar(info: InfoErro): void;
}

/** Tira o que parece segredo (senha em URL de banco, chave de API, Bearer) antes de gravar. */
export function limparSegredos(texto: string): string {
  return texto
    .replace(/\b([a-z][a-z0-9+.-]*):\/\/[^\s@/]+@/gi, '$1://***@')
    .replace(/(x-api-key["':=\s]+)[^\s"',}]+/gi, '$1***')
    .replace(/(bearer\s+)[a-z0-9._~+/=-]+/gi, '$1***');
}

/**
 * Uma linha JSON por erro 500 (data, rota, mensagem, stack) em `arquivo`. Quando passa de `maxBytes`, o arquivo vira `arquivo.1`
 * (o anterior é descartado). Nunca lança: falha de log não pode derrubar a resposta.
 */
export function criarRegistroErros({ arquivo, maxBytes = 1_000_000 }: { arquivo: string; maxBytes?: number }): RegistroErros {
  return {
    registrar({ metodo, rota, status, erro, reqId }) {
      try {
        const e = erro as { name?: string; message?: string; stack?: string; code?: string; errno?: number; sqlState?: string };
        const linha = JSON.stringify({
          ts: new Date().toISOString(), metodo, rota, status, reqId,
          erro: e?.name ?? 'Error', mensagem: limparSegredos(String(e?.message ?? erro)),
          ...(e?.code ? { code: e.code } : {}), ...(e?.errno ? { errno: e.errno } : {}), ...(e?.sqlState ? { sqlState: e.sqlState } : {}),
          stack: limparSegredos(String(e?.stack ?? '')),
        });
        mkdirSync(path.dirname(arquivo), { recursive: true });
        try { if (statSync(arquivo).size >= maxBytes) renameSync(arquivo, `${arquivo}.1`); } catch { /* ainda não existe */ }
        appendFileSync(arquivo, `${linha}\n`, { mode: 0o600 });
      } catch { /* ignora */ }
    },
  };
}
