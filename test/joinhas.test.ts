import { afterAll, describe, expect, it } from 'vitest';
import { criarApp } from '../src/app.js';
import { JoinhasEmMemoria, JoinhasPostgres, type JoinhaRepository } from '../src/data/joinhas.js';
import { criarLimiteTaxa } from '../src/services/limiteTaxa.js';
import { criarBancoDeTeste } from './banco.js';
import { criarBancoMysqlDeTeste, temMysql } from './banco-mysql.js';
import { JoinhasMysql } from '../src/data/mysql/joinhas.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';

describe('limite de taxa', () => {
  it('bloqueia depois do máximo e libera na janela seguinte', () => {
    let t = 0;
    const ok = criarLimiteTaxa(2, 1000, () => t);
    expect([ok('x'), ok('x'), ok('x'), ok('y')]).toEqual([true, true, false, true]);
    t = 1001;
    expect(ok('x')).toBe(true);
  });
});

const impls: Array<[string, () => Promise<{ repo: JoinhaRepository; fechar: () => Promise<void> }>]> = [
  ['memória', async () => ({ repo: new JoinhasEmMemoria(), fechar: async () => {} })],
  ['postgres', async () => { const { db } = await criarBancoDeTeste({ semear: false }); return { repo: new JoinhasPostgres(db), fechar: () => db.fechar() }; }],
  ...(temMysql ? [['mysql', async () => { const { db, fechar } = await criarBancoMysqlDeTeste({ semear: false }); return { repo: new JoinhasMysql(db), fechar }; }] as (typeof impls)[number]] : []),
];

describe.each(impls)('joinhas (%s)', (_n, criar) => {
  const pronto = criar();
  afterAll(async () => (await pronto).fechar());
  const app = async (limites = {}) => criarApp({ joinhas: (await pronto).repo, limitesJoinha: limites });

  it('POST é idempotente por dispositivo e soma entre dispositivos', async () => {
    const a = await app();
    const post = (id: string, deviceId: string, extra = {}) => a.inject({ method: 'POST', url: `/api/ofertas/${id}/joinha`, payload: { deviceId, ...extra } });
    expect((await post('of-1', A)).json()).toMatchObject({ total: 1, votou: true });
    expect((await post('of-1', A)).json().total).toBe(1);
    expect((await post('of-1', B)).json().total).toBe(2);
    expect((await post('of-2', A)).json().total).toBe(1);
  });

  it('DELETE remove só o voto do dispositivo (corpo ou query) e também é idempotente', async () => {
    const a = await app();
    await a.inject({ method: 'POST', url: '/api/ofertas/of-3/joinha', payload: { deviceId: A } });
    await a.inject({ method: 'POST', url: '/api/ofertas/of-3/joinha', payload: { deviceId: B } });
    const d1 = await a.inject({ method: 'DELETE', url: '/api/ofertas/of-3/joinha', payload: { deviceId: A } });
    expect(d1.json()).toMatchObject({ total: 1, votou: false });
    expect((await a.inject({ method: 'DELETE', url: `/api/ofertas/of-3/joinha?deviceId=${A}` })).json().total).toBe(1);
    expect((await a.inject({ method: 'DELETE', url: `/api/ofertas/of-3/joinha?deviceId=${B}` })).json().total).toBe(0);
    expect((await a.inject({ method: 'DELETE', url: `/api/ofertas/nunca/joinha?deviceId=${B}` })).json().total).toBe(0);
  });

  it('GET em lote devolve contagens (0 para ofertas sem joinha) e os votos do dispositivo', async () => {
    const a = await app();
    await a.inject({ method: 'POST', url: '/api/ofertas/lote-1/joinha', payload: { deviceId: A } });
    await a.inject({ method: 'POST', url: '/api/ofertas/lote-1/joinha', payload: { deviceId: B } });
    await a.inject({ method: 'POST', url: '/api/ofertas/lote-2/joinha', payload: { deviceId: B } });
    const r = await a.inject({ method: 'GET', url: `/api/joinhas?ids=lote-1,lote-2,lote-3,lote-1&deviceId=${A}` });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ itens: { 'lote-1': 2, 'lote-2': 1, 'lote-3': 0 }, perto: { 'lote-1': 0, 'lote-2': 0, 'lote-3': 0 }, meus: ['lote-1'] });
    const um = await a.inject({ method: 'GET', url: `/api/ofertas/lote-1/joinha?deviceId=${B}` });
    expect(um.json()).toEqual({ ofertaId: 'lote-1', total: 2, perto: 0, votou: true });
    expect((await a.inject({ method: 'GET', url: '/api/ofertas/lote-9/joinha' })).json()).toMatchObject({ total: 0, votou: false });
  });

  it('guarda a proximidade (perto/distância) e conta os joinhas "perto"', async () => {
    const a = await app();
    await a.inject({ method: 'POST', url: '/api/ofertas/geo-1/joinha', payload: { deviceId: A, lat: -23.96, lng: -46.33, distanciaM: 40, perto: true } });
    await a.inject({ method: 'POST', url: '/api/ofertas/geo-1/joinha', payload: { deviceId: B, perto: false } });
    // repetir sem geo não apaga o "perto"
    const r = await a.inject({ method: 'POST', url: '/api/ofertas/geo-1/joinha', payload: { deviceId: A } });
    expect(r.json()).toMatchObject({ total: 2, perto: 1 });
  });

  it('valida entrada: deviceId, id da oferta, lat sem lng, ids demais', async () => {
    const a = await app();
    const post = (url: string, payload: unknown) => a.inject({ method: 'POST', url, payload: payload as object });
    expect((await post('/api/ofertas/x/joinha', {})).statusCode).toBe(400);
    expect((await post('/api/ofertas/x/joinha', { deviceId: 'nao-e-uuid' })).statusCode).toBe(400);
    expect((await post('/api/ofertas/x/joinha', { deviceId: A, lat: 1 })).statusCode).toBe(400);
    expect((await post('/api/ofertas/x%20y%3B/joinha', { deviceId: A })).statusCode).toBe(400);
    expect((await a.inject({ method: 'GET', url: '/api/joinhas' })).statusCode).toBe(400);
    const muitos = Array.from({ length: 201 }, (_, i) => `o${i}`).join(',');
    expect((await a.inject({ method: 'GET', url: `/api/joinhas?ids=${muitos}` })).statusCode).toBe(400);
  });

  it('limita escritas por dispositivo e por IP (429) sem afetar a leitura', async () => {
    const a = await app({ limitePorDispositivo: 2, limitePorIp: 4, agora: () => 0 });
    const post = (deviceId: string) => a.inject({ method: 'POST', url: '/api/ofertas/rl/joinha', payload: { deviceId } });
    expect([(await post(C)).statusCode, (await post(C)).statusCode, (await post(C)).statusCode]).toEqual([200, 200, 429]);
    expect((await post(A)).statusCode).toBe(200);
    expect((await post(B)).statusCode).toBe(429); // 4º pedido do mesmo IP passou; este é o 5º
    expect((await a.inject({ method: 'GET', url: '/api/joinhas?ids=rl' })).statusCode).toBe(200);
  });
});
