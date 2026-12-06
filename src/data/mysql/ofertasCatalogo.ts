import { norm } from '../../domain/texto.js';
import type { DbMy } from './conexao.js';

export type StatusOferta = 'pendente' | 'aprovada' | 'rejeitada';
export const STATUS_OFERTA: readonly StatusOferta[] = ['pendente', 'aprovada', 'rejeitada'];

/** Loja do pacote (mesmos campos de public/dados/lojas.json). */
export interface LojaPacote {
  id: string; nome: string; nomeCurto?: string | undefined; endereco: string; lat?: number | null | undefined; lng?: number | null | undefined;
  horario?: string | undefined; contato?: Record<string, string> | undefined; cidadeIbge?: string | undefined;
  ficticio?: boolean | undefined; rede?: string | undefined; precisaoCoordenada?: string | undefined;
  fonteEndereco?: string | undefined; observacao?: string | undefined; bairro?: string | undefined; cep?: string | undefined;
}

/** Oferta do pacote (mesmos campos de public/dados/ofertas.json). */
export interface OfertaPacote {
  id: string; mercadoIds: string[]; nome: string; preco: number;
  precoDe?: number | null | undefined; mediaBairro?: number | null | undefined; precoApp?: number | null | undefined;
  categoria: string; foto?: string | undefined; fonte: string; fonteUrl?: string | null | undefined;
  validadeInicio?: string | null | undefined; validadeFim?: string | null | undefined; confirmacoes?: number | undefined;
  unidade?: string | null | undefined; marca?: string | null | undefined; observacao?: string | null | undefined;
  confianca?: string | null | undefined; origem?: string | null | undefined; coletadoEm?: string | undefined;
  fotoUrl?: string | null | undefined; imagemLojaUrl?: string | null | undefined;
  /** Nome da promoção publicado pela loja. Preço de clube (ex.: Clube Daré) é campo separado. */
  campanha?: string | null | undefined;
  precoClube?: number | null | undefined;
  exigeClube?: string | null | undefined;
  cashbackClube?: number | null | undefined;
  lojaOnline?: boolean | undefined;
}

export interface Pacote {
  referencia: string; origem?: string | undefined; descricao?: string | undefined; coletadoEm?: string | undefined;
  /** ofertas NOVAS entram já aprovadas (uso: importar o que já está no ar). Padrão: pendente. */
  autoAprovar?: boolean | undefined;
  lojas?: LojaPacote[] | undefined;
  ofertas: OfertaPacote[];
}

export interface ResumoImportacao {
  coletaId: number; lojas: number; recebidas: number; novas: number; atualizadas: number; semMudanca: number;
  ignoradas: Array<{ id: string; motivo: string }>; aprovadasAuto: number; precoMudou: number;
}

export interface FiltroAdmin { vigencia?: 'vigentes' | 'vencidas' | undefined; hoje?: string | undefined; status?: StatusOferta | undefined; q?: string | undefined; lojaId?: string | undefined; limit: number; offset: number }

type Linha = Record<string, unknown>;
const LOTE = 200;
const pedacos = <T>(l: readonly T[], n = LOTE): T[][] => Array.from({ length: Math.ceil(l.length / n) }, (_, i) => l.slice(i * n, i * n + n));
const marcas = (n: number) => Array.from({ length: n }, () => '?').join(',');

/** `produtos.chave`: marca + nome normalizados (mesmo produto em coletas/lojas diferentes cai na mesma linha). */
export const chaveProduto = (nome: string, marca?: string | null) => {
  const slug = (s: string) => norm(s).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `${slug(marca ?? '')}::${slug(nome)}`.slice(0, 255);
};

