import { randomUUID } from 'node:crypto';
import type { DbMy } from './conexao.js';
import { iso } from './usuarios.js';

export const STATUS_MODERACAO = ['pendente', 'aprovada', 'rejeitada'] as const;
export type StatusModeracao = (typeof STATUS_MODERACAO)[number];
export const TIPOS_FOTO = ['produto', 'fachada', 'logo', 'perfil'] as const;
export const TIPOS_SOLICITACAO = ['lojista', 'contato', 'verificacao', 'local'] as const;
export type TipoSolicitacao = (typeof TIPOS_SOLICITACAO)[number];

export interface Geo { lat?: number | null | undefined; lng?: number | null | undefined; precisaoM?: number | null | undefined }

export interface Foto {
  id: string; usuarioId: string | null; tipo: string; alvoTipo: string | null; alvoId: string | null;
  arquivo: string; mime: string; bytes: number; status: string; lat: number | null; lng: number | null; precisaoM: number | null; criadoEm: string;
}

export interface NovaPostagem extends Geo {
  clienteId: string;
  anonima?: boolean | undefined;
  mercadoId?: string | null | undefined;
  mercadoNome?: string | null | undefined;
  nome: string;
  preco: number;
  precoDe?: number | null | undefined;
  categoria: string;
  unidade?: string | null | undefined;
  marca?: string | null | undefined;
  validadeFim?: string | null | undefined;
  fotoId?: string | null | undefined;
  distanciaM?: number | null | undefined;
  dados?: Record<string, unknown> | undefined;
}

export interface Postagem extends NovaPostagem {
  id: string; usuarioId: string; status: string; motivoRejeicao: string | null; criadoEm: string; autorNome?: string | null; autorEmail?: string | null;
}

type LinhaFoto = { id: string; usuario_id: string | null; tipo: string; alvo_tipo: string | null; alvo_id: string | null; arquivo: string; mime: string; bytes: number; status: string; lat: number | null; lng: number | null; precisao_m: number | null; criado_em: string };
const paraFoto = (r: LinhaFoto): Foto => ({
  id: r.id, usuarioId: r.usuario_id, tipo: r.tipo, alvoTipo: r.alvo_tipo, alvoId: r.alvo_id, arquivo: r.arquivo, mime: r.mime, bytes: Number(r.bytes),
  status: r.status, lat: r.lat, lng: r.lng, precisaoM: r.precisao_m, criadoEm: iso(r.criado_em),
});

type LinhaPostagem = Record<string, unknown> & { id: string; cliente_id: string; usuario_id: string; status: string; criado_em: string };
const paraPostagem = (r: LinhaPostagem): Postagem => ({
  id: r.id, clienteId: r.cliente_id, usuarioId: r.usuario_id, anonima: Boolean(r.anonima), mercadoId: r.mercado_id as string | null, mercadoNome: r.mercado_nome as string | null,
  nome: r.nome as string, preco: Number(r.preco), precoDe: r.preco_de == null ? null : Number(r.preco_de), categoria: r.categoria as string,
  unidade: r.unidade as string | null, marca: r.marca as string | null, validadeFim: r.validade_fim as string | null, fotoId: r.foto_id as string | null,
  lat: r.lat as number | null, lng: r.lng as number | null, precisaoM: r.precisao_m as number | null, distanciaM: r.distancia_m as number | null,
  status: r.status, motivoRejeicao: r.motivo_rejeicao as string | null, criadoEm: iso(r.criado_em),
  ...(r.dados ? { dados: JSON.parse(r.dados as string) as Record<string, unknown> } : {}),
  ...('autor_nome' in r ? { autorNome: r.autor_nome as string | null, autorEmail: r.autor_email as string | null } : {}),
});

/** Postagens de ofertas, fotos e pedidos (lojista, contato, verificação, local de loja). Tudo entra pendente. */
export class ComunidadeMysql {
  constructor(private readonly db: DbMy) {}

  async geoMercado(id: string): Promise<{ lat: number; lng: number } | undefined> {
    const [r] = await this.db.query<{ lat: number | null; lng: number | null }>('SELECT lat, lng FROM mercados WHERE id = ?', [id]);
    return r && r.lat != null && r.lng != null ? { lat: Number(r.lat), lng: Number(r.lng) } : undefined;
  }

