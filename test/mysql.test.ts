import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { criarApp } from '../src/app.js';
import { CatalogoMysql } from '../src/data/mysql/catalogo.js';
import { ehUrlMysql, type DbMy } from '../src/data/mysql/conexao.js';
import { migrarMysql, MIGRATIONS_MYSQL } from '../src/data/mysql/migrations.js';
import { importarMercadosMysql, semearBancoMysql, semearSeVazio } from '../src/data/mysql/seed.js';
import { CatalogoEmMemoria } from '../src/data/repository.js';
import type { Origem, ResolvedorCep } from '../src/services/cep.js';
import { criarBancoMysqlDeTeste, temMysql } from './banco-mysql.js';

describe('URL do banco', () => {
  it('reconhece mysql:// e mysql2:// e não confunde com Postgres', () => {
    expect(ehUrlMysql('mysql://u:p@localhost:3306/db')).toBe(true);
    expect(ehUrlMysql('MYSQL2://u:p@h/db')).toBe(true);
    expect(ehUrlMysql('postgres://u:p@h/db')).toBe(false);
    expect(ehUrlMysql(undefined)).toBe(false);
  });

  it('migrations têm ids únicos e em ordem', () => {
    const ids = MIGRATIONS_MYSQL.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(ids);
  });
});

const origem: Origem = {
  cep: '11060-470', logradouro: 'Rua Tolentino Filgueiras', bairro: 'Gonzaga', cidade: 'Santos', uf: 'SP',
  lat: -23.9647, lng: -46.3302, precisao: 'cep', fonte: 'teste',
};
const resolvedor: ResolvedorCep = { resolver: async () => origem };
const agora = () => new Date('2026-12-01T18:00:00Z');

describe.skipIf(!temMysql)('MySQL devolve o mesmo que o repositório em memória (seed)', () => {
  let db: DbMy;
  let my: CatalogoMysql;
  let fechar: () => Promise<void>;
  const mem = new CatalogoEmMemoria();
  beforeAll(async () => { ({ db, repo: my, fechar } = await criarBancoMysqlDeTeste()); });
  afterAll(async () => { await fechar(); });

  it('mercados de demonstração', async () => expect(await my.mercados()).toEqual(await mem.mercados()));
  it('mercados com localização', async () => expect(await my.mercadosGeo()).toEqual(await mem.mercadosGeo()));
  it('ofertas', async () => expect(await my.ofertas()).toEqual(await mem.ofertas()));
  it('catálogo no formato do front', async () => expect(await my.catalogo()).toEqual(await mem.catalogo()));
  it('mercado e oferta por id', async () => {
    expect(await my.mercado('boa-vizinhanca')).toEqual(await mem.mercado('boa-vizinhanca'));
    expect(await my.oferta('arroz-bv')).toEqual(await mem.oferta('arroz-bv'));
    expect(await my.mercado('nao-existe')).toBeUndefined();
    expect(await my.mercado('osm-n1')).toBeUndefined();
  });
  it('proximidade por caixa e ofertas por mercado', async () => {
    const a = await my.mercadosGeoProximos(origem, 1500);
    const b = await mem.mercadosGeoProximos(origem, 1500);
    expect(a.map((m) => m.id)).toEqual(b.map((m) => m.id));
    expect(a.length).toBeGreaterThan(4);
    expect(await my.ofertasDosMercados(['boa-vizinhanca', 'dona-cida'])).toEqual(await mem.ofertasDosMercados(['boa-vizinhanca', 'dona-cida']));
    expect(await my.ofertasDosMercados([])).toEqual([]);
  });

  it('migrations e seed são idempotentes e o seed automático só roda com a tabela vazia', async () => {
    expect(await migrarMysql(db)).toEqual([]);
    const antes = (await my.mercadosGeo()).length;
    await semearBancoMysql(db);
    expect((await my.mercadosGeo()).length).toBe(antes);
    expect((await my.ofertas()).length).toBe((await mem.ofertas()).length);
    expect(await semearSeVazio(db)).toBeUndefined();
  });

  it('reimportar o OSM atualiza mercados não verificados, mas respeita os verificados', async () => {
    const osm = (await my.mercadosGeo()).filter((m) => m.origem === 'osm');
    const base = osm[0]!;
    const outro = osm[1]!;
    await db.run('UPDATE mercados SET verificado = 1, nome = ? WHERE id = ?', ['Nome confirmado', outro.id]);
    await importarMercadosMysql(db, [{ ...base, nome: 'Nome novo do OSM' }, { ...outro, nome: 'Nome do OSM' }]);
    const lista = await my.mercadosGeo();
    expect(lista.find((m) => m.id === base.id)!.nome).toBe('Nome novo do OSM');
    expect(lista.find((m) => m.id === outro.id)!.nome).toBe('Nome confirmado');
  });
});

describe.skipIf(!temMysql)('API usando MySQL', () => {
  let apiMy: FastifyInstance;
  let apiMem: FastifyInstance;
  let fechar: () => Promise<void>;
  beforeAll(async () => {
    const b = await criarBancoMysqlDeTeste();
    fechar = b.fechar;
    apiMy = await criarApp({ repo: b.repo, resolvedorCep: resolvedor, agora });
    apiMem = await criarApp({ resolvedorCep: resolvedor, agora });
  });
  afterAll(async () => { await fechar(); });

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
    const [a, b] = await Promise.all([apiMy.inject({ method: 'GET', url }), apiMem.inject({ method: 'GET', url })]);
    expect(a.statusCode).toBe(200);
    expect(a.json()).toEqual(b.json());
  });

  it('lista de compras é igual nos dois repositórios', async () => {
    const payload = { itens: ['arroz', 'banana', 'detergente'] };
    const [a, b] = await Promise.all([
      apiMy.inject({ method: 'POST', url: '/api/lista/melhores-ofertas', payload }),
      apiMem.inject({ method: 'POST', url: '/api/lista/melhores-ofertas', payload }),
    ]);
    expect(a.json()).toEqual(b.json());
  });
});
