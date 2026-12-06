import type { FastifyRequest } from 'fastify';
import { ErroApi } from '../domain/erros.js';
import type { Usuario, UsuariosMysql } from '../data/mysql/usuarios.js';
import { naoAutorizado, tokenBearer, type Sessoes } from '../services/auth.js';

export const loginIndisponivel = () => new ErroApi(503, 'LOGIN_INDISPONIVEL', 'Login indisponível: o servidor está sem banco ou sem JWT_SECRET.');
export const proibido = () => new ErroApi(403, 'PROIBIDO', 'Sem permissão.');

export interface Autenticador {
  disponivel: boolean;
  /** usuário da sessão; `undefined` quando não veio token. Token inválido => 401. */
  opcional(req: FastifyRequest): Promise<Usuario | undefined>;
  obrigatorio(req: FastifyRequest): Promise<Usuario>;
  ehAdmin(req: FastifyRequest): Promise<boolean>;
}

/** Valida `Authorization: Bearer` (assinatura, validade e versão da sessão no banco). */
export function criarAutenticador(sessoes: Sessoes | undefined, usuarios: UsuariosMysql | undefined): Autenticador {
  const cache = new WeakMap<FastifyRequest, Promise<Usuario | undefined>>();
  const resolver = async (req: FastifyRequest): Promise<Usuario | undefined> => {
    const token = tokenBearer(req.headers.authorization);
    if (!token) return undefined;
    if (!sessoes || !usuarios) throw loginIndisponivel();
    const s = await sessoes.verificar(token);
    const u = await usuarios.porId(s.usuarioId);
    if (!u || u.sessaoVersao !== s.versao) throw naoAutorizado();
    return u;
  };
  const opcional = (req: FastifyRequest) => {
    let p = cache.get(req);
    if (!p) cache.set(req, (p = resolver(req)));
    return p;
  };
  return {
    disponivel: Boolean(sessoes && usuarios),
    opcional,
    async obrigatorio(req) {
      if (!sessoes || !usuarios) throw loginIndisponivel();
      const u = await opcional(req);
      if (!u) throw naoAutorizado('Faça login para continuar.');
      return u;
    },
    async ehAdmin(req) {
      if (!tokenBearer(req.headers.authorization)) return false;
      const u = await opcional(req);
      return u?.nivel === 'admin';
    },
  };
}
