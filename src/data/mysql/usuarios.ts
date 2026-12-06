import { randomUUID } from 'node:crypto';
import type { DbMy } from './conexao.js';

export const TIPOS_MARCACAO = ['favorito', 'oferta_seguida', 'oferta_oculta', 'mercado_seguido', 'colaborador_seguido'] as const;
export type TipoMarcacao = (typeof TIPOS_MARCACAO)[number];

export interface Usuario {
  id: string;
  email: string;
  nome: string | null;
  foto: string | null;
  nivel: string;
  pontos: number;
  sessaoVersao: number;
  bloqueado: boolean;
  criadoEm: string;
  /** e-mail comprovado (Google, link de confirmação ou de redefinição de senha) */
  emailVerificado: boolean;
  /** a conta tem senha própria (login com e-mail) */
  temSenha: boolean;
}

export interface ItemLista { id: string; texto: string; feito: boolean; quantidade?: number | null }
export interface Atividade { id: string; tipo: string; titulo: string; detalhe: string; pontos: number; pendente: boolean; quando: string }
export type AtividadeEntrada = Omit<Atividade, 'pendente' | 'quando'> & { pendente?: boolean | undefined; quando?: string | undefined };
export interface Reporte { motivo: string; texto?: string | null; precoVisto?: string | null; lat?: number | null; lng?: number | null; precisaoM?: number | null }
export interface Comentario { id: string; ofertaId: string; texto: string; quando?: string; status?: string }

export interface EstadoRemoto {
  usuario: Omit<Usuario, 'sessaoVersao' | 'bloqueado'>;
  lista: ItemLista[];
  favoritos: string[];
  ofertasSeguidas: string[];
  ofertasOcultas: string[];
  mercadosSeguidos: string[];
  colaboradoresSeguidos: string[];
  preferencias: Record<string, unknown>;
  atividades: Atividade[];
  reportes: Record<string, Reporte>;
  comentarios: Comentario[];
}

/** O que o app manda em `POST /api/me/sincronizar` (dados que estavam só no aparelho). */
export interface EstadoLocal {
  lista?: ItemLista[];
  favoritos?: string[];
  ofertasSeguidas?: string[];
  ofertasOcultas?: string[];
  mercadosSeguidos?: string[];
  colaboradoresSeguidos?: string[];
  preferencias?: Record<string, unknown>;
  atividades?: AtividadeEntrada[];
  reportes?: Record<string, Reporte>;
  comentarios?: Comentario[];
}

const CAMPO_MARCACAO: Record<TipoMarcacao, keyof EstadoRemoto & keyof EstadoLocal> = {
  favorito: 'favoritos',
  oferta_seguida: 'ofertasSeguidas',
  oferta_oculta: 'ofertasOcultas',
  mercado_seguido: 'mercadosSeguidos',
  colaborador_seguido: 'colaboradoresSeguidos',
};

export type LinhaUsuario = { id: string; email: string; nome: string | null; foto_url: string | null; nivel: string; pontos: number; sessao_versao: number; bloqueado: number | boolean; criado_em: string; dados: string | null; senha_hash?: string | null; email_verificado_em?: string | null };

export const paraUsuario = (r: LinhaUsuario): Usuario => ({
  id: r.id, email: r.email, nome: r.nome, foto: r.foto_url, nivel: r.nivel, pontos: Number(r.pontos), sessaoVersao: Number(r.sessao_versao), bloqueado: r.bloqueado === true || Number(r.bloqueado) === 1, criadoEm: iso(r.criado_em),
  emailVerificado: Boolean(r.email_verificado_em), temSenha: Boolean(r.senha_hash),
});

/** DATETIME(3) em UTC ("2026-12-05 10:00:00.000") para ISO. */
export const iso = (d: string | Date | null): string => (d instanceof Date ? d.toISOString() : d ? `${d.replace(' ', 'T')}Z`.replace(/ZZ$/, 'Z') : '');
/** ISO para DATETIME(3) (aceita datas inválidas como "agora"). */
const paraDatetime = (s: string | undefined) => {
  const t = s ? Date.parse(s) : NaN;
  return (Number.isFinite(t) ? new Date(t) : new Date()).toISOString().replace('T', ' ').replace('Z', '');
};

const lerJson = (s: string | null): Record<string, unknown> => {
  if (!s) return {};
  try { const v = JSON.parse(s); return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}; } catch { return {}; }
};

export class UsuariosMysql {
  constructor(private readonly db: DbMy, private readonly adminEmails: readonly string[] = []) {}

