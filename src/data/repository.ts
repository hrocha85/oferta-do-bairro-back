import type { Ponto } from '../domain/geo.js';
import { dentroDaCaixa } from '../domain/geo.js';
import { norm } from '../domain/texto.js';
import type { Catalogo, Categoria, Fonte, Mercado, MercadoGeo, Oferta, TipoFoto } from '../domain/types.js';
import mercados from './seed/mercados.json' with { type: 'json' };
import mercadosOsm from './seed/mercados-osm-santos.json' with { type: 'json' };
import ofertas from './seed/ofertas.json' with { type: 'json' };
import comunidade from './seed/comunidade.json' with { type: 'json' };
import gamificacao from './seed/gamificacao.json' with { type: 'json' };
import usuario from './seed/usuario.json' with { type: 'json' };

/**
 * Porta de acesso aos dados. Há duas implementações com o mesmo comportamento
 * (validado pelos testes de contrato): em memória (seed JSON) e Postgres (`postgres.ts`).
 * Rotas e regras de busca só enxergam esta interface.
 *
 * Todos os métodos são assíncronos para permitir um banco de verdade por trás.
 */
export interface CatalogoRepository {
  /** mercados de demonstração, no formato do front (com `distanciaM` fixo, arte etc.) */
  mercados(): Promise<readonly Mercado[]>;
  /** todos os mercados com localização (busca por CEP/proximidade) */
  mercadosGeo(): Promise<readonly MercadoGeo[]>;
  /** pré-filtro por caixa em volta do ponto; o corte exato por distância é feito pelo domínio */
  mercadosGeoProximos(centro: Ponto, raioM: number): Promise<readonly MercadoGeo[]>;
  ofertas(): Promise<readonly Oferta[]>;
  ofertasDosMercados(mercadoIds: readonly string[]): Promise<readonly Oferta[]>;
  mercado(id: string): Promise<Mercado | undefined>;
  oferta(id: string): Promise<Oferta | undefined>;
  catalogo(): Promise<Catalogo>;

  // --- cadastro (escrita) ---
  mercadoGeo(id: string): Promise<MercadoGeo | undefined>;
  criarMercado(mercado: MercadoGeo): Promise<MercadoGeo>;
  /** `undefined` se o mercado não existe. Campos ausentes ficam como estão. */
  atualizarMercado(id: string, patch: PatchMercado): Promise<MercadoGeo | undefined>;
  /** grava a oferta e registra o preço no histórico (`em` = momento do registro) */
  criarOferta(oferta: Oferta, em: Date): Promise<Oferta>;
  /** `null` apaga um campo opcional; mudar o preço registra um novo ponto no histórico */
  atualizarOferta(id: string, patch: PatchOferta, em: Date): Promise<Oferta | undefined>;
  removerOferta(id: string): Promise<boolean>;
  /** soma 1 em `confirmacoes` */
  confirmarOferta(id: string): Promise<Oferta | undefined>;
  /** preços registrados do produto (chave = nome normalizado) desde `desde`, de qualquer mercado */
  precosRecentes(chave: string, desde: Date): Promise<number[]>;
}

export interface PatchMercado {
  nome?: string; nomeCurto?: string; endereco?: string; bairro?: string; cep?: string;
  lat?: number; lng?: number; horario?: string; horarioOsm?: string; contato?: Mercado['contato']; tipo?: string;
  verificado?: boolean;
}

export interface PatchOferta {
  nome?: string; preco?: number; mediaBairro?: number; categoria?: Categoria; foto?: TipoFoto; fonte?: Fonte; destaque?: boolean;
  fotoUrl?: string | null; validade?: string | null; validadeAte?: string | null;
}

/** Aplica o patch em `alvo`: `undefined` ignora, `null` remove a chave. */
export function aplicarPatch<T extends object>(alvo: T, patch: object): T {
  const a = alvo as Record<string, unknown>;
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (v === null) delete a[k];
    else a[k] = v;
  }
  return alvo;
}

/** Mercados de demonstração que têm coordenadas, no formato da busca por proximidade. */
export function geoDoSeed(lista: readonly Mercado[]): MercadoGeo[] {
  return lista.flatMap((m) =>
    m.lat === undefined || m.lng === undefined
      ? []
      : [{
          id: m.id, nome: m.nome, nomeCurto: m.nomeCurto, endereco: m.endereco, lat: m.lat, lng: m.lng,
          horario: m.horario, abertoAgora: m.abertoAgora, contato: m.contato,
          origem: 'seed' as const, verificado: false, ficticio: m.ficticio,
        }],
  );
}

