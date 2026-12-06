import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AdminMysql, NIVEIS } from '../data/mysql/admin.js';
import { ErroApi } from '../domain/erros.js';
import { hojeEmSantos } from '../domain/vigencia.js';

const semBanco = () => new ErroApi(503, 'SEM_BANCO', 'Este recurso precisa do banco MySQL (DATABASE_URL=mysql://...).');
const pagina = { limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0) };
const status = z.enum(['pendente', 'aprovada', 'rejeitada']);
const bool = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1');

export interface DependenciasAdmin {
  admin: AdminMysql | undefined;
  /** valida admin e devolve quem agiu */
  guarda: (req: import('fastify').FastifyRequest) => Promise<string>;
  agora: () => Date;
}

/** Painel de administração: resumo, usuários, lojas, denúncias, comentários, importações e histórico. Tudo exige admin. */
export async function registrarRotasAdmin(app: FastifyInstance, { admin: repo, guarda, agora }: DependenciasAdmin) {
  const db = () => repo ?? (() => { throw semBanco(); })();

  await app.register(async (r) => {
    r.addHook('onRequest', async (req) => { (req as unknown as { quem: string }).quem = await guarda(req); });
    const quem = (req: object) => (req as { quem: string }).quem;

    r.get('/api/admin/resumo', async () => db().resumo(hojeEmSantos(agora())));

    // ---- usuários
    r.get('/api/admin/usuarios', async (req) => {
      const q = z.object({ q: z.string().trim().max(100).optional(), nivel: z.enum(NIVEIS).optional(), bloqueado: bool.optional(), ...pagina }).parse(req.query);
      return db().usuarios(q);
    });

    r.patch<{ Params: { id: string } }>('/api/admin/usuarios/:id', async (req) => {
      const id = z.string().uuid().parse(req.params.id);
      const b = z.object({ nivel: z.enum(NIVEIS).optional(), bloqueado: z.boolean().optional(), motivo: z.string().trim().max(300).optional() })
        .refine((x) => x.nivel !== undefined || x.bloqueado !== undefined, 'informe nivel ou bloqueado').parse(req.body);
      const alvo = await db().usuario(id);
      if (!alvo) throw new ErroApi(404, 'USUARIO_NAO_ENCONTRADO', 'Usuário não encontrado.');
      // um admin não tira o próprio acesso por engano
      if (alvo.email === quem(req) && ((b.nivel && b.nivel !== 'admin') || b.bloqueado === true)) {
        throw new ErroApi(409, 'PROPRIA_CONTA', 'Você não pode rebaixar nem bloquear a sua própria conta.');
      }
      await db().alterarUsuario(id, b);
      await db().registrar(quem(req), 'usuario.alterar', alvo.email, b);
      return { ok: true };
    });

    // ---- lojas
    r.get('/api/admin/mercados', async (req) => {
      const q = z.object({ q: z.string().trim().max(100).optional(), estado: z.enum(['ativas', 'ocultas', 'sem-horario', 'sem-coordenada', 'ficticias']).optional(), ...pagina }).parse(req.query);
      return db().mercados(q);
    });

    r.patch<{ Params: { id: string } }>('/api/admin/mercados/:id', async (req) => {
      const id = z.string().trim().min(1).max(120).parse(req.params.id);
      const b = z.object({
        ativo: z.boolean().optional(), nome: z.string().trim().min(2).max(255).optional(), nomeCurto: z.string().trim().min(1).max(255).optional(),
        endereco: z.string().trim().min(5).max(500).optional(), horario: z.string().trim().max(500).optional(), observacao: z.string().trim().max(2000).nullable().optional(),
        lat: z.number().min(-90).max(90).nullable().optional(), lng: z.number().min(-180).max(180).nullable().optional(), contato: z.record(z.string().max(200)).optional(),
      }).refine((x) => Object.keys(x).length > 0, 'nada para alterar')
        .refine((x) => (x.lat === undefined) === (x.lng === undefined), { message: 'informe lat e lng juntos', path: ['lat'] }).parse(req.body);
      const m = await db().mercado(id);
      if (!m) throw new ErroApi(404, 'MERCADO_NAO_ENCONTRADO', 'Loja não encontrada.');
      if (Number(m.ficticio) === 1 && b.ativo === true) throw new ErroApi(409, 'MERCADO_DE_DEMONSTRACAO', 'Lojas de demonstração ficam sempre ocultas.');
      await db().editarMercado(id, b);
      await db().registrar(quem(req), 'loja.editar', id, b);
      return { ok: true };
    });

    // ---- denúncias e comentários
    r.get('/api/admin/reportes', async (req) => {
      const q = z.object({ status: status.optional(), ...pagina }).parse(req.query);
      return db().reportes(q.status, q.limit, q.offset);
    });
    r.post('/api/admin/reportes/status', async (req) => {
      const b = z.object({ ids: z.array(z.coerce.number().int().positive()).min(1).max(500), status }).parse(req.body);
      const alteradas = await db().moderarReportes(b.ids, b.status, quem(req));
      await db().registrar(quem(req), `reporte.${b.status}`, `${b.ids.length} aviso(s)`);
      return { alteradas };
    });

    r.get('/api/admin/comentarios', async (req) => {
      const q = z.object({ status: status.optional(), ...pagina }).parse(req.query);
      return db().comentarios(q.status, q.limit, q.offset);
    });
    r.post('/api/admin/comentarios/status', async (req) => {
      const b = z.object({ ids: z.array(z.string().trim().min(1).max(64)).min(1).max(500), status }).parse(req.body);
      const alteradas = await db().moderarComentarios(b.ids, b.status, quem(req));
      await db().registrar(quem(req), `comentario.${b.status}`, `${b.ids.length} comentário(s)`);
      return { alteradas };
    });

    // ---- importações e histórico do painel
    r.get('/api/admin/importacoes', async (req) => {
      const q = z.object(pagina).parse(req.query);
      return db().importacoes(q.limit, q.offset);
    });
    r.get('/api/admin/auditoria', async (req) => db().auditoria(z.coerce.number().int().min(1).max(200).default(50).parse((req.query as { limit?: string }).limit)));
  });
}
