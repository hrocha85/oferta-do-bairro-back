import { exportJWK, generateKeyPair, SignJWT, createLocalJWKSet, type JWK } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { criarApp } from '../src/app.js';
import { criarSessoes, criarVerificadorGoogle, tokenBearer, type VerificadorGoogle } from '../src/services/auth.js';
import { avaliarProximidade } from '../src/services/proximidade.js';
import { lerDataUrl } from '../src/services/armazemFotos.js';

const CLIENT = 'cliente-teste.apps.googleusercontent.com';
let chavePrivada: CryptoKey;
let outraChave: CryptoKey;
let verificar: VerificadorGoogle;

const agoraSeg = () => Math.floor(Date.now() / 1000);
async function idToken(claims: Record<string, unknown> = {}, o: { chave?: CryptoKey; kid?: string; aud?: string; iss?: string; exp?: number } = {}) {
  return new SignJWT({ email: 'Pessoa@Exemplo.com', email_verified: true, name: 'Pessoa', picture: 'https://x/y.png', ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: o.kid ?? 'k1' })
    .setSubject('google-sub-1')
    .setIssuer(o.iss ?? 'https://accounts.google.com')
    .setAudience(o.aud ?? CLIENT)
    .setIssuedAt()
    .setExpirationTime(o.exp ?? agoraSeg() + 3600)
    .sign(o.chave ?? chavePrivada);
}