/** Seeds embutidos (cópias novas a cada chamada, para instâncias não compartilharem estado). */
export function carregarSeed() {
  const demo = structuredClone(mercados) as Mercado[];
  return {
    demo,
    geo: [...geoDoSeed(demo), ...(structuredClone(mercadosOsm) as MercadoGeo[])],
    ofertas: structuredClone(ofertas) as Oferta[],
  };
}

export class CatalogoEmMemoria implements CatalogoRepository {
  private readonly seed = carregarSeed();

  async mercados() { return this.seed.demo; }
  async mercadosGeo() { return this.seed.geo; }
  async mercadosGeoProximos(centro: Ponto, raioM: number) {
    return this.seed.geo.filter((m) => dentroDaCaixa(m, centro, raioM));
  }
  async ofertas() { return this.seed.ofertas; }
  async ofertasDosMercados(ids: readonly string[]) {
    const conjunto = new Set(ids);
    return this.seed.ofertas.filter((o) => conjunto.has(o.mercadoId));
  }
  async mercado(id: string) { return this.seed.demo.find((m) => m.id === id); }
  async oferta(id: string) { return this.seed.ofertas.find((o) => o.id === id); }

  async catalogo(): Promise<Catalogo> {
    const demo = new Set(this.seed.demo.map((m) => m.id));
    return montarCatalogo(this.seed.demo, this.seed.ofertas.filter((o) => demo.has(o.mercadoId)));
  }

  // --- cadastro (escrita; some ao reiniciar) ---
  private readonly historico: Array<{ chave: string; mercadoId: string; preco: number; em: Date }> = [];

  async mercadoGeo(id: string) { return this.seed.geo.find((m) => m.id === id); }

  async criarMercado(mercado: MercadoGeo) {
    this.seed.geo.push(structuredClone(mercado));
    return structuredClone(mercado);
  }

  async atualizarMercado(id: string, patch: PatchMercado) {
    const m = this.seed.geo.find((x) => x.id === id);
    if (!m) return undefined;
    return structuredClone(aplicarPatch(m, patch));
  }

  async criarOferta(oferta: Oferta, em: Date) {
    this.seed.ofertas.push(structuredClone(oferta));
    this.historico.push({ chave: norm(oferta.nome), mercadoId: oferta.mercadoId, preco: oferta.preco, em });
    return structuredClone(oferta);
  }

  async atualizarOferta(id: string, patch: PatchOferta, em: Date) {
    const o = this.seed.ofertas.find((x) => x.id === id);
    if (!o) return undefined;
    const mudouPreco = patch.preco !== undefined && patch.preco !== o.preco;
    aplicarPatch(o, patch);
    if (mudouPreco) this.historico.push({ chave: norm(o.nome), mercadoId: o.mercadoId, preco: o.preco, em });
    return structuredClone(o);
  }

  async removerOferta(id: string) {
    const i = this.seed.ofertas.findIndex((x) => x.id === id);
    if (i < 0) return false;
    this.seed.ofertas.splice(i, 1);
    return true;
  }

  async confirmarOferta(id: string) {
    const o = this.seed.ofertas.find((x) => x.id === id);
    if (!o) return undefined;
    o.confirmacoes += 1;
    return structuredClone(o);
  }

  async precosRecentes(chave: string, desde: Date) {
    return this.historico.filter((h) => h.chave === chave && h.em >= desde).map((h) => h.preco);
  }
}

/** Catálogo no formato do front: mercados/ofertas vêm do repositório; o resto (comunidade, níveis) ainda é fixo. */
export function montarCatalogo(mercadosDemo: readonly Mercado[], ofertasDemo: readonly Oferta[]): Catalogo {
  return {
    mercados: [...mercadosDemo],
    ofertas: [...ofertasDemo],
    comentarios: comunidade.comentarios as Catalogo['comentarios'],
    avaliacoes: comunidade.avaliacoes,
    niveis: gamificacao.niveis,
    conquistas: gamificacao.conquistas,
    pontos: gamificacao.pontos,
    usuario: usuario.usuario,
  };
}