  private nivelInicial(email: string) { return this.adminEmails.includes(email) ? 'admin' : 'cadastrado'; }

  /** Cria ou atualiza o usuário do login Google. Por e-mail ou `sub` (o primeiro login liga o `sub`). E-mails de admin viram admin. */
  async entrarComGoogle(g: { sub: string; email: string; nome: string | null; foto: string | null }): Promise<Usuario> {
    return this.db.transacao(async (tx) => {
      const [atual] = await tx.query<LinhaUsuario>('SELECT * FROM usuarios WHERE google_sub = ? OR email = ? ORDER BY google_sub = ? DESC LIMIT 1 FOR UPDATE', [g.sub, g.email, g.sub]);
      const admin = this.adminEmails.includes(g.email);
      if (atual) {
        // Conta criada com e-mail e senha e nunca confirmada: quem digitou a senha pode não ser o dono do e-mail.
        // O Google comprova o e-mail, então a conta passa a ser dele e a senha antiga deixa de valer (e as sessões também).
        const semConfirmar = !atual.email_verificado_em && !!atual.senha_hash;
        await tx.run(
          `UPDATE usuarios SET google_sub = ?, email = ?, nome = COALESCE(?, nome), foto_url = COALESCE(?, foto_url),
             nivel = IF(?, 'admin', nivel), ultimo_login_em = CURRENT_TIMESTAMP(3),
             senha_hash = IF(?, NULL, senha_hash), sessao_versao = sessao_versao + IF(?, 1, 0),
             email_verificado_em = COALESCE(email_verificado_em, CURRENT_TIMESTAMP(3)) WHERE id = ?`,
          [g.sub, g.email, g.nome, g.foto, admin ? 1 : 0, semConfirmar ? 1 : 0, semConfirmar ? 1 : 0, atual.id],
        );
        const [r] = await tx.query<LinhaUsuario>('SELECT * FROM usuarios WHERE id = ?', [atual.id]);
        return paraUsuario(r!);
      }
      const id = randomUUID();
      await tx.run(
        'INSERT INTO usuarios (id, google_sub, email, nome, foto_url, nivel, ultimo_login_em, email_verificado_em) VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))',
        [id, g.sub, g.email, g.nome, g.foto, this.nivelInicial(g.email)],
      );
      const [r] = await tx.query<LinhaUsuario>('SELECT * FROM usuarios WHERE id = ?', [id]);
      return paraUsuario(r!);
    });
  }

  async porId(id: string): Promise<Usuario | undefined> {
    const [r] = await this.db.query<LinhaUsuario>('SELECT * FROM usuarios WHERE id = ?', [id]);
    return r ? paraUsuario(r) : undefined;
  }

  /** Logout em todos os aparelhos: tokens antigos deixam de valer. */
  async encerrarSessoes(id: string) {
    await this.db.run('UPDATE usuarios SET sessao_versao = sessao_versao + 1 WHERE id = ?', [id]);
  }

  async atualizarPerfil(id: string, p: { nome?: string | undefined; preferencias?: Record<string, unknown> | undefined }) {
    await this.db.transacao(async (tx) => {
      const [r] = await tx.query<{ dados: string | null }>('SELECT dados FROM usuarios WHERE id = ? FOR UPDATE', [id]);
      const dados = { ...lerJson(r?.dados ?? null), ...(p.preferencias ?? {}) };
      await tx.run('UPDATE usuarios SET nome = COALESCE(?, nome), dados = ? WHERE id = ?', [p.nome ?? null, JSON.stringify(dados), id]);
    });
  }

