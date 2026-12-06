import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ContasMysql } from '../data/mysql/contas.js';
import type { Usuario } from '../data/mysql/usuarios.js';
import { ErroApi } from '../domain/erros.js';
import type { Sessoes } from '../services/auth.js';
import type { Mailer } from '../services/email.js';
import { emailConfirmarEmail, emailRedefinirSenha } from '../services/emailModelos.js';
import { criarLimiteTaxa } from '../services/limiteTaxa.js';
import { conferirSenha, conferirSenhaFalsa, hashSenha } from '../services/senha.js';
import { contaBloqueada, loginIndisponivel, type Autenticador } from './autenticacao.js';
import { publico } from './usuarios.js';

const HORA = 3_600_000;
export const VALIDADE_CONFIRMAR_EMAIL_MS = 48 * HORA;
export const VALIDADE_REDEFINIR_SENHA_MS = 1 * HORA;

const email = z.string().trim().toLowerCase().email('Digite um e-mail válido.').max(255, 'E-mail muito longo.');
const SENHAS_FRACAS = new Set(['12345678', '123456789', '1234567890', '11111111', '00000000', 'password', 'senha123', 'senha1234', 'qwertyui', 'abcd1234', 'brasil123']);
const senhaNova = z.string().min(8, 'A senha precisa ter pelo menos 8 caracteres.').max(128, 'A senha pode ter no máximo 128 caracteres.')
  .refine((s) => !SENHAS_FRACAS.has(s.toLowerCase()) && new Set(s).size > 2, 'Escolha uma senha menos óbvia.');
const nome = z.string().trim().min(2, 'Digite seu nome.').max(120, 'Nome muito longo.');
const token = z.string().trim().min(20).max(200);

export interface DependenciasContas {
  contas: ContasMysql | undefined;
  sessoes: Sessoes | undefined;
  auth: Autenticador;
  mailer: Mailer | undefined;
  /** endereço do site, para os links dos e-mails (padrão https://ofertadobairro.upbase.com.br) */
  appUrl?: string;
  agora?: () => number;
}

const muitas = () => new ErroApi(429, 'MUITAS_REQUISICOES', 'Muitas tentativas. Tente de novo em alguns minutos.');
const credenciaisInvalidas = () => new ErroApi(401, 'CREDENCIAIS_INVALIDAS', 'E-mail ou senha incorretos.');

