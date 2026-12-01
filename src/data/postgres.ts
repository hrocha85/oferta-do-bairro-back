import type { Ponto } from '../domain/geo.js';
import { caixaEmVolta } from '../domain/geo.js';
import type { Catalogo, Mercado, MercadoGeo, Oferta } from '../domain/types.js';
import type { Db } from './db.js';
import { montarCatalogo, type CatalogoRepository } from './repository.js';

type Linha = Record<string, unknown>;

/** Colunas NULL viram "ausente", como nos objetos do seed (JSON sem `null`). */
function semNulos<T>(linha: Linha): T {
  return Object.fromEntries(Object.entries(linha).filter(([, v]) => v !== null)) as T;
}

const COLUNAS_GEO = `id, nome, nome_curto AS "nomeCurto", endereco, bairro, cep, lat, lng, horario,
  horario_osm AS "horarioOsm", aberto_agora AS "abertoAgora", contato, tipo, origem, verificado, ficticio`;

const COLUNAS_OFERTA = `id, mercado_id AS "mercadoId", nome, preco::float8 AS preco, media_bairro::float8 AS "mediaBairro",
  categoria, foto, arte, foto_url AS "fotoUrl", fonte, validade, to_char(validade_ate, 'YYYY-MM-DD') AS "validadeAte",
  confirmacoes, destaque, criada_pelo_usuario AS "criadaPeloUsuario"`;

const oferta = (l: Linha) => semNulos<Oferta>(l);
const mercadoGeo = (l: Linha) => semNulos<MercadoGeo>(l);

/** Mercado de demonstração no formato do front: campos antigos ficam em `legado` (jsonb). */
function mercadoLegado(l: Linha): Mercado {
  const { legado, ...resto } = l;
  return { ...(legado as object), ...semNulos<object>(resto) } as Mercado;
}

const COLUNAS_LEGADO = `id, nome, nome_curto AS "nomeCurto", endereco, horario, aberto_agora AS "abertoAgora", contato,
  ficticio, lat, lng, legado`;

/** Repositório Postgres. Só usa SQL padrão (sem PostGIS): a proximidade usa caixa lat/lng indexada. */
export class CatalogoPostgres implements CatalogoRepository {
  constructor(protected readonly db: Db) {}

  async mercados() {
    const rows = await this.db.query<Linha>(`SELECT ${COLUNAS_LEGADO} FROM mercados WHERE legado IS NOT NULL ORDER BY seq`);
    return rows.map(mercadoLegado);
  }

  async mercadosGeo() {
    const rows = await this.db.query<Linha>(`SELECT ${COLUNAS_GEO} FROM mercados ORDER BY seq`);
    return rows.map(mercadoGeo);
  }

  async mercadosGeoProximos(centro: Ponto, raioM: number) {
    const c = caixaEmVolta(centro, raioM);
    const rows = await this.db.query<Linha>(
      `SELECT ${COLUNAS_GEO} FROM mercados WHERE lat BETWEEN $1 AND $2 AND lng BETWEEN $3 AND $4 ORDER BY seq`,
      [c.latMin, c.latMax, c.lngMin, c.lngMax],
    );
    return rows.map(mercadoGeo);
  }

  async ofertas() {
    const rows = await this.db.query<Linha>(`SELECT ${COLUNAS_OFERTA} FROM ofertas ORDER BY seq`);
    return rows.map(oferta);
  }

  async ofertasDosMercados(ids: readonly string[]) {
    if (!ids.length) return [];
    const rows = await this.db.query<Linha>(`SELECT ${COLUNAS_OFERTA} FROM ofertas WHERE mercado_id = ANY($1::text[]) ORDER BY seq`, [ids]);
    return rows.map(oferta);
  }

  async mercado(id: string) {
    const [row] = await this.db.query<Linha>(`SELECT ${COLUNAS_LEGADO} FROM mercados WHERE id = $1 AND legado IS NOT NULL`, [id]);
    return row ? mercadoLegado(row) : undefined;
  }

  async oferta(id: string) {
    const [row] = await this.db.query<Linha>(`SELECT ${COLUNAS_OFERTA} FROM ofertas WHERE id = $1`, [id]);
    return row ? oferta(row) : undefined;
  }

  async catalogo(): Promise<Catalogo> {
    const demo = await this.mercados();
    const rows = await this.db.query<Linha>(
      `SELECT ${COLUNAS_OFERTA} FROM ofertas WHERE mercado_id IN (SELECT id FROM mercados WHERE legado IS NOT NULL) ORDER BY seq`,
    );
    return montarCatalogo(demo, rows.map(oferta));
  }
}
