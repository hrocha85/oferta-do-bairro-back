import type { DbMy } from './conexao.js';
import { iso } from './usuarios.js';

export const NIVEIS = ['cadastrado', 'colaborador', 'moderador', 'lojista', 'admin'] as const;
export type Nivel = (typeof NIVEIS)[number];
type Linha = Record<string, unknown>;
const n = (v: unknown) => Number(v ?? 0);
const like = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export interface FiltroUsuarios { q?: string | undefined; nivel?: string | undefined; bloqueado?: boolean | undefined; limit: number; offset: number }
export interface FiltroMercados { q?: string | undefined; estado?: 'ativas' | 'ocultas' | 'sem-horario' | 'sem-coordenada' | 'ficticias' | undefined; limit: number; offset: number }
export interface PatchMercadoAdmin {
  ativo?: boolean | undefined; nome?: string | undefined; nomeCurto?: string | undefined; endereco?: string | undefined; horario?: string | undefined;
  observacao?: string | null | undefined; lat?: number | null | undefined; lng?: number | null | undefined; contato?: Record<string, string> | undefined;
}

/** Consultas e ações do painel de administração (só MySQL/MariaDB). */
export class AdminMysql {
  constructor(private readonly db: DbMy) {}

  async resumo(hoje: string) {
    const [r] = await this.db.query<Linha>(
      `SELECT
        (SELECT COUNT(*) FROM usuarios) AS usuarios,
        (SELECT COUNT(*) FROM usuarios WHERE criado_em >= UTC_TIMESTAMP() - INTERVAL 7 DAY) AS usuarios7d,
        (SELECT COUNT(*) FROM usuarios WHERE bloqueado = 1) AS bloqueados,
        (SELECT COUNT(*) FROM ofertas_catalogo) AS ofertasTotal,
        (SELECT COUNT(*) FROM ofertas_catalogo WHERE status = 'aprovada' AND removida_em IS NULL AND (validade_fim IS NULL OR validade_fim >= ?)) AS ofertasVigentes,
        (SELECT COUNT(*) FROM ofertas_catalogo WHERE status = 'pendente') AS ofertasPendentes,
        (SELECT COUNT(*) FROM ofertas_catalogo WHERE status = 'rejeitada') AS ofertasRejeitadas,
        (SELECT COUNT(*) FROM mercados WHERE origem = 'cadastro' AND ficticio = 0) AS lojasTotal,
        (SELECT COUNT(*) FROM mercados WHERE origem = 'cadastro' AND ficticio = 0 AND ativo = 1) AS lojasAtivas,
        (SELECT COUNT(*) FROM mercados WHERE origem = 'cadastro' AND ficticio = 0 AND ativo = 1 AND (horario IS NULL OR horario = '')) AS lojasSemHorario,
        (SELECT COUNT(*) FROM mercados WHERE origem = 'cadastro' AND ficticio = 0 AND ativo = 1 AND (lat IS NULL OR lng IS NULL)) AS lojasSemCoordenada,
        (SELECT COUNT(*) FROM postagens WHERE status = 'pendente') AS postagensPendentes,
        (SELECT COUNT(*) FROM fotos WHERE status = 'pendente') AS fotosPendentes,
        (SELECT COUNT(*) FROM solicitacoes WHERE status = 'pendente') AS solicitacoesPendentes,
        (SELECT COUNT(*) FROM reportes_oferta WHERE status = 'pendente') AS reportesPendentes,
        (SELECT COUNT(*) FROM comentarios WHERE status = 'pendente') AS comentariosPendentes,
        (SELECT COUNT(*) FROM joinhas) AS joinhas,
        (SELECT COUNT(*) FROM joinhas WHERE criado_em >= UTC_TIMESTAMP() - INTERVAL 1 DAY) AS joinhas24h,
        (SELECT COUNT(*) FROM joinhas WHERE usuario_id IS NOT NULL) AS joinhasLogados`,
      [hoje],
    );
    const x = r ?? {};
    const niveis = Object.fromEntries(NIVEIS.map((v) => [v, 0])) as Record<string, number>;
    for (const l of await this.db.query<{ nivel: string; q: number | string }>('SELECT nivel, COUNT(*) AS q FROM usuarios GROUP BY nivel')) niveis[l.nivel] = n(l.q);
    const solic = Object.fromEntries((await this.db.query<{ tipo: string; q: number | string }>("SELECT tipo, COUNT(*) AS q FROM solicitacoes WHERE status = 'pendente' GROUP BY tipo")).map((l) => [l.tipo, n(l.q)]));
    const coletas = await this.db.query<Linha>(
      `SELECT id, referencia, origem, recebido_em AS recebidoEm, ofertas_recebidas AS ofertasRecebidas, novas, atualizadas FROM coletas ORDER BY id DESC LIMIT 5`,
    );
    return {
      usuarios: { total: n(x.usuarios), novos7d: n(x.usuarios7d), bloqueados: n(x.bloqueados), porNivel: niveis },
      ofertas: { total: n(x.ofertasTotal), vigentes: n(x.ofertasVigentes), pendentes: n(x.ofertasPendentes), rejeitadas: n(x.ofertasRejeitadas) },
      lojas: { total: n(x.lojasTotal), ativas: n(x.lojasAtivas), semHorario: n(x.lojasSemHorario), semCoordenada: n(x.lojasSemCoordenada) },
      pendentes: {
        postagens: n(x.postagensPendentes), fotos: n(x.fotosPendentes), solicitacoes: n(x.solicitacoesPendentes), solicitacoesPorTipo: solic,
        reportes: n(x.reportesPendentes), comentarios: n(x.comentariosPendentes), ofertas: n(x.ofertasPendentes),
      },
      joinhas: { total: n(x.joinhas), ultimas24h: n(x.joinhas24h), deUsuariosLogados: n(x.joinhasLogados) },
      ultimasImportacoes: coletas.map((c) => ({ ...c, recebidoEm: iso(String(c.recebidoEm)) })),
    };
  }

