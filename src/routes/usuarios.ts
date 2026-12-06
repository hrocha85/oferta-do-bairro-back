import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ComunidadeMysql } from '../data/mysql/comunidade.js';
import { TIPOS_MARCACAO, type TipoMarcacao, type Usuario, type UsuariosMysql } from '../data/mysql/usuarios.js';
import { ErroApi } from '../domain/erros.js';
import type { Sessoes, VerificadorGoogle } from '../services/auth.js';
import { criarLimiteTaxa } from '../services/limiteTaxa.js';
import { contaBloqueada, loginIndisponivel, type Autenticador } from './autenticacao.js';
import { alvoId, idCliente, lat, lng, postagemEntrada, precisaoM, type PostagemEntrada } from './esquemas.js';


const itemLista = z.object({
  id: idCliente,
  texto: z.string().trim().min(1).max(300),
  feito: z.boolean().default(false),
  quantidade: z.number().int().min(1).max(9999).nullable().optional(),
});
const lista = z.array(itemLista).max(500).transform((itens) => [...new Map(itens.map((i) => [i.id, i])).values()]);
const ids = z.array(alvoId).max(2000);

/** preferências soltas do app (bairro, onboarding, visão da lista, perfil...). Limite de tamanho para não virar depósito de fotos. */
const preferencias = z.record(z.string().max(60), z.unknown()).refine((v) => JSON.stringify(v).length <= 32_000, 'preferências muito grandes (máx. 32 KB)');

const atividade = z.object({
  id: idCliente,
  tipo: z.enum(['foto', 'joinha', 'reporte', 'comentario', 'oferta']),
  titulo: z.string().trim().min(1).max(300),
  detalhe: z.string().max(300).default(''),
  pontos: z.number().int().min(0).max(100),
  pendente: z.boolean().optional(),
  quando: z.string().max(40).optional(),
});

const reporte = z.object({
  motivo: z.enum(['acabou', 'divergente', 'outro']),
  texto: z.string().trim().max(1000).optional(),
  precoVisto: z.string().trim().max(30).optional(),
  lat: lat.optional(), lng: lng.optional(), precisaoM: precisaoM.optional(),
});
/** o app antigo guardava só o motivo (string) */
const reporteOuMotivo = z.preprocess((v) => (typeof v === 'string' ? { motivo: v } : v), reporte);

const comentario = z.object({ id: idCliente, ofertaId: alvoId, texto: z.string().trim().min(1).max(1000), quando: z.string().max(40).optional() });

const sincronizacao = z.object({
  lista: lista.optional(),
  favoritos: ids.optional(),
  ofertasSeguidas: ids.optional(),
  ofertasOcultas: ids.optional(),
  mercadosSeguidos: ids.optional(),
  colaboradoresSeguidos: ids.optional(),
  preferencias: preferencias.optional(),
  atividades: z.array(atividade).max(1000).optional(),
  reportes: z.record(alvoId, reporteOuMotivo).optional(),
  comentarios: z.array(comentario).max(500).optional(),
  /** ofertas postadas offline/antes do login (as `contribuicoes` do app) */
  postagens: z.array(postagemEntrada).max(100).optional(),
});

/** nomes das coleções na URL */
export const ROTA_MARCACAO: Record<string, TipoMarcacao> = {
  favoritos: 'favorito',
  'ofertas-seguidas': 'oferta_seguida',
  ocultas: 'oferta_oculta',
  'mercados-seguidos': 'mercado_seguido',
  'colaboradores-seguidos': 'colaborador_seguido',
};
const tipoMarcacao = z.string().transform((s, ctx) => {
  const t = ROTA_MARCACAO[s];
  if (!t || !TIPOS_MARCACAO.includes(t)) { ctx.addIssue({ code: 'custom', message: `use ${Object.keys(ROTA_MARCACAO).join(', ')}` }); return z.NEVER; }
  return t;
});

export interface DependenciasUsuarios {
  usuarios: UsuariosMysql | undefined;
  comunidade: ComunidadeMysql | undefined;
  verificarGoogle: VerificadorGoogle | undefined;
  sessoes: Sessoes | undefined;
  auth: Autenticador;
  criarPostagem?: (u: Usuario, p: PostagemEntrada) => Promise<unknown>;
  agora?: () => number;
}

export const publico = ({ sessaoVersao: _v, bloqueado: _b, ...u }: Usuario) => u;