  async estado(id: string): Promise<EstadoRemoto | undefined> {
    const [u] = await this.db.query<LinhaUsuario>('SELECT * FROM usuarios WHERE id = ?', [id]);
    if (!u) return undefined;
    const [lista, marcacoes, atividades, reportes, comentarios] = await Promise.all([
      this.db.query<{ id: string; texto: string; feito: number; quantidade: number | null }>('SELECT id, texto, feito, quantidade FROM usuario_lista WHERE usuario_id = ? ORDER BY ordem, criado_em', [id]),
      this.db.query<{ tipo: TipoMarcacao; alvo_id: string }>('SELECT tipo, alvo_id FROM usuario_marcacoes WHERE usuario_id = ? ORDER BY criado_em, alvo_id', [id]),
      this.db.query<{ id: string; tipo: string; titulo: string; detalhe: string; pontos: number; pendente: number; criado_em: string }>('SELECT * FROM usuario_atividades WHERE usuario_id = ? ORDER BY criado_em DESC LIMIT 500', [id]),
      this.db.query<{ oferta_id: string; motivo: string; texto: string | null; preco_visto: string | null; lat: number | null; lng: number | null; precisao_m: number | null }>('SELECT * FROM reportes_oferta WHERE usuario_id = ?', [id]),
      this.db.query<{ cliente_id: string; oferta_id: string; texto: string; status: string; criado_em: string }>('SELECT cliente_id, oferta_id, texto, status, criado_em FROM comentarios WHERE usuario_id = ? ORDER BY criado_em', [id]),
    ]);
    const conjuntos = Object.fromEntries(TIPOS_MARCACAO.map((t) => [CAMPO_MARCACAO[t], [] as string[]])) as Record<string, string[]>;
    for (const m of marcacoes) conjuntos[CAMPO_MARCACAO[m.tipo]]?.push(m.alvo_id);
    const { sessaoVersao: _v, bloqueado: _b, ...usuario } = paraUsuario(u);
    return {
      usuario,
      lista: lista.map((i) => ({ id: i.id, texto: i.texto, feito: Boolean(i.feito), quantidade: i.quantidade })),
      favoritos: conjuntos.favoritos!,
      ofertasSeguidas: conjuntos.ofertasSeguidas!,
      ofertasOcultas: conjuntos.ofertasOcultas!,
      mercadosSeguidos: conjuntos.mercadosSeguidos!,
      colaboradoresSeguidos: conjuntos.colaboradoresSeguidos!,
      preferencias: lerJson(u.dados),
      atividades: atividades.map((a) => ({ id: a.id, tipo: a.tipo, titulo: a.titulo, detalhe: a.detalhe, pontos: Number(a.pontos), pendente: Boolean(a.pendente), quando: iso(a.criado_em) })),
      reportes: Object.fromEntries(reportes.map((r) => [r.oferta_id, { motivo: r.motivo, texto: r.texto, precoVisto: r.preco_visto, lat: r.lat, lng: r.lng, precisaoM: r.precisao_m }])),
      comentarios: comentarios.map((c) => ({ id: c.cliente_id, ofertaId: c.oferta_id, texto: c.texto, quando: iso(c.criado_em), status: c.status })),
    };
  }

  /** Substitui a lista inteira (o app manda a lista atual; itens fora dela são apagados). */
  async salvarLista(usuarioId: string, itens: ItemLista[], tx: DbMy = this.db) {
    const fn = async (t: DbMy) => {
      await t.run('DELETE FROM usuario_lista WHERE usuario_id = ?', [usuarioId]);
      if (itens.length) {
        await t.run(
          'INSERT INTO usuario_lista (usuario_id, id, texto, feito, quantidade, ordem) VALUES ?',
          [itens.map((i, ordem) => [usuarioId, i.id, i.texto, i.feito ? 1 : 0, i.quantidade ?? null, ordem])],
        );
      }
    };
    return tx === this.db ? this.db.transacao(fn) : fn(tx);
  }

  private async adicionarLista(t: DbMy, usuarioId: string, itens: ItemLista[]) {
    if (!itens.length) return;
    const [m] = await t.query<{ m: number | null }>('SELECT MAX(ordem) AS m FROM usuario_lista WHERE usuario_id = ?', [usuarioId]);
    const base = Number(m?.m ?? -1) + 1;
    // INSERT IGNORE: item que já existe no servidor (mesmo id) fica como está
    await t.run('INSERT IGNORE INTO usuario_lista (usuario_id, id, texto, feito, quantidade, ordem) VALUES ?',
      [itens.map((i, k) => [usuarioId, i.id, i.texto, i.feito ? 1 : 0, i.quantidade ?? null, base + k])]);
  }

  async marcar(usuarioId: string, tipo: TipoMarcacao, alvos: string[], t: DbMy = this.db) {
    if (!alvos.length) return;
    await t.run('INSERT IGNORE INTO usuario_marcacoes (usuario_id, tipo, alvo_id) VALUES ?', [alvos.map((a) => [usuarioId, tipo, a])]);
  }

  async desmarcar(usuarioId: string, tipo: TipoMarcacao, alvo: string) {
    await this.db.run('DELETE FROM usuario_marcacoes WHERE usuario_id = ? AND tipo = ? AND alvo_id = ?', [usuarioId, tipo, alvo]);
  }

