import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { STATUS_MODERACAO, TIPOS_FOTO, type ComunidadeMysql, type Foto, type TipoSolicitacao } from '../data/mysql/comunidade.js';
import type { Usuario } from '../data/mysql/usuarios.js';
import { ErroApi } from '../domain/erros.js';
import { ArmazemFotos, FOTO_MAX_BYTES_PADRAO, lerDataUrl } from '../services/armazemFotos.js';
import { avaliarProximidade, RAIO_PERTO_M_PADRAO } from '../services/proximidade.js';
import { criarLimiteTaxa } from '../services/limiteTaxa.js';
import { proibido, type Autenticador } from './autenticacao.js';
import { alvoId, geo, juntos, lat, lng, msgJuntos, postagemEntrada, precisaoM, type PostagemEntrada } from './esquemas.js';

const semBanco = () => new ErroApi(503, 'SEM_BANCO', 'Recurso disponível só com o banco MySQL configurado.');
const fotosIndisponiveis = () => new ErroApi(503, 'FOTOS_INDISPONIVEIS', 'Envio de fotos indisponível no servidor.');
const muitas = () => new ErroApi(429, 'MUITAS_REQUISICOES', 'Muitos envios. Tente de novo mais tarde.');
const dataUrl = z.string().max(12_000_000).startsWith('data:');
const LIMITE_CORPO_FOTO = 9 * 1024 * 1024;

const moderacao = z.object({
  ids: z.array(z.string().trim().min(1).max(64)).min(1).max(500),
  status: z.enum(STATUS_MODERACAO),
  motivo: z.string().trim().max(500).optional(),
});

export interface DependenciasComunidade {
  comunidade: ComunidadeMysql | undefined;
  fotos: ArmazemFotos | undefined;
  auth: Autenticador;
  apiKey: string | undefined;
  fotoMaxBytes?: number;
  raioPertoM?: number;
  agora?: () => number;
}

const sha = (s: string) => createHash('sha256').update(s).digest();

export function criarServicoComunidade(d: DependenciasComunidade) {
  const repo = () => d.comunidade ?? (() => { throw semBanco(); })();
  const max = d.fotoMaxBytes ?? FOTO_MAX_BYTES_PADRAO;

  /** Valida, grava no disco e registra a foto (pendente). Mesma foto do mesmo usuário => mesmo registro. */
  async function salvarFoto(u: Usuario, url: string, meta: { tipo: (typeof TIPOS_FOTO)[number]; alvoTipo?: string | undefined; alvoId?: string | undefined; lat?: number | undefined; lng?: number | undefined; precisaoM?: number | undefined }): Promise<Foto> {
    if (!d.fotos) throw fotosIndisponiveis();
    const arq = lerDataUrl(url, max);
    const existente = await repo().fotoPorHash(u.id, arq.sha256);
    if (existente) return existente;
    const arquivo = await d.fotos.salvar(arq);
    return repo().criarFoto({ usuarioId: u.id, ...meta, arquivo, mime: arq.mime, bytes: arq.bytes, sha256: arq.sha256 });
  }

  async function criarPostagem(u: Usuario, p: PostagemEntrada) {
    const { id, fotoUrl, fotoId: fotoIdEnviada, relacaoComLoja, ...resto } = p;
    let fotoId = fotoIdEnviada ?? null;
    if (fotoUrl?.startsWith('data:')) fotoId = (await salvarFoto(u, fotoUrl, { tipo: 'produto', alvoTipo: 'postagem', alvoId: id, ...geoDe(p) })).id;
    let distanciaM: number | null = null;
    if (p.mercadoId && p.lat !== undefined && p.lng !== undefined) {
      const loja = await repo().geoMercado(p.mercadoId);
      if (loja) distanciaM = avaliarProximidade({ lat: p.lat, lng: p.lng, precisaoM: p.precisaoM }, loja, d.raioPertoM ?? RAIO_PERTO_M_PADRAO).distanciaM;
    }
    return repo().criarPostagem(u.id, {
      ...resto, clienteId: id, fotoId, distanciaM,
      ...(relacaoComLoja || (fotoUrl && !fotoUrl.startsWith('data:')) ? { dados: { relacaoComLoja, fotoUrl: fotoUrl && !fotoUrl.startsWith('data:') ? fotoUrl : undefined } } : {}),
    });
  }

  return { salvarFoto, criarPostagem };
}

