import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { CatalogoRepository } from '../data/repository.js';
import { buscarMercados, buscarOfertas, melhorOferta, paraView } from '../domain/busca.js';
import { CATEGORIAS } from '../domain/types.js';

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

export async function registrarRotas(app: FastifyInstance, repo: CatalogoRepository) {
  app.get('/health', async () => ({ status: 'ok' }));

  /** Mesmo formato do `Catalogo` do front: permite trocar o mock por esta API sem mexer nas telas. */
  app.get('/api/catalogo', async () => repo.catalogo());

  app.get('/api/ofertas', async (req) => {
    const f = limpar(ofertasQuery.parse(req.query));
    return buscarOfertas(repo.ofertas(), repo.mercados(), f);
  });

  app.get<{ Params: { id: string } }>('/api/ofertas/:id', async (req, reply) => {
    const o = repo.oferta(req.params.id);
    const m = o && repo.mercado(o.mercadoId);
    if (!o || !m) return reply.code(404).send({ erro: 'Oferta não encontrada' });
    return paraView(o, m);
  });

  app.get('/api/mercados', async (req) => {
    const f = limpar(mercadosQuery.parse(req.query));
    return buscarMercados(repo.mercados(), repo.ofertas(), f);
  });

  app.get<{ Params: { id: string } }>('/api/mercados/:id', async (req, reply) => {
    const m = repo.mercado(req.params.id);
    if (!m) return reply.code(404).send({ erro: 'Mercado não encontrado' });
    const { itens } = buscarOfertas(repo.ofertas(), repo.mercados(), { mercadoId: m.id, limit: 100 });
    return { mercado: m, ofertas: itens };
  });

  /** Busca unificada (barra de busca): ofertas e mercados juntos. */
  app.get('/api/busca', async (req) => {
    const { q, limit } = buscaQuery.parse(req.query);
    return {
      q,
      ofertas: buscarOfertas(repo.ofertas(), repo.mercados(), { q, limit }).itens,
      mercados: buscarMercados(repo.mercados(), repo.ofertas(), { q }).itens.slice(0, limit),
    };
  });

  /** Lista de compras: melhor preço por item. */
  app.post('/api/lista/melhores-ofertas', async (req) => {
    const { itens } = listaBody.parse(req.body);
    const resultado = itens.map((texto) => {
      const { melhor, candidatas } = melhorOferta(texto, repo.ofertas());
      const view = (o: (typeof candidatas)[number]) => {
        const m = repo.mercado(o.mercadoId);
        return m ? paraView(o, m) : undefined;
      };
      return { item: texto, melhor: melhor && view(melhor), candidatas: candidatas.map(view).filter(Boolean) };
    });
    const total = resultado.reduce((s, r) => s + (r.melhor?.preco ?? 0), 0);
    return { itens: resultado, totalEstimado: Math.round(total * 100) / 100 };
  });
}