/** Login com Google e dados do usuário (lista, salvos, ocultas, seguidos, avisos, pontos). */
export async function registrarRotasUsuarios(app: FastifyInstance, d: DependenciasUsuarios) {
  const repo = () => d.usuarios ?? (() => { throw loginIndisponivel(); })();
  const porIp = criarLimiteTaxa(20, 60_000, d.agora);

  /** Recebe o ID token do Google (o `credential` do botão), valida no servidor e devolve o token de sessão do app. */
  app.post('/api/auth/google', async (req) => {
    if (!d.usuarios || !d.sessoes || !d.verificarGoogle) throw loginIndisponivel();
    if (!porIp(req.ip)) throw new ErroApi(429, 'MUITAS_REQUISICOES', 'Muitas tentativas. Tente de novo em instantes.');
    const { credential } = z.object({ credential: z.string().min(20).max(5000) }).parse(req.body);
    const g = await d.verificarGoogle(credential);
    const u = await d.usuarios.entrarComGoogle(g);
    if (u.bloqueado) throw contaBloqueada();
    const s = await d.sessoes.emitir({ usuarioId: u.id, email: u.email, nivel: u.nivel, versao: u.sessaoVersao });
    return { token: s.token, expiraEm: s.expiraEm, usuario: publico(u) };
  });

  /** Encerra a sessão em todos os aparelhos. */
  app.post('/api/auth/sair-de-todos', async (req) => {
    const u = await d.auth.obrigatorio(req);
    await repo().encerrarSessoes(u.id);
    return { ok: true };
  });

  app.get('/api/me', async (req) => {
    const u = await d.auth.obrigatorio(req);
    const [estado, postagens] = await Promise.all([repo().estado(u.id), d.comunidade?.postagensDoUsuario(u.id) ?? []]);
    return { ...estado, postagens };
  });

  app.patch('/api/me', async (req) => {
    const u = await d.auth.obrigatorio(req);
    const b = z.object({ nome: z.string().trim().min(1).max(120).optional(), preferencias: preferencias.optional() }).parse(req.body);
    await repo().atualizarPerfil(u.id, b);
    return repo().estado(u.id);
  });

  app.put('/api/me/lista', async (req) => {
    const u = await d.auth.obrigatorio(req);
    const { itens } = z.object({ itens: lista }).parse(req.body);
    await repo().salvarLista(u.id, itens);
    return { itens };
  });

  app.put<{ Params: { tipo: string } }>('/api/me/marcacoes/:tipo', async (req) => {
    const u = await d.auth.obrigatorio(req);
    const tipo = tipoMarcacao.parse(req.params.tipo);
    const b = z.object({ ids }).parse(req.body);
    await repo().substituirMarcacoes(u.id, tipo, b.ids);
    return { tipo: req.params.tipo, ids: [...new Set(b.ids)] };
  });

  app.post<{ Params: { tipo: string; id: string } }>('/api/me/marcacoes/:tipo/:id', async (req) => {
    const u = await d.auth.obrigatorio(req);
    await repo().marcar(u.id, tipoMarcacao.parse(req.params.tipo), [alvoId.parse(req.params.id)]);
    return { ok: true };
  });

  app.delete<{ Params: { tipo: string; id: string } }>('/api/me/marcacoes/:tipo/:id', async (req) => {
    const u = await d.auth.obrigatorio(req);
    await repo().desmarcar(u.id, tipoMarcacao.parse(req.params.tipo), alvoId.parse(req.params.id));
    return { ok: true };
  });

  app.post('/api/me/atividades', async (req) => {
    const u = await d.auth.obrigatorio(req);
    const b = z.object({ atividades: z.array(atividade).min(1).max(100) }).parse(req.body);
    await repo().registrarAtividades(u.id, b.atividades);
    return { pontos: (await repo().porId(u.id))?.pontos ?? 0 };
  });

  app.put<{ Params: { ofertaId: string } }>('/api/me/reportes/:ofertaId', async (req) => {
    const u = await d.auth.obrigatorio(req);
    const r = reporte.parse(req.body);
    await repo().reportar(u.id, alvoId.parse(req.params.ofertaId), r);
    return { ok: true };
  });

  app.delete<{ Params: { ofertaId: string } }>('/api/me/reportes/:ofertaId', async (req) => {
    const u = await d.auth.obrigatorio(req);
    await repo().removerReporte(u.id, alvoId.parse(req.params.ofertaId));
    return { ok: true };
  });

  app.post('/api/me/comentarios', async (req) => {
    const u = await d.auth.obrigatorio(req);
    const c = comentario.parse(req.body);
    await repo().comentar(u.id, c);
    return { ok: true, status: 'pendente' };
  });

  /** Primeiro login (ou volta do offline): junta o que estava só no aparelho. Idempotente. */
  app.post('/api/me/sincronizar', { bodyLimit: 2 * 1024 * 1024 }, async (req) => {
    const u = await d.auth.obrigatorio(req);
    const { postagens, ...local } = sincronizacao.parse(req.body);
    const estado = await repo().sincronizar(u.id, local);
    // idempotente por (usuário, id do app): reenviar não duplica
    if (d.criarPostagem) for (const p of postagens ?? []) await d.criarPostagem(u, p);
    return { ...estado, postagens: (await d.comunidade?.postagensDoUsuario(u.id)) ?? [] };
  });
}
