import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { CatalogoRepository, PatchMercado, PatchOferta } from '../data/repository.js';
import { economia } from '../domain/busca.js';
import { ErroApi, escritaDesabilitada, mercadoDeDemonstracao, naoAutorizado, naoEncontrado } from '../domain/erros.js';
import { dentroDeSantos } from '../domain/geo.js';
import { calcularMediaBairro, JANELA_MEDIA_DIAS, type OrigemMedia } from '../domain/preco.js';
import { norm } from '../domain/texto.js';
import { CATEGORIAS, type MercadoGeo, type Oferta } from '../domain/types.js';
import { hojeEmSantos, interpretarValidade } from '../domain/vigencia.js';

const sha = (s: string) => createHash('sha256').update(s).digest();
const slug = (s: string) => norm(s).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'item';
const novoId = (base: string) => `${slug(base)}-${randomUUID().slice(0, 6)}`;

const duasCasas = (n: number) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;
const preco = z.number().positive().max(100_000).refine(duasCasas, 'use no máximo 2 casas decimais');
const texto = (min: number, max: number) => z.string().trim().min(min).max(max);

const contato = z.object({
  whatsapp: texto(1, 30).optional(),
  telefone: texto(1, 30).optional(),
  instagram: texto(1, 60).optional(),
  site: z.string().trim().url().max(200).optional(),
});

const cep = z.string().trim().regex(/^\d{5}-?\d{3}$/, 'CEP inválido (use 8 dígitos)').transform((v) => `${v.replace('-', '').slice(0, 5)}-${v.replace('-', '').slice(5)}`);
const lat = z.number().min(-90).max(90);
const lng = z.number().min(-180).max(180);
const validade = z.string().trim().refine((v) => interpretarValidade(v) !== undefined, 'use AAAA-MM-DD ou dd/mm (data existente)');

const mercadoBody = z.object({
  nome: texto(2, 120),
  nomeCurto: texto(1, 40).optional(),
  endereco: texto(3, 200),
  bairro: texto(1, 80).optional(),
  cep: cep.optional(),
  lat,
  lng,
  horario: z.string().trim().max(120).default(''),
  horarioOsm: texto(1, 200).optional(),
  contato: contato.default({}),
  tipo: texto(1, 40).optional(),
  verificado: z.boolean().default(true),
}).refine((m) => dentroDeSantos(m), { message: 'coordenadas fora de Santos/SP', path: ['lat'] });

const mercadoPatch = z.object({
  nome: texto(2, 120), nomeCurto: texto(1, 40), endereco: texto(3, 200), bairro: texto(1, 80), cep,
  lat, lng, horario: z.string().trim().max(120), horarioOsm: texto(1, 200), contato, tipo: texto(1, 40), verificado: z.boolean(),
}).partial()
  .refine((m) => (m.lat === undefined) === (m.lng === undefined), { message: 'informe lat e lng juntos', path: ['lat'] })
  .refine((m) => m.lat === undefined || m.lng === undefined || dentroDeSantos({ lat: m.lat, lng: m.lng }), { message: 'coordenadas fora de Santos/SP', path: ['lat'] });

