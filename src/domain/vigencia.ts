import type { Oferta } from './types.js';

/** Data de hoje em Santos (AAAA-MM-DD), independente do fuso do servidor. */
export function hojeEmSantos(agora: Date): string {
  return agora.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
}

/**
 * Oferta com `validadeAte` vence ao fim desse dia. As ofertas antigas só têm "dd/mm" (sem ano) e
 * seguem a regra de `vigente()` em proximidade.ts, aplicada só quando o cliente pede `apenasVigentes`.
 */
export function vencida(o: Pick<Oferta, 'validadeAte'>, agora: Date): boolean {
  return o.validadeAte !== undefined && o.validadeAte < hojeEmSantos(agora);
}

export const semVencidas = <T extends Pick<Oferta, 'validadeAte'>>(ofertas: readonly T[], agora: Date): T[] =>
  ofertas.filter((o) => !vencida(o, agora));

/**
 * Aceita "AAAA-MM-DD" ou "dd/mm". Devolve o texto de exibição ("dd/mm") e, quando há ano,
 * o vencimento completo. `undefined` se a data não existe (ex.: 31/02).
 */
export function interpretarValidade(texto: string): { validade: string; validadeAte?: string } | undefined {
  const t = texto.trim();
  const dia = (d: number, m: number, a: number) => {
    const data = new Date(Date.UTC(a, m - 1, d));
    return data.getUTCFullYear() === a && data.getUTCMonth() === m - 1 && data.getUTCDate() === d;
  };
  const pad = (n: number) => String(n).padStart(2, '0');

  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (iso) {
    const [a, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
    return dia(d, m, a) ? { validade: `${pad(d)}/${pad(m)}`, validadeAte: t } : undefined;
  }
  const curta = /^(\d{1,2})\/(\d{1,2})$/.exec(t);
  if (curta) {
    const [d, m] = [Number(curta[1]), Number(curta[2])];
    return dia(d, m, 2024) ? { validade: `${pad(d)}/${pad(m)}` } : undefined; // 2024 é bissexto: aceita 29/02
  }
  return undefined;
}
