import { describe, expect, it } from 'vitest';
import { garantirFaixaSantos, normalizarCep } from '../src/domain/cep.js';
import { ErroApi } from '../src/domain/erros.js';
import { criarResolvedorCep } from '../src/services/cep.js';

const json = (corpo: unknown, status = 200) => new Response(JSON.stringify(corpo), { status, headers: { 'content-type': 'application/json' } });

type Handler = [RegExp, () => Response | Promise<Response>];
function fakeFetch(handlers: Handler[]) {
  const chamadas: string[] = [];
  const f = (async (url: string | URL | Request) => {
    const u = String(url);
    chamadas.push(u);
    const h = handlers.find(([re]) => re.test(u));
    if (!h) throw new Error(`sem handler para ${u}`);
    return h[1]();
  }) as typeof fetch;
  return { f, chamadas };
}

const viaCepSantos = () => json({ cep: '11060-470', logradouro: 'Rua Tolentino Filgueiras', bairro: 'Gonzaga', localidade: 'Santos', uf: 'SP' });
const nominatimOk = () => json([{ lat: '-23.9646582', lon: '-46.3302229' }]);
const vazio = () => json([]);
const cair = () => { throw new Error('rede fora'); };

const resolvedor = (handlers: Handler[]) => {
  const { f, chamadas } = fakeFetch(handlers);
  return { r: criarResolvedorCep({ fetch: f, intervaloNominatimMs: 0, timeoutMs: 500 }), chamadas };
};

const codigoDe = async (p: Promise<unknown>) => {
  try { await p; } catch (e) { return e instanceof ErroApi ? e.codigo : `outro: ${(e as Error).message}`; }
  return 'nenhum erro';
};

describe('validação de CEP', () => {
  it('normaliza com ou sem hífen/espaços', () => {
    expect(normalizarCep('11060-470')).toBe('11060470');
    expect(normalizarCep(' 11060 470 ')).toBe('11060470');
  });
  it('rejeita CEP malformado', () => {
    expect(() => normalizarCep('1106047')).toThrow(ErroApi);
    expect(() => normalizarCep('abc')).toThrow(ErroApi);
  });
  it('rejeita CEP fora da faixa de Santos antes de qualquer chamada de rede', () => {
    expect(() => garantirFaixaSantos('01310100')).toThrow(ErroApi); // São Paulo
    expect(() => garantirFaixaSantos('11300000')).toThrow(ErroApi); // São Vicente
    expect(() => garantirFaixaSantos('11060470')).not.toThrow();
  });
});

describe('resolvedor de CEP', () => {
  it('resolve endereço + coordenada e guarda em cache', async () => {
    const { r, chamadas } = resolvedor([[/viacep/, viaCepSantos], [/nominatim.*postalcode/, nominatimOk]]);
    const o = await r.resolver('11060-470');
    expect(o).toMatchObject({ cep: '11060-470', bairro: 'Gonzaga', cidade: 'Santos', uf: 'SP', precisao: 'cep', fonte: 'nominatim-cep' });
    expect(o.lat).toBeCloseTo(-23.9647, 3);
    const antes = chamadas.length;
    await r.resolver('11060470');
    expect(chamadas.length).toBe(antes); // veio do cache
  });

  it('consultas simultâneas do mesmo CEP viram uma só chamada', async () => {
    const { r, chamadas } = resolvedor([[/viacep/, viaCepSantos], [/nominatim.*postalcode/, nominatimOk]]);
    await Promise.all([r.resolver('11060470'), r.resolver('11060470'), r.resolver('11060470')]);
    expect(chamadas.filter((u) => u.includes('viacep')).length).toBe(1);
  });

  it('CEP inexistente: 404 e lembra por um tempo (sem repetir a chamada)', async () => {
    const { r, chamadas } = resolvedor([[/viacep/, () => json({ erro: 'true' })]]);
    expect(await codigoDe(r.resolver('11099999'))).toBe('CEP_NAO_ENCONTRADO');
    const n = chamadas.length;
    expect(await codigoDe(r.resolver('11099999'))).toBe('CEP_NAO_ENCONTRADO');
    expect(chamadas.length).toBe(n);
  });

  it('CEP de outra cidade na faixa: 422', async () => {
    const { r } = resolvedor([[/viacep/, () => json({ localidade: 'São Vicente', uf: 'SP', bairro: 'Centro', logradouro: 'X' })]]);
    expect(await codigoDe(r.resolver('11050000'))).toBe('FORA_DA_REGIAO');
  });

  it('ViaCEP fora do ar: usa a BrasilAPI para o endereço', async () => {
    const { r } = resolvedor([
      [/viacep/, () => json({}, 500)],
      [/brasilapi/, () => json({ street: 'Rua Tolentino Filgueiras', neighborhood: 'Gonzaga', city: 'Santos', state: 'SP' })],
      [/nominatim.*postalcode/, nominatimOk],
    ]);
    expect((await r.resolver('11060470')).bairro).toBe('Gonzaga');
  });

  it('Nominatim sem resultado: cai para a AwesomeAPI', async () => {
    const { r } = resolvedor([[/viacep/, viaCepSantos], [/nominatim/, vazio], [/awesomeapi/, () => json({ lat: '-23.9645', lng: '-46.3325' })]]);
    expect(await r.resolver('11060470')).toMatchObject({ precisao: 'cep', fonte: 'awesomeapi' });
  });

  it('descarta coordenada que caiu fora de Santos', async () => {
    const { r } = resolvedor([
      [/viacep/, viaCepSantos],
      [/nominatim.*postalcode/, () => json([{ lat: '-23.55', lon: '-46.63' }])], // São Paulo
      [/awesomeapi/, () => json({ lat: '-23.9645', lng: '-46.3325' })],
    ]);
    expect((await r.resolver('11060470')).fonte).toBe('awesomeapi');
  });

  it('sem coordenada do CEP: usa o centro do bairro e marca a precisão', async () => {
    const { r } = resolvedor([
      [/viacep/, viaCepSantos],
      [/nominatim.*postalcode/, vazio],
      [/awesomeapi/, cair],
      [/nominatim.*q=/, nominatimOk],
    ]);
    expect(await r.resolver('11060470')).toMatchObject({ precisao: 'bairro', fonte: 'nominatim-bairro' });
  });

  it('todos os geocodificadores falhando: 503', async () => {
    const { r } = resolvedor([[/viacep/, viaCepSantos], [/nominatim/, cair], [/awesomeapi/, cair]]);
    expect(await codigoDe(r.resolver('11060470'))).toBe('PROVEDOR_INDISPONIVEL');
  });

  it('nenhum provedor de endereço respondendo: 503', async () => {
    const { r } = resolvedor([[/viacep/, cair], [/brasilapi/, cair]]);
    expect(await codigoDe(r.resolver('11060470'))).toBe('PROVEDOR_INDISPONIVEL');
  });
});
