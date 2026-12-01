import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { criarApp } from '../src/app.js';
import type { Db } from '../src/data/db.js';
import { migrar } from '../src/data/migrations.js';
import type { CatalogoPostgres } from '../src/data/postgres.js';
import { CatalogoEmMemoria } from '../src/data/repository.js';
import { importarMercados, semearBanco } from '../src/data/seed-db.js';
import type { MercadoGeo } from '../src/domain/types.js';
import type { Origem, ResolvedorCep } from '../src/services/cep.js';
import { criarBancoDeTeste } from './banco.js';

const origem: Origem = {
  cep: '11060-470', logradouro: 'Rua Tolentino Filgueiras', bairro: 'Gonzaga', cidade: 'Santos', uf: 'SP',
  lat: -23.9647, lng: -46.3302, precisao: 'cep', fonte: 'teste',
};
const resolvedor: ResolvedorCep = { resolver: async () => origem };
const agora = () => new Date('2026-12-01T18:00:00Z');

let db: Db;
let pg: CatalogoPostgres;
const mem = new CatalogoEmMemoria();

beforeAll(async () => { ({ db, repo: pg } = await criarBancoDeTeste()); });
afterAll(async () => { await db.fechar(); });

describe('Postgres devolve o mesmo que o repositório em memória (seed)', () => {
  it('mercados de demonstração', async () => expect(await pg.mercados()).toEqual(await mem.mercados()));
  it('mercados com localização', async () => expect(await pg.mercadosGeo()).toEqual(await mem.mercadosGeo()));
  it('ofertas', async () => expect(await pg.ofertas()).toEqual(await mem.ofertas()));
  it('catálogo no formato do front', async () => expect(await pg.catalogo()).toEqual(await mem.catalogo()));
  it('mercado e oferta por id', async () => {
    expect(await pg.mercado('boa-vizinhanca')).toEqual(await mem.mercado('boa-vizinhanca'));
    expect(await pg.oferta('arroz-bv')).toEqual(await mem.oferta('arroz-bv'));
    expect(await pg.mercado('nao-existe')).toBeUndefined();
    expect(await pg.mercado('osm-n1')).toBeUndefined(); // só os mercados de demonstração são "mercado" do front
  });
  it('proximidade por caixa e ofertas por mercado', async () => {
    const a = await pg.mercadosGeoProximos(origem, 1500);
    const b = await mem.mercadosGeoProximos(origem, 1500);
    expect(a.map((m) => m.id)).toEqual(b.map((m) => m.id));
    expect(a.length).toBeGreaterThan(4);
    expect(await pg.ofertasDosMercados(['boa-vizinhanca', 'dona-cida'])).toEqual(await mem.ofertasDosMercados(['boa-vizinhanca', 'dona-cida']));
    expect(await pg.ofertasDosMercados([])).toEqual([]);
  });
});

describe('migrations e seed', () => {
  it('são idempotentes', async () => {
    expect(await migrar(db)).toEqual([]);
    const antes = (await pg.mercadosGeo()).length;
    await semearBanco(db);
    expect((await pg.mercadosGeo()).length).toBe(antes);
    expect((await pg.ofertas()).length).toBe((await mem.ofertas()).length);
  });

  it('reimportar o OSM atualiza mercados não verificados, mas respeita os verificados', async () => {
    const base = (await pg.mercadosGeo()).find((m) => m.origem === 'osm')!;
    const outro = (await pg.mercadosGeo()).filter((m) => m.origem === 'osm')[1]!;
    await db.query('UPDATE mercados SET verificado = true, nome = $2 WHERE id = $1', [outro.id, 'Nome confirmado']);

    const novo: MercadoGeo = { ...base, nome: 'Nome novo do OSM' };
    await importarMercados(db, [novo, { ...outro, nome: 'Nome do OSM' }]);

    const lista = await pg.mercadosGeo();
    expect(lista.find((m) => m.id === base.id)!.nome).toBe('Nome novo do OSM');
    expect(lista.find((m) => m.id === outro.id)!.nome).toBe('Nome confirmado');
  });
});

describe('API usando Postgres', () => {
  let apiPg: FastifyInstance;
  let apiMem: FastifyInstance;
  beforeAll(async () => {
    const { repo } = await criarBancoDeTeste();
    apiPg = await criarApp({ repo, resolvedorCep: resolvedor, agora });
    apiMem = await criarApp({ resolvedorCep: resolvedor, agora });
  });

  const urls = [
    '/api/ofertas?q=cafe',
    '/api/ofertas?categoria=limpeza&ateM=500&abertoAgora=true',
    '/api/ofertas/arroz-bv',
    '/api/mercados?categoria=hortifruti',
    '/api/mercados/boa-vizinhanca',
    '/api/busca?q=arroz',
    '/api/catalogo',
    '/api/mercados/proximos?cep=11060470&incluirFicticios=true&raioM=2000&limit=50',
    '/api/mercados/proximos?cep=11060470&raioM=5000&q=carrefour&limit=50',
    '/api/mercados/proximos?cep=11060470&incluirFicticios=true&comOfertas=true&apenasVigentes=true&categoria=limpeza',
  ];
  it.each(urls)('GET %s é igual nos dois repositórios', async (url) => {
    const [a, b] = await Promise.all([apiPg.inject({ method: 'GET', url }), apiMem.inject({ method: 'GET', url })]);
    expect(a.statusCode).toBe(200);
    expect(a.json()).toEqual(b.json());
  });

  it('lista de compras é igual nos dois repositórios', async () => {
    const payload = { itens: ['arroz', 'banana', 'detergente'] };
    const [a, b] = await Promise.all([
      apiPg.inject({ method: 'POST', url: '/api/lista/melhores-ofertas', payload }),
      apiMem.inject({ method: 'POST', url: '/api/lista/melhores-ofertas', payload }),
    ]);
    expect(a.json()).toEqual(b.json());
  });
});
