import type { Catalogo, Mercado, MercadoGeo, Oferta } from '../domain/types.js';
import mercados from './seed/mercados.json' with { type: 'json' };
import mercadosOsm from './seed/mercados-osm-santos.json' with { type: 'json' };
import ofertas from './seed/ofertas.json' with { type: 'json' };
import comunidade from './seed/comunidade.json' with { type: 'json' };
import gamificacao from './seed/gamificacao.json' with { type: 'json' };
import usuario from './seed/usuario.json' with { type: 'json' };

/**
 * Porta de acesso aos dados. Hoje há só a implementação em memória (seed JSON).
 * Para produção, implemente esta interface com Postgres (+ pg_trgm/PostGIS) e
 * troque a instância criada em `criarApp` — rotas e regras de busca não mudam.
 */
export interface CatalogoRepository {
  mercados(): readonly Mercado[];
  /** mercados com localização (busca por CEP/proximidade) */
  mercadosGeo(): readonly MercadoGeo[];
  ofertas(): readonly Oferta[];
  mercado(id: string): Mercado | undefined;
  oferta(id: string): Oferta | undefined;
  catalogo(): Catalogo;
}

/** Mercados de demonstração que têm coordenadas, no formato da busca por proximidade. */
function geoDoSeed(lista: Mercado[]): MercadoGeo[] {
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

export class CatalogoEmMemoria implements CatalogoRepository {
  private readonly _mercados = mercados as Mercado[];
  private readonly _geo: MercadoGeo[] = [...geoDoSeed(this._mercados), ...(mercadosOsm as MercadoGeo[])];
  private readonly _ofertas = ofertas as Oferta[];

  mercados() { return this._mercados; }
  mercadosGeo() { return this._geo; }
  ofertas() { return this._ofertas; }
  mercado(id: string) { return this._mercados.find((m) => m.id === id); }
  oferta(id: string) { return this._ofertas.find((o) => o.id === id); }

  catalogo(): Catalogo {
    return {
      mercados: this._mercados,
      ofertas: this._ofertas,
      comentarios: comunidade.comentarios as Catalogo['comentarios'],
      avaliacoes: comunidade.avaliacoes,
      niveis: gamificacao.niveis,
      conquistas: gamificacao.conquistas,
      pontos: gamificacao.pontos,
      usuario: usuario.usuario,
    };
  }
}
