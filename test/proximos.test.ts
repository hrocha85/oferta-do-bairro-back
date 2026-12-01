import { beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { criarApp } from '../src/app.js';
import { criarResolvedorCep, type Origem, type ResolvedorCep } from '../src/services/cep.js';

/** CEP 11060-470 (Gonzaga): é a partir dele que os mercados de demonstração foram posicionados. */
const origemGonzaga: Origem = {
  cep: '11060-470', logradouro: 'Rua Tolentino Filgueiras', bairro: 'Gonzaga', cidade: 'Santos', uf: 'SP',
  lat: -23.9647, lng: -46.3302, precisao: 'cep', fonte: 'teste',
};
const resolvedorFixo: ResolvedorCep = { resolver: async () => origemGonzaga };

// terça-feira 01/12/2026, 15:00 em Santos
const agora = () => new Date('2026-12-01T18:00:00Z');

let app: FastifyInstance;
beforeAll(async () => { app = await criarApp({ resolvedorCep: resolvedorFixo, agora }); });

const get = async (url: string, a: FastifyInstance = app) => {
  const r = await a.inject({ method: 'GET', url });
  return { status: r.statusCode, body: r.json() };
};
type Item = { mercado: { id: string; origem: string; ficticio: boolean; abertoAgora: boolean | null; horarioOsm?: string }; distanciaM: number; totalOfertas: number; ofertas: { id: string }[] };
const soSeed = (itens: Item[]) => itens.filter((i) => i.mercado.origem === 'seed');

describe('GET /api/mercados/proximos', () => {
  it('devolve origem, mercados ordenados pela distância calculada e ofertas', async () => {
    const { status, body } = await get('/api/mercados/proximos?cep=11060470&incluirFicticios=true&raioM=1000&limit=50');
    expect(status).toBe(200);
    expect(body.origem).toMatchObject({ cep: '11060-470', bairro: 'Gonzaga', precisao: 'cep' });
    const seed = soSeed(body.itens);
    expect(seed.map((i) => i.mercado.id)).toEqual(['boa-vizinhanca', 'pe-de-fruta', 'dona-cida', 'tres-irmaos']);
    [350, 600, 800, 950].forEach((esperado, i) => expect(Math.abs(seed[i]!.distanciaM - esperado)).toBeLessThan(15));
    expect(seed[0]!.totalOfertas).toBe(8);
    expect(seed[0]!.ofertas.length).toBe(8);
    const todas = body.itens.map((i: Item) => i.distanciaM);
    expect(todas).toEqual([...todas].sort((a: number, b: number) => a - b));
  });

  it('respeita o raio', async () => {
    const { body } = await get('/api/mercados/proximos?cep=11060470&incluirFicticios=true&raioM=700&limit=50');
    expect(soSeed(body.itens).map((i) => i.mercado.id)).toEqual(['boa-vizinhanca', 'pe-de-fruta']);
    body.itens.forEach((i: Item) => expect(i.distanciaM).toBeLessThanOrEqual(700));
  });

  it('esconde os mercados de demonstração por padrão e informa a atribuição do OSM', async () => {
    const { body } = await get('/api/mercados/proximos?cep=11060470&raioM=2000&limit=50');
    expect(body.itens.length).toBeGreaterThan(0);
    body.itens.forEach((i: Item) => { expect(i.mercado.ficticio).toBe(false); expect(i.mercado.origem).toBe('osm'); });
    expect(body.atribuicoes[0]).toContain('OpenStreetMap');
  });

  it('não vaza campos internos do horário e calcula "aberto agora" quando dá', async () => {
    const { body } = await get('/api/mercados/proximos?cep=11060470&raioM=5000&limit=50');
    body.itens.forEach((i: Item) => expect(i.mercado).not.toHaveProperty('horarioOsm'));
    const comHorario = body.itens.filter((i: Item) => i.mercado.abertoAgora !== null);
    expect(comHorario.length).toBeGreaterThan(0);
  });

  it('comOfertas=true mantém só mercados com ofertas', async () => {
    const { body } = await get('/api/mercados/proximos?cep=11060470&incluirFicticios=true&comOfertas=true&raioM=2000&limit=50');
    expect(body.itens.map((i: Item) => i.mercado.id).sort()).toEqual(['boa-vizinhanca', 'dona-cida', 'pe-de-fruta', 'tres-irmaos']);
  });

  it('filtra ofertas e mercados por categoria', async () => {
    const { body } = await get('/api/mercados/proximos?cep=11060470&incluirFicticios=true&raioM=2000&categoria=limpeza&limit=50');
    expect(body.itens.map((i: Item) => i.mercado.id)).toEqual(['boa-vizinhanca', 'tres-irmaos']);
    const bv = body.itens[0] as Item;
    expect(bv.ofertas.map((o) => o.id).sort()).toEqual(['detergente-bv', 'sabao-bv']);
  });

  it('busca por texto na oferta (q=arroz) traz só os mercados com a oferta', async () => {
    const { body } = await get('/api/mercados/proximos?cep=11060470&incluirFicticios=true&raioM=2000&q=arroz&limit=50');
    expect(body.itens.map((i: Item) => i.mercado.id)).toEqual(['boa-vizinhanca', 'dona-cida']);
    body.itens.forEach((i: Item) => expect(i.totalOfertas).toBe(1));
  });

  it('busca por nome de mercado (q=carrefour) acha o cadastro mesmo sem ofertas', async () => {
    const { body } = await get('/api/mercados/proximos?cep=11060470&raioM=10000&q=carrefour&limit=50');
    expect(body.itens.length).toBeGreaterThan(0);
    body.itens.forEach((i: Item & { mercado: { nome: string } }) => { expect(i.mercado.nome.toLowerCase()).toContain('carrefour'); expect(i.totalOfertas).toBe(0); });
  });

  it('abertoAgora=true só traz mercados sabidamente abertos', async () => {
    const { body } = await get('/api/mercados/proximos?cep=11060470&incluirFicticios=true&raioM=2000&abertoAgora=true&limit=50');
    expect(body.itens.every((i: Item) => i.mercado.abertoAgora === true)).toBe(true);
    expect(body.itens.map((i: Item) => i.mercado.id)).not.toContain('tres-irmaos'); // fechado no seed
    expect(body.itens.map((i: Item) => i.mercado.id)).toContain('boa-vizinhanca');
  });

  it('apenasVigentes descarta ofertas vencidas', async () => {
    // "hoje" nos testes é 01/12; as ofertas do seed vencem entre 27/11 e 02/12
    const { body } = await get('/api/mercados/proximos?cep=11060470&incluirFicticios=true&raioM=2000&comOfertas=true&apenasVigentes=true&limit=50');
    const ids = body.itens.flatMap((i: Item) => i.ofertas.map((o) => o.id));
    expect(ids).toContain('sabao-bv'); // validade 02/12
    expect(ids).not.toContain('tomate-bv'); // validade 28/11
  });

  it('limit corta a lista, mas total continua sendo o de mercados que casam', async () => {
    const { body } = await get('/api/mercados/proximos?cep=11060470&raioM=5000&limit=3');
    expect(body.itens.length).toBe(3);
    expect(body.total).toBeGreaterThan(3);
  });

  it('valida parâmetros: sem cep, raio fora do limite', async () => {
    expect((await get('/api/mercados/proximos')).status).toBe(400);
    expect((await get('/api/mercados/proximos?cep=11060470&raioM=50')).status).toBe(400);
    expect((await get('/api/mercados/proximos?cep=11060470&raioM=999999')).status).toBe(400);
  });
});

describe('erros de CEP (resolvedor real, sem rede)', () => {
  let real: FastifyInstance;
  const fetchFalso = (async (url: string | URL | Request) => {
    const u = String(url);
    if (u.includes('viacep') && u.includes('11099999')) return new Response(JSON.stringify({ erro: 'true' }), { status: 200 });
    throw new Error('rede indisponível');
  }) as typeof fetch;

  beforeAll(async () => {
    real = await criarApp({ resolvedorCep: criarResolvedorCep({ fetch: fetchFalso, intervaloNominatimMs: 0, timeoutMs: 200 }), agora });
  });

  it('400 para CEP malformado', async () => {
    const r = await get('/api/mercados/proximos?cep=123', real);
    expect(r.status).toBe(400);
    expect(r.body.codigo).toBe('CEP_INVALIDO');
  });

  it('422 para CEP fora de Santos', async () => {
    const r = await get('/api/mercados/proximos?cep=01310-100', real);
    expect(r.status).toBe(422);
    expect(r.body.codigo).toBe('FORA_DA_REGIAO');
  });

  it('404 para CEP que não existe', async () => {
    const r = await get('/api/cep/11099-999', real);
    expect(r.status).toBe(404);
    expect(r.body.codigo).toBe('CEP_NAO_ENCONTRADO');
  });

  it('503 quando os provedores estão fora do ar', async () => {
    const r = await get('/api/cep/11060-470', real);
    expect(r.status).toBe(503);
    expect(r.body.codigo).toBe('PROVEDOR_INDISPONIVEL');
  });
});

describe('GET /api/cep/:cep', () => {
  it('devolve endereço e coordenada', async () => {
    const { status, body } = await get('/api/cep/11060-470');
    expect(status).toBe(200);
    expect(body).toMatchObject({ bairro: 'Gonzaga', cidade: 'Santos', precisao: 'cep' });
  });
});
