import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { criarApp } from '../src/app.js';
import { ComunidadeMysql } from '../src/data/mysql/comunidade.js';
import type { DbMy } from '../src/data/mysql/conexao.js';
import { UsuariosMysql } from '../src/data/mysql/usuarios.js';
import { JoinhasMysql } from '../src/data/mysql/joinhas.js';
import { ArmazemFotos } from '../src/services/armazemFotos.js';
import { criarSessoes, naoAutorizado, type IdentidadeGoogle } from '../src/services/auth.js';
import { criarBancoMysqlDeTeste, temMysql } from './banco-mysql.js';

const PNG = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]).toString('base64')}`;
const PNG2 = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9, 9, 9]).toString('base64')}`;

// verificador falso: o "token" é o e-mail (a verificação real é testada em auth.test.ts)
const contas: Record<string, IdentidadeGoogle> = {
  'tok-admin': { sub: 'sub-admin', email: 'hrocha85@gmail.com', nome: 'Henrique', foto: null },
  'tok-ana': { sub: 'sub-ana', email: 'ana@exemplo.com', nome: 'Ana', foto: 'https://x/a.png' },
};
const verificarGoogle = async (t: string) => contas[t.replace(/^x+/, '')] ?? (() => { throw naoAutorizado('Token do Google inválido.'); })();
const cred = (t: string) => ({ credential: 'x'.repeat(20) + t });