  // ---------- usuários
  async usuarios(f: FiltroUsuarios) {
    const onde: string[] = [];
    const p: unknown[] = [];
    if (f.q) { onde.push('(email LIKE ? OR nome LIKE ?)'); p.push(like(f.q), like(f.q)); }
    if (f.nivel) { onde.push('nivel = ?'); p.push(f.nivel); }
    if (f.bloqueado !== undefined) { onde.push('bloqueado = ?'); p.push(f.bloqueado ? 1 : 0); }
    const w = onde.length ? `WHERE ${onde.join(' AND ')}` : '';
    const [t] = await this.db.query<{ q: number | string }>(`SELECT COUNT(*) AS q FROM usuarios ${w}`, p);
    const rows = await this.db.query<Linha>(
      `SELECT u.id, u.email, u.nome, u.foto_url AS foto, u.nivel, u.pontos, u.bloqueado, u.bloqueado_motivo AS bloqueadoMotivo, u.criado_em AS criadoEm, u.ultimo_login_em AS ultimoLoginEm,
         (SELECT COUNT(*) FROM postagens x WHERE x.usuario_id = u.id) AS postagens,
         (SELECT COUNT(*) FROM joinhas j WHERE j.usuario_id = u.id) AS joinhas
       FROM usuarios u ${w} ORDER BY u.criado_em DESC LIMIT ? OFFSET ?`, [...p, f.limit, f.offset]);
    return {
      total: n(t?.q),
      itens: rows.map((r) => ({
        ...r, bloqueado: Number(r.bloqueado) === 1, pontos: n(r.pontos), postagens: n(r.postagens), joinhas: n(r.joinhas),
        criadoEm: iso(String(r.criadoEm)), ultimoLoginEm: r.ultimoLoginEm ? iso(String(r.ultimoLoginEm)) : null,
      })),
    };
  }

  async usuario(id: string) {
    const [u] = await this.db.query<{ id: string; email: string; nivel: string; bloqueado: number }>('SELECT id, email, nivel, bloqueado FROM usuarios WHERE id = ?', [id]);
    return u;
  }

  /** Muda nível e/ou bloqueio. Bloquear ou mudar o nível encerra as sessões abertas. */
  async alterarUsuario(id: string, p: { nivel?: Nivel | undefined; bloqueado?: boolean | undefined; motivo?: string | undefined }) {
    const set: string[] = [];
    const v: unknown[] = [];
    if (p.nivel) { set.push('nivel = ?'); v.push(p.nivel); }
    if (p.bloqueado !== undefined) { set.push('bloqueado = ?', 'bloqueado_motivo = ?'); v.push(p.bloqueado ? 1 : 0, p.bloqueado ? (p.motivo ?? null) : null); }
    if (!set.length) return 0;
    if (p.bloqueado === true) set.push('sessao_versao = sessao_versao + 1');
    const r = await this.db.run(`UPDATE usuarios SET ${set.join(', ')} WHERE id = ?`, [...v, id]);
    return r.afetadas;
  }

