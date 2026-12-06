import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { criarApp } from '../src/app.js';
import { chaveProduto, OfertasCatalogoMysql } from '../src/data/mysql/ofertasCatalogo.js';
import type { DbMy } from '../src/data/mysql/conexao.js';
import { criarBancoMysqlDeTeste, temMysql } from './banco-mysql.js';

const CHAVE = 'chave-de-teste-123';
const H = { 'x-api-key': CHAVE };

describe('chaveProduto', () => {
  it('normaliza marca e nome (acento, caixa, pontuação)', () => {
    expect(chaveProduto('Café Pilão 500 g', 'Pilão')).toBe('pilao::cafe-pilao-500-g');
    expect(chaveProduto('Arroz', null)).toBe('::arroz');
  });
});

describe('sem MySQL as rotas novas respondem 503 (e a chave continua exigida)', () => {
  it('503 SEM_BANCO com chave e 401 sem chave', async () => {
    const app = await criarApp({ apiKey: CHAVE });
    expect((await app.inject({ method: 'GET', url: '/api/admin/ofertas', headers: H })).json().codigo).toBe('SEM_BANCO');
    expect((await app.inject({ method: 'GET', url: '/api/admin/ofertas' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/v2/ofertas' })).statusCode).toBe(503);
  });

  it('sem API_KEY no servidor o admin fica desligado (503 ESCRITA_DESABILITADA)', async () => {
    const app = await criarApp({});
    expect((await app.inject({ method: 'POST', url: '/api/admin/importar', payload: {} })).json().codigo).toBe('ESCRITA_DESABILITADA');
  });
});

const lojas = [
  { id: 'loja-a', nome: 'Loja A Santos', nomeCurto: 'Loja A', lat: -23.93, lng: -46.36, endereco: 'Rua A, 1 – Santos', horario: 'Seg–Sáb 07:00–22:00', contato: { telefone: '(13) 3000-0000' }, cidadeIbge: '3548500', ficticio: false, rede: 'Rede A', precisaoCoordenada: 'oficial', fonteEndereco: 'https://exemplo.com/a' },
  { id: 'loja-b', nome: 'Loja B São Vicente', nomeCurto: 'Loja B', lat: -23.96, lng: -46.39, endereco: 'Rua B, 2 – São Vicente', horario: '', contato: {}, cidadeIbge: '3551009', ficticio: false, rede: 'Rede A', precisaoCoordenada: 'oficial', fonteEndereco: 'x' },
];
const ofertaBase = (id: string, extra: object = {}) => ({
  id, mercadoIds: ['loja-a', 'loja-b'], nome: `Produto ${id} 1 kg`, preco: 8.9, precoDe: null, mediaBairro: 8.9, categoria: 'mercearia', foto: 'ia',
  fonte: 'Site', fonteUrl: 'https://exemplo.com/encarte', validade: '07/12', validadeInicio: '2026-12-01', validadeFim: '2026-12-07',
  confirmacoes: 0, unidade: '1 kg', marca: 'Marca', observacao: null, confianca: 'alta', origem: 'rede-a', ...extra,
});

describe.skipIf(!temMysql)('fonte da verdade (MySQL)', () => {
  let app: FastifyInstance;
  let db: DbMy;
  let fechar: () => Promise<void>;
  let agora = new Date('2026-12-05T20:00:00Z');
  const importar = (payload: object, headers: Record<string, string> = H) => app.inject({ method: 'POST', url: '/api/admin/importar', headers, payload });

  beforeAll(async () => {
    const b = await criarBancoMysqlDeTeste({ semear: false });
    db = b.db;
    fechar = b.fechar;
    app = await criarApp({ repo: b.repo, apiKey: CHAVE, ofertasCatalogo: new OfertasCatalogoMysql(db), agora: () => agora });
  });
  afterAll(async () => { await fechar(); });

  it('exige a chave e valida o pacote', async () => {
    expect((await importar({ referencia: 'x', ofertas: [] }, {})).statusCode).toBe(401);
    expect((await importar({ referencia: 'x', ofertas: [] }, { 'x-api-key': 'errada' })).statusCode).toBe(401);
    expect((await importar({ referencia: 'x', ofertas: [{ id: 'a' }] })).statusCode).toBe(400);
    expect((await importar({ referencia: 'x', ofertas: [ofertaBase('o', { validadeFim: '2026-02-30' })] })).statusCode).toBe(400);
    expect((await importar({ referencia: 'x', ofertas: [ofertaBase('o', { preco: -1 })] })).statusCode).toBe(400);
  });

  it('importa lojas e ofertas novas como pendentes, com log da coleta', async () => {
    const r = await importar({ referencia: '2026-12-05', origem: 'teste', lojas, ofertas: [ofertaBase('o1'), ofertaBase('o2', { mercadoIds: ['loja-a'], nome: 'Outro 2 kg' }), ofertaBase('sem-loja', { mercadoIds: ['nao-existe'] })] });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ lojas: 2, recebidas: 3, novas: 2, atualizadas: 0, semMudanca: 0, aprovadasAuto: 0 });
    expect(r.json().ignoradas).toEqual([{ id: 'sem-loja', motivo: 'nenhuma loja conhecida (nao-existe)' }]);

    const lista = (await app.inject({ method: 'GET', url: '/api/admin/ofertas?status=pendente', headers: H })).json();
    expect(lista.total).toBe(2);
    expect(lista.porStatus).toEqual({ pendente: 2, aprovada: 0, rejeitada: 0 });
    expect(lista.itens.find((i: { id: string }) => i.id === 'o1')).toMatchObject({ mercadoIds: ['loja-a', 'loja-b'], status: 'pendente', preco: 8.9, validadeFim: '2026-12-07' });
    // nada é público antes de aprovar
    expect((await app.inject({ method: 'GET', url: '/api/v2/ofertas' })).json()).toEqual([]);

    const coletas = (await app.inject({ method: 'GET', url: '/api/admin/coletas', headers: H })).json().itens;
    expect(coletas[0]).toMatchObject({ referencia: '2026-12-05', origem: 'teste', lojasRecebidas: 2, ofertasRecebidas: 3, novas: 2, ignoradas: 1 });
  });

  it('reimportar o mesmo pacote é idempotente; preço novo atualiza, guarda histórico e mantém o status', async () => {
    const igual = await importar({ referencia: '2026-12-05', lojas, ofertas: [ofertaBase('o1'), ofertaBase('o2', { mercadoIds: ['loja-a'], nome: 'Outro 2 kg' })] });
    expect(igual.json()).toMatchObject({ novas: 0, atualizadas: 0, semMudanca: 2 });

    await app.inject({ method: 'POST', url: '/api/admin/ofertas/status', headers: H, payload: { ids: ['o1'], status: 'aprovada' } });
    agora = new Date('2026-12-06T12:00:00Z');
    const mudou = await importar({ referencia: '2026-12-06', ofertas: [ofertaBase('o1', { preco: 7.5, precoDe: 9.9 })] });
    expect(mudou.json()).toMatchObject({ novas: 0, atualizadas: 1, precoMudou: 1 });
    const [o1] = (await app.inject({ method: 'GET', url: '/api/admin/ofertas?q=o1', headers: H })).json().itens;
    expect(o1).toMatchObject({ id: 'o1', status: 'aprovada', preco: 7.5, precoDe: 9.9, revisadoPor: 'api-key' });
    const historico = await db.query<{ preco: number }>('SELECT preco FROM ofertas_catalogo_precos WHERE oferta_id = ? ORDER BY id', ['o1']);
    expect(historico.map((h) => Number(h.preco))).toEqual([8.9, 7.5]);
  });

  it('produtos acumulam: a mesma marca+nome em ofertas diferentes usa um produto só', async () => {
    await importar({ referencia: '2026-12-06', ofertas: [ofertaBase('o3', { nome: 'Produto o1 1 kg', mercadoIds: ['loja-b'] })] });
    const n = (await db.query<{ n: number | string }>("SELECT COUNT(DISTINCT produto_id) AS n FROM ofertas_catalogo WHERE id IN ('o1', 'o3')"))[0]!.n;
    expect(Number(n)).toBe(1);
  });

  it('aprovar/rejeitar muda a visibilidade pública; leitura pública no formato de public/dados', async () => {
    agora = new Date('2026-12-06T12:00:00Z');
    await app.inject({ method: 'POST', url: '/api/admin/ofertas/status', headers: H, payload: { ids: ['o2', 'o3'], status: 'aprovada', por: 'hrocha85@gmail.com' } });
    const pub = (await app.inject({ method: 'GET', url: '/api/v2/ofertas' })).json();
    expect(pub.map((o: { id: string }) => o.id)).toEqual(['o1', 'o2', 'o3']);
    expect(pub[0]).toMatchObject({
      id: 'o1', mercadoIds: ['loja-a', 'loja-b'], nome: 'Produto o1 1 kg', preco: 7.5, precoDe: 9.9, mediaBairro: 8.9, categoria: 'mercearia',
      fonte: 'Site', validade: '07/12', validadeInicio: '2026-12-01', validadeFim: '2026-12-07', confirmacoes: 0, unidade: '1 kg', marca: 'Marca',
      confianca: 'alta', origem: 'rede-a', observacao: null,
    });
    expect(pub[0].coletadoEm).toBeTruthy();

    const rej = await app.inject({ method: 'POST', url: '/api/admin/ofertas/status', headers: H, payload: { ids: ['o2'], status: 'rejeitada', motivo: 'preço errado' } });
    expect(rej.json()).toEqual({ alteradas: 1, status: 'rejeitada' });
    expect((await app.inject({ method: 'GET', url: '/api/v2/ofertas' })).json().map((o: { id: string }) => o.id)).toEqual(['o1', 'o3']);
    const [o2] = (await app.inject({ method: 'GET', url: '/api/admin/ofertas?status=rejeitada', headers: H })).json().itens;
    expect(o2).toMatchObject({ id: 'o2', motivoRejeicao: 'preço errado', status: 'rejeitada' });
  });

  it('oferta vencida some da leitura pública (fuso de Santos)', async () => {
    agora = new Date('2026-12-08T12:00:00Z');
    expect((await app.inject({ method: 'GET', url: '/api/v2/ofertas' })).json()).toEqual([]);
    agora = new Date('2026-12-07T23:00:00-03:00');
    expect((await app.inject({ method: 'GET', url: '/api/v2/ofertas' })).json()).toHaveLength(2);
  });

  it('lojas e meta públicas', async () => {
    const l = (await app.inject({ method: 'GET', url: '/api/v2/lojas' })).json();
    expect(l.map((x: { id: string }) => x.id)).toEqual(['loja-a', 'loja-b']);
    expect(l[0]).toMatchObject({ id: 'loja-a', nomeCurto: 'Loja A', cidadeIbge: '3548500', ficticio: false, rede: 'Rede A', contato: { telefone: '(13) 3000-0000' } });
    const m = (await app.inject({ method: 'GET', url: '/api/v2/meta' })).json();
    expect(m).toMatchObject({ lojas: 2, ofertasUnicas: 2 });
    expect(new Date(m.atualizadoEm).toISOString()).toBe(m.atualizadoEm);
  });

  it('autoAprovar só vale para ofertas novas (não reabre o que foi rejeitado)', async () => {
    const r = await importar({ referencia: 'inicial', autoAprovar: true, ofertas: [ofertaBase('o2', { mercadoIds: ['loja-a'], nome: 'Outro 2 kg' }), ofertaBase('o4', { mercadoIds: ['loja-a'], nome: 'Quarto' })] });
    expect(r.json()).toMatchObject({ novas: 1, aprovadasAuto: 1 });
    const status = await db.query<{ id: string; status: string }>("SELECT id, status FROM ofertas_catalogo WHERE id IN ('o2','o4') ORDER BY id");
    expect(status).toEqual([{ id: 'o2', status: 'rejeitada' }, { id: 'o4', status: 'aprovada' }]);
  });

  it('grava campanha na importação e devolve no catálogo público e no admin', async () => {
    const r = await importar({
      referencia: 'campanha', autoAprovar: true,
      ofertas: [
        ofertaBase('camp-1', { campanha: 'Boa do Dia', nome: 'Arroz campanha 1 kg' }),
        ofertaBase('camp-2', { campanha: '  ', nome: 'Feijão sem campanha 1 kg' }),
      ],
    });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ novas: 2, aprovadasAuto: 2 });

    const pub = (await app.inject({ method: 'GET', url: '/api/v2/ofertas' })).json() as Array<{ id: string; campanha?: string }>;
    const com = pub.find((o) => o.id === 'camp-1');
    const sem = pub.find((o) => o.id === 'camp-2');
    expect(com).toMatchObject({ campanha: 'Boa do Dia' });
    expect(sem?.campanha).toBeUndefined();

    const admin = (await app.inject({ method: 'GET', url: '/api/admin/ofertas?q=Arroz%20campanha', headers: H })).json();
    const item = admin.itens.find((i: { id: string }) => i.id === 'camp-1');
    expect(item).toMatchObject({ campanha: 'Boa do Dia' });
  });

  it('grava precoClube, exigeClube, cashbackClube e lojaOnline e devolve no catálogo público e no admin', async () => {
    const r = await importar({
      referencia: 'clube-loja-online', autoAprovar: true,
      ofertas: [
        ofertaBase('clube-1', { nome: 'Vinho clube 750 ml', preco: 44.9, precoDe: 54.9, precoClube: 44.9, exigeClube: 'Clube Daré', campanha: 'DARE Especial' }),
        ofertaBase('online-1', { nome: 'Café loja online 500 g', preco: 12.9, lojaOnline: true }),
        ofertaBase('cash-1', { nome: 'Vinho cashback 750 ml', preco: 39.9, exigeClube: 'Clube Daré', cashbackClube: 20 }),
      ],
    });
    expect(r.statusCode).toBe(200);
    const pub = (await app.inject({ method: 'GET', url: '/api/v2/ofertas' })).json() as Array<Record<string, unknown>>;
    expect(pub.find((o) => o.id === 'clube-1')).toMatchObject({ precoClube: 44.9, exigeClube: 'Clube Daré', campanha: 'DARE Especial' });
    expect(pub.find((o) => o.id === 'clube-1')?.lojaOnline).toBeUndefined();
    expect(pub.find((o) => o.id === 'online-1')).toMatchObject({ lojaOnline: true, nome: 'Café loja online 500 g' });
    expect(pub.find((o) => o.id === 'online-1')?.exigeClube).toBeUndefined();
    expect(pub.find((o) => o.id === 'cash-1')).toMatchObject({ exigeClube: 'Clube Daré', cashbackClube: 20 });
    const admin = (await app.inject({ method: 'GET', url: '/api/admin/ofertas?q=Vinho%20clube', headers: H })).json();
    const item = (admin.itens as Array<Record<string, unknown>>).find((o) => o.id === 'clube-1');
    expect(item).toMatchObject({ precoClube: 44.9, exigeClube: 'Clube Daré' });
  });

  it('pacote grande (2500 ofertas) importa numa transação só', async () => {
    const muitas = Array.from({ length: 2500 }, (_, i) => ofertaBase(`massa-${i}`, { nome: `Item ${i}`, mercadoIds: ['loja-a', 'loja-b'] }));
    const t0 = Date.now();
    const r = await importar({ referencia: 'massa', autoAprovar: true, ofertas: muitas });
    expect(r.json()).toMatchObject({ recebidas: 2500, novas: 2500 });
    expect(Date.now() - t0).toBeLessThan(20_000);
    const n = (await db.query<{ n: number | string }>("SELECT COUNT(*) AS n FROM ofertas_catalogo_lojas WHERE oferta_id LIKE 'massa-%'"))[0]!.n;
    expect(Number(n)).toBe(5000);
  });

  it('transação desfaz tudo se algo falhar no meio', async () => {
    const antes = Number((await db.query<{ n: number | string }>('SELECT COUNT(*) AS n FROM coletas'))[0]!.n);
    await expect(db.transacao(async (tx) => {
      await tx.run("INSERT INTO coletas (referencia) VALUES ('vai-sumir')");
      await tx.run("INSERT INTO ofertas_catalogo_lojas (oferta_id, loja_id) VALUES ('nao-existe', 'nao-existe')"); // viola a FK
    })).rejects.toThrow();
    const depois = Number((await db.query<{ n: number | string }>('SELECT COUNT(*) AS n FROM coletas'))[0]!.n);
    expect(depois).toBe(antes);
  });
});

