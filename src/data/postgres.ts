import type { Ponto } from '../domain/geo.js';
import { caixaEmVolta } from '../domain/geo.js';
import { norm } from '../domain/texto.js';
import type { Catalogo, Mercado, MercadoGeo, Oferta } from '../domain/types.js';
import type { Db } from './db.js';
import { montarCatalogo, type CatalogoRepository, type PatchMercado, type PatchOferta } from './repository.js';
import { COLS_INSERT_OFERTA, valoresOferta } from './seed-db.js';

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

  // --- cadastro (escrita) ---

  async mercadoGeo(id: string) {
    const [row] = await this.db.query<Linha>(`SELECT ${COLUNAS_GEO} FROM mercados WHERE id = $1`, [id]);
    return row ? mercadoGeo(row) : undefined;
  }

  async criarMercado(m: MercadoGeo) {
    const [row] = await this.db.query<Linha>(
      `INSERT INTO mercados (id, nome, nome_curto, endereco, bairro, cep, lat, lng, horario, horario_osm, aberto_agora, contato,
         tipo, origem, verificado, ficticio)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,$16) RETURNING ${COLUNAS_GEO}`,
      [
        m.id, m.nome, m.nomeCurto, m.endereco, m.bairro ?? null, m.cep ?? null, m.lat, m.lng, m.horario, m.horarioOsm ?? null,
        m.abertoAgora ?? null, JSON.stringify(m.contato), m.tipo ?? null, m.origem, m.verificado, m.ficticio,
      ],
    );
    return mercadoGeo(row!);
  }

  async atualizarMercado(id: string, patch: PatchMercado) {
    const alteracao = montarSet(CAMPOS_MERCADO, patch);
    if (!alteracao) return this.mercadoGeo(id);
    const [row] = await this.db.query<Linha>(
      `UPDATE mercados SET ${alteracao.sql}, atualizado_em = now() WHERE id = $${alteracao.params.length + 1} RETURNING ${COLUNAS_GEO}`,
      [...alteracao.params, id],
    );
    return row ? mercadoGeo(row) : undefined;
  }

  async criarOferta(o: Oferta, em: Date) {
    const [row] = await this.db.query<Linha>(
      `INSERT INTO ofertas (${COLS_INSERT_OFERTA}) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING ${COLUNAS_OFERTA}`,
      valoresOferta(o),
    );
    await this.registrarPreco(o.nome, o.mercadoId, o.preco, em);
    return oferta(row!);
  }

  async atualizarOferta(id: string, patch: PatchOferta, em: Date) {
    const alteracao = montarSet(CAMPOS_OFERTA, patch);
    if (!alteracao) return this.oferta(id);
    const [antes] = await this.db.query<{ preco: number }>('SELECT preco::float8 AS preco FROM ofertas WHERE id = $1', [id]);
    if (!antes) return undefined;
    const [row] = await this.db.query<Linha>(
      `UPDATE ofertas SET ${alteracao.sql}, atualizado_em = now() WHERE id = $${alteracao.params.length + 1} RETURNING ${COLUNAS_OFERTA}`,
      [...alteracao.params, id],
    );
    const nova = oferta(row!);
    if (patch.preco !== undefined && patch.preco !== antes.preco) await this.registrarPreco(nova.nome, nova.mercadoId, nova.preco, em);
    return nova;
  }

  async removerOferta(id: string) {
    return (await this.db.query('DELETE FROM ofertas WHERE id = $1 RETURNING id', [id])).length > 0;
  }

  async confirmarOferta(id: string) {
    const [row] = await this.db.query<Linha>(
      `UPDATE ofertas SET confirmacoes = confirmacoes + 1, atualizado_em = now() WHERE id = $1 RETURNING ${COLUNAS_OFERTA}`,
      [id],
    );
    return row ? oferta(row) : undefined;
  }

  async precosRecentes(chave: string, desde: Date) {
    const rows = await this.db.query<{ preco: number }>(
      'SELECT preco::float8 AS preco FROM precos_historico WHERE chave = $1 AND registrado_em >= $2 ORDER BY id',
      [chave, desde.toISOString()],
    );
    return rows.map((r) => r.preco);
  }

  private async registrarPreco(nome: string, mercadoId: string, preco: number, em: Date) {
    await this.db.query('INSERT INTO precos_historico (chave, mercado_id, preco, registrado_em) VALUES ($1, $2, $3, $4)', [norm(nome), mercadoId, preco, em.toISOString()]);
  }
}

/** campo da API → coluna. Lista fixa: nunca monte SQL com nomes vindos do cliente. */
const CAMPOS_MERCADO: Record<keyof PatchMercado, string> = {
  nome: 'nome', nomeCurto: 'nome_curto', endereco: 'endereco', bairro: 'bairro', cep: 'cep', lat: 'lat', lng: 'lng',
  horario: 'horario', horarioOsm: 'horario_osm', contato: 'contato', tipo: 'tipo', verificado: 'verificado',
};
const CAMPOS_OFERTA: Record<keyof PatchOferta, string> = {
  nome: 'nome', preco: 'preco', mediaBairro: 'media_bairro', categoria: 'categoria', foto: 'foto', fonte: 'fonte',
  destaque: 'destaque', fotoUrl: 'foto_url', validade: 'validade', validadeAte: 'validade_ate',
};

/** `undefined` ignora o campo; `null` grava NULL (apaga). Devolve `undefined` se não há nada a alterar. */
function montarSet(campos: Record<string, string>, patch: object): { sql: string; params: unknown[] } | undefined {
  const partes: string[] = [];
  const params: unknown[] = [];
  for (const [campo, valor] of Object.entries(patch)) {
    const coluna = campos[campo];
    if (valor === undefined || !coluna) continue;
    params.push(campo === 'contato' ? JSON.stringify(valor) : valor);
    partes.push(`${coluna} = $${params.length}${campo === 'contato' ? '::jsonb' : ''}`);
  }
  return partes.length ? { sql: partes.join(', '), params } : undefined;
}