  // ---------- lojas
  async mercados(f: FiltroMercados) {
    // o painel cuida das lojas do cadastro e mostra (ocultas) as de demonstração; lojas do OpenStreetMap não entram aqui
    const onde: string[] = ["(m.origem = 'cadastro' OR m.ficticio = 1)"];
    const p: unknown[] = [];
    if (f.q) { onde.push('(m.nome LIKE ? OR m.endereco LIKE ? OR m.rede LIKE ?)'); p.push(like(f.q), like(f.q), like(f.q)); }
    switch (f.estado) {
      case 'ativas': onde.push('m.ativo = 1 AND m.ficticio = 0'); break;
      case 'ocultas': onde.push('m.ativo = 0 AND m.ficticio = 0'); break;
      case 'sem-horario': onde.push("m.ficticio = 0 AND (m.horario IS NULL OR m.horario = '')"); break;
      case 'sem-coordenada': onde.push('m.ficticio = 0 AND (m.lat IS NULL OR m.lng IS NULL)'); break;
      case 'ficticias': onde.push('m.ficticio = 1'); break;
      default: break;
    }
    const w = onde.length ? `WHERE ${onde.join(' AND ')}` : '';
    const [t] = await this.db.query<{ q: number | string }>(`SELECT COUNT(*) AS q FROM mercados m ${w}`, p);
    const rows = await this.db.query<Linha>(
      `SELECT m.id, m.nome, m.nome_curto AS nomeCurto, m.rede, m.endereco, m.bairro, m.lat, m.lng, m.horario, m.contato, m.origem, m.ativo, m.ficticio,
         m.verificado, m.observacao, m.logo_url AS logoUrl, m.precisao_coordenada AS precisaoCoordenada,
         (SELECT COUNT(*) FROM ofertas_catalogo_lojas l JOIN ofertas_catalogo o ON o.id = l.oferta_id WHERE l.loja_id = m.id AND o.status = 'aprovada') AS ofertasAprovadas
       FROM mercados m ${w} ORDER BY m.ficticio, m.seq LIMIT ? OFFSET ?`, [...p, f.limit, f.offset]);
    return {
      total: n(t?.q),
      itens: rows.map((r) => ({
        ...r, ativo: Number(r.ativo) === 1 && Number(r.ficticio) === 0, ficticio: Number(r.ficticio) === 1, verificado: Number(r.verificado) === 1, ofertasAprovadas: n(r.ofertasAprovadas),
        semHorario: !r.horario, contato: typeof r.contato === 'string' ? JSON.parse(r.contato) : (r.contato ?? {}),
      })),
    };
  }

  async mercado(id: string) {
    const [m] = await this.db.query<{ id: string; ficticio: number }>('SELECT id, ficticio FROM mercados WHERE id = ?', [id]);
    return m;
  }

  async editarMercado(id: string, p: PatchMercadoAdmin) {
    const set: string[] = [];
    const v: unknown[] = [];
    const col = (c: string, val: unknown) => { set.push(`${c} = ?`); v.push(val); };
    if (p.ativo !== undefined) col('ativo', p.ativo ? 1 : 0);
    if (p.nome !== undefined) col('nome', p.nome);
    if (p.nomeCurto !== undefined) col('nome_curto', p.nomeCurto);
    if (p.endereco !== undefined) col('endereco', p.endereco);
    if (p.horario !== undefined) col('horario', p.horario);
    if (p.observacao !== undefined) col('observacao', p.observacao);
    if (p.lat !== undefined) col('lat', p.lat);
    if (p.lng !== undefined) col('lng', p.lng);
    if (p.contato !== undefined) col('contato', JSON.stringify(p.contato));
    if (!set.length) return 0;
    if (p.lat !== undefined || p.lng !== undefined) col('precisao_coordenada', 'manual');
    return (await this.db.run(`UPDATE mercados SET ${set.join(', ')}, atualizado_em = CURRENT_TIMESTAMP(3) WHERE id = ?`, [...v, id])).afetadas;
  }

  // ---------- denúncias (reportes) e comentários
  async reportes(status: string | undefined, limite: number, deslocamento: number) {
    const w = status ? 'WHERE r.status = ?' : '';
    const p = status ? [status] : [];
    const [t] = await this.db.query<{ q: number | string }>(`SELECT COUNT(*) AS q FROM reportes_oferta r ${w}`, p);
    const rows = await this.db.query<Linha>(
      `SELECT r.id, r.oferta_id AS ofertaId, r.motivo, r.texto, r.preco_visto AS precoVisto, r.lat, r.lng, r.precisao_m AS precisaoM, r.status, r.criado_em AS criadoEm,
         u.email AS usuarioEmail, u.nome AS usuarioNome,
         (SELECT o.nome FROM ofertas_catalogo o WHERE o.id = SUBSTRING_INDEX(r.oferta_id, '__', 1) LIMIT 1) AS ofertaNome,
         (SELECT o.preco FROM ofertas_catalogo o WHERE o.id = SUBSTRING_INDEX(r.oferta_id, '__', 1) LIMIT 1) AS ofertaPreco
       FROM reportes_oferta r JOIN usuarios u ON u.id = r.usuario_id ${w} ORDER BY r.criado_em DESC LIMIT ? OFFSET ?`, [...p, limite, deslocamento]);
    return { total: n(t?.q), itens: rows.map((r) => ({ ...r, id: n(r.id), criadoEm: iso(String(r.criadoEm)), ofertaPreco: r.ofertaPreco == null ? null : n(r.ofertaPreco) })) };
  }