  // ---- fotos
  async fotoPorHash(usuarioId: string, sha256: string): Promise<Foto | undefined> {
    const [r] = await this.db.query<LinhaFoto>('SELECT * FROM fotos WHERE usuario_id = ? AND sha256 = ? LIMIT 1', [usuarioId, sha256]);
    return r ? paraFoto(r) : undefined;
  }

  async criarFoto(f: { usuarioId: string | null; tipo: string; alvoTipo?: string | null | undefined; alvoId?: string | null | undefined; arquivo: string; mime: string; bytes: number; sha256: string } & Geo): Promise<Foto> {
    const id = randomUUID();
    await this.db.run(
      'INSERT INTO fotos (id, usuario_id, tipo, alvo_tipo, alvo_id, arquivo, mime, bytes, sha256, lat, lng, precisao_m) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, f.usuarioId, f.tipo, f.alvoTipo ?? null, f.alvoId ?? null, f.arquivo, f.mime, f.bytes, f.sha256, f.lat ?? null, f.lng ?? null, f.precisaoM ?? null],
    );
    return (await this.foto(id))!;
  }

  async foto(id: string): Promise<Foto | undefined> {
    const [r] = await this.db.query<LinhaFoto>('SELECT * FROM fotos WHERE id = ?', [id]);
    return r ? paraFoto(r) : undefined;
  }

  async listarFotos(status?: string, limite = 200): Promise<Foto[]> {
    const rows = await this.db.query<LinhaFoto>(`SELECT * FROM fotos ${status ? 'WHERE status = ?' : ''} ORDER BY criado_em DESC LIMIT ?`, status ? [status, limite] : [limite]);
    return rows.map(paraFoto);
  }

  async moderarFotos(ids: string[], status: StatusModeracao, revisor: string, motivo?: string | null) {
    if (!ids.length) return 0;
    const r = await this.db.run('UPDATE fotos SET status = ?, motivo_rejeicao = ?, revisado_por = ?, revisado_em = CURRENT_TIMESTAMP(3) WHERE id IN (?)', [status, motivo ?? null, revisor, ids]);
    return r.afetadas;
  }

