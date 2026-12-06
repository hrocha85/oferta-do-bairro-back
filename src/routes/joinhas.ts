import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { GeoJoinha, JoinhaRepository } from '../data/joinhas.js';
import { ErroApi } from '../domain/erros.js';
import { criarLimiteTaxa } from '../services/limiteTaxa.js';
import { avaliarProximidade, RAIO_PERTO_M_PADRAO } from '../services/proximidade.js';

const MAX_IDS = 200;
const ofertaId = z.string().trim().regex(/^[A-Za-z0-9._:~-]{1,120}$/, 'id de oferta inválido');
const deviceId = z.string().trim().uuid().transform((v) => v.toLowerCase());

const corpo = z.object({
  deviceId,
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  distanciaM: z.number().int().min(0).max(1_000_000).optional(),
  perto: z.boolean().optional(),
  precisaoM: z.number().min(0).max(100_000).transform((v) => Math.round(v)).optional(),
  /** loja da oferta: com ela e lat/lng o servidor calcula a distância e o "perto" (LP-41) */
  mercadoId: z.string().trim().min(1).max(120).optional(),
}).refine((b) => (b.lat === undefined) === (b.lng === undefined), { message: 'informe lat e lng juntos', path: ['lat'] });

const consultaLote = z.object({
  ids: z.string().min(1).transform((s) => [...new Set(s.split(',').map((x) => x.trim()).filter(Boolean))]).pipe(z.array(ofertaId).min(1).max(MAX_IDS)),
  deviceId: deviceId.optional(),
});

export interface OpcoesJoinhas {
  /** escritas permitidas por IP e por dispositivo a cada janela */
  limitePorIp?: number;
  limitePorDispositivo?: number;
  janelaMs?: number;
  agora?: () => number;
  /** usuário logado (Bearer), para ligar o joinha à conta */
  usuarioDe?: ((req: FastifyRequest) => Promise<{ id: string } | undefined>) | undefined;
  /** coordenadas da loja, para decidir o "perto" no servidor */
  geoMercado?: ((id: string) => Promise<{ lat: number; lng: number } | undefined>) | undefined;
  raioPertoM?: number;
}

const tooMany = () => new ErroApi(429, 'MUITAS_REQUISICOES', 'Muitas requisições. Tente de novo em instantes.');

/** Joinhas ("Valeu!") contados entre todos os usuários. Anônimo: o app manda um `deviceId` (uuid) guardado no aparelho. */
export async function registrarRotasJoinhas(app: FastifyInstance, joinhas: JoinhaRepository, o: OpcoesJoinhas = {}) {
  const janela = o.janelaMs ?? 60_000;
  const porIp = criarLimiteTaxa(o.limitePorIp ?? 120, janela, o.agora);
  const porDispositivo = criarLimiteTaxa(o.limitePorDispositivo ?? 30, janela, o.agora);

  const escrever = (acao: 'votar' | 'remover') => async (req: FastifyRequest<{ Params: { id: string } }>) => {
    const id = ofertaId.parse(req.params.id);
    // DELETE aceita o deviceId no corpo ou na query (alguns clientes não enviam corpo em DELETE)
    const entrada = (req.body ?? {}) as Record<string, unknown>;
    if (acao === 'remover' && entrada.deviceId === undefined) entrada.deviceId = (req.query as { deviceId?: string }).deviceId;
    const { deviceId: dev, ...geo }: { deviceId: string } & GeoJoinha = corpo.parse(entrada);
    if (!porIp(req.ip) || !porDispositivo(dev)) throw tooMany();
    if (acao === 'votar') {
      const usuario = await o.usuarioDe?.(req);
      if (usuario) geo.usuarioId = usuario.id;
      // com a loja conhecida, a distância e o "perto" do aparelho são ignorados e recalculados aqui
      if (geo.mercadoId && geo.lat !== undefined && geo.lng !== undefined && o.geoMercado) {
        const loja = await o.geoMercado(geo.mercadoId);
        if (loja) Object.assign(geo, avaliarProximidade({ lat: geo.lat, lng: geo.lng, precisaoM: geo.precisaoM }, loja, o.raioPertoM ?? RAIO_PERTO_M_PADRAO));
      }
    }
    const c = acao === 'votar' ? await joinhas.votar(id, dev, geo) : await joinhas.remover(id, dev);
    return { ofertaId: id, total: c.total, perto: c.perto, votou: acao === 'votar' };
  };

  app.post<{ Params: { id: string } }>('/api/ofertas/:id/joinha', escrever('votar'));
  app.delete<{ Params: { id: string } }>('/api/ofertas/:id/joinha', escrever('remover'));

  app.get<{ Params: { id: string }; Querystring: { deviceId?: string } }>('/api/ofertas/:id/joinha', async (req) => {
    const id = ofertaId.parse(req.params.id);
    const dev = deviceId.optional().parse(req.query.deviceId);
    const c = (await joinhas.contar([id])).get(id) ?? { total: 0, perto: 0 };
    const votou = dev ? (await joinhas.votadosPor(dev, [id])).has(id) : false;
    return { ofertaId: id, total: c.total, perto: c.perto, votou };
  });

  /** Contagens em lote: `GET /api/joinhas?ids=a,b,c&deviceId=<uuid>` */
  app.get('/api/joinhas', async (req) => {
    const { ids, deviceId: dev } = consultaLote.parse(req.query);
    const contagens = await joinhas.contar(ids);
    const meus = dev ? await joinhas.votadosPor(dev, ids) : new Set<string>();
    return {
      itens: Object.fromEntries(ids.map((id) => [id, contagens.get(id)?.total ?? 0])),
      perto: Object.fromEntries(ids.map((id) => [id, contagens.get(id)?.perto ?? 0])),
      meus: ids.filter((id) => meus.has(id)),
    };
  });
}