/** Cadastro e login com e-mail e senha, confirmação de e-mail e redefinição de senha. A sessão é a mesma do login Google. */
export async function registrarRotasContas(app: FastifyInstance, d: DependenciasContas) {
  const appUrl = (d.appUrl ?? 'https://ofertadobairro.upbase.com.br').replace(/\/+$/, '');
  const contas = () => d.contas ?? (() => { throw loginIndisponivel(); })();
  const sessoes = () => d.sessoes ?? (() => { throw loginIndisponivel(); })();
  const disponivel = () => { if (!d.contas || !d.sessoes) throw loginIndisponivel(); };
  const ag = d.agora;

  const cadastroPorIp = criarLimiteTaxa(10, HORA, ag);
  const entrarPorIpEmail = criarLimiteTaxa(8, 15 * 60_000, ag);
  const entrarPorIp = criarLimiteTaxa(40, 15 * 60_000, ag);
  const esqueciPorIp = criarLimiteTaxa(10, HORA, ag);
  const esqueciPorEmail = criarLimiteTaxa(3, HORA, ag);
  const tokenPorIp = criarLimiteTaxa(30, HORA, ag);
  const reenviarPorUsuario = criarLimiteTaxa(3, HORA, ag);
  const trocarPorUsuario = criarLimiteTaxa(10, HORA, ag);

  const sessao = async (u: Usuario) => {
    if (u.bloqueado) throw contaBloqueada();
    const s = await sessoes().emitir({ usuarioId: u.id, email: u.email, nivel: u.nivel, versao: u.sessaoVersao });
    return { token: s.token, expiraEm: s.expiraEm, usuario: publico(u) };
  };

  /** envia sem nunca derrubar a requisição: devolve se o servidor de saída aceitou a mensagem */
  const enviar = async (m: Parameters<Mailer['enviar']>[0]): Promise<boolean> => {
    if (!d.mailer) { app.log.warn('envio de e-mail desligado (sem SMTP_URL nem sendmail)'); return false; }
    try {
      await Promise.race([d.mailer.enviar(m), new Promise<never>((_, rej) => setTimeout(() => rej(new Error('tempo esgotado')), 15_000).unref())]);
      return true;
    } catch (e) {
      app.log.error({ err: (e as Error).message }, 'falha ao enviar e-mail');
      return false;
    }
  };

  const enviarConfirmacao = async (u: Usuario) => {
    const t = await contas().emitirToken(u.id, 'confirmar_email', VALIDADE_CONFIRMAR_EMAIL_MS);
    return enviar(emailConfirmarEmail(u.email, u.nome, `${appUrl}/confirmar-email?token=${encodeURIComponent(t)}`));
  };

  app.post('/api/auth/cadastro', async (req) => {
    disponivel();
    if (!cadastroPorIp(req.ip)) throw muitas();
    const b = z.object({ nome, email, senha: senhaNova }).parse(req.body);
    if (b.senha.toLowerCase() === b.email) throw new ErroApi(400, 'SENHA_FRACA', 'A senha não pode ser igual ao e-mail.');
    const u = await contas().criar({ nome: b.nome, email: b.email, senhaHash: await hashSenha(b.senha) });
    // Nunca assume uma conta que já existe (nem uma criada pelo Google): para criar senha nela, só pelo link do e-mail.
    if (!u) throw new ErroApi(409, 'EMAIL_JA_CADASTRADO', 'Já existe uma conta com este e-mail. Entre com ela, ou use "Esqueci minha senha" para criar ou trocar a senha (enviamos um link para o seu e-mail).');
    const emailEnviado = await enviarConfirmacao(u);
    return { ...(await sessao(u)), emailEnviado };
  });

  app.post('/api/auth/entrar', async (req) => {
    disponivel();
    const b = z.object({ email, senha: z.string().min(1).max(128) }).parse(req.body);
    if (!entrarPorIp(req.ip) || !entrarPorIpEmail(`${req.ip}|${b.email}`)) throw muitas();
    const c = await contas().porEmail(b.email);
    // conta inexistente ou só do Google: mesma resposta e mesmo tempo de uma senha errada
    const ok = c?.senhaHash ? await conferirSenha(b.senha, c.senhaHash) : await conferirSenhaFalsa(b.senha);
    if (!c || !ok) throw credenciaisInvalidas();
    await contas().registrarLogin(c.usuario.id);
    return sessao(c.usuario);
  });

  /** o link do e-mail abre uma tela do app que chama este endpoint; o GET serve para quem abrir o link direto na API */
  const confirmar = async (ip: string, t: string) => {
    disponivel();
    if (!tokenPorIp(ip)) throw muitas();
    const r = await contas().consumirToken(t, 'confirmar_email');
    if (r.estado === 'invalido') throw new ErroApi(400, 'LINK_INVALIDO', 'Link inválido. Peça um novo e-mail de confirmação.');
    if (r.estado === 'expirado') throw new ErroApi(400, 'LINK_EXPIRADO', 'Este link venceu. Peça um novo e-mail de confirmação.');
    // link já usado: se o e-mail está confirmado, é um clique repetido (ou um antivírus que abriu o link antes)
    const u = r.estado === 'ok' ? await contas().confirmarEmail(r.usuarioId) : (await contas().porId(r.usuarioId))?.usuario;
    if (!u?.emailVerificado) throw new ErroApi(400, 'LINK_INVALIDO', 'Link inválido. Peça um novo e-mail de confirmação.');
    return { ok: true, jaConfirmado: r.estado === 'usado', email: u.email };
  };
  app.get('/api/auth/confirmar-email', async (req) => confirmar(req.ip, z.object({ token }).parse(req.query).token));
  app.post('/api/auth/confirmar-email', async (req) => confirmar(req.ip, z.object({ token }).parse(req.body).token));

  /** reenvia o e-mail de confirmação (banner "confirme seu e-mail") */
  app.post('/api/auth/reenviar-confirmacao', async (req) => {
    disponivel();
    const u = await d.auth.obrigatorio(req);
    if (!reenviarPorUsuario(u.id)) throw muitas();
    if (u.emailVerificado) return { ok: true, jaConfirmado: true };
    return { ok: true, jaConfirmado: false, emailEnviado: await enviarConfirmacao(u) };
  });

  /** Sempre 200 com a mesma resposta, exista a conta ou não (não revela quem tem conta). Serve também para quem entrou só pelo Google criar uma senha. */
  app.post('/api/auth/esqueci-senha', async (req) => {
    disponivel();
    if (!esqueciPorIp(req.ip)) throw muitas();
    const { email: e } = z.object({ email }).parse(req.body);
    const resposta = { ok: true, mensagem: 'Se este e-mail tiver conta, enviamos um link para criar uma nova senha. Ele vale por 1 hora.' };
    if (!esqueciPorEmail(e)) return resposta;
    // em segundo plano: o tempo da resposta não revela se a conta existe
    void (async () => {
      const c = await contas().porEmail(e);
      if (!c) return;
      const t = await contas().emitirToken(c.usuario.id, 'redefinir_senha', VALIDADE_REDEFINIR_SENHA_MS);
      await enviar(emailRedefinirSenha(c.usuario.email, c.usuario.nome, `${appUrl}/redefinir-senha?token=${encodeURIComponent(t)}`));
    })().catch((err) => app.log.error({ err: (err as Error).message }, 'falha no esqueci-senha'));
    return resposta;
  });

  app.post('/api/auth/redefinir-senha', async (req) => {
    disponivel();
    if (!tokenPorIp(req.ip)) throw muitas();
    const b = z.object({ token, senha: senhaNova }).parse(req.body);
    const r = await contas().consumirToken(b.token, 'redefinir_senha');
    if (r.estado === 'invalido' || r.estado === 'usado') throw new ErroApi(400, 'LINK_INVALIDO', 'Link inválido ou já usado. Peça um novo link em "Esqueci minha senha".');
    if (r.estado === 'expirado') throw new ErroApi(400, 'LINK_EXPIRADO', 'Este link venceu. Peça um novo link em "Esqueci minha senha".');
    const atual = await contas().porId(r.usuarioId);
    if (atual && b.senha.toLowerCase() === atual.usuario.email) throw new ErroApi(400, 'SENHA_FRACA', 'A senha não pode ser igual ao e-mail.');
    // o link chegou no e-mail: prova que ele é do dono. Todas as sessões antigas deixam de valer.
    const u = await contas().definirSenha(r.usuarioId, await hashSenha(b.senha), true);
    return sessao(u);
  });

  /** Troca a senha de quem está logado. Quem ainda não tem senha (só Google) cria pela redefinição, que prova o e-mail. */
  app.post('/api/auth/trocar-senha', async (req) => {
    disponivel();
    const u = await d.auth.obrigatorio(req);
    if (!trocarPorUsuario(u.id)) throw muitas();
    const b = z.object({ senhaAtual: z.string().min(1).max(128), senhaNova }).parse(req.body);
    const c = await contas().porId(u.id);
    if (!c?.senhaHash) throw new ErroApi(403, 'SEM_SENHA', 'Sua conta ainda não tem senha. Use "Esqueci minha senha" para criar uma (enviamos um link para o seu e-mail).');
    if (!(await conferirSenha(b.senhaAtual, c.senhaHash))) throw new ErroApi(400, 'SENHA_ATUAL_INCORRETA', 'A senha atual está incorreta.');
    if (b.senhaNova.toLowerCase() === u.email) throw new ErroApi(400, 'SENHA_FRACA', 'A senha não pode ser igual ao e-mail.');
    // sessões em outros aparelhos caem; esta continua com o token novo
    const novo = await contas().definirSenha(u.id, await hashSenha(b.senhaNova), false);
    return sessao(novo);
  });
}
