import type { Catalogo, Mercado, Oferta } from '../domain/types.js';
import mercados from './seed/mercados.json' with { type: 'json' };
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
  ofertas(): readonly Oferta[];
  mercado(id: string): Mercado | undefined;
  oferta(id: string): Oferta | undefined;
  catalogo(): Catalogo;
}

export class CatalogoEmMemoria implements CatalogoRepository {
  private readonly _mercados = mercados as Mercado[];
  private readonly _ofertas = ofertas as Oferta[];

  mercados() { return this._mercados; }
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