  async moderarReportes(ids: number[], status: string, por: string) {
    if (!ids.length) return 0;
    return (await this.db.run('UPDATE reportes_oferta SET status = ?, revisado_por = ?, revisado_em = CURRENT_TIMESTAMP(3) WHERE id IN (?)', [status, por, ids])).afetadas;
  }

  async comentarios(status: string | undefined, limite: number, deslocamento: number) {
    const w = status ? 'WHERE c.status = ?' : '';
    const p = status ? [status] : [];
    const [t] = await this.db.query<{ q: number | string }>(`SELECT COUNT(*) AS q FROM comentarios c ${w}`, p);
    const rows = await this.db.query<Linha>(
      `SELECT c.id, c.oferta_id AS ofertaId, c.texto, c.status, c.criado_em AS criadoEm, u.email AS usuarioEmail, u.nome AS usuarioNome,
         (SELECT o.nome FROM ofertas_catalogo o WHERE o.id = SUBSTRING_INDEX(c.oferta_id, '__', 1) LIMIT 1) AS ofertaNome
       FROM comentarios c JOIN usuarios u ON u.id = c.usuario_id ${w} ORDER BY c.criado_em DESC LIMIT ? OFFSET ?`, [...p, limite, deslocamento]);
    return { total: n(t?.q), itens: rows.map((r) => ({ ...r, criadoEm: iso(String(r.criadoEm)) })) };
  }

  async moderarComentarios(ids: string[], status: string, por: string) {
    if (!ids.length) return 0;
    return (await this.db.run('UPDATE comentarios SET status = ?, revisado_por = ?, revisado_em = CURRENT_TIMESTAMP(3) WHERE id IN (?)', [status, por, ids])).afetadas;
  }

  // ---------- importações e auditoria
  async importacoes(limite: number, deslocamento: number) {
    const [t] = await this.db.query<Linha>('SELECT COUNT(*) AS q, COALESCE(SUM(ofertas_recebidas),0) AS ofertas, COALESCE(SUM(novas),0) AS novas, MAX(recebido_em) AS ultima FROM coletas');
    const rows = await this.db.query<Linha>(
      `SELECT id, referencia, origem, descricao, recebido_em AS recebidoEm, coletado_em AS coletadoEm, lojas_recebidas AS lojasRecebidas, ofertas_recebidas AS ofertasRecebidas,
         novas, atualizadas, sem_mudanca AS semMudanca, ignoradas, aprovadas_auto AS aprovadasAuto, removidas,
         (SELECT COUNT(*) FROM ofertas_catalogo o WHERE o.coleta_id = coletas.id) AS ofertasNaColeta
       FROM coletas ORDER BY id DESC LIMIT ? OFFSET ?`, [limite, deslocamento]);
    return {
      total: n(t?.q), ofertasRecebidas: n(t?.ofertas), ofertasNovas: n(t?.novas), ultima: t?.ultima ? iso(String(t.ultima)) : null,
      itens: rows.map((r) => ({ ...r, id: n(r.id), recebidoEm: iso(String(r.recebidoEm)), coletadoEm: r.coletadoEm ? iso(String(r.coletadoEm)) : null,
        lojasRecebidas: n(r.lojasRecebidas), ofertasRecebidas: n(r.ofertasRecebidas), novas: n(r.novas), atualizadas: n(r.atualizadas), semMudanca: n(r.semMudanca),
        ignoradas: n(r.ignoradas), aprovadasAuto: n(r.aprovadasAuto), removidas: n(r.removidas), ofertasNaColeta: n(r.ofertasNaColeta) })),
    };
  }

  async registrar(quem: string, acao: string, alvo: string | null, detalhe?: unknown) {
    await this.db.run('INSERT INTO admin_log (quem, acao, alvo, detalhe) VALUES (?, ?, ?, ?)', [quem, acao, alvo, detalhe === undefined ? null : JSON.stringify(detalhe)]);
  }

  async auditoria(limite: number) {
    const rows = await this.db.query<Linha>('SELECT id, quem, acao, alvo, detalhe, criado_em AS criadoEm FROM admin_log ORDER BY id DESC LIMIT ?', [limite]);
    return { itens: rows.map((r) => ({ ...r, id: n(r.id), criadoEm: iso(String(r.criadoEm)), detalhe: typeof r.detalhe === 'string' ? JSON.parse(r.detalhe) : null })) };
  }
}
