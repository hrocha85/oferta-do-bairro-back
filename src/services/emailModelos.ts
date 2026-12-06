import type { Mensagem } from './email.js';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function modelo(titulo: string, ola: string, paragrafos: string[], botao: string, link: string, rodape: string): Pick<Mensagem, 'html' | 'texto'> {
  const html = `<!doctype html><html lang="pt-BR"><body style="margin:0;background:#f5f1ea;font-family:Arial,Helvetica,sans-serif;color:#2b2b2b">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="480" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:12px;padding:28px">
<tr><td style="font-size:20px;font-weight:bold;color:#c0392b;padding-bottom:12px">Ofertas do Bairro</td></tr>
<tr><td style="font-size:18px;font-weight:bold;padding-bottom:12px">${esc(titulo)}</td></tr>
<tr><td style="font-size:15px;line-height:1.5;padding-bottom:8px">${esc(ola)}</td></tr>
${paragrafos.map((p) => `<tr><td style="font-size:15px;line-height:1.5;padding-bottom:8px">${esc(p)}</td></tr>`).join('\n')}
<tr><td style="padding:16px 0"><a href="${esc(link)}" style="background:#c0392b;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:bold;display:inline-block">${esc(botao)}</a></td></tr>
<tr><td style="font-size:13px;line-height:1.5;color:#666;padding-bottom:8px">Se o botão não funcionar, copie e cole este endereço no navegador:<br><a href="${esc(link)}" style="color:#c0392b;word-break:break-all">${esc(link)}</a></td></tr>
<tr><td style="font-size:12px;line-height:1.5;color:#888;border-top:1px solid #eee;padding-top:12px">${esc(rodape)}</td></tr>
</table></td></tr></table></body></html>`;
  const texto = [titulo, '', ola, '', ...paragrafos, '', `${botao}: ${link}`, '', rodape].join('\n');
  return { html, texto };
}

const primeiroNome = (nome: string | null) => (nome?.trim().split(/\s+/)[0] ?? '') || '';
const ola = (nome: string | null) => (primeiroNome(nome) ? `Olá, ${primeiroNome(nome)}!` : 'Olá!');

export function emailConfirmarEmail(para: string, nome: string | null, link: string): Mensagem {
  const assunto = 'Confirme seu e-mail no Ofertas do Bairro';
  return {
    para, assunto,
    ...modelo('Confirme seu e-mail', ola(nome), ['Falta só confirmar que este e-mail é seu. O link vale por 48 horas.'], 'Confirmar e-mail', link,
      'Se você não criou uma conta no Ofertas do Bairro, ignore esta mensagem: nada será feito.'),
  };
}

export function emailRedefinirSenha(para: string, nome: string | null, link: string): Mensagem {
  const assunto = 'Redefinir sua senha no Ofertas do Bairro';
  return {
    para, assunto,
    ...modelo('Redefinir sua senha', ola(nome), ['Recebemos um pedido para criar ou redefinir a senha da sua conta. O link vale por 1 hora e só pode ser usado uma vez.'], 'Escolher nova senha', link,
      'Se não foi você quem pediu, ignore esta mensagem: sua senha continua a mesma.'),
  };
}