  /** Substitui o conjunto inteiro de um tipo. */
  async substituirMarcacoes(usuarioId: string, tipo: TipoMarcacao, alvos: string[]) {
    await this.db.transacao(async (t) => {
      await t.run('DELETE FROM usuario_marcacoes WHERE usuario_id = ? AND tipo = ?', [usuarioId, tipo]);
      await this.marcar(usuarioId, tipo, [...new Set(alvos)], t);
    });
  }

  /** Registra atividades (idempotente pelo id) e recalcula os pontos. */
  async registrarAtividades(usuarioId: string, atividades: AtividadeEntrada[], t: DbMy = this.db) {
    if (atividades.length) {
      await t.run('INSERT IGNORE INTO usuario_atividades (usuario_id, id, tipo, titulo, detalhe, pontos, pendente, criado_em) VALUES ?',
        [atividades.map((a) => [usuarioId, a.id, a.tipo, a.titulo, a.detalhe ?? '', a.pontos, a.pendente ? 1 : 0, paraDatetime(a.quando)])]);
    }
    await t.run('UPDATE usuarios SET pontos = (SELECT COALESCE(SUM(pontos), 0) FROM usuario_atividades WHERE usuario_id = ? AND pendente = 0) WHERE id = ?', [usuarioId, usuarioId]);
  }

  /** Um aviso por usuário e oferta (reenviar atualiza). */
  async reportar(usuarioId: string, ofertaId: string, r: Reporte, t: DbMy = this.db, sobrescrever = true) {
    await t.run(
      `INSERT INTO reportes_oferta (usuario_id, oferta_id, motivo, texto, preco_visto, lat, lng, precisao_m) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE ${sobrescrever
        ? 'motivo = VALUES(motivo), texto = VALUES(texto), preco_visto = VALUES(preco_visto), lat = COALESCE(VALUES(lat), lat), lng = COALESCE(VALUES(lng), lng), precisao_m = COALESCE(VALUES(precisao_m), precisao_m), atualizado_em = CURRENT_TIMESTAMP(3)'
        : 'oferta_id = oferta_id'}`,
      [usuarioId, ofertaId, r.motivo, r.texto ?? null, r.precoVisto ?? null, r.lat ?? null, r.lng ?? null, r.precisaoM ?? null],
    );
  }

  async removerReporte(usuarioId: string, ofertaId: string) {
    await this.db.run('DELETE FROM reportes_oferta WHERE usuario_id = ? AND oferta_id = ?', [usuarioId, ofertaId]);
  }

  async comentar(usuarioId: string, c: Comentario, t: DbMy = this.db) {
    await t.run('INSERT IGNORE INTO comentarios (id, cliente_id, usuario_id, oferta_id, texto, criado_em) VALUES (?, ?, ?, ?, ?, ?)',
      [randomUUID(), c.id, usuarioId, c.ofertaId, c.texto, paraDatetime(c.quando)]);
  }

  /**
   * Junta o que estava só no aparelho com o que já está na conta (primeiro login ou reconexão).
   * Idempotente: repetir com os mesmos dados não duplica nada. O servidor ganha em conflito
   * (mesmo item da lista, mesma preferência); conjuntos e atividades viram a união.
   */
  async sincronizar(usuarioId: string, local: EstadoLocal): Promise<EstadoRemoto> {
    await this.db.transacao(async (t) => {
      await t.query('SELECT id FROM usuarios WHERE id = ? FOR UPDATE', [usuarioId]);
      if (local.lista?.length) await this.adicionarLista(t, usuarioId, local.lista);
      for (const tipo of TIPOS_MARCACAO) {
        const alvos = local[CAMPO_MARCACAO[tipo]] as string[] | undefined;
        if (alvos?.length) await this.marcar(usuarioId, tipo, [...new Set(alvos)], t);
      }
      if (local.preferencias && Object.keys(local.preferencias).length) {
        const [r] = await t.query<{ dados: string | null }>('SELECT dados FROM usuarios WHERE id = ?', [usuarioId]);
        await t.run('UPDATE usuarios SET dados = ? WHERE id = ?', [JSON.stringify({ ...local.preferencias, ...lerJson(r?.dados ?? null) }), usuarioId]);
      }
      for (const [ofertaId, r] of Object.entries(local.reportes ?? {})) await this.reportar(usuarioId, ofertaId, r, t, false);
      for (const c of local.comentarios ?? []) await this.comentar(usuarioId, c, t);
      await this.registrarAtividades(usuarioId, local.atividades ?? [], t);
    });
    return (await this.estado(usuarioId))!;
  }
}