describe.skipIf(!temMysql)('pacote completo remove o que a loja deixou de publicar', () => {
  let app: FastifyInstance;
  let db: DbMy;
  let fechar: () => Promise<void>;
  let agora = new Date('2026-12-06T15:00:00Z');
  const importar = (payload: object) => app.inject({ method: 'POST', url: '/api/admin/importar', headers: H, payload });
  const publicas = async () => ((await app.inject({ method: 'GET', url: '/api/v2/ofertas' })).json() as Array<{ id: string; mercadoIds: string[] }>);

  beforeAll(async () => {
    const b = await criarBancoMysqlDeTeste({ semear: false });
    db = b.db;
    fechar = b.fechar;
    app = await criarApp({ repo: b.repo, apiKey: CHAVE, ofertasCatalogo: new OfertasCatalogoMysql(db, { esperaFilaMs: 300, esperaTravaSegundos: 1 }), agora: () => agora });
  });
  afterAll(async () => { await fechar(); });

  it('sem `completo` o que não veio fica; com `completo` some só das lojas do pacote, e volta se reaparecer', async () => {
    await importar({ referencia: 'base', lojas, autoAprovar: true, ofertas: [
      ofertaBase('a1', { mercadoIds: ['loja-a'] }), ofertaBase('a2', { mercadoIds: ['loja-a'], nome: 'A dois' }),
      ofertaBase('b1', { mercadoIds: ['loja-b'], nome: 'B um' }), ofertaBase('ab', { mercadoIds: ['loja-a', 'loja-b'], nome: 'A e B' }),
      ofertaBase('velha', { mercadoIds: ['loja-a'], nome: 'Velha', validadeFim: '2026-12-05' }),
    ] });
    expect((await publicas()).map((o) => o.id)).toEqual(['a1', 'a2', 'ab', 'b1']);

    // sem `completo`: nada some
    const parcial = await importar({ referencia: 'parcial', autoAprovar: true, ofertas: [ofertaBase('a1', { mercadoIds: ['loja-a'] })] });
    expect(parcial.json()).toMatchObject({ removidas: 0 });
    expect(await publicas()).toHaveLength(4);

    // completo só com a loja A: a2 some; "ab" continua na B; b1 (loja B, fora do pacote) não é tocada
    const comp = await importar({ referencia: 'completo-a', completo: true, autoAprovar: true, ofertas: [ofertaBase('a1', { mercadoIds: ['loja-a'] })] });
    expect(comp.json()).toMatchObject({ removidas: 1, recebidas: 1 }); // a2; "ab" só perde o vínculo com A
    const apos = await publicas();
    expect(apos.map((o) => o.id)).toEqual(['a1', 'ab', 'b1']);
    expect(apos.find((o) => o.id === 'ab')?.mercadoIds).toEqual(['loja-b']);
    // vencida não é mexida (continua guardada para o aviso "preço desatualizado")
    expect(Number((await db.query<{ n: number | string }>("SELECT COUNT(*) AS n FROM ofertas_catalogo_lojas WHERE oferta_id = 'velha'"))[0]!.n)).toBe(1);
    const [a2] = await db.query<{ removida_em: string | null; status: string }>("SELECT removida_em, status FROM ofertas_catalogo WHERE id = 'a2'");
    expect(a2!.removida_em).not.toBeNull();
    expect(a2!.status).toBe('aprovada');
    const coletas = (await app.inject({ method: 'GET', url: '/api/admin/coletas', headers: H })).json().itens;
    expect(coletas[0]).toMatchObject({ referencia: 'completo-a', removidas: 1 });
    expect((await app.inject({ method: 'GET', url: '/api/v2/meta' })).json()).toMatchObject({ ofertasUnicas: 3 });
    const admin = (await app.inject({ method: 'GET', url: '/api/admin/ofertas?removida=sim', headers: H })).json();
    expect(admin.itens.map((i: { id: string }) => i.id)).toEqual(['a2']);
    expect(admin.itens[0].removidaEm).toBeTruthy();

    // reaparece num pacote seguinte: volta, com histórico preservado
    await importar({ referencia: 'volta', autoAprovar: true, ofertas: [ofertaBase('a2', { mercadoIds: ['loja-a'], nome: 'A dois' })] });
    expect((await publicas()).map((o) => o.id)).toEqual(['a1', 'a2', 'ab', 'b1']);
    const [volta] = await db.query<{ removida_em: string | null }>("SELECT removida_em FROM ofertas_catalogo WHERE id = 'a2'");
    expect(volta!.removida_em).toBeNull();
  });

  it('importações simultâneas não se atropelam: uma espera a outra', async () => {
    const pacote = (ref: string) => ({ referencia: ref, autoAprovar: true, ofertas: Array.from({ length: 300 }, (_, i) => ofertaBase(`conc-${i}`, { nome: `Conc ${i}` })) });
    const [r1, r2, r3] = await Promise.all([importar(pacote('c1')), importar(pacote('c2')), importar(pacote('c3'))]);
    for (const r of [r1, r2, r3]) expect([200, 423]).toContain(r.statusCode);
    expect([r1, r2, r3].filter((r) => r.statusCode === 200).length).toBeGreaterThanOrEqual(1);
    for (const r of [r1, r2, r3]) if (r.statusCode === 423) expect(r.json().codigo).toBe('IMPORTACAO_EM_ANDAMENTO');
    expect((await app.inject({ method: 'GET', url: '/api/v2/meta' })).statusCode).toBe(200);
  });

  it('423 limpo quando outro processo segura o lock do banco', async () => {
    await db.comTrava('odb_importar', async () => {
      const r = await importar({ referencia: 'bloqueada', ofertas: [ofertaBase('x1')] });
      expect(r.statusCode).toBe(423);
      expect(r.json()).toEqual({ erro: 'Já existe uma importação em andamento. Tente de novo em instantes.', codigo: 'IMPORTACAO_EM_ANDAMENTO' });
      // leitura continua respondendo enquanto isso
      expect((await app.inject({ method: 'GET', url: '/api/v2/meta' })).statusCode).toBe(200);
    });
    expect((await importar({ referencia: 'liberada', ofertas: [ofertaBase('x1')] })).statusCode).toBe(200);
    expect(Number((await db.query<{ n: number | string }>("SELECT COUNT(*) AS n FROM coletas WHERE referencia = 'bloqueada'"))[0]!.n)).toBe(0);
  });
});
