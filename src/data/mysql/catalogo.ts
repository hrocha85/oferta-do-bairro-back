import { caixaEmVolta, type Ponto } from '../../domain/geo.js';
import { norm } from '../../domain/texto.js';
import type { Catalogo, Mercado, MercadoGeo, Oferta } from '../../domain/types.js';
import { montarCatalogo, type CatalogoRepository, type PatchMercado, type PatchOferta } from '../repository.js';
import type { DbMy } from './conexao.js';

type Linha = Record<string, unknown>;

const BOOLEANAS = new Set(['abertoAgora', 'verificado', 'ficticio', 'destaque', 'criadaPeloUsuario']);
const JSONS = new Set(['contato', 'legado']);

/** MySQL devolve tinyint e texto: volta a booleanos/objetos, e colunas NULL viram "ausente" (como no seed). */
function linha<T>(l: Linha): T {
  const out: Linha = {};
  for (const [k, v] of Object.entries(l)) {
    if (v === null || v === undefined) continue;
    if (BOOLEANAS.has(k)) out[k] = v === true || Number(v) === 1;
    else if (JSONS.has(k)) out[k] = typeof v === 'string' ? JSON.parse(v) : v;
    else out[k] = v;
  }
  return out as T;
}

const COLUNAS_GEO = `id, nome, nome_curto AS nomeCurto, endereco, bairro, cep, lat, lng, horario,
  horario_osm AS horarioOsm, aberto_agora AS abertoAgora, contato, tipo, origem, verificado, ficticio`;

const COLUNAS_OFERTA = `id, mercado_id AS mercadoId, nome, preco, media_bairro AS mediaBairro,
  categoria, foto, arte, foto_url AS fotoUrl, fonte, validade, DATE_FORMAT(validade_ate, '%Y-%m-%d') AS validadeAte,
  confirmacoes, destaque, criada_pelo_usuario AS criadaPeloUsuario`;

const COLUNAS_LEGADO = `id, nome, nome_curto AS nomeCurto, endereco, horario, aberto_agora AS abertoAgora, contato,
  ficticio, lat, lng, legado`;

const oferta = (l: Linha) => linha<Oferta>(l);
const mercadoGeo = (l: Linha) => linha<MercadoGeo>(l);

/** Mercado de demonstração no formato do front: campos antigos ficam em `legado`. */
function mercadoLegado(l: Linha): Mercado {
  const { legado, ...resto } = linha<Linha>(l);
  return { ...(legado as object), ...resto } as unknown as Mercado;
}

/** Repositório MySQL/MariaDB. Só SQL padrão: a proximidade usa caixa lat/lng indexada. Sem RETURNING (MySQL não tem). */
export class CatalogoMysql implements CatalogoRepository {
  constructor(protected readonly db: DbMy) {}

  async mercados() {
    return (await this.db.query<Linha>(`SELECT ${COLUNAS_LEGADO} FROM mercados WHERE legado IS NOT NULL ORDER BY seq`)).map(mercadoLegado);
  }

  async mercadosGeo() {
    return (await this.db.query<Linha>(`SELECT ${COLUNAS_GEO} FROM mercados WHERE lat IS NOT NULL AND lng IS NOT NULL ORDER BY seq`)).map(mercadoGeo);
  }

  async mercadosGeoProximos(centro: Ponto, raioM: number) {
    const c = caixaEmVolta(centro, raioM);
    const rows = await this.db.query<Linha>(
      `SELECT ${COLUNAS_GEO} FROM mercados WHERE lat BETWEEN ? AND ? AND lng BETWEEN ? AND ? ORDER BY seq`,
      [c.latMin, c.latMax, c.lngMin, c.lngMax],
    );
    return rows.map(mercadoGeo);
  }

  async ofertas() {
    return (await this.db.query<Linha>(`SELECT ${COLUNAS_OFERTA} FROM ofertas ORDER BY seq`)).map(oferta);
  }

  async ofertasDosMercados(ids: readonly string[]) {
    if (!ids.length) return [];
    const rows = await this.db.query<Linha>(`SELECT ${COLUNAS_OFERTA} FROM ofertas WHERE mercado_id IN (?) ORDER BY seq`, [[...ids]]);
    return rows.map(oferta);
  }

  async mercado(id: string) {
    const [row] = await this.db.query<Linha>(`SELECT ${COLUNAS_LEGADO} FROM mercados WHERE id = ? AND legado IS NOT NULL`, [id]);
    return row ? mercadoLegado(row) : undefined;
  }

