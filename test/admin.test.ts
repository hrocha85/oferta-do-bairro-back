import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { criarApp } from '../src/app.js';
import { AdminMysql } from '../src/data/mysql/admin.js';
import { ComunidadeMysql } from '../src/data/mysql/comunidade.js';
import type { DbMy } from '../src/data/mysql/conexao.js';
import { JoinhasMysql } from '../src/data/mysql/joinhas.js';
import { OfertasCatalogoMysql } from '../src/data/mysql/ofertasCatalogo.js';
import { UsuariosMysql } from '../src/data/mysql/usuarios.js';
import { criarSessoes, naoAutorizado, type IdentidadeGoogle } from '../src/services/auth.js';
import { criarBancoMysqlDeTeste, temMysql } from './banco-mysql.js';

const CHAVE = 'chave-admin-teste-123';
const contas: Record<string, IdentidadeGoogle> = {
  adm: { sub: 's-adm', email: 'hrocha85@gmail.com', nome: 'Henrique', foto: null },
  ana: { sub: 's-ana', email: 'ana@exemplo.com', nome: 'Ana', foto: null },
  beto: { sub: 's-beto', email: 'beto@exemplo.com', nome: 'Beto', foto: null },
};
const verificarGoogle = async (t: string) => contas[t.replace(/^x+/, '')] ?? (() => { throw naoAutorizado('inválido'); })();
const cred = (t: string) => ({ credential: 'x'.repeat(20) + t });

describe('GET / leva ao painel', () => {
  it('302 para o painel (e /health segue igual)', async () => {
    const app = await criarApp({});
    const r = await app.inject({ method: 'GET', url: '/' });
    expect(r.statusCode).toBe(302);
    expect(r.headers.location).toBe('https://ofertadobairro.upbase.com.br/admin');
    const outro = await criarApp({ painelUrl: 'http://x.test/admin' });
    expect((await outro.inject({ method: 'GET', url: '/' })).headers.location).toBe('http://x.test/admin');
    expect((await app.inject({ method: 'GET', url: '/health' })).statusCode).toBe(200);
  });
  it('sem MySQL as rotas do painel respondem 503 (com a chave) e 401 sem ela', async () => {
    const app = await criarApp({ apiKey: CHAVE });
    expect((await app.inject({ method: 'GET', url: '/api/admin/resumo', headers: { 'x-api-key': CHAVE } })).statusCode).toBe(503);
    expect((await app.inject({ method: 'GET', url: '/api/admin/resumo' })).statusCode).toBe(401);
  });
});

