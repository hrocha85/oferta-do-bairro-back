import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { CatalogoRepository } from '../data/repository.js';
import { buscarMercados, buscarOfertas, economia, melhorOferta, paraView } from '../domain/busca.js';
import { semVencidas } from '../domain/vigencia.js';
import { buscarProximos } from '../domain/proximidade.js';
import { CATEGORIAS } from '../domain/types.js';
import type { ResolvedorCep } from '../services/cep.js';

const bool = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1');
const num = z.coerce.number().finite();
const categoria = z.enum(CATEGORIAS);

const ofertasQuery = z.object({
  q: z.string().trim().max(100).optional(),
  categoria: categoria.optional(),
  mercadoId: z.string().optional(),
  ateM: num.nonnegative().optional(),
  abertoAgora: bool.optional(),
  precoMin: num.nonnegative().optional(),
  precoMax: num.nonnegative().optional(),
  abaixoDaMedia: bool.optional(),
  destaque: bool.optional(),
  ordenar: z.enum(['relevancia', 'distancia', 'preco', 'confirmacoes', 'economia']).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const mercadosQuery = z.object({
  q: z.string().trim().max(100).optional(),
  categoria: categoria.optional(),
  ateM: num.nonnegative().optional(),
  abertoAgora: bool.optional(),
  comOfertas: bool.optional(),
});

const buscaQuery = z.object({
  q: z.string().trim().min(1).max(100),
  limit: z.coerce.number().int().min(1).max(20).default(5),
});

const listaBody = z.object({ itens: z.array(z.string().trim().min(1).max(100)).min(1).max(100) });

/** Remove chaves `undefined` (exigência do exactOptionalPropertyTypes-style de filtros). */
const limpar = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

const proximosQuery = z.object({
  cep: z.string().trim().min(1, 'informe o CEP'),
  raioM: z.coerce.number().int().min(100).max(10_000).default(2000),
  comOfertas: bool.optional(),
  categoria: categoria.optional(),
  q: z.string().trim().max(100).optional(),
  abertoAgora: bool.optional(),
  apenasVigentes: bool.optional(),
  incluirFicticios: bool.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export interface DependenciasApi {
  resolvedorCep: ResolvedorCep;
  /** relógio injetável (testes) */
  agora?: () => Date;
  /** onde os dados ficam (aparece em /health): memoria, postgres ou mysql */
  banco?: string;
  /** `SELECT 1` no banco: se falhar (ou passar de 3 s), /health responde 503 */
  pingBanco?: () => Promise<unknown>;
}

export async function registrarRotas(app: FastifyInstance, repo: CatalogoRepository, { resolvedorCep, agora = () => new Date(), banco = 'memoria', pingBanco }: DependenciasApi) {
  /** Vivo + banco respondendo. Sem `pingBanco` (memória/testes) só informa o armazenamento. */
  app.get('/health', async (_req, reply) => {
    void reply.header('cache-control', 'no-store');
    if (!pingBanco) return { status: 'ok', banco };
    const t0 = Date.now();
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([pingBanco(), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('timeout')), 3000); })]);
      return { status: 'ok', banco, bancoOk: true, bancoMs: Date.now() - t0 };
    } catch (e) {
      app.log.error({ err: e }, 'health: banco não respondeu');
      return reply.code(503).send({ status: 'erro', banco, bancoOk: false, bancoMs: Date.now() - t0 });
    } finally {
      if (timer) clearTimeout(timer);
    }
  });

  /** CEP → endereço + coordenada (só Santos/SP). Útil para o front mostrar "Gonzaga, Santos" e a precisão. */
  app.get<{ Params: { cep: string } }>('/api/cep/:cep', async (req) => resolvedorCep.resolver(req.params.cep));

  /** Ofertas que ainda valem: as cadastradas pela API com `validadeAte` vencida somem de todas as buscas. */
  const ofertasVigentes = async () => semVencidas(await repo.ofertas(), agora());

  /**
   * Mercados perto de um CEP de Santos, com cadastro e ofertas. A distância é calculada a partir do CEP
   * informado. `origem.precisao` indica se a coordenada é do CEP ou só do bairro.
   */
  app.get('/api/mercados/proximos', async (req) => {
    const { cep, ...resto } = proximosQuery.parse(req.query);
    const origem = await resolvedorCep.resolver(cep);
    const filtro = limpar(resto);
    const mercados = await repo.mercadosGeoProximos(origem, filtro.raioM);
    const ofertas = semVencidas(await repo.ofertasDosMercados(mercados.map((m) => m.id)), agora());
    const r = buscarProximos(mercados, ofertas, origem, { ...filtro, agora: agora() });
    const temOsm = r.itens.some((i) => i.mercado.origem === 'osm');
    return {
      origem,
      raioM: filtro.raioM,
      total: r.total,
      itens: r.itens,
      ...(temOsm ? { atribuicoes: ['Dados de mercados © OpenStreetMap contributors (ODbL), ainda não verificados pelos mercados.'] } : {}),
    };
  });

  /** Mesmo formato do `Catalogo` do front: permite trocar o mock por esta API sem mexer nas telas. */
  app.get('/api/catalogo', async () => {
    const c = await repo.catalogo();
    // lojas de demonstração (fictícias) e as ofertas delas não saem para o público
    const reais = c.mercados.filter((m) => !(m as { ficticio?: boolean }).ficticio);
    const ids = new Set(reais.map((m) => m.id));
    return { ...c, mercados: reais, ofertas: c.ofertas.filter((o) => ids.has(o.mercadoId)) };
  });

  app.get('/api/ofertas', async (req) => {
    const f = limpar(ofertasQuery.parse(req.query));
    return buscarOfertas(await ofertasVigentes(), await repo.mercados(), f);
  });

  app.get<{ Params: { id: string } }>('/api/ofertas/:id', async (req, reply) => {
    const o = await repo.oferta(req.params.id);
    const m = o && (await repo.mercado(o.mercadoId));
    if (!o || !m) return reply.code(404).send({ erro: 'Oferta não encontrada' });
    return paraView(o, m);
  });

  app.get('/api/mercados', async (req) => {
    const f = limpar(mercadosQuery.parse(req.query));
    return buscarMercados(await repo.mercados(), await ofertasVigentes(), f);
  });

  app.get<{ Params: { id: string } }>('/api/mercados/:id', async (req, reply) => {
    const m = await repo.mercado(req.params.id);
    if (!m) {
      // mercado real (OSM/cadastro): não tem o formato antigo do front; devolve cadastro + ofertas com economia
      const g = await repo.mercadoGeo(req.params.id);
      if (!g) return reply.code(404).send({ erro: 'Mercado não encontrado' });
      const { horarioOsm: _h, abertoAgora: _a, ...publico } = g;
      const ofertas = semVencidas(await repo.ofertasDosMercados([g.id]), agora());
      return { mercado: publico, ofertas: ofertas.map((o) => ({ ...o, economia: economia(o) })).sort((a, b) => a.preco - b.preco) };
    }
    const { itens } = buscarOfertas(await ofertasVigentes(), await repo.mercados(), { mercadoId: m.id, limit: 100 });
    return { mercado: m, ofertas: itens };
  });

  /** Busca unificada (barra de busca): ofertas e mercados juntos. */
  app.get('/api/busca', async (req) => {
    const { q, limit } = buscaQuery.parse(req.query);
    const [mercados, ofertas] = [await repo.mercados(), await ofertasVigentes()];
    return {
      q,
      ofertas: buscarOfertas(ofertas, mercados, { q, limit }).itens,
      mercados: buscarMercados(mercados, ofertas, { q }).itens.slice(0, limit),
    };
  });

  /** Lista de compras: melhor preço por item. */
  app.post('/api/lista/melhores-ofertas', async (req) => {
    const { itens } = listaBody.parse(req.body);
    const mercados = await repo.mercados();
    const porId = new Map(mercados.map((m) => [m.id, m]));
    const ofertas = (await ofertasVigentes()).filter((o) => porId.has(o.mercadoId));
    const resultado = itens.map((texto) => {
      const { melhor, candidatas } = melhorOferta(texto, ofertas);
      const view = (o: (typeof candidatas)[number]) => {
        const m = porId.get(o.mercadoId);
        return m ? paraView(o, m) : undefined;
      };
      return { item: texto, melhor: melhor && view(melhor), candidatas: candidatas.map(view).filter(Boolean) };
    });
    const total = resultado.reduce((s, r) => s + (r.melhor?.preco ?? 0), 0);
    return { itens: resultado, totalEstimado: Math.round(total * 100) / 100 };
  });
}
