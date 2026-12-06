import { describe, expect, it } from 'vitest';
import { conferirSenha, hashSenha } from '../src/services/senha.js';
import { criarMailer } from '../src/services/email.js';
import { emailRedefinirSenha } from '../src/services/emailModelos.js';

describe('senha (scrypt)', () => {
  it('guarda hash com sal, confere a certa e recusa a errada', async () => {
    const h = await hashSenha('minha senha 123');
    expect(h).toMatch(/^scrypt\$32768\$8\$3\$/);
    expect(h).not.toContain('minha senha');
    expect(await conferirSenha('minha senha 123', h)).toBe(true);
    expect(await conferirSenha('minha senha 124', h)).toBe(false);
    expect(await hashSenha('minha senha 123')).not.toBe(h); // sal diferente a cada vez
  });
  it('formato desconhecido nunca confere', async () => {
    expect(await conferirSenha('x', 'texto-qualquer')).toBe(false);
    expect(await conferirSenha('x', 'bcrypt$1$2$3$4$5')).toBe(false);
  });
});

describe('e-mail', () => {
  it('modelo em português escapa HTML e traz o link', () => {
    const m = emailRedefinirSenha('a@b.com', '<b>Ana</b> Silva', 'https://site/redefinir-senha?token=abc');
    expect(m.assunto).toContain('Redefinir');
    expect(m.html).toContain('&lt;b&gt;Ana&lt;/b&gt;');
    expect(m.html).toContain('href="https://site/redefinir-senha?token=abc"');
    expect(m.texto).toContain('https://site/redefinir-senha?token=abc');
  });
  it('sem SMTP_URL e sem sendmail no caminho, fica desligado', () => {
    expect(criarMailer({ remetente: 'x <x@x.com>', sendmail: '/nao/existe/sendmail' })).toBeUndefined();
    expect(criarMailer({ remetente: 'x <x@x.com>', smtpUrl: 'smtp://localhost:2525' })?.descricao).toBe('smtp');
  });
});
