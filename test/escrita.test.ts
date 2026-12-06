import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { criarApp } from '../src/app.js';
import { CatalogoEmMemoria, type CatalogoRepository } from '../src/data/repository.js';
import { calcularMediaBairro } from '../src/domain/preco.js';
import { interpretarValidade, vencida } from '../src/domain/vigencia.js';
import type { Origem, ResolvedorCep } from '../src/services/cep.js';
import { criarBancoDeTeste } from './banco.js';
import { criarBancoMysqlDeTeste, temMysql } from './banco-mysql.js';

const CHAVE = 'chave-de-teste-123';
const origem: Origem = {
  cep: '11060-470', logradouro: 'Rua Tolentino Filgueiras', bairro: 'Gonzaga', cidade: 'Santos', uf: 'SP',
  lat: -23.9647, lng: -46.3302, precisao: 'cep', fonte: 'teste',
};
const resolvedor: ResolvedorCep = { resolver: async () => origem };

describe('regras puras', () => {
  it('interpretarValidade aceita AAAA-MM-DD e dd/mm e rejeita datas que não existem', () => {
    expect(interpretarValidade('2026-12-05')).toEqual({ validade: '05/12', validadeAte: '2026-12-05' });
    expect(interpretarValidade('5/12')).toEqual({ validade: '05/12' });
    expect(interpretarValidade('29/02')).toEqual({ validade: '29/02' });
    expect(interpretarValidade('31/02')).toBeUndefined();
    expect(interpretarValidade('2026-02-30')).toBeUndefined();
    expect(interpretarValidade('amanhã')).toBeUndefined();
  });

  it('oferta vence ao fim do dia de validadeAte, no fuso de Santos', () => {
    const o = { validadeAte: '2026-12-05' };
    expect(vencida(o, new Date('2026-12-05T23:00:00-03:00'))).toBe(false);
    expect(vencida(o, new Date('2026-12-06T00:30:00-03:00'))).toBe(true);
    expect(vencida({}, new Date('2030-01-01T00:00:00Z'))).toBe(false);
  });

  it('média do bairro: histórico (3+), senão a informada, senão o próprio preço', () => {
    expect(calcularMediaBairro([8, 9, 10], 20, 12)).toEqual({ valor: 9, origem: 'historico' });
    expect(calcularMediaBairro([8, 9], 20, 12)).toEqual({ valor: 20, origem: 'informada' });
    expect(calcularMediaBairro([], undefined, 12)).toEqual({ valor: 12, origem: 'preco' });
  });
});

describe('escrita desabilitada sem API_KEY', () => {
  it('responde 503 e as consultas continuam públicas', async () => {
    const app = await criarApp({ resolvedorCep: resolvedor });
    const r = await app.inject({ method: 'POST', url: '/api/ofertas', payload: {} });
    expect(r.statusCode).toBe(503);
    expect(r.json().codigo).toBe('ESCRITA_DESABILITADA');
    expect((await app.inject({ method: 'GET', url: '/api/ofertas' })).statusCode).toBe(200);
  });
});

const implementacoes: Array<[string, () => Promise<{ repo: CatalogoRepository; fechar: () => Promise<void> }>]> = [
  ['memória', async () => ({ repo: new CatalogoEmMemoria(), fechar: async () => {} })],
  ['postgres', async () => { const { db, repo } = await criarBancoDeTeste(); return { repo, fechar: () => db.fechar() }; }],
  // MySQL/MariaDB real: só com MYSQL_TEST_URL (no CI o job sobe um MariaDB)
  ...(temMysql ? [['mysql', async () => { const { repo, fechar } = await criarBancoMysqlDeTeste(); return { repo, fechar }; }] as (typeof implementacoes)[number]] : []),
];