const geoDe = (p: { lat?: number | undefined; lng?: number | undefined; precisaoM?: number | undefined }) =>
  ({ ...(p.lat !== undefined ? { lat: p.lat } : {}), ...(p.lng !== undefined ? { lng: p.lng } : {}), ...(p.precisaoM !== undefined ? { precisaoM: p.precisaoM } : {}) });

/** URL pública de uma foto aprovada. */
export const urlFoto = (id: string) => `/api/fotos/${id}`;

/**
 * Compartilhar ofertas, fotos (produto, fachada, logo) e pontos de localização; pedidos de lojista/contato/verificação.
 * Tudo entra **pendente** e só aparece depois que um admin aprova (`/api/admin/...`).
 */
export async function registrarRotasComunidade(app: FastifyInstance, d: DependenciasComunidade) {
  const repo = () => d.comunidade ?? (() => { throw semBanco(); })();
  const servico = criarServicoComunidade(d);
  const fotosPorUsuario = criarLimiteTaxa(30, 60 * 60_000, d.agora);
  const postsPorUsuario = criarLimiteTaxa(60, 60 * 60_000, d.agora);
  const formsPorIp = criarLimiteTaxa(10, 60 * 60_000, d.agora);
  const chave = d.apiKey ? sha(d.apiKey) : undefined;

  /** admin: header x-api-key ou sessão de usuário admin; devolve quem revisou */
  const exigirAdmin = async (req: FastifyRequest): Promise<string> => {
    const enviada = req.headers['x-api-key'];
    if (typeof enviada === 'string') {
      if (chave && timingSafeEqual(sha(enviada), chave)) return 'api-key';
      throw new ErroApi(401, 'NAO_AUTORIZADO', 'Chave de API inválida.');
    }
    const u = await d.auth.obrigatorio(req);
    if (u.nivel !== 'admin') throw proibido();
    return u.email;
  };

  // ---------- fotos
  app.post('/api/fotos', { bodyLimit: LIMITE_CORPO_FOTO }, async (req, reply) => {
    const u = await d.auth.obrigatorio(req);
    const b = z.object({
      dataUrl,
      tipo: z.enum(TIPOS_FOTO),
      alvoTipo: z.enum(['oferta', 'mercado', 'postagem', 'usuario']).optional(),
      alvoId: alvoId.optional(),
      ...geo,
    }).refine(juntos, msgJuntos).parse(req.body);
    if (!fotosPorUsuario(u.id)) throw muitas();
    const { dataUrl: url, ...meta } = b;
    const f = await servico.salvarFoto(u, url, meta);
    return reply.code(201).send({ id: f.id, status: f.status, url: urlFoto(f.id), bytes: f.bytes, mime: f.mime });
  });

  const enviarArquivo = async (reply: FastifyReply, f: Foto, publico: boolean) => {
    if (!d.fotos) throw fotosIndisponiveis();
    const buf = await d.fotos.ler(f.arquivo).catch(() => { throw new ErroApi(404, 'FOTO_NAO_ENCONTRADA', 'Foto não encontrada.'); });
    return reply
      .header('Content-Type', f.mime)
      .header('Cache-Control', publico ? 'public, max-age=86400' : 'private, no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cross-Origin-Resource-Policy', 'cross-origin')
      .send(buf);
  };

  /** Só fotos aprovadas são públicas. */
  app.get<{ Params: { id: string } }>('/api/fotos/:id', async (req, reply) => {
    const id = z.string().uuid().parse(req.params.id);
    const f = await repo().foto(id);
    if (!f || f.status !== 'aprovada') throw new ErroApi(404, 'FOTO_NAO_ENCONTRADA', 'Foto não encontrada.');
    return enviarArquivo(reply, f, true);
  });

  // ---------- postagens ("compartilhar oferta")
  app.post('/api/postagens', { bodyLimit: LIMITE_CORPO_FOTO }, async (req, reply) => {
    const u = await d.auth.obrigatorio(req);
    const p = postagemEntrada.parse(req.body);
    if (!postsPorUsuario(u.id)) throw muitas();
    return reply.code(201).send(await servico.criarPostagem(u, p));
  });

  app.get('/api/me/postagens', async (req) => {
    const u = await d.auth.obrigatorio(req);
    return { itens: await repo().postagensDoUsuario(u.id) };
  });

  /** Ofertas da comunidade já aprovadas (sem coordenadas de quem postou; anônimas sem autor). */
  app.get('/api/v2/postagens', async () => ({ itens: (await repo().postagensPublicas()).map((p) => ({ ...p, fotoUrl: p.fotoId ? urlFoto(p.fotoId) : null })) }));

  // ---------- solicitações (formulários)
  const solicitar = async (req: FastifyRequest, tipo: TipoSolicitacao, u: Usuario | undefined, extra: { mercadoId?: string | undefined; fotoId?: string | undefined; lat?: number | undefined; lng?: number | undefined; precisaoM?: number | undefined }, dados: Record<string, unknown>) => {
    if (!u && !formsPorIp(req.ip)) throw muitas();
    if (u && !postsPorUsuario(u.id)) throw muitas();
    return repo().criarSolicitacao({ tipo, usuarioId: u?.id ?? null, ...extra, dados });
  };

  const lojista = z.object({
    nomeLoja: z.string().trim().min(2).max(255),
    cnpj: z.string().trim().regex(/^\d{14}$/, 'CNPJ com 14 dígitos'),
    nomeResponsavel: z.string().trim().min(2).max(255),
    telefone: z.string().trim().min(10).max(30),
    email: z.string().trim().email().max(255),
    cidadeIbge: z.string().trim().max(10),
    endereco: z.string().trim().min(5).max(500),
  }).passthrough();

  app.post('/api/sou-lojista', async (req, reply) => {
    const u = await d.auth.opcional(req);
    const b = lojista.parse(req.body);
    if (JSON.stringify(b).length > 20_000) throw new ErroApi(413, 'GRANDE_DEMAIS', 'Pedido grande demais.');
    return reply.code(201).send(await solicitar(req, 'lojista', u, {}, b));
  });

  const contato = z.object({
    tipo: z.string().trim().min(1).max(30),
    mensagem: z.string().trim().min(1).max(5000),
    assunto: z.string().trim().max(200).optional(),
    nome: z.string().trim().max(255).optional(),
    email: z.string().trim().max(255).optional(),
    telefone: z.string().trim().max(30).optional(),
    nota: z.number().int().min(1).max(5).optional(),
    dispositivo: z.string().max(1000).optional(),
  });

  app.post('/api/contato', async (req, reply) => {
    const u = await d.auth.opcional(req);
    return reply.code(201).send(await solicitar(req, 'contato', u, {}, contato.parse(req.body)));
  });

  /** "Sou desta loja": logo/fachada para o selo de loja verificada. */
  app.post<{ Params: { id: string } }>('/api/mercados/:id/verificacao', { bodyLimit: LIMITE_CORPO_FOTO }, async (req, reply) => {
    const u = await d.auth.obrigatorio(req);
    const mercadoId = z.string().trim().min(1).max(120).parse(req.params.id);
    const b = z.object({ logoUrl: dataUrl, observacao: z.string().trim().max(1000).optional() }).parse(req.body);
    if (!fotosPorUsuario(u.id)) throw muitas();
    const f = await servico.salvarFoto(u, b.logoUrl, { tipo: 'logo', alvoTipo: 'mercado', alvoId: mercadoId });
    return reply.code(201).send(await solicitar(req, 'verificacao', u, { mercadoId, fotoId: f.id }, { observacao: b.observacao ?? null }));
  });

  /** Ponto de localização: loja nova ou correção do local de uma loja (com fachada opcional). */
  app.post('/api/locais', { bodyLimit: LIMITE_CORPO_FOTO }, async (req, reply) => {
    const u = await d.auth.obrigatorio(req);
    const b = z.object({
      tipo: z.enum(['nova', 'correcao']),
      mercadoId: z.string().trim().min(1).max(120).optional(),
      nome: z.string().trim().max(255).optional(),
      endereco: z.string().trim().max(500).optional(),
      observacao: z.string().trim().max(1000).optional(),
      lat, lng, precisaoM: precisaoM.optional(),
      fachadaUrl: dataUrl.optional(),
    }).refine((x) => x.tipo === 'nova' ? Boolean(x.nome) : Boolean(x.mercadoId), { message: 'loja nova precisa de nome; correção precisa de mercadoId', path: ['tipo'] }).parse(req.body);
    const { fachadaUrl, lat: la, lng: ln, precisaoM: pr, mercadoId, ...dados } = b;
    let fotoId: string | undefined;
    if (fachadaUrl) {
      if (!fotosPorUsuario(u.id)) throw muitas();
      fotoId = (await servico.salvarFoto(u, fachadaUrl, { tipo: 'fachada', alvoTipo: 'mercado', ...(mercadoId ? { alvoId: mercadoId } : {}), lat: la, lng: ln, ...(pr !== undefined ? { precisaoM: pr } : {}) })).id;
    }
    let distanciaAtualM: number | null = null;
    if (mercadoId) {
      const loja = await repo().geoMercado(mercadoId);
      if (loja) distanciaAtualM = avaliarProximidade({ lat: la, lng: ln }, loja).distanciaM;
    }
    return reply.code(201).send(await solicitar(req, 'local', u, { mercadoId, fotoId, lat: la, lng: ln, precisaoM: pr }, { ...dados, distanciaAtualM }));
  });

  // ---------- moderação (admin)
  const filtro = z.object({ status: z.enum(STATUS_MODERACAO).optional(), tipo: z.string().max(20).optional() });

  app.get('/api/admin/postagens', async (req) => { await exigirAdmin(req); return { itens: await repo().listarPostagens(filtro.parse(req.query).status) }; });
  app.post('/api/admin/postagens/status', async (req) => {
    const por = await exigirAdmin(req);
    const b = moderacao.parse(req.body);
    return { alteradas: await repo().moderarPostagens(b.ids, b.status, por, b.motivo) };
  });

  app.get('/api/admin/fotos', async (req) => { await exigirAdmin(req); return { itens: await repo().listarFotos(filtro.parse(req.query).status) }; });
  app.post('/api/admin/fotos/status', async (req) => {
    const por = await exigirAdmin(req);
    const b = moderacao.parse(req.body);
    return { alteradas: await repo().moderarFotos(b.ids, b.status, por, b.motivo) };
  });
  /** admin vê a foto pendente */
  app.get<{ Params: { id: string } }>('/api/admin/fotos/:id/arquivo', async (req, reply) => {
    await exigirAdmin(req);
    const f = await repo().foto(z.string().uuid().parse(req.params.id));
    if (!f) throw new ErroApi(404, 'FOTO_NAO_ENCONTRADA', 'Foto não encontrada.');
    return enviarArquivo(reply, f, false);
  });

  app.get('/api/admin/solicitacoes', async (req) => { await exigirAdmin(req); return { itens: await repo().listarSolicitacoes(filtro.parse(req.query)) }; });
  app.post('/api/admin/solicitacoes/status', async (req) => {
    const por = await exigirAdmin(req);
    const b = moderacao.extend({ ids: z.array(z.coerce.number().int().positive()).min(1).max(500) }).parse(req.body);
    return { alteradas: await repo().moderarSolicitacoes(b.ids, b.status, por, b.motivo) };
  });
}
