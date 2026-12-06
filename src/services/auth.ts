import { createRemoteJWKSet, jwtVerify, SignJWT, type JWTVerifyGetKey } from 'jose';
import { ErroApi } from '../domain/erros.js';

/** Client id OAuth do site (público; é o mesmo `VITE_GOOGLE_CLIENT_ID` do front). */
export const GOOGLE_CLIENT_ID_PADRAO = '236843750207-4b48lt4ni7bik06mve353efss0q771kd.apps.googleusercontent.com';
const GOOGLE_ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];
const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';

export interface IdentidadeGoogle {
  sub: string;
  email: string;
  nome: string | null;
  foto: string | null;
}

export type VerificadorGoogle = (idToken: string) => Promise<IdentidadeGoogle>;

export const naoAutorizado = (msg = 'Sessão inválida ou expirada.') => new ErroApi(401, 'NAO_AUTORIZADO', msg);

/**
 * Valida o ID token do Google Identity Services no servidor: assinatura (chaves públicas do Google),
 * emissor, audiência (nosso client id), expiração e e-mail verificado.
 * `chaves` é injetável para os testes usarem um par de chaves local.
 */
export function criarVerificadorGoogle(clientIds: string[], chaves: JWTVerifyGetKey = createRemoteJWKSet(new URL(GOOGLE_JWKS_URL))): VerificadorGoogle {
  return async (idToken) => {
    let payload;
    try {
      ({ payload } = await jwtVerify(idToken, chaves, { issuer: GOOGLE_ISSUERS, audience: clientIds, clockTolerance: 30 }));
    } catch {
      throw naoAutorizado('Token do Google inválido.');
    }
    const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
    if (!payload.sub || !email) throw naoAutorizado('Token do Google sem e-mail.');
    if (payload.email_verified !== true && payload.email_verified !== 'true') throw naoAutorizado('E-mail do Google não verificado.');
    return {
      sub: payload.sub,
      email,
      nome: typeof payload.name === 'string' ? payload.name.slice(0, 255) : null,
      foto: typeof payload.picture === 'string' ? payload.picture.slice(0, 1000) : null,
    };
  };
}

export interface Sessao {
  usuarioId: string;
  email: string;
  nivel: string;
  versao: number;
}

const EMISSOR = 'oferta-do-bairro-api';

/** Token de sessão do app (HS256, assinado com JWT_SECRET). */
export function criarSessoes(segredo: string, validadeSeg = 60 * 60 * 24 * 30, agora: () => Date = () => new Date()) {
  if (segredo.length < 32) throw new Error('JWT_SECRET precisa ter pelo menos 32 caracteres');
  const chave = new TextEncoder().encode(segredo);
  return {
    validadeSeg,
    async emitir(s: Sessao): Promise<{ token: string; expiraEm: string }> {
      const iat = Math.floor(agora().getTime() / 1000);
      const exp = iat + validadeSeg;
      const token = await new SignJWT({ email: s.email, nivel: s.nivel, v: s.versao })
        .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
        .setSubject(s.usuarioId)
        .setIssuer(EMISSOR)
        .setIssuedAt(iat)
        .setExpirationTime(exp)
        .sign(chave);
      return { token, expiraEm: new Date(exp * 1000).toISOString() };
    },
    async verificar(token: string): Promise<Sessao> {
      try {
        const { payload } = await jwtVerify(token, chave, { issuer: EMISSOR, algorithms: ['HS256'], currentDate: agora() });
        if (!payload.sub) throw new Error('sem sub');
        return { usuarioId: payload.sub, email: String(payload.email ?? ''), nivel: String(payload.nivel ?? 'cadastrado'), versao: Number(payload.v ?? 0) };
      } catch {
        throw naoAutorizado();
      }
    },
  };
}

export type Sessoes = ReturnType<typeof criarSessoes>;

/** Extrai o token de `Authorization: Bearer <token>`. */
export function tokenBearer(header: string | undefined): string | undefined {
  const m = /^Bearer\s+(\S+)$/i.exec(header?.trim() ?? '');
  return m?.[1];
}
