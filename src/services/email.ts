import { existsSync } from 'node:fs';
import nodemailer from 'nodemailer';

export interface Mensagem { para: string; assunto: string; html: string; texto: string }
/** Envia um e-mail; lança erro se não conseguir entregar ao servidor de saída. */
export interface Mailer { enviar(m: Mensagem): Promise<void>; readonly descricao: string }

export interface ConfigEmail {
  /** ex.: smtps://usuario:senha@servidor:465 (opcional; sem ele usa o sendmail do servidor) */
  smtpUrl?: string | undefined;
  /** remetente, ex.: "Ofertas do Bairro <ofertadobairro@upbase.com.br>" */
  remetente: string;
  /** caminho do sendmail (padrão /usr/sbin/sendmail) */
  sendmail?: string | undefined;
}

export const REMETENTE_PADRAO = 'Ofertas do Bairro <ofertadobairro@upbase.com.br>';

/** SMTP_URL se existir; senão o sendmail da hospedagem; senão `undefined` (o login por e-mail funciona, mas não envia e-mails). */
export function criarMailer(c: ConfigEmail): Mailer | undefined {
  let transporte: nodemailer.Transporter;
  let descricao: string;
  if (c.smtpUrl) {
    transporte = nodemailer.createTransport(c.smtpUrl);
    descricao = 'smtp';
  } else {
    const caminho = c.sendmail ?? '/usr/sbin/sendmail';
    if (!existsSync(caminho)) return undefined;
    transporte = nodemailer.createTransport({ sendmail: true, path: caminho, newline: 'unix' });
    descricao = `sendmail(${caminho})`;
  }
  return {
    descricao,
    async enviar(m) {
      await transporte.sendMail({ from: c.remetente, to: m.para, subject: m.assunto, html: m.html, text: m.texto, replyTo: c.remetente });
    },
  };
}
