import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { OfertasCatalogoMysql } from '../data/mysql/ofertasCatalogo.js';
import { ErroApi, escritaDesabilitada, naoAutorizado } from '../domain/erros.js';
import { hojeEmSantos } from '../domain/vigencia.js';

const sha = (s: string) => createHash('sha256').update(s).digest();
const indisponivel = () => new ErroApi(503, 'SEM_BANCO', 'Este recurso precisa do banco MySQL (DATABASE_URL=mysql://...).');

const texto = (max: number) => z.string().trim().min(1).max(max);
const opcional = <T extends z.ZodTypeAny>(t: T) => t.nullish();
const dataIso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => { const d = new Date(`${v}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v); }, 'data inexistente');
const momento = z.string().refine((v) => !Number.isNaN(new Date(v).getTime()), 'data/hora inválida (use ISO 8601)');
const dinheiro = z.number().positive().max(100_000);

const loja = z.object({
  id: texto(120), nome: texto(255), nomeCurto: opcional(texto(255)).transform((v) => v ?? undefined), endereco: texto(500),
  lat: z.number().min(-90).max(90).nullish(), lng: z.number().min(-180).max(180).nullish(), // loja ainda sem coordenada: lat/lng null
  horario: z.string().max(500).nullish().transform((v) => v ?? undefined), contato: z.record(z.string()).optional(), cidadeIbge: opcional(texto(10)).transform((v) => v ?? undefined),
  ficticio: z.boolean().optional(), rede: opcional(texto(100)).transform((v) => v ?? undefined),
  precisaoCoordenada: opcional(texto(30)).transform((v) => v ?? undefined), fonteEndereco: opcional(z.string()).transform((v) => v ?? undefined),
  observacao: opcional(z.string()).transform((v) => v ?? undefined), bairro: opcional(texto(255)).transform((v) => v ?? undefined),
  cep: opcional(texto(20)).transform((v) => v ?? undefined),
}).passthrough();

const oferta = z.object({
  id: texto(160), mercadoIds: z.array(texto(120)).min(1).max(200), nome: texto(255), preco: dinheiro,
  precoDe: opcional(dinheiro), mediaBairro: opcional(dinheiro), precoApp: opcional(dinheiro),
  categoria: texto(30), foto: z.string().max(20).optional(), fonte: z.enum(['Site', 'Instagram', 'Comunidade']),
  fonteUrl: opcional(z.string()), validadeInicio: opcional(dataIso), validadeFim: opcional(dataIso),
  confirmacoes: z.number().int().min(0).max(1_000_000).optional(), unidade: opcional(z.string().max(100)), marca: opcional(z.string().max(100)),
  observacao: opcional(z.string()), confianca: opcional(texto(20)), origem: opcional(texto(60)), coletadoEm: momento.optional(),
  fotoUrl: opcional(z.string()), imagemLojaUrl: opcional(z.string()),
}).passthrough();

const pacote = z.object({
  referencia: texto(100), origem: z.string().max(60).optional(), descricao: z.string().max(2000).optional(),
  coletadoEm: momento.optional(), autoAprovar: z.boolean().optional(),
  lojas: z.array(loja).max(2000).optional(), ofertas: z.array(oferta).max(20_000),
});

const listaQuery = z.object({
  status: z.enum(['pendente', 'aprovada', 'rejeitada']).optional(),
  q: z.string().trim().max(100).optional(), lojaId: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0),
});

const statusBody = z.object({
  ids: z.array(texto(160)).min(1).max(1000), status: z.enum(['pendente', 'aprovada', 'rejeitada']),
  motivo: z.string().trim().max(500).optional(), por: z.string().trim().max(255).optional(),
});

export interface DependenciasOfertasCatalogo {
  repo: OfertasCatalogoMysql | undefined;
  apiKey: string | undefined;
  agora: () => Date;
  /** aceita também `Authorization: Bearer <sessão>` de um usuário admin (painel no site) */
  adminPorSessao?: ((req: FastifyRequest) => Promise<boolean>) | undefined;
}

/**
 * Fonte da verdade das ofertas (MySQL): importação do pacote da coleta, moderação e leitura pública.
 * `/api/admin/*` exige o header `x-api-key`; `/api/v2/*` é público e só devolve ofertas aprovadas e vigentes.
 */
export async function registrarRotasOfertasCatalogo(app: FastifyInstance, { repo, apiKey, agora, adminPorSessao }: DependenciasOfertasCatalogo) {
  const chave = apiKey ? sha(apiKey) : undefined;
  const exigirChave = (req: FastifyRequest) => {
    if (!chave) throw escritaDesabilitada();
    const enviada = req.headers['x-api-key'];
    if (typeof enviada !== 'string' || !timingSafeEqual(sha(enviada), chave)) throw naoAutorizado();
  };
  const banco = () => repo ?? (() => { throw indisponivel(); })();

  await app.register(async (admin) => {
    admin.addHook('onRequest', async (req) => {
      if (req.headers['x-api-key'] === undefined && adminPorSessao && (await adminPorSessao(req))) return;
      exigirChave(req);
    });

    /** A rotina de coleta manda o pacote do dia aqui. Idempotente: reenviar o mesmo pacote não duplica nada. */
    admin.post('/api/admin/importar', { bodyLimit: 25 * 1024 * 1024 }, async (req) => {
      const b = pacote.parse(req.body);
      return banco().importar(b as never, agora());
    });

    admin.get('/api/admin/ofertas', async (req) => banco().listarAdmin(listaQuery.parse(req.query)));

    /** Aprovar, rejeitar ou voltar para pendente (vários de uma vez). */
    admin.post('/api/admin/ofertas/status', async (req) => {
      const b = statusBody.parse(req.body);
      const alteradas = await banco().alterarStatus(b.ids, b.status, b.motivo, b.por ?? 'api-key', agora());
      return { alteradas, status: b.status };
    });

    admin.get('/api/admin/coletas', async (req) => ({ itens: await banco().coletas(z.coerce.number().int().min(1).max(200).default(30).parse((req.query as { limit?: string }).limit)) }));
  });

  const publico = (reply: { header: (k: string, v: string) => unknown }) => reply.header('cache-control', 'public, max-age=60');
  app.get('/api/v2/ofertas', async (_req, reply) => { publico(reply); return banco().ofertasPublicas(hojeEmSantos(agora())); });
  app.get('/api/v2/lojas', async (_req, reply) => { publico(reply); return banco().lojasPublicas(); });
  app.get('/api/v2/meta', async (_req, reply) => { publico(reply); return banco().meta(hojeEmSantos(agora())); });
}