const fotoUrl = z.string().trim().url().max(500).refine((u) => /^https?:\/\//i.test(u), 'use http(s)');

const ofertaBody = z.object({
  mercadoId: texto(1, 80),
  nome: texto(2, 120),
  preco,
  mediaBairro: preco.optional(),
  categoria: z.enum(CATEGORIAS),
  fonte: z.enum(['Instagram', 'Site', 'Comunidade']).default('Site'),
  foto: z.enum(['ia', 'comunidade']).default('comunidade'),
  fotoUrl: fotoUrl.optional(),
  validade: validade.optional(),
  destaque: z.boolean().optional(),
});

const ofertaPatch = z.object({
  nome: texto(2, 120), preco, mediaBairro: preco, categoria: z.enum(CATEGORIAS),
  fonte: z.enum(['Instagram', 'Site', 'Comunidade']), foto: z.enum(['ia', 'comunidade']), destaque: z.boolean(),
  fotoUrl: fotoUrl.nullable(), validade: validade.nullable(),
}).partial();

const idParam = z.object({ id: texto(1, 80) });

/** Remove campos `undefined` e garante que sobrou algo para alterar. */
function alteracoes<T extends object>(o: T): T {
  const limpo = Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
  if (!Object.keys(limpo).length) throw new ErroApi(400, 'SEM_ALTERACOES', 'Informe ao menos um campo para alterar.');
  return limpo;
}

const comEconomia = (o: Oferta, extra: object = {}) => ({ oferta: o, economia: economia(o), ...extra });

export interface DependenciasEscrita {
  /** sem chave a escrita fica desligada (503) */
  apiKey: string | undefined;
  agora: () => Date;
}

/**
 * Endpoints de cadastro. Ficam num plugin isolado para que o controle de acesso (header `x-api-key`)
 * valha só para eles; as consultas continuam públicas.
 */
export async function registrarRotasEscrita(app: FastifyInstance, repo: CatalogoRepository, { apiKey, agora }: DependenciasEscrita) {
  const chaveEsperada = apiKey ? sha(apiKey) : undefined;

  app.register(async (escrita) => {
    escrita.addHook('onRequest', async (req: FastifyRequest) => {
      if (!chaveEsperada) throw escritaDesabilitada();
      const enviada = req.headers['x-api-key'];
      if (typeof enviada !== 'string' || !timingSafeEqual(sha(enviada), chaveEsperada)) throw naoAutorizado();
    });

    // ---------- mercados ----------

    escrita.post('/api/mercados', async (req, reply) => {
      const b = mercadoBody.parse(req.body);
      const mercado: MercadoGeo = {
        id: novoId(b.nomeCurto ?? b.nome),
        nome: b.nome,
        nomeCurto: b.nomeCurto ?? b.nome,
        endereco: b.endereco,
        ...(b.bairro ? { bairro: b.bairro } : {}),
        ...(b.cep ? { cep: b.cep } : {}),
        lat: b.lat,
        lng: b.lng,
        horario: b.horario,
        ...(b.horarioOsm ? { horarioOsm: b.horarioOsm } : {}),
        contato: b.contato,
        ...(b.tipo ? { tipo: b.tipo } : {}),
        origem: 'cadastro',
        verificado: b.verificado,
        ficticio: false,
      };
      return reply.code(201).send(await repo.criarMercado(mercado));
    });

    escrita.patch('/api/mercados/:id', async (req) => {
      const { id } = idParam.parse(req.params);
      const patch = alteracoes(mercadoPatch.parse(req.body)) as PatchMercado;
      const atual = await repo.mercadoGeo(id);
      if (!atual) throw naoEncontrado('Mercado');
      if (atual.origem === 'seed') throw mercadoDeDemonstracao();
      const novo = await repo.atualizarMercado(id, patch);
      if (!novo) throw naoEncontrado('Mercado');
      return novo;
    });

    // ---------- ofertas ----------

    /** Média do bairro: histórico de preços do produto (últimos 30 dias) ou, sem amostras, o valor informado. */
    async function mediaDoBairro(nome: string, valor: number, informada: number | undefined): Promise<{ valor: number; origem: OrigemMedia }> {
      const desde = new Date(agora().getTime() - JANELA_MEDIA_DIAS * 86_400_000);
      return calcularMediaBairro(await repo.precosRecentes(norm(nome), desde), informada, valor);
    }

    escrita.post('/api/ofertas', async (req, reply) => {
      const b = ofertaBody.parse(req.body);
      if (!(await repo.mercadoGeo(b.mercadoId))) throw naoEncontrado('Mercado');

      const v = b.validade !== undefined ? interpretarValidade(b.validade) : undefined;
      if (v?.validadeAte && v.validadeAte < hojeEmSantos(agora())) throw new ErroApi(400, 'VALIDADE_NO_PASSADO', 'A validade já passou.');

      const media = await mediaDoBairro(b.nome, b.preco, b.mediaBairro);
      const oferta: Oferta = {
        id: novoId(b.nome),
        mercadoId: b.mercadoId,
        nome: b.nome,
        preco: b.preco,
        mediaBairro: media.valor,
        categoria: b.categoria,
        foto: b.foto,
        ...(b.fotoUrl ? { fotoUrl: b.fotoUrl } : {}),
        fonte: b.fonte,
        ...(v ? { validade: v.validade } : {}),
        ...(v?.validadeAte ? { validadeAte: v.validadeAte } : {}),
        confirmacoes: 0,
        ...(b.destaque !== undefined ? { destaque: b.destaque } : {}),
      };
      const criada = await repo.criarOferta(oferta, agora());
      return reply.code(201).send(comEconomia(criada, { mediaBairroOrigem: media.origem }));
    });

    escrita.patch('/api/ofertas/:id', async (req) => {
      const { id } = idParam.parse(req.params);
      const b = alteracoes(ofertaPatch.parse(req.body));
      const atual = await repo.oferta(id);
      if (!atual) throw naoEncontrado('Oferta');

      const patch: PatchOferta = { ...b };
      if (b.validade !== undefined) {
        // validade nula apaga; texto vira "dd/mm" (+ vencimento completo quando veio com ano)
        const v = b.validade === null ? undefined : interpretarValidade(b.validade);
        if (v?.validadeAte && v.validadeAte < hojeEmSantos(agora())) throw new ErroApi(400, 'VALIDADE_NO_PASSADO', 'A validade já passou.');
        patch.validade = v?.validade ?? null;
        patch.validadeAte = v?.validadeAte ?? null;
      }

      let origemMedia: OrigemMedia | undefined;
      if (b.preco !== undefined && b.mediaBairro === undefined) {
        const media = await mediaDoBairro(b.nome ?? atual.nome, b.preco, atual.mediaBairro);
        patch.mediaBairro = media.valor;
        origemMedia = media.origem;
      }

      const nova = await repo.atualizarOferta(id, patch, agora());
      if (!nova) throw naoEncontrado('Oferta');
      return comEconomia(nova, origemMedia ? { mediaBairroOrigem: origemMedia } : {});
    });

    escrita.delete('/api/ofertas/:id', async (req, reply) => {
      const { id } = idParam.parse(req.params);
      if (!(await repo.removerOferta(id))) throw naoEncontrado('Oferta');
      return reply.code(204).send();
    });

    escrita.post('/api/ofertas/:id/confirmar', async (req) => {
      const { id } = idParam.parse(req.params);
      const o = await repo.confirmarOferta(id);
      if (!o) throw naoEncontrado('Oferta');
      return comEconomia(o);
    });
  });
}