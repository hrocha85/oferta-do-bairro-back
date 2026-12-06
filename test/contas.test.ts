import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { criarApp } from '../src/app.js';
import { ContasMysql } from '../src/data/mysql/contas.js';
import type { DbMy } from '../src/data/mysql/conexao.js';
import { UsuariosMysql } from '../src/data/mysql/usuarios.js';
import { criarSessoes, naoAutorizado, type IdentidadeGoogle } from '../src/services/auth.js';
import type { Mailer, Mensagem } from '../src/services/email.js';
import { criarBancoMysqlDeTeste, temMysql } from './banco-mysql.js';

const google: Record<string, IdentidadeGoogle> = {
  'tok-gente': { sub: 'sub-gente', email: 'gente@exemplo.com', nome: 'Gente do Google', foto: null },
  'tok-vitima': { sub: 'sub-vitima', email: 'vitima@exemplo.com', nome: 'Vítima', foto: null },
  'tok-admin': { sub: 'sub-admin', email: 'hrocha85@gmail.com', nome: 'Henrique', foto: null },
};
const verificarGoogle = async (t: string) => google[t.replace(/^x+/, '')] ?? (() => { throw naoAutorizado('Token do Google inválido.'); })();

describe.skipIf(!temMysql)('login com e-mail e senha (MySQL)', () => {
  let app: FastifyInstance;
  let db: DbMy;
  let fechar: () => Promise<void>;
  let agora = Date.parse('2026-12-06T12:00:00Z');
  const caixa: Mensagem[] = [];
  let falhaEnvio = false;
  const mailer: Mailer = { descricao: 'teste', async enviar(m) { if (falhaEnvio) throw new Error('smtp fora'); caixa.push(m); } };
  let n = 0;
  const ipNovo = () => `10.1.${Math.floor(++n / 250)}.${n % 250}`;

  const chamar = (method: 'GET' | 'POST', url: string, payload?: unknown, o: { ip?: string; token?: string } = {}) =>
    app.inject({ method, url, ...(payload !== undefined ? { payload: payload as object } : {}), remoteAddress: o.ip ?? ipNovo(), headers: o.token ? { authorization: `Bearer ${o.token}` } : {} });
  const post = (url: string, payload: unknown, o?: { ip?: string; token?: string }) => chamar('POST', url, payload, o);
  const ultimoLink = (para: string, rota: string) => {
    const m = [...caixa].reverse().find((x) => x.para === para && x.texto.includes(rota));
    const t = m && /token=([^\s&]+)/.exec(m.texto)?.[1];
    return t ? decodeURIComponent(t) : undefined;
  };
  const esperarEmail = async (para: string, rota: string) => {
    for (let i = 0; i < 100; i++) { const t = ultimoLink(para, rota); if (t) return t; await new Promise((r) => setTimeout(r, 20)); }
    throw new Error(`e-mail para ${para} não chegou`);
  };
  const cadastrar = async (email: string, senha = 'senha-forte-1', nome = 'Maria Souza') => {
    const r = await post('/api/auth/cadastro', { nome, email, senha });
    expect(r.statusCode, r.body).toBe(200);
    return r.json() as { token: string; usuario: { id: string; email: string; nivel: string; emailVerificado: boolean; temSenha: boolean }; emailEnviado: boolean };
  };

  beforeAll(async () => {
    ({ db, fechar } = await criarBancoMysqlDeTeste());
    app = await criarApp({
      usuarios: new UsuariosMysql(db, ['hrocha85@gmail.com']),
      contas: new ContasMysql(db, ['hrocha85@gmail.com'], () => agora),
      mailer,
      appUrl: 'https://site.teste/',
      sessoes: criarSessoes('s'.repeat(40)),
      verificarGoogle,
      agora: () => new Date(agora),
      apiKey: 'chave-adm-123',
    });
  });
  afterAll(async () => { await app?.close(); await fechar?.(); });

  it('cadastro: cria conta sem e-mail confirmado, devolve sessão, manda o link e não guarda a senha', async () => {
    const c = await cadastrar('Maria@Exemplo.com');
    expect(c.usuario).toMatchObject({ email: 'maria@exemplo.com', nivel: 'cadastrado', emailVerificado: false, temSenha: true });
    expect(c.emailEnviado).toBe(true);
    expect(JSON.stringify(c)).not.toMatch(/senha_hash|scrypt/);
    const msg = caixa.find((m) => m.para === 'maria@exemplo.com')!;
    expect(msg.assunto).toContain('Confirme');
    expect(msg.html).toContain('https://site.teste/confirmar-email?token=');
    const me = await chamar('GET', '/api/me', undefined, { token: c.token });
    expect(me.statusCode).toBe(200);
    expect(me.json().usuario).toMatchObject({ email: 'maria@exemplo.com', emailVerificado: false, temSenha: true });
    expect(JSON.stringify(me.json())).not.toMatch(/senha_hash|scrypt/);
    const [row] = await db.query<{ senha_hash: string }>("SELECT senha_hash FROM usuarios WHERE email = 'maria@exemplo.com'");
    expect(row!.senha_hash).toMatch(/^scrypt\$/);
    expect(row!.senha_hash).not.toContain('senha-forte-1');
  });

  it('cadastro: valida nome, e-mail e senha', async () => {
    expect((await post('/api/auth/cadastro', { nome: 'Ana', email: 'ana@exemplo.com', senha: 'curta' })).statusCode).toBe(400);
    expect((await post('/api/auth/cadastro', { nome: 'Ana', email: 'nao-e-email', senha: 'senha-forte-1' })).statusCode).toBe(400);
    expect((await post('/api/auth/cadastro', { nome: '', email: 'ana@exemplo.com', senha: 'senha-forte-1' })).statusCode).toBe(400);
    expect((await post('/api/auth/cadastro', { nome: 'Ana', email: 'ana@exemplo.com', senha: '12345678' })).statusCode).toBe(400);
    expect((await post('/api/auth/cadastro', { nome: 'Ana', email: 'ana@exemplo.com', senha: 'ana@exemplo.com' })).statusCode).toBe(400);
    expect((await post('/api/auth/cadastro', { nome: 'Ana', email: 'ana@exemplo.com', senha: 'x'.repeat(129) })).statusCode).toBe(400);
    const [r] = await db.query<{ n: number }>("SELECT COUNT(*) AS n FROM usuarios WHERE email = 'ana@exemplo.com'");
    expect(Number(r!.n)).toBe(0);
  });

  it('cadastro com e-mail que já existe (e-mail/senha ou Google): 409 e a conta não muda', async () => {
    const g = await post('/api/auth/google', { credential: 'x'.repeat(20) + 'tok-gente' });
    expect(g.statusCode).toBe(200);
    const r = await post('/api/auth/cadastro', { nome: 'Invasor', email: 'gente@exemplo.com', senha: 'senha-do-invasor' });
    expect(r.statusCode).toBe(409);
    expect(r.json().codigo).toBe('EMAIL_JA_CADASTRADO');
    const [u] = await db.query<{ nome: string; senha_hash: string | null }>("SELECT nome, senha_hash FROM usuarios WHERE email = 'gente@exemplo.com'");
    expect(u).toMatchObject({ nome: 'Gente do Google', senha_hash: null });
    expect((await post('/api/auth/entrar', { email: 'gente@exemplo.com', senha: 'senha-do-invasor' })).statusCode).toBe(401);
    expect((await post('/api/auth/cadastro', { nome: 'Outra', email: 'maria@exemplo.com', senha: 'outra-senha-9' })).statusCode).toBe(409);
  });

  it('entrar: sessão igual à do Google; erro genérico para senha errada, e-mail inexistente e conta só Google', async () => {
    const ok = await post('/api/auth/entrar', { email: ' MARIA@exemplo.com ', senha: 'senha-forte-1' });
    expect(ok.statusCode).toBe(200);
    expect((await chamar('GET', '/api/me', undefined, { token: ok.json().token })).statusCode).toBe(200);
    const erros = await Promise.all([
      post('/api/auth/entrar', { email: 'maria@exemplo.com', senha: 'errada-errada' }),
      post('/api/auth/entrar', { email: 'ninguem@exemplo.com', senha: 'senha-forte-1' }),
      post('/api/auth/entrar', { email: 'gente@exemplo.com', senha: 'senha-forte-1' }),
    ]);
    for (const e of erros) expect(e.statusCode).toBe(401);
    expect(new Set(erros.map((e) => e.body)).size).toBe(1);
    expect(erros[0]!.json()).toMatchObject({ codigo: 'CREDENCIAIS_INVALIDAS', erro: 'E-mail ou senha incorretos.' });
  });

  it('entrar: limita tentativas por IP + e-mail (429), sem afetar outro IP', async () => {
    const ip = '10.9.9.9';
    for (let i = 0; i < 8; i++) expect((await post('/api/auth/entrar', { email: 'maria@exemplo.com', senha: 'errada-errada' }, { ip })).statusCode).toBe(401);
    expect((await post('/api/auth/entrar', { email: 'maria@exemplo.com', senha: 'senha-forte-1' }, { ip })).statusCode).toBe(429);
    expect((await post('/api/auth/entrar', { email: 'maria@exemplo.com', senha: 'senha-forte-1' }, { ip: '10.9.9.10' })).statusCode).toBe(200);
  });

  it('confirmar e-mail: POST e GET, clique repetido não quebra, link inválido e vencido', async () => {
    const c = await cadastrar('joao@exemplo.com', 'senha-forte-2', 'João');
    const t = await esperarEmail('joao@exemplo.com', '/confirmar-email');
    expect((await chamar('GET', '/api/auth/confirmar-email?token=' + 'a'.repeat(30))).statusCode).toBe(400);
    const r = await post('/api/auth/confirmar-email', { token: t });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ ok: true, jaConfirmado: false, email: 'joao@exemplo.com' });
    const de_novo = await chamar('GET', `/api/auth/confirmar-email?token=${t}`);
    expect(de_novo.json()).toMatchObject({ ok: true, jaConfirmado: true });
    const me = await chamar('GET', '/api/me', undefined, { token: c.token });
    expect(me.json().usuario.emailVerificado).toBe(true);

    const k = await cadastrar('vencido@exemplo.com', 'senha-forte-3', 'Vencido');
    const tv = await esperarEmail('vencido@exemplo.com', '/confirmar-email');
    agora += 49 * 3_600_000;
    const exp = await post('/api/auth/confirmar-email', { token: tv });
    expect(exp.statusCode).toBe(400);
    expect(exp.json().codigo).toBe('LINK_EXPIRADO');
    agora -= 49 * 3_600_000;
    void k;
  });

  it('reenviar confirmação: gera link novo e o antigo deixa de valer', async () => {
    const c = await cadastrar('rita@exemplo.com', 'senha-forte-4', 'Rita');
    const antigo = await esperarEmail('rita@exemplo.com', '/confirmar-email');
    expect((await post('/api/auth/reenviar-confirmacao', {})).statusCode).toBe(401);
    const r = await post('/api/auth/reenviar-confirmacao', {}, { token: c.token });
    expect(r.json()).toMatchObject({ ok: true, jaConfirmado: false, emailEnviado: true });
    const novo = ultimoLink('rita@exemplo.com', '/confirmar-email');
    expect(novo).not.toBe(antigo);
    expect((await post('/api/auth/confirmar-email', { token: antigo })).statusCode).toBe(400);
    expect((await post('/api/auth/confirmar-email', { token: novo })).statusCode).toBe(200);
    expect((await post('/api/auth/reenviar-confirmacao', {}, { token: c.token })).json().jaConfirmado).toBe(true);
  });

  it('só o hash do token fica no banco', async () => {
    await cadastrar('hash@exemplo.com', 'senha-forte-5', 'Hash');
    const t = await esperarEmail('hash@exemplo.com', '/confirmar-email');
    const linhas = await db.query<{ token_hash: string }>('SELECT token_hash FROM usuario_tokens');
    expect(linhas.length).toBeGreaterThan(0);
    expect(linhas.every((l) => l.token_hash !== t && /^[0-9a-f]{64}$/.test(l.token_hash))).toBe(true);
  });

  it('esqueci a senha: sempre 200; só manda e-mail se a conta existe; redefinir troca a senha, confirma o e-mail e derruba sessões', async () => {
    const c = await cadastrar('paula@exemplo.com', 'senha-antiga-1', 'Paula');
    const inexistente = await post('/api/auth/esqueci-senha', { email: 'fantasma@exemplo.com' });
    const existente = await post('/api/auth/esqueci-senha', { email: 'paula@exemplo.com' });
    expect(inexistente.statusCode).toBe(200);
    expect(existente.statusCode).toBe(200);
    expect(inexistente.body).toBe(existente.body);
    const t = await esperarEmail('paula@exemplo.com', '/redefinir-senha');
    expect(caixa.some((m) => m.para === 'fantasma@exemplo.com')).toBe(false);

    expect((await post('/api/auth/redefinir-senha', { token: t, senha: 'curta' })).statusCode).toBe(400);
    expect((await post('/api/auth/redefinir-senha', { token: 'z'.repeat(40), senha: 'senha-nova-123' })).statusCode).toBe(400);
    const r = await post('/api/auth/redefinir-senha', { token: t, senha: 'senha-nova-123' });
    expect(r.statusCode).toBe(200);
    expect(r.json().usuario).toMatchObject({ emailVerificado: true, temSenha: true });
    expect((await post('/api/auth/redefinir-senha', { token: t, senha: 'outra-senha-123' })).statusCode).toBe(400); // uso único
    expect((await chamar('GET', '/api/me', undefined, { token: c.token })).statusCode).toBe(401); // sessão antiga caiu
    expect((await chamar('GET', '/api/me', undefined, { token: r.json().token })).statusCode).toBe(200);
    expect((await post('/api/auth/entrar', { email: 'paula@exemplo.com', senha: 'senha-antiga-1' })).statusCode).toBe(401);
    expect((await post('/api/auth/entrar', { email: 'paula@exemplo.com', senha: 'senha-nova-123' })).statusCode).toBe(200);
  });

  it('link de redefinição vencido não funciona', async () => {
    await cadastrar('vera@exemplo.com', 'senha-antiga-2', 'Vera');
    await post('/api/auth/esqueci-senha', { email: 'vera@exemplo.com' });
    const t = await esperarEmail('vera@exemplo.com', '/redefinir-senha');
    agora += 61 * 60_000;
    const r = await post('/api/auth/redefinir-senha', { token: t, senha: 'senha-nova-123' });
    expect(r.statusCode).toBe(400);
    expect(r.json().codigo).toBe('LINK_EXPIRADO');
    agora -= 61 * 60_000;
  });

  it('conta só do Google ganha senha apenas pelo link do e-mail; o Google continua funcionando', async () => {
    const g = await post('/api/auth/google', { credential: 'x'.repeat(20) + 'tok-gente' });
    await post('/api/auth/esqueci-senha', { email: 'gente@exemplo.com' });
    const t = await esperarEmail('gente@exemplo.com', '/redefinir-senha');
    const r = await post('/api/auth/redefinir-senha', { token: t, senha: 'minha-senha-nova-1' });
    expect(r.statusCode).toBe(200);
    expect(r.json().usuario.id).toBe(g.json().usuario.id);
    expect((await post('/api/auth/entrar', { email: 'gente@exemplo.com', senha: 'minha-senha-nova-1' })).statusCode).toBe(200);
    const g2 = await post('/api/auth/google', { credential: 'x'.repeat(20) + 'tok-gente' });
    expect(g2.statusCode).toBe(200);
    expect(g2.json().usuario.id).toBe(g.json().usuario.id);
  });

  it('esqueci a senha: limite por e-mail não revela nada (continua 200) e por IP dá 429', async () => {
    await cadastrar('lim@exemplo.com', 'senha-forte-6', 'Lim');
    const antes = caixa.filter((m) => m.para === 'lim@exemplo.com' && m.texto.includes('/redefinir-senha')).length;
    for (let i = 0; i < 5; i++) expect((await post('/api/auth/esqueci-senha', { email: 'lim@exemplo.com' })).statusCode).toBe(200);
    const enviados = () => caixa.filter((m) => m.para === 'lim@exemplo.com' && m.texto.includes('/redefinir-senha')).length - antes;
    // o envio é em segundo plano: espera os 3 permitidos chegarem (até 5 s) e confere que um 4º não veio
    for (let i = 0; i < 250 && enviados() < 3; i++) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 300));
    expect(enviados()).toBe(3);
    const ip = '10.7.7.7';
    for (let i = 0; i < 10; i++) await post('/api/auth/esqueci-senha', { email: `x${i}@exemplo.com` }, { ip });
    expect((await post('/api/auth/esqueci-senha', { email: 'x@exemplo.com' }, { ip })).statusCode).toBe(429);
  });

  it('trocar senha: exige a atual, derruba as outras sessões e mantém esta; conta só Google => 403', async () => {
    const c = await cadastrar('tiago@exemplo.com', 'senha-forte-7', 'Tiago');
    const outra = (await post('/api/auth/entrar', { email: 'tiago@exemplo.com', senha: 'senha-forte-7' })).json().token;
    expect((await post('/api/auth/trocar-senha', { senhaAtual: 'senha-forte-7', senhaNova: 'nova-senha-88' })).statusCode).toBe(401);
    const errada = await post('/api/auth/trocar-senha', { senhaAtual: 'chute-chute-1', senhaNova: 'nova-senha-88' }, { token: c.token });
    expect(errada.statusCode).toBe(400);
    expect(errada.json().codigo).toBe('SENHA_ATUAL_INCORRETA');
    expect((await post('/api/auth/trocar-senha', { senhaAtual: 'senha-forte-7', senhaNova: 'curta' }, { token: c.token })).statusCode).toBe(400);
    const r = await post('/api/auth/trocar-senha', { senhaAtual: 'senha-forte-7', senhaNova: 'nova-senha-88' }, { token: c.token });
    expect(r.statusCode).toBe(200);
    expect((await chamar('GET', '/api/me', undefined, { token: r.json().token })).statusCode).toBe(200);
    expect((await chamar('GET', '/api/me', undefined, { token: c.token })).statusCode).toBe(401);
    expect((await chamar('GET', '/api/me', undefined, { token: outra })).statusCode).toBe(401);
    expect((await post('/api/auth/entrar', { email: 'tiago@exemplo.com', senha: 'nova-senha-88' })).statusCode).toBe(200);

    const g = await post('/api/auth/google', { credential: 'x'.repeat(20) + 'tok-vitima' });
    const so = await post('/api/auth/trocar-senha', { senhaAtual: 'qualquer-coisa', senhaNova: 'nova-senha-88' }, { token: g.json().token });
    expect(so.statusCode).toBe(403);
    expect(so.json().codigo).toBe('SEM_SENHA');
  });

  it('pré-sequestro: senha de conta não confirmada some quando o dono entra pelo Google', async () => {
    await db.run("DELETE FROM usuarios WHERE email = 'vitima@exemplo.com'");
    const atacante = await cadastrar('vitima@exemplo.com', 'senha-do-atacante', 'Atacante');
    expect((await post('/api/auth/entrar', { email: 'vitima@exemplo.com', senha: 'senha-do-atacante' })).statusCode).toBe(200);
    const g = await post('/api/auth/google', { credential: 'x'.repeat(20) + 'tok-vitima' });
    expect(g.statusCode).toBe(200);
    expect(g.json().usuario).toMatchObject({ id: atacante.usuario.id, emailVerificado: true, temSenha: false });
    expect((await post('/api/auth/entrar', { email: 'vitima@exemplo.com', senha: 'senha-do-atacante' })).statusCode).toBe(401);
    expect((await chamar('GET', '/api/me', undefined, { token: atacante.token })).statusCode).toBe(401); // sessão do atacante caiu
  });

  it('e-mail de admin: cadastro nunca vira admin; só depois de confirmar o e-mail', async () => {
    const c = await cadastrar('hrocha85@gmail.com', 'senha-do-henrique-1', 'Henrique');
    expect(c.usuario.nivel).toBe('cadastrado');
    expect((await chamar('GET', '/api/me', undefined, { token: c.token })).json().usuario.nivel).toBe('cadastrado');
    const t = await esperarEmail('hrocha85@gmail.com', '/confirmar-email');
    expect((await post('/api/auth/confirmar-email', { token: t })).statusCode).toBe(200);
    const [u] = await db.query<{ nivel: string }>("SELECT nivel FROM usuarios WHERE email = 'hrocha85@gmail.com'");
    expect(u!.nivel).toBe('admin');
    // Google no mesmo e-mail liga na mesma conta
    const g = await post('/api/auth/google', { credential: 'x'.repeat(20) + 'tok-admin' });
    expect(g.json().usuario).toMatchObject({ id: c.usuario.id, nivel: 'admin' });
    expect(g.json().usuario.temSenha).toBe(true); // confirmada: a senha continua
  });

  it('pedidos de token ao mesmo tempo para o mesmo usuário não falham (deadlock é repetido)', async () => {
    const c = await cadastrar('paralelo@exemplo.com', 'senha-forte-10', 'Paralelo');
    const contas = new ContasMysql(db, [], () => agora);
    const tokens = await Promise.all(Array.from({ length: 10 }, () => contas.emitirToken(c.usuario.id, 'redefinir_senha', 60_000)));
    expect(new Set(tokens).size).toBe(10);
  });

  it('conta bloqueada pelo painel não entra com e-mail e senha (403)', async () => {
    await cadastrar('bloq@exemplo.com', 'senha-forte-9', 'Bloq');
    await db.run("UPDATE usuarios SET bloqueado = 1 WHERE email = 'bloq@exemplo.com'");
    const r = await post('/api/auth/entrar', { email: 'bloq@exemplo.com', senha: 'senha-forte-9' });
    expect(r.statusCode).toBe(403);
    expect(r.json().codigo).toBe('CONTA_BLOQUEADA');
  });

  it('falha no envio do e-mail não impede o cadastro (emailEnviado = false)', async () => {
    falhaEnvio = true;
    try {
      const c = await cadastrar('sememail@exemplo.com', 'senha-forte-8', 'Sem Email');
      expect(c.emailEnviado).toBe(false);
      expect((await post('/api/auth/entrar', { email: 'sememail@exemplo.com', senha: 'senha-forte-8' })).statusCode).toBe(200);
    } finally { falhaEnvio = false; }
  });

  it('sem JWT/banco o login por e-mail responde 503', async () => {
    const sem = await criarApp({});
    expect((await sem.inject({ method: 'POST', url: '/api/auth/entrar', payload: { email: 'a@b.com', senha: 'x' } })).statusCode).toBe(503);
    await sem.close();
  });
});