/** "2026-12-07" → "07/12" (texto que o app mostra) */
const ddmm = (iso: string | null | undefined) => (iso && /^\d{4}-(\d{2})-(\d{2})$/.test(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : null);

const nulo = <T>(v: T | null | undefined) => (v === undefined ? null : v);

/** A fonte da verdade das ofertas: importação da coleta, moderação (pendente/aprovada/rejeitada) e leitura pública. */
export class OfertasCatalogoMysql {
  constructor(private readonly db: DbMy) {}

  async importar(p: Pacote, agora: Date): Promise<ResumoImportacao> {
    return this.db.transacao(async (tx) => {
      const coletadoPacote = p.coletadoEm ? new Date(p.coletadoEm) : agora;
      const lojas = p.lojas ?? [];

      // 1) lojas do pacote (só mexe nas que vieram do cadastro: nunca nas do OSM/seed)
      for (const grupo of pedacos(lojas)) {
        await tx.run(
          `INSERT INTO mercados (id, nome, nome_curto, endereco, bairro, cep, lat, lng, horario, contato, origem, verificado, ficticio,
             rede, cidade_ibge, precisao_coordenada, fonte_endereco, observacao) VALUES ?
           ON DUPLICATE KEY UPDATE
             nome = IF(origem = 'cadastro', VALUES(nome), nome), nome_curto = IF(origem = 'cadastro', VALUES(nome_curto), nome_curto),
             endereco = IF(origem = 'cadastro', VALUES(endereco), endereco), bairro = IF(origem = 'cadastro', VALUES(bairro), bairro),
             cep = IF(origem = 'cadastro', VALUES(cep), cep), lat = IF(origem = 'cadastro', VALUES(lat), lat),
             lng = IF(origem = 'cadastro', VALUES(lng), lng), horario = IF(origem = 'cadastro', VALUES(horario), horario),
             contato = IF(origem = 'cadastro', VALUES(contato), contato), ficticio = IF(origem = 'cadastro', VALUES(ficticio), ficticio),
             rede = IF(origem = 'cadastro', VALUES(rede), rede), cidade_ibge = IF(origem = 'cadastro', VALUES(cidade_ibge), cidade_ibge),
             precisao_coordenada = IF(origem = 'cadastro', VALUES(precisao_coordenada), precisao_coordenada),
             fonte_endereco = IF(origem = 'cadastro', VALUES(fonte_endereco), fonte_endereco),
             observacao = IF(origem = 'cadastro', VALUES(observacao), observacao),
             atualizado_em = IF(origem = 'cadastro', CURRENT_TIMESTAMP(3), atualizado_em)`,
          [grupo.map((l) => [
            l.id, l.nome, l.nomeCurto ?? l.nome, l.endereco, nulo(l.bairro), nulo(l.cep), nulo(l.lat), nulo(l.lng), l.horario ?? '',
            JSON.stringify(l.contato ?? {}), 'cadastro', 1, l.ficticio ? 1 : 0,
            nulo(l.rede), nulo(l.cidadeIbge), nulo(l.precisaoCoordenada), nulo(l.fonteEndereco), nulo(l.observacao),
          ])],
        );
      }

      // 2) ofertas: id repetido no pacote vale a última; loja que não existe → ignorada com motivo
      const porId = new Map(p.ofertas.map((o) => [o.id, o]));
      const idsLojas = [...new Set([...porId.values()].flatMap((o) => o.mercadoIds))];
      const conhecidas = new Set<string>();
      for (const grupo of pedacos(idsLojas)) {
        for (const r of await tx.query<{ id: string }>(`SELECT id FROM mercados WHERE id IN (${marcas(grupo.length)})`, grupo)) conhecidas.add(r.id);
      }
      const ignoradas: ResumoImportacao['ignoradas'] = [];
      const validas: Array<{ o: OfertaPacote; lojas: string[] }> = [];
      for (const o of porId.values()) {
        const ok = [...new Set(o.mercadoIds)].filter((id) => conhecidas.has(id));
        const faltam = o.mercadoIds.filter((id) => !conhecidas.has(id));
        if (!ok.length) ignoradas.push({ id: o.id, motivo: `nenhuma loja conhecida (${faltam.join(', ')})` });
        else validas.push({ o, lojas: ok });
      }

      const { insertId: cId } = await tx.run(
        `INSERT INTO coletas (referencia, origem, descricao, recebido_em, coletado_em, lojas_recebidas, ofertas_recebidas) VALUES (?,?,?,?,?,?,?)`,
        [p.referencia, nulo(p.origem), nulo(p.descricao), agora, coletadoPacote, lojas.length, p.ofertas.length],
      );

      // 3) produtos (acumulam entre coletas)
      const chaves = new Map(validas.map(({ o }) => [o.id, chaveProduto(o.nome, o.marca)]));
      const unicos = new Map<string, OfertaPacote>();
      for (const { o } of validas) unicos.set(chaves.get(o.id)!, o);
      for (const grupo of pedacos([...unicos.entries()])) {
        await tx.run(
          'INSERT INTO produtos (chave, nome, marca, unidade, categoria) VALUES ? ON DUPLICATE KEY UPDATE nome = nome',
          [grupo.map(([chave, o]) => [chave, o.nome, nulo(o.marca), nulo(o.unidade), o.categoria])],
        );
      }
      const produtoPorChave = new Map<string, number>();
      for (const grupo of pedacos([...unicos.keys()])) {
        for (const r of await tx.query<{ id: number | string; chave: string }>(`SELECT id, chave FROM produtos WHERE chave IN (${marcas(grupo.length)})`, grupo)) {
          produtoPorChave.set(r.chave, Number(r.id));
        }
      }

      // 4) o que já existe (para contar novas/atualizadas e registrar histórico de preço)
      const existentes = new Map<string, { preco: number; precoDe: number | null }>();
      for (const grupo of pedacos(validas.map((v) => v.o.id))) {
        for (const r of await tx.query<{ id: string; preco: number; preco_de: number | null }>(
          `SELECT id, preco, preco_de FROM ofertas_catalogo WHERE id IN (${marcas(grupo.length)})`, grupo,
        )) existentes.set(r.id, { preco: Number(r.preco), precoDe: r.preco_de === null ? null : Number(r.preco_de) });
      }

      let novas = 0, atualizadas = 0, semMudanca = 0, precoMudou = 0, aprovadasAuto = 0;
      const historico: unknown[][] = [];
      for (const { o } of validas) {
        const antes = existentes.get(o.id);
        const coletado = o.coletadoEm ? new Date(o.coletadoEm) : coletadoPacote;
        if (!antes) {
          novas++;
          if (p.autoAprovar) aprovadasAuto++;
          historico.push([o.id, o.preco, nulo(o.precoDe), coletado, cId]);
        } else if (antes.preco !== o.preco || antes.precoDe !== (o.precoDe ?? null)) {
          atualizadas++;
          precoMudou++;
          historico.push([o.id, o.preco, nulo(o.precoDe), coletado, cId]);
        } else {
          semMudanca++;
        }
      }

      for (const grupo of pedacos(validas)) {
        await tx.run(
          `INSERT INTO ofertas_catalogo (id, produto_id, nome, marca, unidade, categoria, preco, preco_de, media_bairro, preco_app, fonte, fonte_url,
             origem, validade_inicio, validade_fim, confirmacoes_base, confianca, observacao, campanha, preco_clube, exige_clube, cashback_clube, loja_online,
             foto, foto_url, imagem_loja_url, status,
             primeira_vez_em, coletado_em, coleta_id) VALUES ?
           ON DUPLICATE KEY UPDATE produto_id = VALUES(produto_id), nome = VALUES(nome), marca = VALUES(marca), unidade = VALUES(unidade),
             categoria = VALUES(categoria), preco = VALUES(preco), preco_de = VALUES(preco_de), media_bairro = VALUES(media_bairro),
             preco_app = VALUES(preco_app), fonte = VALUES(fonte), fonte_url = VALUES(fonte_url), origem = VALUES(origem),
             validade_inicio = VALUES(validade_inicio), validade_fim = VALUES(validade_fim), confirmacoes_base = VALUES(confirmacoes_base),
             confianca = VALUES(confianca), observacao = VALUES(observacao), campanha = VALUES(campanha),
             preco_clube = VALUES(preco_clube), exige_clube = VALUES(exige_clube), cashback_clube = VALUES(cashback_clube), loja_online = VALUES(loja_online),
             foto = VALUES(foto),
             foto_url = VALUES(foto_url), imagem_loja_url = VALUES(imagem_loja_url),
             coletado_em = VALUES(coletado_em), coleta_id = VALUES(coleta_id), atualizado_em = CURRENT_TIMESTAMP(3)`,
          [grupo.map(({ o }) => [
            o.id, produtoPorChave.get(chaves.get(o.id)!) ?? null, o.nome, nulo(o.marca), nulo(o.unidade), o.categoria, o.preco,
            nulo(o.precoDe), nulo(o.mediaBairro), nulo(o.precoApp), o.fonte, nulo(o.fonteUrl), nulo(o.origem),
            nulo(o.validadeInicio), nulo(o.validadeFim), o.confirmacoes ?? 0, nulo(o.confianca), nulo(o.observacao),
            nulo(o.campanha?.trim() || undefined), nulo(o.precoClube), nulo(o.exigeClube?.trim() || undefined), nulo(o.cashbackClube),
            o.lojaOnline ? 1 : 0, o.foto ?? 'ia',
            nulo(o.fotoUrl), nulo(o.imagemLojaUrl), p.autoAprovar ? 'aprovada' : 'pendente',
            agora, o.coletadoEm ? new Date(o.coletadoEm) : coletadoPacote, cId,
          ])],
        );
      }

      // 5) lojas de cada oferta (troca pela lista atual) e histórico de preço
      for (const grupo of pedacos(validas)) {
        const ids = grupo.map((g) => g.o.id);
        await tx.run(`DELETE FROM ofertas_catalogo_lojas WHERE oferta_id IN (${marcas(ids.length)})`, ids);
        await tx.run('INSERT INTO ofertas_catalogo_lojas (oferta_id, loja_id) VALUES ?', [grupo.flatMap((g) => g.lojas.map((l) => [g.o.id, l]))]);
      }
      for (const grupo of pedacos(historico, 500)) {
        await tx.run('INSERT INTO ofertas_catalogo_precos (oferta_id, preco, preco_de, coletado_em, coleta_id) VALUES ?', [grupo]);
      }

      await tx.run(
        'UPDATE coletas SET novas = ?, atualizadas = ?, sem_mudanca = ?, ignoradas = ?, aprovadas_auto = ?, resumo = ? WHERE id = ?',
        [novas, atualizadas, semMudanca, ignoradas.length, aprovadasAuto, JSON.stringify({ ignoradas: ignoradas.slice(0, 200), precoMudou }), cId],
      );
      return { coletaId: cId, lojas: lojas.length, recebidas: p.ofertas.length, novas, atualizadas, semMudanca, ignoradas, aprovadasAuto, precoMudou };
    });
  }

  // ---------- moderação (painel admin) ----------

  async listarAdmin(f: FiltroAdmin) {
    const onde: string[] = [];
    const params: unknown[] = [];
    if (f.status) { onde.push('o.status = ?'); params.push(f.status); }
    if (f.q) { onde.push('(o.nome LIKE ? OR o.marca LIKE ?)'); params.push(`%${f.q}%`, `%${f.q}%`); }
    if (f.vigencia && f.hoje) {
      onde.push(f.vigencia === 'vigentes' ? '(o.validade_fim IS NULL OR o.validade_fim >= ?)' : 'o.validade_fim < ?');
      params.push(f.hoje);
    }
    if (f.lojaId) { onde.push('EXISTS (SELECT 1 FROM ofertas_catalogo_lojas l WHERE l.oferta_id = o.id AND l.loja_id = ?)'); params.push(f.lojaId); }
    const filtro = onde.length ? `WHERE ${onde.join(' AND ')}` : '';
    const [{ n }] = (await this.db.query<{ n: number | string }>(`SELECT COUNT(*) AS n FROM ofertas_catalogo o ${filtro}`, params)) as [{ n: number | string }];
    const itens = await this.db.query<Linha>(
      `SELECT o.id, o.nome, o.marca, o.unidade, o.categoria, o.preco, o.preco_de AS precoDe, o.fonte, o.fonte_url AS fonteUrl, o.origem,
         DATE_FORMAT(o.validade_inicio, '%Y-%m-%d') AS validadeInicio, DATE_FORMAT(o.validade_fim, '%Y-%m-%d') AS validadeFim,
         o.confianca, o.observacao, o.campanha, o.preco_clube AS precoClube, o.exige_clube AS exigeClube, o.cashback_clube AS cashbackClube,
         o.loja_online AS lojaOnline, o.status, o.motivo_rejeicao AS motivoRejeicao, o.revisado_por AS revisadoPor,
         o.revisado_em AS revisadoEm, o.primeira_vez_em AS primeiraVezEm, o.coletado_em AS coletadoEm, o.coleta_id AS coletaId
       FROM ofertas_catalogo o ${filtro} ORDER BY o.primeira_vez_em DESC, o.id LIMIT ? OFFSET ?`,
      [...params, f.limit, f.offset],
    );
    const lojasPor = await this.lojasDasOfertas(itens.map((i) => String(i.id)));
    const porStatus = Object.fromEntries(STATUS_OFERTA.map((s) => [s, 0])) as Record<StatusOferta, number>;
    for (const r of await this.db.query<{ status: StatusOferta; n: number | string }>('SELECT status, COUNT(*) AS n FROM ofertas_catalogo GROUP BY status')) porStatus[r.status] = Number(r.n);
    return { total: Number(n), porStatus, itens: itens.map((i) => {
      const { lojaOnline, precoClube, cashbackClube, exigeClube, ...resto } = i;
      return {
        ...resto,
        mercadoIds: lojasPor.get(String(i.id)) ?? [],
        ...(precoClube != null ? { precoClube: Number(precoClube) } : {}),
        ...(typeof exigeClube === 'string' && exigeClube.trim() ? { exigeClube: exigeClube.trim() } : {}),
        ...(cashbackClube != null ? { cashbackClube: Number(cashbackClube) } : {}),
        ...(lojaOnline ? { lojaOnline: true } : {}),
      };
    }) };
  }

  /** Aprova/rejeita/volta para pendente. Devolve quantas ofertas existiam entre os ids. */
  async alterarStatus(ids: readonly string[], status: StatusOferta, motivo: string | undefined, por: string, agora: Date) {
    let n = 0;
    for (const grupo of pedacos(ids)) {
      const r = await this.db.run(
        `UPDATE ofertas_catalogo SET status = ?, motivo_rejeicao = ?, revisado_por = ?, revisado_em = ?, atualizado_em = CURRENT_TIMESTAMP(3)
         WHERE id IN (${marcas(grupo.length)})`,
        [status, status === 'rejeitada' ? nulo(motivo) : null, por, agora, ...grupo],
      );
      n += r.afetadas;
    }
    return n;
  }

  /** Edição manual no painel (preço, preço "de", validade, nome). Uma nova coleta com preço diferente volta a sobrescrever. */
  async editar(id: string, p: { nome?: string | undefined; preco?: number | undefined; precoDe?: number | null | undefined; validadeFim?: string | null | undefined; unidade?: string | null | undefined }, por: string, agora: Date) {
    const set: string[] = [];
    const v: unknown[] = [];
    if (p.nome !== undefined) { set.push('nome = ?'); v.push(p.nome); }
    if (p.preco !== undefined) { set.push('preco = ?'); v.push(p.preco); }
    if (p.precoDe !== undefined) { set.push('preco_de = ?'); v.push(p.precoDe); }
    if (p.validadeFim !== undefined) { set.push('validade_fim = ?'); v.push(p.validadeFim); }
    if (p.unidade !== undefined) { set.push('unidade = ?'); v.push(p.unidade); }
    if (!set.length) return 0;
    const r = await this.db.run(`UPDATE ofertas_catalogo SET ${set.join(', ')}, revisado_por = ?, revisado_em = ?, atualizado_em = CURRENT_TIMESTAMP(3) WHERE id = ?`, [...v, por, agora, id]);
    return r.afetadas;
  }

  async coletas(limit: number) {
    return this.db.query<Linha>(
      `SELECT id, referencia, origem, descricao, recebido_em AS recebidoEm, coletado_em AS coletadoEm, lojas_recebidas AS lojasRecebidas,
         ofertas_recebidas AS ofertasRecebidas, novas, atualizadas, sem_mudanca AS semMudanca, ignoradas, aprovadas_auto AS aprovadasAuto
       FROM coletas ORDER BY id DESC LIMIT ?`,
      [limit],
    );
  }

  // ---------- leitura pública (mesmo formato de public/dados) ----------

  /** Ofertas aprovadas e dentro da validade, no formato compacto de `public/dados/ofertas.json`. */
  async ofertasPublicas(hoje: string) {
    const rows = await this.db.query<Linha>(
      `SELECT id, nome, preco, preco_de AS precoDe, media_bairro AS mediaBairro, preco_app AS precoApp, categoria, foto, fonte, fonte_url AS fonteUrl,
         DATE_FORMAT(validade_inicio, '%Y-%m-%d') AS validadeInicio, DATE_FORMAT(validade_fim, '%Y-%m-%d') AS validadeFim,
         confirmacoes_base AS confirmacoes, unidade, marca, observacao, campanha, preco_clube AS precoClube, exige_clube AS exigeClube,
         cashback_clube AS cashbackClube, loja_online AS lojaOnline, confianca, origem, foto_url AS fotoUrl, imagem_loja_url AS imagemLojaUrl,
         coletado_em AS coletadoEm, primeira_vez_em AS primeiraVezEm
       FROM ofertas_catalogo WHERE status = 'aprovada' AND (validade_fim IS NULL OR validade_fim >= ?) ORDER BY id`,
      [hoje],
    );
    const lojasPor = await this.lojasDasOfertas(rows.map((r) => String(r.id)));
    return rows.map((r) => {
      const { precoApp, fotoUrl, imagemLojaUrl, campanha, precoClube, exigeClube, cashbackClube, lojaOnline, ...resto } = r;
      const nomeCampanha = typeof campanha === 'string' && campanha.trim() ? campanha.trim() : null;
      const clube = typeof exigeClube === 'string' && exigeClube.trim() ? exigeClube.trim() : null;
      return {
        mercadoIds: lojasPor.get(String(r.id)) ?? [],
        ...resto,
        validade: ddmm(r.validadeFim as string | null),
        ...(precoApp !== null ? { precoApp } : {}),
        ...(fotoUrl !== null ? { fotoUrl } : {}),
        ...(imagemLojaUrl !== null ? { imagemLojaUrl } : {}),
        ...(nomeCampanha ? { campanha: nomeCampanha } : {}),
        ...(precoClube != null ? { precoClube: Number(precoClube) } : {}),
        ...(clube ? { exigeClube: clube } : {}),
        ...(cashbackClube != null ? { cashbackClube: Number(cashbackClube) } : {}),
        ...(lojaOnline ? { lojaOnline: true } : {}),
      };
    });
  }

  /** Lojas ativas do cadastro, no formato de `public/dados/lojas.json`. */
  async lojasPublicas() {
    const rows = await this.db.query<Linha>(
      `SELECT id, nome, nome_curto AS nomeCurto, lat, lng, endereco, horario, contato, cidade_ibge AS cidadeIbge, ficticio, rede,
         precisao_coordenada AS precisaoCoordenada, fonte_endereco AS fonteEndereco, observacao, logo_url AS logoUrl
       FROM mercados WHERE origem = 'cadastro' AND ativo = 1 ORDER BY seq`,
    );
    // lat/lng/horario ficam como `null` quando desconhecidos (como em lojas.json); os demais campos vazios são omitidos
    const manter = new Set(['lat', 'lng', 'horario']);
    return rows.map((r) => Object.fromEntries(Object.entries({
      ...r,
      horario: r.horario === '' ? null : r.horario,
      contato: typeof r.contato === 'string' ? JSON.parse(r.contato) : (r.contato ?? {}),
      ficticio: Number(r.ficticio) === 1,
    }).filter(([k, v]) => v !== null || manter.has(k))));
  }

  async meta(hoje: string) {
    const [u] = await this.db.query<{ atualizadoEm: string | null; ofertas: number | string; lojas: number | string }>(
      `SELECT (SELECT MAX(recebido_em) FROM coletas) AS atualizadoEm,
         (SELECT COUNT(*) FROM ofertas_catalogo WHERE status = 'aprovada' AND (validade_fim IS NULL OR validade_fim >= ?)) AS ofertas,
         (SELECT COUNT(*) FROM mercados WHERE origem = 'cadastro' AND ativo = 1) AS lojas`,
      [hoje],
    );
    return { atualizadoEm: u?.atualizadoEm ? new Date(`${u.atualizadoEm.replace(' ', 'T')}Z`).toISOString() : null, ofertasUnicas: Number(u?.ofertas ?? 0), lojas: Number(u?.lojas ?? 0) };
  }

  private async lojasDasOfertas(ids: readonly string[]) {
    const mapa = new Map<string, string[]>();
    for (const grupo of pedacos(ids)) {
      for (const r of await this.db.query<{ oferta_id: string; loja_id: string }>(
        `SELECT oferta_id, loja_id FROM ofertas_catalogo_lojas WHERE oferta_id IN (${marcas(grupo.length)}) ORDER BY loja_id`, grupo,
      )) mapa.set(r.oferta_id, [...(mapa.get(r.oferta_id) ?? []), r.loja_id]);
    }
    return mapa;
  }
}
