import { casaBusca, economia } from './busca.js';
import { distanciaM, type Ponto } from './geo.js';
import { abertoAgora } from './horario.js';
import type { Categoria, MercadoGeo, Oferta } from './types.js';
import { vencida } from './vigencia.js';

export interface FiltroProximos {
  raioM: number;
  /** só mercados que têm ao menos uma oferta (dentro dos demais filtros) */
  comOfertas?: boolean;
  categoria?: Categoria;
  q?: string;
  /** só mercados sabidamente abertos agora (horário desconhecido fica de fora) */
  abertoAgora?: boolean;
  /** descarta ofertas com validade vencida */
  apenasVigentes?: boolean;
  /** mercados de demonstração (dados inventados) ficam de fora por padrão */
  incluirFicticios?: boolean;
  limit?: number;
  agora?: Date;
}

export type OfertaResumo = Oferta & { economia: { valor: number; percentual: number } };

export interface MercadoProximo {
  mercado: Omit<MercadoGeo, 'horarioOsm' | 'abertoAgora'> & { abertoAgora: boolean | null };
  distanciaM: number;
  totalOfertas: number;
  ofertas: OfertaResumo[];
}

/**
 * `validade` vem como "dd/mm" (sem ano). Assume o ano corrente; se isso cair a mais de
 * ~6 meses no passado, considera o ano seguinte (virada de ano). Sem validade = vigente.
 */
export function vigente(validade: string | undefined, agora: Date): boolean {
  if (!validade) return true;
  const m = /^(\d{1,2})\/(\d{1,2})$/.exec(validade.trim());
  if (!m) return true;
  const [dia, mes] = [Number(m[1]), Number(m[2])];
  let fim = new Date(agora.getFullYear(), mes - 1, dia, 23, 59, 59);
  if (agora.getTime() - fim.getTime() > 183 * 86_400_000) fim = new Date(agora.getFullYear() + 1, mes - 1, dia, 23, 59, 59);
  return fim.getTime() >= agora.getTime();
}

export function buscarProximos(mercados: readonly MercadoGeo[], ofertas: readonly Oferta[], origem: Ponto, f: FiltroProximos) {
  const agora = f.agora ?? new Date();
  const porMercado = new Map<string, Oferta[]>();
  for (const o of ofertas) porMercado.set(o.mercadoId, [...(porMercado.get(o.mercadoId) ?? []), o]);

  const itens: MercadoProximo[] = [];
  for (const m of mercados) {
    if (m.ficticio && !f.incluirFicticios) continue;
    const d = distanciaM(origem, m);
    if (d > f.raioM) continue;

    const aberto = m.horarioOsm ? abertoAgora(m.horarioOsm, agora) : (m.abertoAgora ?? null);
    if (f.abertoAgora && aberto !== true) continue;

    const ofs = (porMercado.get(m.id) ?? [])
      .filter((o) => !f.categoria || o.categoria === f.categoria)
      .filter((o) => !f.apenasVigentes || (o.validadeAte ? !vencida(o, agora) : vigente(o.validade, agora)))
      .filter((o) => casaBusca(f.q, o, m));

    const nomeCasa = casaBusca(f.q, { nome: '' }, m);
    const incluir = f.comOfertas || f.categoria ? ofs.length > 0 : f.q?.trim() ? ofs.length > 0 || nomeCasa : true;
    if (!incluir) continue;

    const { horarioOsm: _h, abertoAgora: _a, ...publico } = m;
    itens.push({
      mercado: { ...publico, abertoAgora: aberto },
      distanciaM: d,
      totalOfertas: ofs.length,
      ofertas: ofs.map((o) => ({ ...o, economia: economia(o) })).sort((a, b) => a.preco - b.preco),
    });
  }

  itens.sort((a, b) => a.distanciaM - b.distanciaM);
  return { total: itens.length, itens: itens.slice(0, f.limit ?? 20) };
}