  async oferta(id: string) {
    const [row] = await this.db.query<Linha>(`SELECT ${COLUNAS_OFERTA} FROM ofertas WHERE id = ?`, [id]);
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
    const [row] = await this.db.query<Linha>(`SELECT ${COLUNAS_GEO} FROM mercados WHERE id = ? AND lat IS NOT NULL AND lng IS NOT NULL`, [id]);
    return row ? mercadoGeo(row) : undefined;
  }

  async criarMercado(m: MercadoGeo) {
    await this.db.run(
      `INSERT INTO mercados (id, nome, nome_curto, endereco, bairro, cep, lat, lng, horario, horario_osm, aberto_agora, contato,
         tipo, origem, verificado, ficticio)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        m.id, m.nome, m.nomeCurto, m.endereco, m.bairro ?? null, m.cep ?? null, m.lat, m.lng, m.horario, m.horarioOsm ?? null,
        m.abertoAgora ?? null, JSON.stringify(m.contato), m.tipo ?? null, m.origem, m.verificado, m.ficticio,
      ],
    );
    return (await this.mercadoGeo(m.id))!;
  }

  async atualizarMercado(id: string, patch: PatchMercado) {
    const alteracao = montarSet(CAMPOS_MERCADO, patch);
    if (!alteracao) return this.mercadoGeo(id);
    await this.db.run(`UPDATE mercados SET ${alteracao.sql}, atualizado_em = CURRENT_TIMESTAMP(3) WHERE id = ?`, [...alteracao.params, id]);
    return this.mercadoGeo(id); // `undefined` se o mercado não existe
  }

  async criarOferta(o: Oferta, em: Date) {
    await this.db.run(`INSERT INTO ofertas (${COLS_INSERT_OFERTA}) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, valoresOferta(o));
    await this.registrarPreco(o.nome, o.mercadoId, o.preco, em);
    return (await this.oferta(o.id))!;
  }

  async atualizarOferta(id: string, patch: PatchOferta, em: Date) {
    const alteracao = montarSet(CAMPOS_OFERTA, patch);
    if (!alteracao) return this.oferta(id);
    const [antes] = await this.db.query<{ preco: number }>('SELECT preco FROM ofertas WHERE id = ?', [id]);
    if (!antes) return undefined;
    await this.db.run(`UPDATE ofertas SET ${alteracao.sql}, atualizado_em = CURRENT_TIMESTAMP(3) WHERE id = ?`, [...alteracao.params, id]);
    const nova = (await this.oferta(id))!;
    if (patch.preco !== undefined && patch.preco !== antes.preco) await this.registrarPreco(nova.nome, nova.mercadoId, nova.preco, em);
    return nova;
  }

  async removerOferta(id: string) {
    return (await this.db.run('DELETE FROM ofertas WHERE id = ?', [id])).afetadas > 0;
  }

  async confirmarOferta(id: string) {
    const { afetadas } = await this.db.run('UPDATE ofertas SET confirmacoes = confirmacoes + 1, atualizado_em = CURRENT_TIMESTAMP(3) WHERE id = ?', [id]);
    return afetadas > 0 ? this.oferta(id) : undefined;
  }

  async precosRecentes(chave: string, desde: Date) {
    const rows = await this.db.query<{ preco: number }>('SELECT preco FROM precos_historico WHERE chave = ? AND registrado_em >= ? ORDER BY id', [chave, desde]);
    return rows.map((r) => Number(r.preco));
  }

  private async registrarPreco(nome: string, mercadoId: string, preco: number, em: Date) {
    await this.db.run('INSERT INTO precos_historico (chave, mercado_id, preco, registrado_em) VALUES (?, ?, ?, ?)', [norm(nome), mercadoId, preco, em]);
  }
}

export const COLS_INSERT_OFERTA = `id, mercado_id, nome, preco, media_bairro, categoria, foto, arte, foto_url, fonte, validade,
  validade_ate, confirmacoes, destaque, criada_pelo_usuario`;

export const valoresOferta = (o: Oferta) => [
  o.id, o.mercadoId, o.nome, o.preco, o.mediaBairro, o.categoria, o.foto, o.arte ?? null, o.fotoUrl ?? null, o.fonte,
  o.validade ?? null, o.validadeAte ?? null, o.confirmacoes, o.destaque ?? null, o.criadaPeloUsuario ?? null,
];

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
export function montarSet(campos: Record<string, string>, patch: object): { sql: string; params: unknown[] } | undefined {
  const partes: string[] = [];
  const params: unknown[] = [];
  for (const [campo, valor] of Object.entries(patch)) {
    const coluna = campos[campo];
    if (valor === undefined || !coluna) continue;
    params.push(campo === 'contato' ? JSON.stringify(valor) : valor);
    partes.push(`${coluna} = ?`);
  }
  return partes.length ? { sql: partes.join(', '), params } : undefined;
}