describe.skipIf(!temMysql)('login, dados do usuário e comunidade (MySQL)', () => {
  let app: FastifyInstance;
  let db: DbMy;
  let fechar: () => Promise<void>;
  let dir: string;
  let ana: string;
  let admin: string;
  const h = (t: string) => ({ authorization: `Bearer ${t}` });

  beforeAll(async () => {
    ({ db, fechar } = await criarBancoMysqlDeTeste());
    dir = await mkdtemp(path.join(tmpdir(), 'odb-fotos-'));
    await db.run("INSERT INTO mercados (id, nome, nome_curto, lat, lng, endereco, horario, contato, origem) VALUES ('loja-x', 'Loja X', 'X', -23.9608, -46.3336, 'Rua X', '', '{}', 'cadastro')");
    app = await criarApp({
      usuarios: new UsuariosMysql(db, ['hrocha85@gmail.com']),
      comunidade: new ComunidadeMysql(db),
      joinhas: new JoinhasMysql(db),
      sessoes: criarSessoes('s'.repeat(40)),
      verificarGoogle,
      fotos: new ArmazemFotos(dir),
      fotoMaxBytes: 1000,
      apiKey: 'chave-adm-123',
    });
    const r1 = await app.inject({ method: 'POST', url: '/api/auth/google', payload: cred('tok-ana') });
    expect(r1.statusCode).toBe(200);
    ana = r1.json().token;
    expect(r1.json().usuario).toMatchObject({ email: 'ana@exemplo.com', nivel: 'cadastrado', nome: 'Ana' });
    const r2 = await app.inject({ method: 'POST', url: '/api/auth/google', payload: cred('tok-admin') });
    admin = r2.json().token;
    expect(r2.json().usuario.nivel).toBe('admin');
  });
  afterAll(async () => { await app?.close(); await fechar?.(); await rm(dir, { recursive: true, force: true }); });

  it('token do Google inválido => 401; token de sessão inválido => 401', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/auth/google', payload: cred('tok-falso') })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/me', headers: h('a.b.c') })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/me' })).statusCode).toBe(401);
  });

  it('login de novo não duplica o usuário', async () => {
    await app.inject({ method: 'POST', url: '/api/auth/google', payload: cred('tok-ana') });
    const [r] = await db.query<{ n: number }>("SELECT COUNT(*) AS n FROM usuarios WHERE email = 'ana@exemplo.com'");
    expect(Number(r!.n)).toBe(1);
  });

  it('sincronizar junta o local sem duplicar (idempotente)', async () => {
    const local = {
      lista: [{ id: 'l1', texto: 'Arroz', feito: false, quantidade: 2 }, { id: 'l2', texto: 'Feijão', feito: true }],
      favoritos: ['o1', 'o2', 'o1'],
      ofertasOcultas: ['o9'],
      mercadosSeguidos: ['loja-x'],
      preferencias: { bairro: 'Gonzaga', onboardingFeito: true },
      atividades: [{ id: 'a1', tipo: 'joinha', titulo: 'Valeu', detalhe: '', pontos: 5, quando: '2026-12-01T10:00:00.000Z' }],
      reportes: { o3: 'acabou', o4: { motivo: 'divergente', precoVisto: '9,99', lat: -23.96, lng: -46.33, precisaoM: 12.4 } },
      comentarios: [{ id: 'c1', ofertaId: 'o1', texto: 'Tem bastante' }],
      postagens: [{ id: 'u-1', mercadoId: 'loja-x', nome: 'Café 500 g', preco: 12.9, categoria: 'mercearia', fotoUrl: PNG, lat: -23.961, lng: -46.3336, precisaoM: 15 }],
    };
    const a = await app.inject({ method: 'POST', url: '/api/me/sincronizar', headers: h(ana), payload: local });
    expect(a.statusCode).toBe(200);
    const b = await app.inject({ method: 'POST', url: '/api/me/sincronizar', headers: h(ana), payload: local });
    const e = b.json();
    expect(e.lista).toEqual([{ id: 'l1', texto: 'Arroz', feito: false, quantidade: 2 }, { id: 'l2', texto: 'Feijão', feito: true, quantidade: null }]);
    expect(e.favoritos.sort()).toEqual(['o1', 'o2']);
    expect(e.ofertasOcultas).toEqual(['o9']);
    expect(e.preferencias).toEqual({ bairro: 'Gonzaga', onboardingFeito: true });
    expect(e.atividades).toHaveLength(1);
    expect(e.usuario.pontos).toBe(5);
    expect(e.reportes.o4).toMatchObject({ motivo: 'divergente', precoVisto: '9,99', precisaoM: 12 });
    expect(e.comentarios).toHaveLength(1);
    expect(e.postagens).toHaveLength(1);
    expect(e.postagens[0]).toMatchObject({ status: 'pendente', clienteId: 'u-1', distanciaM: expect.any(Number) });
    expect(e.postagens[0].fotoId).toMatch(/^[0-9a-f-]{36}$/);
    // o servidor ganha nas preferências já salvas
    const c = await app.inject({ method: 'POST', url: '/api/me/sincronizar', headers: h(ana), payload: { preferencias: { bairro: 'Boqueirão', visaoLista: 'loja' }, lista: [{ id: 'l1', texto: 'Outro', feito: true }] } });
    expect(c.json().preferencias).toEqual({ bairro: 'Gonzaga', onboardingFeito: true, visaoLista: 'loja' });
    expect(c.json().lista[0].texto).toBe('Arroz');
  });

  it('lista, marcações, reportes e perfil', async () => {
    const put = await app.inject({ method: 'PUT', url: '/api/me/lista', headers: h(ana), payload: { itens: [{ id: 'l3', texto: 'Leite', feito: false, quantidade: 3 }] } });
    expect(put.statusCode).toBe(200);
    await app.inject({ method: 'POST', url: '/api/me/marcacoes/ocultas/o10', headers: h(ana) });
    await app.inject({ method: 'DELETE', url: '/api/me/marcacoes/favoritos/o1', headers: h(ana) });
    expect((await app.inject({ method: 'PUT', url: '/api/me/marcacoes/xpto', headers: h(ana), payload: { ids: [] } })).statusCode).toBe(400);
    await app.inject({ method: 'PUT', url: '/api/me/reportes/o5', headers: h(ana), payload: { motivo: 'acabou', lat: -23.9, lng: -46.3, precisaoM: 30 } });
    await app.inject({ method: 'PATCH', url: '/api/me', headers: h(ana), payload: { preferencias: { visaoLista: 'tudo' } } });
    const me = (await app.inject({ method: 'GET', url: '/api/me', headers: h(ana) })).json();
    expect(me.lista).toEqual([{ id: 'l3', texto: 'Leite', feito: false, quantidade: 3 }]);
    expect(me.ofertasOcultas.sort()).toEqual(['o10', 'o9']);
    expect(me.favoritos).toEqual(['o2']);
    expect(me.reportes.o5.motivo).toBe('acabou');
    expect(me.preferencias.visaoLista).toBe('tudo');
  });

  it('joinha logado guarda o usuário e o "perto" é decidido no servidor', async () => {
    const dev = '6f1f7a52-2a3c-4c53-9a59-0d5e1d1c0001';
    // o aparelho diz que está perto, mas está a ~1 km da loja
    await app.inject({ method: 'POST', url: '/api/ofertas/o1/joinha', headers: h(ana), payload: { deviceId: dev, lat: -23.9708, lng: -46.3336, perto: true, distanciaM: 5, mercadoId: 'loja-x', precisaoM: 10 } });
    const [j] = await db.query<{ usuario_id: string; perto: number; distancia_m: number }>('SELECT usuario_id, perto, distancia_m FROM joinhas WHERE oferta_id = ?', ['o1']);
    expect(j!.usuario_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(j!.perto).toBe(0);
    expect(j!.distancia_m).toBeGreaterThan(1000);
    // token inválido não impede o joinha anônimo
    const r = await app.inject({ method: 'POST', url: '/api/ofertas/o2/joinha', headers: h('lixo'), payload: { deviceId: dev } });
    expect(r.statusCode).toBe(200);
  });

  it('fotos: login, tipo, tamanho e só aprovadas são públicas', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/fotos', payload: { dataUrl: PNG, tipo: 'produto' } })).statusCode).toBe(401);
    const svg = `data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}`;
    expect((await app.inject({ method: 'POST', url: '/api/fotos', headers: h(ana), payload: { dataUrl: svg, tipo: 'produto' } })).statusCode).toBe(415);
    const grande = `data:image/png;base64,${Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(3000)]).toString('base64')}`;
    expect((await app.inject({ method: 'POST', url: '/api/fotos', headers: h(ana), payload: { dataUrl: grande, tipo: 'produto' } })).statusCode).toBe(413);
    const ok = await app.inject({ method: 'POST', url: '/api/fotos', headers: h(ana), payload: { dataUrl: PNG2, tipo: 'fachada', alvoTipo: 'mercado', alvoId: 'loja-x', lat: -23.96, lng: -46.33, precisaoM: 8 } });
    expect(ok.statusCode).toBe(201);
    const { id, status } = ok.json();
    expect(status).toBe('pendente');
    // mesma foto de novo => mesmo registro
    expect((await app.inject({ method: 'POST', url: '/api/fotos', headers: h(ana), payload: { dataUrl: PNG2, tipo: 'fachada' } })).json().id).toBe(id);
    expect((await app.inject({ method: 'GET', url: `/api/fotos/${id}` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/admin/fotos/${id}/arquivo`, headers: h(ana) })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: `/api/admin/fotos/${id}/arquivo`, headers: h(admin) })).headers['content-type']).toBe('image/png');
    expect((await app.inject({ method: 'POST', url: '/api/admin/fotos/status', headers: h(admin), payload: { ids: [id], status: 'aprovada' } })).json().alteradas).toBe(1);
    const pub = await app.inject({ method: 'GET', url: `/api/fotos/${id}` });
    expect(pub.statusCode).toBe(200);
    expect(pub.rawPayload.subarray(0, 4).toString('hex')).toBe('89504e47');
    const [f] = await db.query<{ usuario_id: string }>('SELECT usuario_id FROM fotos WHERE id = ?', [id]);
    expect(f!.usuario_id).toBeTruthy();
  });

  it('postagem: pendente até o admin aprovar; depois aparece em /api/v2/postagens com a foto', async () => {
    const p = await app.inject({ method: 'POST', url: '/api/postagens', headers: h(ana), payload: { id: 'u-2', mercadoId: 'loja-x', nome: 'Leite 1 L', preco: 4.99, categoria: 'mercearia', fotoUrl: PNG, anonima: true } });
    expect(p.statusCode).toBe(201);
    expect((await app.inject({ method: 'GET', url: '/api/v2/postagens' })).json().itens).toHaveLength(0);
    const fila = (await app.inject({ method: 'GET', url: '/api/admin/postagens?status=pendente', headers: { 'x-api-key': 'chave-adm-123' } })).json().itens;
    expect(fila.length).toBe(2);
    expect((await app.inject({ method: 'GET', url: '/api/admin/postagens', headers: h(ana) })).statusCode).toBe(403);
    await app.inject({ method: 'POST', url: '/api/admin/postagens/status', headers: h(admin), payload: { ids: [p.json().id], status: 'aprovada' } });
    const pub = (await app.inject({ method: 'GET', url: '/api/v2/postagens' })).json().itens;
    expect(pub).toHaveLength(1);
    expect(pub[0]).toMatchObject({ nome: 'Leite 1 L', usuarioId: '', lat: null });
    expect((await app.inject({ method: 'GET', url: pub[0].fotoUrl })).statusCode).toBe(200);
  });

  it('pedidos: sou lojista (anônimo), verificação e local de loja', async () => {
    const lj = await app.inject({ method: 'POST', url: '/api/sou-lojista', payload: { nomeLoja: 'Loja Y', cnpj: '11222333000181', nomeResponsavel: 'Fulano', telefone: '13999990000', email: 'f@y.com', cidadeIbge: '3548500', endereco: 'Rua Y, 10' } });
    expect(lj.statusCode).toBe(201);
    expect((await app.inject({ method: 'POST', url: '/api/contato', payload: { tipo: 'feedback', mensagem: 'Oi', nota: 5 } })).statusCode).toBe(201);
    expect((await app.inject({ method: 'POST', url: '/api/mercados/loja-x/verificacao', payload: { logoUrl: PNG } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/mercados/loja-x/verificacao', headers: h(ana), payload: { logoUrl: PNG } })).statusCode).toBe(201);
    const loc = await app.inject({ method: 'POST', url: '/api/locais', headers: h(ana), payload: { tipo: 'correcao', mercadoId: 'loja-x', lat: -23.9615, lng: -46.3336, precisaoM: 20, observacao: 'A entrada é na outra rua' } });
    expect(loc.statusCode).toBe(201);
    const itens = (await app.inject({ method: 'GET', url: '/api/admin/solicitacoes?tipo=local', headers: h(admin) })).json().itens;
    expect(itens[0]).toMatchObject({ tipo: 'local', mercadoId: 'loja-x', precisaoM: 20, dados: { distanciaAtualM: expect.any(Number) } });
    const ids = (await app.inject({ method: 'GET', url: '/api/admin/solicitacoes', headers: h(admin) })).json().itens.map((s: { id: number }) => s.id);
    expect(ids).toHaveLength(4);
    expect((await app.inject({ method: 'POST', url: '/api/admin/solicitacoes/status', headers: h(admin), payload: { ids, status: 'rejeitada', motivo: 'teste' } })).json().alteradas).toBe(4);
  });

  it('painel admin do catálogo aceita sessão de admin (além da x-api-key)', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/admin/ofertas', headers: h(admin) })).statusCode).toBe(503); // sem ofertasCatalogo neste app = passou da autenticação
    expect((await app.inject({ method: 'GET', url: '/api/admin/ofertas', headers: h(ana) })).statusCode).toBe(401);
  });

  it('sair de todos invalida tokens antigos', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/auth/google', payload: cred('tok-ana') });
    const t = r.json().token;
    expect((await app.inject({ method: 'POST', url: '/api/auth/sair-de-todos', headers: h(t) })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/me', headers: h(t) })).statusCode).toBe(401);
  });
});
