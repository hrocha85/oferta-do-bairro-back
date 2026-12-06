import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { DbMy } from './conexao.js';
import { iso, paraUsuario, type LinhaUsuario, type Usuario } from './usuarios.js';

export type TipoToken = 'confirmar_email' | 'redefinir_senha';
export type ResultadoToken = { estado: 'ok' | 'usado' | 'expirado'; usuarioId: string } | { estado: 'invalido' };

type Linha = LinhaUsuario & { senha_hash: string | null; email_verificado_em: string | null };

const datetime = (ms: number) => new Date(ms).toISOString().replace('T', ' ').replace('Z', '');
export const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');

/** Contas com e-mail e senha: cadastro, senha, e-mail confirmado e tokens de uso único (confirmar e-mail / redefinir senha). */
export class ContasMysql {
  constructor(private readonly db: DbMy, private readonly adminEmails: readonly string[] = [], private readonly agora: () => number = Date.now) {}

  async porEmail(email: string): Promise<{ usuario: Usuario; senhaHash: string | null } | undefined> {
    const [r] = await this.db.query<Linha>('SELECT * FROM usuarios WHERE email = ?', [email]);
    return r ? { usuario: paraUsuario(r), senhaHash: r.senha_hash } : undefined;
  }

  async porId(id: string): Promise<{ usuario: Usuario; senhaHash: string | null } | undefined> {
    const [r] = await this.db.query<Linha>('SELECT * FROM usuarios WHERE id = ?', [id]);
    return r ? { usuario: paraUsuario(r), senhaHash: r.senha_hash } : undefined;
  }

  /** Cria a conta (sempre `cadastrado` e sem e-mail confirmado). `undefined` se o e-mail já existe (inclusive criado pelo Google). */
  async criar(d: { nome: string; email: string; senhaHash: string }): Promise<Usuario | undefined> {
    const id = randomUUID();
    try {
      await this.db.run('INSERT INTO usuarios (id, email, nome, nivel, senha_hash, ultimo_login_em) VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP(3))', [id, d.email, d.nome, 'cadastrado', d.senhaHash]);
    } catch (e) {
      if ((e as { code?: string }).code === 'ER_DUP_ENTRY') return undefined;
      throw e;
    }
    return (await this.porId(id))!.usuario;
  }

  async registrarLogin(id: string) {
    await this.db.run('UPDATE usuarios SET ultimo_login_em = CURRENT_TIMESTAMP(3) WHERE id = ?', [id]);
  }

  /** Gera um token novo (os pendentes do mesmo tipo deixam de valer). Só o hash vai para o banco. */
  async emitirToken(usuarioId: string, tipo: TipoToken, validadeMs: number): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    // pedidos seguidos do mesmo usuário disputam as mesmas linhas: se o banco abortar um por deadlock, tenta de novo
    for (let tentativa = 1; ; tentativa++) {
      const t = this.agora();
      try {
        await this.db.transacao(async (tx) => {
          await tx.run('UPDATE usuario_tokens SET usado_em = ? WHERE usuario_id = ? AND tipo = ? AND usado_em IS NULL', [datetime(t), usuarioId, tipo]);
          await tx.run('INSERT INTO usuario_tokens (usuario_id, tipo, token_hash, expira_em) VALUES (?, ?, ?, ?)', [usuarioId, tipo, hashToken(token), datetime(t + validadeMs)]);
        });
        return token;
      } catch (e) {
        const codigo = (e as { code?: string }).code;
        if (tentativa >= 4 || (codigo !== 'ER_LOCK_DEADLOCK' && codigo !== 'ER_LOCK_WAIT_TIMEOUT')) throw e;
        await new Promise((r) => setTimeout(r, 25 * tentativa));
      }
    }
  }

  /** Marca o token como usado se ele existe, é do tipo certo, não foi usado e não venceu. */
  async consumirToken(token: string, tipo: TipoToken): Promise<ResultadoToken> {
    return this.db.transacao(async (tx) => {
      const [r] = await tx.query<{ id: number; usuario_id: string; usado_em: string | null; expira_em: string }>(
        'SELECT id, usuario_id, usado_em, expira_em FROM usuario_tokens WHERE token_hash = ? AND tipo = ? FOR UPDATE', [hashToken(token), tipo]);
      if (!r) return { estado: 'invalido' as const };
      if (r.usado_em) return { estado: 'usado' as const, usuarioId: r.usuario_id };
      if (Date.parse(iso(r.expira_em)) <= this.agora()) return { estado: 'expirado' as const, usuarioId: r.usuario_id };
      await tx.run('UPDATE usuario_tokens SET usado_em = ? WHERE id = ?', [datetime(this.agora()), r.id]);
      return { estado: 'ok' as const, usuarioId: r.usuario_id };
    });
  }

  /** E-mail comprovado. Só aqui (e no Google) o e-mail de admin vira admin: quem só digitou o e-mail nunca ganha acesso. */
  async confirmarEmail(id: string): Promise<Usuario> {
    await this.db.run(
      `UPDATE usuarios SET email_verificado_em = COALESCE(email_verificado_em, CURRENT_TIMESTAMP(3)), nivel = IF(FIND_IN_SET(email, ?) > 0, 'admin', nivel) WHERE id = ?`,
      [this.adminEmails.join(','), id]);
    return (await this.porId(id))!.usuario;
  }

  /** Define a senha (cadastro por link de redefinição, ou troca): derruba as sessões antigas. `comprovaEmail` quando veio do link do e-mail. */
  async definirSenha(id: string, senhaHash: string, comprovaEmail: boolean): Promise<Usuario> {
    await this.db.transacao(async (tx) => {
      await tx.run('UPDATE usuarios SET senha_hash = ?, sessao_versao = sessao_versao + 1 WHERE id = ?', [senhaHash, id]);
      if (comprovaEmail) {
        await tx.run('UPDATE usuario_tokens SET usado_em = CURRENT_TIMESTAMP(3) WHERE usuario_id = ? AND tipo = ? AND usado_em IS NULL', [id, 'redefinir_senha']);
      }
    });
    return comprovaEmail ? this.confirmarEmail(id) : (await this.porId(id))!.usuario;
  }
}
