import type { Categoria, Mercado, Oferta, OfertaView } from './types.js';
import { norm, tokens } from './texto.js';

export type OrdemOfertas = 'relevancia' | 'distancia' | 'preco' | 'confirmacoes' | 'economia';

export interface FiltroOfertas {
  q?: string;
  categoria?: Categoria;
  mercadoId?: string;
  /** distância máxima do mercado, em metros */
  ateM?: number;
  abertoAgora?: boolean;
  precoMin?: number;
  precoMax?: number;
  /** só ofertas abaixo da média do bairro */
  abaixoDaMedia?: boolean;
  destaque?: boolean;
  ordenar?: OrdemOfertas;
  limit?: number;
  offset?: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Economia da oferta em relação à média do bairro, em reais e em %. */
export function economia(o: Pick<Oferta, 'preco' | 'mediaBairro'>) {
  const valor = r2(o.mediaBairro - o.preco);
  const percentual = o.mediaBairro > 0 ? Math.round((valor / o.mediaBairro) * 100) : 0;
  return { valor, percentual };
}

export function paraView(o: Oferta, m: Mercado): OfertaView {
  return {
    ...o,
    mercado: { id: m.id, nome: m.nome, nomeCurto: m.nomeCurto, distanciaM: m.distanciaM, abertoAgora: m.abertoAgora, horario: m.horario },
    economia: economia(o),
  };
}

/** Todas as palavras da busca devem ser prefixo de alguma palavra do nome da oferta ou do mercado. */
export function casaBusca(q: string | undefined, o: Pick<Oferta, 'nome'>, m: Pick<Mercado, 'nome'>): boolean {
  const t = tokens(q ?? '');
  if (!t.length) return true;
  const alvo = tokens(`${o.nome} ${m.nome}`);
  return t.every((p) => alvo.some((a) => a.startsWith(p)));
}

const comparadores: Record<OrdemOfertas, (a: OfertaView, b: OfertaView) => number> = {
  // padrão do front: mais perto primeiro; empate => mais confirmações
  relevancia: (a, b) => a.mercado.distanciaM - b.mercado.distanciaM || b.confirmacoes - a.confirmacoes,
  distancia: (a, b) => a.mercado.distanciaM - b.mercado.distanciaM || a.preco - b.preco,
  preco: (a, b) => a.preco - b.preco || a.mercado.distanciaM - b.mercado.distanciaM,
  confirmacoes: (a, b) => b.confirmacoes - a.confirmacoes || a.preco - b.preco,
  economia: (a, b) => b.economia.percentual - a.economia.percentual || a.preco - b.preco,
};

export function buscarOfertas(ofertas: readonly Oferta[], mercados: readonly Mercado[], f: FiltroOfertas) {
  const porId = new Map(mercados.map((m) => [m.id, m]));
  const vistas: OfertaView[] = [];

  for (const o of ofertas) {
    const m = porId.get(o.mercadoId);
    if (!m) continue;
    if (f.categoria && o.categoria !== f.categoria) continue;
    if (f.mercadoId && o.mercadoId !== f.mercadoId) continue;
    if (f.ateM !== undefined && m.distanciaM > f.ateM) continue;
    if (f.abertoAgora && !m.abertoAgora) continue;
    if (f.precoMin !== undefined && o.preco < f.precoMin) continue;
    if (f.precoMax !== undefined && o.preco > f.precoMax) continue;
    if (f.abaixoDaMedia && !(o.preco < o.mediaBairro)) continue;
    if (f.destaque !== undefined && !!o.destaque !== f.destaque) continue;
    if (!casaBusca(f.q, o, m)) continue;
    vistas.push(paraView(o, m));
  }

  vistas.sort(comparadores[f.ordenar ?? 'relevancia']);
  const offset = f.offset ?? 0;
  const limit = f.limit ?? 50;
  return { total: vistas.length, limit, offset, itens: vistas.slice(offset, offset + limit) };
}

export interface FiltroMercados {
  q?: string;
  categoria?: Categoria;
  ateM?: number;
  abertoAgora?: boolean;
  /** esconde mercados sem nenhuma oferta no filtro (comportamento do mapa). Padrão: true */
  comOfertas?: boolean;
}

/**
 * Mesma regra do mapa do front: se o texto bate no nome do mercado, todas as ofertas
 * dele contam; senão contam só as ofertas cujo nome contém o texto.
 */
export function buscarMercados(mercados: readonly Mercado[], ofertas: readonly Oferta[], f: FiltroMercados) {
  const t = norm((f.q ?? '').trim());
  const comOfertas = f.comOfertas ?? true;
  const itens: Array<{ mercado: Mercado; totalOfertas: number }> = [];

  for (const m of mercados) {
    if (f.ateM !== undefined && m.distanciaM > f.ateM) continue;
    if (f.abertoAgora && !m.abertoAgora) continue;

    let os = ofertas.filter((o) => o.mercadoId === m.id);
    if (f.categoria) os = os.filter((o) => o.categoria === f.categoria);
    if (t && !norm(m.nome).includes(t)) os = os.filter((o) => norm(o.nome).includes(t));

    if (comOfertas && os.length === 0) continue;
    itens.push({ mercado: m, totalOfertas: os.length });
  }

  itens.sort((a, b) => a.mercado.distanciaM - b.mercado.distanciaM);
  return { total: itens.length, itens };
}

/** Melhor oferta (menor preço) da região para um item de lista de compras. */
export function melhorOferta(texto: string, ofertas: readonly Oferta[]) {
  const t = tokens(texto);
  if (!t.length) return { melhor: undefined, candidatas: [] as Oferta[] };
  let cand = ofertas.filter((o) => { const a = tokens(o.nome); return t.every((p) => a.includes(p)); });
  if (!cand.length) cand = ofertas.filter((o) => tokens(o.nome).some((a) => a.startsWith(t[0]!)));
  cand = [...cand].sort((a, b) => a.preco - b.preco);
  return { melhor: cand[0], candidatas: cand };
}