describe.each(implementacoes)('cadastro de mercados e ofertas (%s)', (_nome, criar) => {
  let app: FastifyInstance;
  let repo: CatalogoRepository;
  let fechar: () => Promise<void>;
  let agora = new Date('2026-12-01T18:00:00Z');

  beforeAll(async () => {
    ({ repo, fechar } = await criar());
    app = await criarApp({ repo, resolvedorCep: resolvedor, agora: () => agora, apiKey: CHAVE });
  });
  afterAll(async () => { await fechar(); });

  const chamar = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object, chave: string | null = CHAVE) =>
    app.inject({ method, url, ...(payload ? { payload } : {}), headers: chave ? { 'x-api-key': chave } : {} });
  const proximos = async (extra = '') => (await chamar('GET', `/api/mercados/proximos?cep=11060470&raioM=2000&limit=50${extra}`, undefined, null)).json();

  const novoMercado = { nome: 'Zeta Mercadinho de Teste', endereco: 'Av. Ana Costa, 100 - Gonzaga - Santos - SP', lat: -23.9655, lng: -46.3305, horario: '08:00-20:00', contato: { whatsapp: '13999990000' } };
  let mercadoId = '';
  const ids: Record<string, string> = {};

  describe('controle de acesso', () => {
    it('sem chave ou com chave errada: 401', async () => {
      expect((await chamar('POST', '/api/mercados', novoMercado, null)).statusCode).toBe(401);
      const r = await chamar('POST', '/api/mercados', novoMercado, 'outra-chave');
      expect(r.statusCode).toBe(401);
      expect(r.json().codigo).toBe('NAO_AUTORIZADO');
      expect((await chamar('DELETE', '/api/ofertas/x', undefined, null)).statusCode).toBe(401);
    });

    it('liberta o CORS dos métodos de escrita', async () => {
      const r = await app.inject({ method: 'OPTIONS', url: '/api/ofertas/x', headers: { origin: 'http://localhost:5173', 'access-control-request-method': 'PATCH' } });
      expect(r.headers['access-control-allow-methods']).toContain('PATCH');
    });
  });

  describe('mercados', () => {
    it('cria um mercado, que passa a aparecer na busca por CEP', async () => {
      const r = await chamar('POST', '/api/mercados', novoMercado);
      expect(r.statusCode).toBe(201);
      const m = r.json();
      expect(m).toMatchObject({ nome: novoMercado.nome, nomeCurto: novoMercado.nome, origem: 'cadastro', verificado: true, ficticio: false });
      expect(m.id).toMatch(/^zeta-mercadinho-de-teste-[0-9a-f]{6}$/);
      mercadoId = m.id;

      const lista = await proximos('&q=zeta');
      expect(lista.itens.map((i: { mercado: { id: string } }) => i.mercado.id)).toEqual([mercadoId]);
      expect(lista.itens[0].distanciaM).toBeLessThan(200);
      expect(lista.atribuicoes).toBeUndefined(); // não é dado do OSM
    });

    it('valida o corpo: fora de Santos, campos faltando, CEP inválido', async () => {
      expect((await chamar('POST', '/api/mercados', { ...novoMercado, lat: -23.5, lng: -46.6 })).statusCode).toBe(400); // São Paulo
      expect((await chamar('POST', '/api/mercados', { nome: 'x' })).statusCode).toBe(400);
      expect((await chamar('POST', '/api/mercados', { ...novoMercado, cep: '123' })).statusCode).toBe(400);
      const r = await chamar('POST', '/api/mercados', { ...novoMercado, nome: 'A' });
      expect(r.json().detalhes[0].campo).toBe('nome');
    });

    it('PATCH altera só o que foi enviado e formata o CEP', async () => {
      const r = await chamar('PATCH', `/api/mercados/${mercadoId}`, { cep: '11060470', bairro: 'Gonzaga', verificado: false });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ id: mercadoId, nome: novoMercado.nome, cep: '11060-470', bairro: 'Gonzaga', verificado: false });
    });

    it('PATCH: 404, corpo vazio, lat sem lng, mercado de demonstração', async () => {
      expect((await chamar('PATCH', '/api/mercados/nao-existe', { nome: 'Novo nome' })).statusCode).toBe(404);
      const vazio = await chamar('PATCH', `/api/mercados/${mercadoId}`, {});
      expect(vazio.statusCode).toBe(400);
      expect(vazio.json().codigo).toBe('SEM_ALTERACOES');
      expect((await chamar('PATCH', `/api/mercados/${mercadoId}`, { lat: -23.96 })).statusCode).toBe(400);
      const demo = await chamar('PATCH', '/api/mercados/boa-vizinhanca', { nome: 'Outro nome' });
      expect(demo.statusCode).toBe(409);
      expect(demo.json().codigo).toBe('MERCADO_DE_DEMONSTRACAO');
    });

    it('permite verificar um mercado importado do OSM', async () => {
      const osm = (await repo.mercadosGeo()).find((m) => m.origem === 'osm')!;
      const r = await chamar('PATCH', `/api/mercados/${osm.id}`, { verificado: true, horario: '07:00-22:00' });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ id: osm.id, verificado: true, horario: '07:00-22:00', origem: 'osm' });
    });
  });

  describe('ofertas', () => {
    it('cria oferta com validade AAAA-MM-DD e a média informada (sem histórico ainda)', async () => {
      const r = await chamar('POST', '/api/ofertas', { mercadoId, nome: 'Feijão Carioca 1 kg', preco: 8, mediaBairro: 10, categoria: 'mercearia', validade: '2026-12-05' });
      expect(r.statusCode).toBe(201);
      const { oferta, economia, mediaBairroOrigem } = r.json();
      expect(oferta).toMatchObject({ mercadoId, nome: 'Feijão Carioca 1 kg', preco: 8, mediaBairro: 10, fonte: 'Site', foto: 'comunidade', validade: '05/12', validadeAte: '2026-12-05', confirmacoes: 0 });
      expect(economia).toEqual({ valor: 2, percentual: 20 });
      expect(mediaBairroOrigem).toBe('informada');
      ids.feijao1 = oferta.id;
    });

    it('com 3+ preços do mesmo produto, a média passa a vir do histórico (ignora acento e caixa)', async () => {
      const mais = async (nome: string, preco: number) =>
        (await chamar('POST', '/api/ofertas', { mercadoId, nome, preco, mediaBairro: 99, categoria: 'mercearia' })).json();
      const b = await mais('FEIJAO carioca 1 kg', 9); // histórico: [8] -> ainda usa a informada
      expect(b.mediaBairroOrigem).toBe('informada');
      await mais('feijão carioca 1 kg', 10);
      const d = await mais('Feijão Carioca 1 kg', 12); // histórico: [8, 9, 10] -> média 9
      expect(d.mediaBairroOrigem).toBe('historico');
      expect(d.oferta.mediaBairro).toBe(9);
      expect(d.economia).toEqual({ valor: -3, percentual: -33 });
      ids.feijao4 = d.oferta.id;
    });

    it('a oferta aparece na busca por CEP, no mercado e na busca por texto', async () => {
      const lista = await proximos('&q=zeta&comOfertas=true');
      expect(lista.itens[0].totalOfertas).toBe(4);
      expect(lista.itens[0].ofertas[0].preco).toBe(8); // ordenadas por preço

      const detalhe = (await chamar('GET', `/api/mercados/${mercadoId}`, undefined, null)).json();
      expect(detalhe.mercado.id).toBe(mercadoId);
      expect(detalhe.mercado).not.toHaveProperty('horarioOsm');
      expect(detalhe.ofertas).toHaveLength(4);
      expect(detalhe.ofertas[0]).toHaveProperty('economia');
    });

    it('valida o corpo e as referências', async () => {
      const base = { mercadoId, nome: 'Arroz 5 kg', preco: 20, categoria: 'mercearia' };
      expect((await chamar('POST', '/api/ofertas', { ...base, mercadoId: 'nao-existe' })).statusCode).toBe(404);
      expect((await chamar('POST', '/api/ofertas', { ...base, preco: 19.999 })).statusCode).toBe(400);
      expect((await chamar('POST', '/api/ofertas', { ...base, preco: -1 })).statusCode).toBe(400);
      expect((await chamar('POST', '/api/ofertas', { ...base, categoria: 'brinquedos' })).statusCode).toBe(400);
      expect((await chamar('POST', '/api/ofertas', { ...base, validade: '31/02' })).statusCode).toBe(400);
      expect((await chamar('POST', '/api/ofertas', { ...base, fotoUrl: 'ftp://x/y.png' })).statusCode).toBe(400);
      const passada = await chamar('POST', '/api/ofertas', { ...base, validade: '2026-11-30' });
      expect(passada.statusCode).toBe(400);
      expect(passada.json().codigo).toBe('VALIDADE_NO_PASSADO');
    });

    it('PATCH: novo preço recalcula a média e registra no histórico; null apaga a validade', async () => {
      const r = await chamar('PATCH', `/api/ofertas/${ids.feijao1}`, { preco: 7.5, validade: null, destaque: true, fotoUrl: 'https://exemplo.com/feijao.jpg' });
      expect(r.statusCode).toBe(200);
      const { oferta, mediaBairroOrigem } = r.json();
      expect(oferta).toMatchObject({ preco: 7.5, destaque: true, fotoUrl: 'https://exemplo.com/feijao.jpg' });
      expect(oferta).not.toHaveProperty('validade');
      expect(oferta).not.toHaveProperty('validadeAte');
      expect(mediaBairroOrigem).toBe('historico'); // [8, 9, 10, 12] -> 9.75
      expect(oferta.mediaBairro).toBe(9.75);

      const media = await chamar('PATCH', `/api/ofertas/${ids.feijao1}`, { mediaBairro: 11 });
      expect(media.json().oferta.mediaBairro).toBe(11);
      expect((await chamar('PATCH', `/api/ofertas/${ids.feijao1}`, { fotoUrl: null })).json().oferta).not.toHaveProperty('fotoUrl');
    });

    it('PATCH: 404 e corpo vazio', async () => {
      expect((await chamar('PATCH', '/api/ofertas/nao-existe', { preco: 1 })).statusCode).toBe(404);
      expect((await chamar('PATCH', `/api/ofertas/${ids.feijao1}`, {})).statusCode).toBe(400);
    });

    it('confirmar soma 1 por chamada', async () => {
      await chamar('POST', `/api/ofertas/${ids.feijao4}/confirmar`);
      const r = await chamar('POST', `/api/ofertas/${ids.feijao4}/confirmar`);
      expect(r.json().oferta.confirmacoes).toBe(2);
      expect((await chamar('POST', '/api/ofertas/nao-existe/confirmar')).statusCode).toBe(404);
    });

    it('oferta vencida some das buscas quando o relógio passa da validade', async () => {
      const r = await chamar('POST', '/api/ofertas', { mercadoId, nome: 'Pão de forma relâmpago', preco: 5, categoria: 'mercearia', validade: '2026-12-02' });
      const id = r.json().oferta.id;
      const ver = async () => (await proximos('&q=relampago')).itens.flatMap((i: { ofertas: { id: string }[] }) => i.ofertas.map((o) => o.id));

      expect(await ver()).toContain(id);
      agora = new Date('2026-12-02T23:00:00-03:00'); // ainda é o dia da validade
      expect(await ver()).toContain(id);
      agora = new Date('2026-12-03T00:10:00-03:00');
      expect(await ver()).not.toContain(id);
      const detalhe = (await chamar('GET', `/api/mercados/${mercadoId}`, undefined, null)).json();
      expect(detalhe.ofertas.map((o: { id: string }) => o.id)).not.toContain(id);
      agora = new Date('2026-12-01T18:00:00Z');
    });

    it('DELETE remove e depois dá 404', async () => {
      expect((await chamar('DELETE', `/api/ofertas/${ids.feijao4}`)).statusCode).toBe(204);
      expect((await chamar('DELETE', `/api/ofertas/${ids.feijao4}`)).statusCode).toBe(404);
      expect(await repo.oferta(ids.feijao4!)).toBeUndefined();
    });
  });

  it('o que já existia continua igual: ofertas de demonstração e busca por CEP', async () => {
    const o = (await chamar('GET', '/api/ofertas/arroz-bv', undefined, null)).json();
    expect(o.economia).toEqual({ valor: 4, percentual: 15 });
    const demo = await proximos('&incluirFicticios=true&comOfertas=true');
    expect(demo.itens.map((i: { mercado: { id: string } }) => i.mercado.id)).toEqual(expect.arrayContaining(['boa-vizinhanca', 'pe-de-fruta', mercadoId]));
    // ofertas de mercados reais não vazam para o contrato antigo do front
    const catalogo = (await chamar('GET', '/api/catalogo', undefined, null)).json();
    expect(catalogo.ofertas.every((x: { mercadoId: string }) => x.mercadoId !== mercadoId)).toBe(true);
    expect(catalogo.mercados.map((m: { id: string }) => m.id)).not.toContain(mercadoId);
  });
});