beforeAll(async () => {
  const par = await generateKeyPair('RS256');
  chavePrivada = par.privateKey;
  outraChave = (await generateKeyPair('RS256')).privateKey;
  const jwk: JWK = { ...(await exportJWK(par.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  // chaves "do Google" mockadas: o caminho de verificação é o mesmo de produção, só muda a origem das chaves
  verificar = criarVerificadorGoogle([CLIENT], createLocalJWKSet({ keys: [jwk] }));
});

describe('verificação do ID token do Google (chaves mockadas)', () => {
  it('aceita token válido e normaliza o e-mail', async () => {
    expect(await verificar(await idToken())).toEqual({ sub: 'google-sub-1', email: 'pessoa@exemplo.com', nome: 'Pessoa', foto: 'https://x/y.png' });
  });
  it('aceita o emissor sem https', async () => {
    expect((await verificar(await idToken({}, { iss: 'accounts.google.com' }))).sub).toBe('google-sub-1');
  });
  it.each([
    ['audiência de outro app', { aud: 'outro.apps.googleusercontent.com' }],
    ['emissor errado', { iss: 'https://evil.example.com' }],
    ['expirado', { exp: agoraSeg() - 3600 }],
    ['assinado com outra chave', { chave: undefined as unknown as CryptoKey, kid: 'k1', outra: true }],
    ['kid desconhecido', { kid: 'k9' }],
  ])('recusa: %s', async (_n, o) => {
    const opc = { ...o, ...('outra' in o ? { chave: outraChave } : {}) };
    await expect(verificar(await idToken({}, opc))).rejects.toMatchObject({ statusCode: 401 });
  });
  it('recusa e-mail não verificado ou ausente', async () => {
    await expect(verificar(await idToken({ email_verified: false }))).rejects.toMatchObject({ statusCode: 401 });
    await expect(verificar(await idToken({ email: undefined }))).rejects.toMatchObject({ statusCode: 401 });
  });
  it('recusa lixo e token sem assinatura', async () => {
    await expect(verificar('nao-e-um-jwt')).rejects.toMatchObject({ statusCode: 401 });
    const semAssinatura = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: 'x', aud: CLIENT, iss: 'accounts.google.com', email: 'a@b.c', email_verified: true, exp: agoraSeg() + 99 })).toString('base64url')}.`;
    await expect(verificar(semAssinatura)).rejects.toMatchObject({ statusCode: 401 });
  });
});

describe('sessão do app (JWT_SECRET)', () => {
  const segredo = 'x'.repeat(48);
  it('emite e valida; recusa token alterado, de outro segredo e vencido', async () => {
    const s = criarSessoes(segredo);
    const { token } = await s.emitir({ usuarioId: 'u1', email: 'a@b.c', nivel: 'admin', versao: 2 });
    expect(await s.verificar(token)).toEqual({ usuarioId: 'u1', email: 'a@b.c', nivel: 'admin', versao: 2 });
    await expect(s.verificar(token.slice(0, -2) + 'xx')).rejects.toMatchObject({ statusCode: 401 });
    await expect(criarSessoes('y'.repeat(48)).verificar(token)).rejects.toMatchObject({ statusCode: 401 });
    const passado = criarSessoes(segredo, 60, () => new Date(Date.now() - 3600_000));
    const velho = await passado.emitir({ usuarioId: 'u1', email: 'a@b.c', nivel: 'cadastrado', versao: 0 });
    await expect(s.verificar(velho.token)).rejects.toMatchObject({ statusCode: 401 });
  });
  it('exige segredo de 32+ caracteres', () => { expect(() => criarSessoes('curto')).toThrow(); });
  it('lê o Bearer', () => {
    expect(tokenBearer('Bearer abc.def')).toBe('abc.def');
    expect(tokenBearer('bearer   x')).toBe('x');
    expect(tokenBearer('Basic x')).toBeUndefined();
    expect(tokenBearer(undefined)).toBeUndefined();
  });
});

describe('rotas sem banco', () => {
  it('login indisponível (503) e rotas do usuário exigem login', async () => {
    const app = await criarApp({});
    expect((await app.inject({ method: 'POST', url: '/api/auth/google', payload: { credential: 'x'.repeat(30) } })).statusCode).toBe(503);
    expect((await app.inject({ method: 'GET', url: '/api/me' })).statusCode).toBe(503);
  });
  it('com sessões mas token inválido => 401', async () => {
    const sessoes = criarSessoes('z'.repeat(40));
    // usuarios ausente => 503; aqui testamos o 401 do token com um repositório falso
    const usuarios = { porId: async () => undefined } as never;
    const app = await criarApp({ sessoes, usuarios });
    const r = await app.inject({ method: 'GET', url: '/api/me', headers: { authorization: 'Bearer abc.def.ghi' } });
    expect(r.statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/me' })).statusCode).toBe(401);
  });
});

describe('proximidade (LP-41) e fotos', () => {
  const loja = { lat: -23.9608, lng: -46.3336 };
  it('perto até o raio, descontando no máx. 100 m de imprecisão', () => {
    expect(avaliarProximidade({ lat: -23.9608, lng: -46.3336 }, loja).perto).toBe(true);
    const longe = avaliarProximidade({ lat: -23.9708, lng: -46.3336 }, loja); // ~1,1 km
    expect(longe.perto).toBe(false);
    expect(longe.distanciaM).toBeGreaterThan(1000);
    expect(avaliarProximidade({ lat: -23.9643, lng: -46.3336, precisaoM: 100 }, loja).perto).toBe(true); // ~390 m - 100
    expect(avaliarProximidade({ lat: -23.9608, lng: -46.3336, precisaoM: 900 }, loja).perto).toBe(false); // GPS ruim
  });
  it('aceita JPEG/PNG/WebP pelos bytes, recusa o resto e o tamanho', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    expect(lerDataUrl(`data:image/png;base64,${png.toString('base64')}`).mime).toBe('image/png');
    // mime declarado não importa: vale o conteúdo
    expect(lerDataUrl(`data:image/gif;base64,${png.toString('base64')}`).ext).toBe('png');
    expect(() => lerDataUrl(`data:image/png;base64,${Buffer.from('<svg/>').toString('base64')}`)).toThrow(/Formato/);
    expect(() => lerDataUrl(`data:image/png;base64,${Buffer.concat([png, Buffer.alloc(2000)]).toString('base64')}`, 1000)).toThrow(/maior/);
    expect(() => lerDataUrl('https://x/y.png')).toThrow();
  });
});
