import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';

/**
 * Senhas com scrypt (nativo do Node, memória-intensivo, sem dependência nativa para compilar na hospedagem).
 * Formato guardado: `scrypt$N$r$p$salt(base64)$hash(base64)`; os parâmetros vão junto para poder aumentar o custo depois.
 */
const N = 2 ** 15;
const R = 8;
const P = 3;
const TAM = 64;
const MAXMEM = 128 * 1024 * 1024;

const derivar = (senha: string, sal: Buffer, n: number, r: number, p: number): Promise<Buffer> =>
  new Promise((ok, erro) => {
    const opts: ScryptOptions = { N: n, r, p, maxmem: MAXMEM };
    scrypt(senha.normalize('NFKC'), sal, TAM, opts, (e, k) => (e ? erro(e) : ok(k)));
  });

export async function hashSenha(senha: string): Promise<string> {
  const sal = randomBytes(16);
  const k = await derivar(senha, sal, N, R, P);
  return `scrypt$${N}$${R}$${P}$${sal.toString('base64')}$${k.toString('base64')}`;
}

export async function conferirSenha(senha: string, guardado: string): Promise<boolean> {
  const [alg, n, r, p, sal, hash] = guardado.split('$');
  if (alg !== 'scrypt' || !n || !r || !p || !sal || !hash) return false;
  const esperado = Buffer.from(hash, 'base64');
  const k = await derivar(senha, Buffer.from(sal, 'base64'), Number(n), Number(r), Number(p));
  return k.length === esperado.length && timingSafeEqual(k, esperado);
}

let falso: Promise<string> | undefined;
/** Gasta o mesmo tempo de uma conferência real (e-mail inexistente ou conta sem senha), para não revelar nada pelo tempo. */
export async function conferirSenhaFalsa(senha: string): Promise<false> {
  falso ??= hashSenha('senha-falsa-para-igualar-o-tempo');
  await conferirSenha(senha, await falso);
  return false;
}
