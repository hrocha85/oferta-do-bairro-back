import { beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { criarApp } from '../src/app.js';

let app: FastifyInstance;
beforeAll(async () => { app = await criarApp(); });

const get = async (url: string) => {
  const r = await app.inject({ method: 'GET', url });
  return { status: r.statusCode, body: r.json() };
};

describe('busca de ofertas', () => {
  it('ignora acentos e casa por prefixo', async () => {
    const { body } = await get('/api/ofertas?q=cafe');
    expect(body.total).toBe(2);
    expect(body.itens.every((o: { nome: string }) => /caf/i.test(o.nome))).toBe(true);
  });

  it('busca também pelo nome do mercado', async () => {
    const { body } = await get('/api/ofertas?q=dona%20cida');
    expect(body.itens.every((o: { mercadoId: string }) => o.mercadoId === 'dona-cida')).toBe(true);
    expect(body.total).toBeGreaterThan(0);
  });

  it('filtra por categoria, distância e aberto agora', async () => {
    const { body } = await get('/api/ofertas?categoria=limpeza&ateM=500&abertoAgora=true');
    expect(body.itens.map((o: { id: string }) => o.id).sort()).toEqual(['detergente-bv', 'sabao-bv']);
  });

  it('ordena por preço e calcula economia', async () => {
    const { body } = await get('/api/ofertas?categoria=hortifruti&ordenar=preco');
    const precos = body.itens.map((o: { preco: number }) => o.preco);
    expect(precos).toEqual([...precos].sort((a, b) => a - b));
    const arroz = (await get('/api/ofertas/arroz-bv')).body;
    expect(arroz.economia).toEqual({ valor: 4, percentual: 15 });
  });

  it('pagina', async () => {
    const { body } = await get('/api/ofertas?limit=3&offset=2');
    expect(body.itens).toHaveLength(3);
    expect(body.limit).toBe(3);
    expect(body.total).toBeGreaterThan(3);
  });

  it('rejeita parâmetros inválidos com 400', async () => {
    expect((await get('/api/ofertas?categoria=xyz')).status).toBe(400);
    expect((await get('/api/ofertas?ateM=abc')).status).toBe(400);
  });
});

describe('mercados', () => {
  it('lista só os com ofertas no filtro, mais perto primeiro', async () => {
    const { body } = await get('/api/mercados?categoria=hortifruti');
    expect(body.itens.map((i: { mercado: { id: string } }) => i.mercado.id)).toEqual(['boa-vizinhanca', 'pe-de-fruta']);
  });

  it('filtra abertos agora', async () => {
    const { body } = await get('/api/mercados?abertoAgora=true');
    expect(body.itens.some((i: { mercado: { id: string } }) => i.mercado.id === 'tres-irmaos')).toBe(false);
  });

  it('404 para mercado inexistente', async () => {
    expect((await get('/api/mercados/nao-existe')).status).toBe(404);
  });
});

describe('busca unificada e lista de compras', () => {
  it('retorna ofertas e mercados', async () => {
    const { body } = await get('/api/busca?q=arroz');
    expect(body.ofertas.length).toBe(2);
    expect(body.mercados.length).toBe(2);
  });

  it('acha o menor preço para itens da lista', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/lista/melhores-ofertas', payload: { itens: ['arroz', 'banana'] } });
    const body = r.json();
    expect(body.itens[0].melhor.id).toBe('arroz-bv');
    expect(body.itens[1].melhor.id).toBe('banana-pf');
    expect(body.totalEstimado).toBe(26.89);
  });
});

describe('catálogo', () => {
  it('expõe o mesmo formato do front', async () => {
    const { body } = await get('/api/catalogo');
    expect(Object.keys(body)).toEqual(expect.arrayContaining(['mercados', 'ofertas', 'comentarios', 'avaliacoes', 'niveis', 'conquistas', 'pontos', 'usuario']));
  });
});