  // ---- postagens
  /** Idempotente por (usuário, id do app): reenviar devolve a mesma postagem. */
  async criarPostagem(usuarioId: string, p: NovaPostagem): Promise<Postagem> {
    await this.db.run(
      `INSERT IGNORE INTO postagens (id, cliente_id, usuario_id, anonima, mercado_id, mercado_nome, nome, preco, preco_de, categoria, unidade, marca, validade_fim,
         foto_id, lat, lng, precisao_m, distancia_m, dados) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [randomUUID(), p.clienteId, usuarioId, p.anonima ? 1 : 0, p.mercadoId ?? null, p.mercadoNome ?? null, p.nome, p.preco, p.precoDe ?? null, p.categoria,
        p.unidade ?? null, p.marca ?? null, p.validadeFim ?? null, p.fotoId ?? null, p.lat ?? null, p.lng ?? null, p.precisaoM ?? null, p.distanciaM ?? null,
        p.dados ? JSON.stringify(p.dados) : null],
    );
    const [r] = await this.db.query<LinhaPostagem>('SELECT * FROM postagens WHERE usuario_id = ? AND cliente_id = ?', [usuarioId, p.clienteId]);
    return paraPostagem(r!);
  }

  async postagensDoUsuario(usuarioId: string): Promise<Postagem[]> {
    return (await this.db.query<LinhaPostagem>('SELECT * FROM postagens WHERE usuario_id = ? ORDER BY criado_em DESC LIMIT 500', [usuarioId])).map(paraPostagem);
  }

  async listarPostagens(status?: string, limite = 200): Promise<Postagem[]> {
    const rows = await this.db.query<LinhaPostagem>(
      `SELECT p.*, u.nome AS autor_nome, u.email AS autor_email FROM postagens p JOIN usuarios u ON u.id = p.usuario_id
       ${status ? 'WHERE p.status = ?' : ''} ORDER BY p.criado_em DESC LIMIT ?`, status ? [status, limite] : [limite]);
    return rows.map(paraPostagem);
  }

  /** Aprovar a postagem também aprova a foto dela. */
  async moderarPostagens(ids: string[], status: StatusModeracao, revisor: string, motivo?: string | null) {
    if (!ids.length) return 0;
    return this.db.transacao(async (t) => {
      const r = await t.run('UPDATE postagens SET status = ?, motivo_rejeicao = ?, revisado_por = ?, revisado_em = CURRENT_TIMESTAMP(3) WHERE id IN (?)', [status, motivo ?? null, revisor, ids]);
      if (status === 'aprovada') {
        await t.run(`UPDATE fotos SET status = 'aprovada', revisado_por = ?, revisado_em = CURRENT_TIMESTAMP(3)
          WHERE status = 'pendente' AND id IN (SELECT foto_id FROM (SELECT foto_id FROM postagens WHERE id IN (?) AND foto_id IS NOT NULL) x)`, [revisor, ids]);
      }
      return r.afetadas;
    });
  }

  /** Postagens aprovadas e vigentes, para o app mostrar junto do catálogo. */
  async postagensPublicas(limite = 500): Promise<Postagem[]> {
    const rows = await this.db.query<LinhaPostagem>(
      `SELECT * FROM postagens WHERE status = 'aprovada' AND (validade_fim IS NULL OR validade_fim >= UTC_DATE()) ORDER BY criado_em DESC LIMIT ?`, [limite]);
    return rows.map((r) => {
      const p = paraPostagem(r);
      // anônima: não expõe o autor
      return { ...p, usuarioId: p.anonima ? '' : p.usuarioId, lat: null, lng: null, precisaoM: null };
    });
  }

  // ---- solicitações
  async criarSolicitacao(s: { tipo: TipoSolicitacao; usuarioId?: string | null | undefined; mercadoId?: string | null | undefined; fotoId?: string | null | undefined; dados: Record<string, unknown> } & Geo) {
    const r = await this.db.run(
      'INSERT INTO solicitacoes (tipo, usuario_id, mercado_id, foto_id, lat, lng, precisao_m, dados) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [s.tipo, s.usuarioId ?? null, s.mercadoId ?? null, s.fotoId ?? null, s.lat ?? null, s.lng ?? null, s.precisaoM ?? null, JSON.stringify(s.dados)],
    );
    return { id: r.insertId, status: 'pendente' as const };
  }

  async listarSolicitacoes(f: { tipo?: string | undefined; status?: string | undefined }, limite = 200) {
    const where: string[] = [];
    const params: unknown[] = [];
    if (f.tipo) { where.push('tipo = ?'); params.push(f.tipo); }
    if (f.status) { where.push('status = ?'); params.push(f.status); }
    const rows = await this.db.query<Record<string, unknown> & { dados: string; criado_em: string }>(
      `SELECT * FROM solicitacoes ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY criado_em DESC LIMIT ?`, [...params, limite]);
    return rows.map((r) => ({
      id: Number(r.id), tipo: r.tipo, usuarioId: r.usuario_id, mercadoId: r.mercado_id, fotoId: r.foto_id, lat: r.lat, lng: r.lng, precisaoM: r.precisao_m,
      dados: JSON.parse(r.dados) as unknown, status: r.status, observacaoAdmin: r.observacao_admin, criadoEm: iso(r.criado_em),
    }));
  }

  async moderarSolicitacoes(ids: number[], status: StatusModeracao, revisor: string, observacao?: string | null) {
    if (!ids.length) return 0;
    return this.db.transacao(async (t) => {
      const r = await t.run('UPDATE solicitacoes SET status = ?, observacao_admin = ?, revisado_por = ?, revisado_em = CURRENT_TIMESTAMP(3) WHERE id IN (?)', [status, observacao ?? null, revisor, ids]);
      if (status !== 'pendente') {
        const st = status === 'aprovada' ? 'aprovada' : 'rejeitada';
        await t.run(`UPDATE fotos SET status = ?, revisado_por = ?, revisado_em = CURRENT_TIMESTAMP(3)
          WHERE status = 'pendente' AND id IN (SELECT foto_id FROM (SELECT foto_id FROM solicitacoes WHERE id IN (?) AND foto_id IS NOT NULL) x)`, [st, revisor, ids]);
      }
      return r.afetadas;
    });
  }
}
