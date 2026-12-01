import type { Ponto } from '../domain/geo.js';
import { dentroDaCaixa } from '../domain/geo.js';
import type { Catalogo, Mercado, MercadoGeo, Oferta } from '../domain/types.js';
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