describe.skipIf(!temMysql)('painel de administração (MySQL)', () => {
  let app: FastifyInstance;
  let db: DbMy;
  let fechar: () => Promise<void>;
  let adm: string;
  let ana: string;
  let anaId: string;
  let admId: string;
  const H = { 'x-api-key': CHAVE };
  const B = (t: string) => ({ authorization: `Bearer ${t}` });
  const get = (url: string, h: Record<string, string> = H) => app.inject({ method: 'GET', url, headers: h });

  beforeAll(async () => {
    const b = await criarBancoMysqlDeTeste(); // com o seed: 4 lojas de demonstração
    db = b.db;
    fechar = b.fechar;
    app = await criarApp({
      repo: b.repo, apiKey: CHAVE, ofertasCatalogo: new OfertasCatalogoMysql(db), usuarios: new UsuariosMysql(db, ['hrocha85@gmail.com']),
      comunidade: new ComunidadeMysql(db), admin: new AdminMysql(db), joinhas: new JoinhasMysql(db), sessoes: criarSessoes('s'.repeat(40)), verificarGoogle,
      agora: () => new Date('2026-12-05T20:00:00Z'),
    });
    const a = (await app.inject({ method: 'POST', url: '/api/auth/google', payload: cred('adm') })).json();
    adm = a.token; admId = a.usuario.id;
    const n = (await app.inject({ method: 'POST', url: '/api/auth/google', payload: cred('ana') })).json();
    ana = n.token; anaId = n.usuario.id;
    await app.inject({ method: 'POST', url: '/api/auth/google', payload: cred('beto') });
    await app.inject({
      method: 'POST', url: '/api/admin/importar', headers: H, payload: {
        referencia: '2026-12-05', origem: 'teste', autoAprovar: false,
        lojas: [
          { id: 'loja-a', nome: 'Loja A', endereco: 'Rua A, 1 – Santos', lat: -23.93, lng: -46.36, horario: 'Seg–Sáb 07:00–22:00', ficticio: false },
          { id: 'loja-b', nome: 'Loja B', endereco: 'Rua B, 2 – Santos', lat: -23.96, lng: -46.39, horario: null, ficticio: false },
          { id: 'loja-c', nome: 'Loja C', endereco: 'Rua C, 3 – Santos', lat: null, lng: null, horario: null, ficticio: false },
        ],
        ofertas: ['o1', 'o2', 'o3'].map((id, i) => ({ id, mercadoIds: ['loja-a'], nome: `Produto ${id} 1 kg`, preco: 5 + i, categoria: 'mercearia', fonte: 'Site', validadeFim: i === 2 ? '2026-12-01' : '2026-12-31', unidade: '1 kg', marca: 'M' })),
      },
    });
    await app.inject({ method: 'POST', url: '/api/admin/ofertas/status', headers: H, payload: { ids: ['o1', 'o3'], status: 'aprovada' } });
  });
  afterAll(async () => { await app?.close(); await fechar?.(); });

  it('exige admin: sem credencial 401, usuário comum 403, chave errada 401', async () => {
    for (const u of ['/api/admin/resumo', '/api/admin/usuarios', '/api/admin/mercados', '/api/admin/reportes', '/api/admin/comentarios', '/api/admin/importacoes', '/api/admin/auditoria']) {
      expect((await get(u, {})).statusCode, u).toBe(401);
      expect((await get(u, B(ana))).statusCode, u).toBe(403);
      expect((await get(u, { 'x-api-key': 'errada' })).statusCode, u).toBe(401);
      expect((await get(u, B(adm))).statusCode, u).toBe(200);
      expect((await get(u)).statusCode, u).toBe(200);
    }
    expect((await app.inject({ method: 'PATCH', url: '/api/admin/ofertas/o1', headers: B(ana), payload: { preco: 1 } })).statusCode).toBe(403);
  });

  it('resumo conta usuários, ofertas vigentes, lojas e pendências', async () => {
    const r = (await get('/api/admin/resumo', B(adm))).json();
    expect(r.usuarios).toMatchObject({ total: 3, bloqueados: 0, porNivel: { admin: 1, cadastrado: 2 } });
    expect(r.ofertas).toMatchObject({ total: 3, vigentes: 1, pendentes: 1 }); // o1 vigente; o3 aprovada mas vencida; o2 pendente
    expect(r.lojas).toMatchObject({ total: 3, ativas: 3, semHorario: 2, semCoordenada: 1 });
    expect(r.pendentes).toMatchObject({ postagens: 0, fotos: 0, solicitacoes: 0, reportes: 0, comentarios: 0 });
    expect(r.ultimasImportacoes[0]).toMatchObject({ referencia: '2026-12-05', origem: 'teste' });
  });

  it('importações: histórico com totais', async () => {
    const r = (await get('/api/admin/importacoes', B(adm))).json();
    expect(r).toMatchObject({ total: 1, ofertasRecebidas: 3, ofertasNovas: 3 });
    expect(r.itens[0]).toMatchObject({ referencia: '2026-12-05', lojasRecebidas: 3, ofertasNaColeta: 3 });
  });

  it('ofertas: filtro por vigência e edição de preço/status com histórico', async () => {
    const vig = (await get('/api/admin/ofertas?vigencia=vigentes&status=aprovada', B(adm))).json();
    expect(vig.itens.map((i: { id: string }) => i.id)).toEqual(['o1']);
    const venc = (await get('/api/admin/ofertas?vigencia=vencidas', B(adm))).json();
    expect(venc.itens.map((i: { id: string }) => i.id)).toEqual(['o3']);
    expect((await app.inject({ method: 'PATCH', url: '/api/admin/ofertas/o1', headers: B(adm), payload: { preco: 4.5, precoDe: 6, validadeFim: '2026-12-20' } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'PATCH', url: '/api/admin/ofertas/o2', headers: B(adm), payload: { status: 'aprovada' } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'PATCH', url: '/api/admin/ofertas/nao-existe', headers: B(adm), payload: { preco: 1 } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'PATCH', url: '/api/admin/ofertas/o1', headers: B(adm), payload: {} })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PATCH', url: '/api/admin/ofertas/o1', headers: B(adm), payload: { preco: -3 } })).statusCode).toBe(400);
    const o1 = (await get('/api/v2/ofertas', {})).json().find((o: { id: string }) => o.id === 'o1');
    expect(o1).toMatchObject({ preco: 4.5, precoDe: 6, validadeFim: '2026-12-20' });
    expect((await get('/api/v2/ofertas', {})).json().map((o: { id: string }) => o.id).sort()).toEqual(['o1', 'o2']);
    // esconder = rejeitar
    await app.inject({ method: 'PATCH', url: '/api/admin/ofertas/o2', headers: B(adm), payload: { status: 'rejeitada', motivo: 'preço errado' } });
    expect((await get('/api/v2/ofertas', {})).json().map((o: { id: string }) => o.id)).toEqual(['o1']);
  });

  it('lojas: filtros, editar horário, ocultar; demonstração fica oculta e /api/catalogo não a devolve', async () => {
    expect((await get('/api/admin/mercados?estado=sem-horario', B(adm))).json().itens.map((m: { id: string }) => m.id).sort()).toEqual(['loja-b', 'loja-c']);
    expect((await get('/api/admin/mercados?estado=sem-coordenada', B(adm))).json().itens.map((m: { id: string }) => m.id)).toEqual(['loja-c']);
    const fict = (await get('/api/admin/mercados?estado=ficticias', B(adm))).json();
    expect(fict.total).toBe(4);
    expect(fict.itens.every((m: { ativo: boolean }) => !m.ativo)).toBe(true);
    expect((await app.inject({ method: 'PATCH', url: `/api/admin/mercados/${fict.itens[0].id}`, headers: B(adm), payload: { ativo: true } })).statusCode).toBe(409);

    expect((await app.inject({ method: 'PATCH', url: '/api/admin/mercados/loja-b', headers: B(adm), payload: { horario: 'Seg–Dom 08:00–20:00', endereco: 'Rua B, 20 – Santos' } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'PATCH', url: '/api/admin/mercados/loja-c', headers: B(adm), payload: { lat: -23.97 } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PATCH', url: '/api/admin/mercados/nao-existe', headers: B(adm), payload: { ativo: false } })).statusCode).toBe(404);
    await app.inject({ method: 'PATCH', url: '/api/admin/mercados/loja-c', headers: B(adm), payload: { ativo: false } });
    const publicas = (await get('/api/v2/lojas', {})).json();
    expect(publicas.map((l: { id: string }) => l.id).sort()).toEqual(['loja-a', 'loja-b']);
    expect(publicas.find((l: { id: string }) => l.id === 'loja-b')).toMatchObject({ horario: 'Seg–Dom 08:00–20:00', endereco: 'Rua B, 20 – Santos' });
    expect((await get('/api/admin/resumo', B(adm))).json().lojas).toMatchObject({ ativas: 2, semHorario: 0, semCoordenada: 0 });

    const cat = (await get('/api/catalogo', {})).json();
    expect(cat.mercados).toEqual([]);
    expect(cat.ofertas).toEqual([]);
  });

  it('usuários: busca, filtro, mudar nível, bloquear (derruba o token) e proteção da própria conta', async () => {
    const lista = (await get('/api/admin/usuarios?q=exemplo', B(adm))).json();
    expect(lista.total).toBe(2);
    expect((await get('/api/admin/usuarios?nivel=admin', B(adm))).json().itens[0]).toMatchObject({ email: 'hrocha85@gmail.com', nivel: 'admin' });
    expect((await get('/api/admin/usuarios?nivel=xpto', B(adm))).statusCode).toBe(400);

    expect((await app.inject({ method: 'PATCH', url: `/api/admin/usuarios/${anaId}`, headers: B(adm), payload: { nivel: 'moderador' } })).statusCode).toBe(200);
    expect((await get('/api/admin/usuarios?nivel=moderador', B(adm))).json().total).toBe(1);
    expect((await app.inject({ method: 'PATCH', url: `/api/admin/usuarios/${admId}`, headers: B(adm), payload: { nivel: 'cadastrado' } })).statusCode).toBe(409);
    expect((await app.inject({ method: 'PATCH', url: `/api/admin/usuarios/${admId}`, headers: B(adm), payload: { bloqueado: true } })).statusCode).toBe(409);
    expect((await app.inject({ method: 'PATCH', url: `/api/admin/usuarios/${anaId}`, headers: B(adm), payload: {} })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PATCH', url: '/api/admin/usuarios/00000000-0000-4000-8000-000000000000', headers: B(adm), payload: { nivel: 'admin' } })).statusCode).toBe(404);

    expect((await get('/api/me', B(ana))).statusCode).toBe(200);
    expect((await app.inject({ method: 'PATCH', url: `/api/admin/usuarios/${anaId}`, headers: B(adm), payload: { bloqueado: true, motivo: 'spam' } })).statusCode).toBe(200);
    expect((await get('/api/me', B(ana))).statusCode).toBe(401); // sessões encerradas
    const login = await app.inject({ method: 'POST', url: '/api/auth/google', payload: cred('ana') });
    expect(login.statusCode).toBe(403);
    expect(login.json().codigo).toBe('CONTA_BLOQUEADA');
    expect((await get('/api/admin/usuarios?bloqueado=true', B(adm))).json().itens[0]).toMatchObject({ email: 'ana@exemplo.com', bloqueado: true, bloqueadoMotivo: 'spam' });
    await app.inject({ method: 'PATCH', url: `/api/admin/usuarios/${anaId}`, headers: B(adm), payload: { bloqueado: false } });
    expect((await app.inject({ method: 'POST', url: '/api/auth/google', payload: cred('ana') })).statusCode).toBe(200);
  });

  it('denúncias e comentários: listar e moderar', async () => {
    const tok = (await app.inject({ method: 'POST', url: '/api/auth/google', payload: cred('beto') })).json().token;
    await app.inject({ method: 'PUT', url: '/api/me/reportes/o1__loja-a', headers: B(tok), payload: { motivo: 'divergente', precoVisto: '6,00', lat: -23.9, lng: -46.3, precisaoM: 10 } });
    await app.inject({ method: 'POST', url: '/api/me/comentarios', headers: B(tok), payload: { id: 'c1', ofertaId: 'o1__loja-a', texto: 'Estava mais caro' } });
    const rep = (await get('/api/admin/reportes?status=pendente', B(adm))).json();
    expect(rep.total).toBe(1);
    expect(rep.itens[0]).toMatchObject({ ofertaId: 'o1__loja-a', motivo: 'divergente', precoVisto: '6,00', usuarioEmail: 'beto@exemplo.com', ofertaNome: 'Produto o1 1 kg', ofertaPreco: 4.5 });
    const com = (await get('/api/admin/comentarios?status=pendente', B(adm))).json();
    expect(com.itens[0]).toMatchObject({ texto: 'Estava mais caro', ofertaNome: 'Produto o1 1 kg' });
    expect((await get('/api/admin/resumo', B(adm))).json().pendentes).toMatchObject({ reportes: 1, comentarios: 1 });
    expect((await app.inject({ method: 'POST', url: '/api/admin/reportes/status', headers: B(adm), payload: { ids: [rep.itens[0].id], status: 'aprovada' } })).json().alteradas).toBe(1);
    expect((await app.inject({ method: 'POST', url: '/api/admin/comentarios/status', headers: B(adm), payload: { ids: [com.itens[0].id], status: 'rejeitada' } })).json().alteradas).toBe(1);
    expect((await get('/api/admin/reportes?status=pendente', B(adm))).json().total).toBe(0);
    expect((await app.inject({ method: 'POST', url: '/api/admin/reportes/status', headers: B(adm), payload: { ids: [], status: 'aprovada' } })).statusCode).toBe(400);
  });

  it('auditoria registra quem mudou o quê', async () => {
    const itens = (await get('/api/admin/auditoria', B(adm))).json().itens;
    const acoes = itens.map((i: { acao: string }) => i.acao);
    expect(acoes).toEqual(expect.arrayContaining(['oferta.editar', 'loja.editar', 'usuario.alterar', 'reporte.aprovada', 'comentario.rejeitada']));
    expect(itens.find((i: { acao: string }) => i.acao === 'loja.editar').quem).toBe('hrocha85@gmail.com');
  });
});
