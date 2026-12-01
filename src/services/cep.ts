import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { formatarCep, garantirFaixaSantos, normalizarCep } from '../domain/cep.js';
import { cepNaoEncontrado, ErroApi, foraDaRegiao, provedorIndisponivel } from '../domain/erros.js';
import { dentroDeSantos, type Ponto } from '../domain/geo.js';
import { norm } from '../domain/texto.js';
import { criarLimitador } from './limitador.js';

/** De onde a coordenada veio: `cep` = ponto do próprio CEP; `bairro` = só o centro do bairro (menos preciso). */
export type PrecisaoOrigem = 'cep' | 'bairro';

export interface Origem extends Ponto {
  cep: string;
  logradouro: string;
  bairro: string;
  cidade: string;
  uf: string;
  precisao: PrecisaoOrigem;
  fonte: string;
}

export interface ResolvedorCep { resolver(entrada: string): Promise<Origem> }

export interface CacheCep {
  get(cep8: string): Origem | undefined;
  set(cep8: string, origem: Origem): void;
}

/** Cache em memória; com `arquivo`, persiste em JSON (CEP não muda, então não expira). */
export class CacheCepMemoria implements CacheCep {
  private readonly dados = new Map<string, Origem>();

  constructor(private readonly arquivo?: string) {
    if (arquivo && existsSync(arquivo)) {
      try {
        for (const [k, v] of Object.entries(JSON.parse(readFileSync(arquivo, 'utf8')) as Record<string, Origem>)) this.dados.set(k, v);
      } catch { /* arquivo corrompido: recomeça vazio */ }
    }
  }

  get(cep8: string) { return this.dados.get(cep8); }

  set(cep8: string, origem: Origem) {
    this.dados.set(cep8, origem);
    if (!this.arquivo) return;
    try {
      mkdirSync(dirname(this.arquivo), { recursive: true });
      writeFileSync(this.arquivo, JSON.stringify(Object.fromEntries(this.dados)), 'utf8');
    } catch { /* disco indisponível: segue só com a memória */ }
  }
}

export interface OpcoesResolvedor {
  fetch?: typeof fetch;
  cache?: CacheCep;
  /** O Nominatim exige um User-Agent que identifique a aplicação (idealmente com contato). */
  userAgent?: string;
  timeoutMs?: number;
  /** intervalo mínimo entre chamadas ao Nominatim (política de uso: 1/s) */
  intervaloNominatimMs?: number;
  /** quanto tempo lembrar de CEPs inexistentes */
  negativoMs?: number;
}

interface Endereco { logradouro: string; bairro: string; cidade: string; uf: string }

export function criarResolvedorCep(opcoes: OpcoesResolvedor = {}): ResolvedorCep {
  const doFetch = opcoes.fetch ?? fetch;
  const cache = opcoes.cache ?? new CacheCepMemoria();
  const userAgent = opcoes.userAgent ?? 'oferta-do-bairro-api/0.1';
  const timeoutMs = opcoes.timeoutMs ?? 4000;
  const negativoMs = opcoes.negativoMs ?? 60 * 60 * 1000;
  const nominatim = criarLimitador(opcoes.intervaloNominatimMs ?? 1100);
  const naoExiste = new Map<string, number>();
  const emAndamento = new Map<string, Promise<Origem>>();

  /** GET que devolve `undefined` em qualquer falha de rede/HTTP (o chamador tenta o próximo provedor). */
  async function getJson<T>(url: string): Promise<{ status: number; json?: T }> {
    try {
      const r = await doFetch(url, { headers: { 'User-Agent': userAgent, Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
      if (!r.ok) return { status: r.status };
      return { status: r.status, json: (await r.json()) as T };
    } catch {
      return { status: 0 };
    }
  }

  async function buscarEndereco(cep8: string): Promise<Endereco> {
    const via = await getJson<{ erro?: boolean | string; logradouro?: string; bairro?: string; localidade?: string; uf?: string }>(`https://viacep.com.br/ws/${cep8}/json/`);
    if (via.json) {
      if (via.json.erro) throw cepNaoEncontrado();
      return { logradouro: via.json.logradouro ?? '', bairro: via.json.bairro ?? '', cidade: via.json.localidade ?? '', uf: via.json.uf ?? '' };
    }
    const br = await getJson<{ street?: string; neighborhood?: string; city?: string; state?: string }>(`https://brasilapi.com.br/api/cep/v2/${cep8}`);
    if (br.status === 404) throw cepNaoEncontrado();
    if (br.json) return { logradouro: br.json.street ?? '', bairro: br.json.neighborhood ?? '', cidade: br.json.city ?? '', uf: br.json.state ?? '' };
    throw provedorIndisponivel('consulta de CEP');
  }

  const emSantos = (p: Ponto | undefined): p is Ponto => !!p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && dentroDeSantos(p);

  async function nominatimBusca(params: Record<string, string>): Promise<Ponto | undefined> {
    const qs = new URLSearchParams({ format: 'json', limit: '1', country: 'Brazil', ...params });
    const r = await nominatim(() => getJson<Array<{ lat: string; lon: string }>>(`https://nominatim.openstreetmap.org/search?${qs}`));
    const p = r.json?.[0] ? { lat: Number(r.json[0].lat), lng: Number(r.json[0].lon) } : undefined;
    return emSantos(p) ? p : undefined;
  }

  async function geocodificar(cep8: string, e: Endereco): Promise<{ ponto: Ponto; precisao: PrecisaoOrigem; fonte: string } | undefined> {
    const porCep = await nominatimBusca({ postalcode: formatarCep(cep8) });
    if (porCep) return { ponto: porCep, precisao: 'cep', fonte: 'nominatim-cep' };

    const aw = await getJson<{ lat?: string; lng?: string }>(`https://cep.awesomeapi.com.br/json/${cep8}`);
    const pAw = aw.json?.lat ? { lat: Number(aw.json.lat), lng: Number(aw.json.lng) } : undefined;
    if (emSantos(pAw)) return { ponto: pAw, precisao: 'cep', fonte: 'awesomeapi' };

    if (e.bairro) {
      const porBairro = await nominatimBusca({ q: `${e.bairro}, Santos, SP, Brasil` });
      if (porBairro) return { ponto: porBairro, precisao: 'bairro', fonte: 'nominatim-bairro' };
    }
    return undefined;
  }

  async function resolverNovo(cep8: string): Promise<Origem> {
    const e = await buscarEndereco(cep8);
    if (norm(e.cidade) !== 'santos' || e.uf.toUpperCase() !== 'SP') throw foraDaRegiao();
    const g = await geocodificar(cep8, e);
    if (!g) throw provedorIndisponivel('geocodificação');
    const origem: Origem = {
      cep: formatarCep(cep8), logradouro: e.logradouro, bairro: e.bairro, cidade: 'Santos', uf: 'SP',
      lat: g.ponto.lat, lng: g.ponto.lng, precisao: g.precisao, fonte: g.fonte,
    };
    cache.set(cep8, origem);
    return origem;
  }

  return {
    async resolver(entrada: string) {
      const cep8 = normalizarCep(entrada);
      garantirFaixaSantos(cep8);

      const cacheado = cache.get(cep8);
      if (cacheado) return cacheado;

      const ate = naoExiste.get(cep8);
      if (ate && ate > Date.now()) throw cepNaoEncontrado();

      let pendente = emAndamento.get(cep8);
      if (!pendente) {
        pendente = resolverNovo(cep8)
          .catch((err) => {
            if (err instanceof ErroApi && err.codigo === 'CEP_NAO_ENCONTRADO') naoExiste.set(cep8, Date.now() + negativoMs);
            throw err;
          })
          .finally(() => emAndamento.delete(cep8));
        emAndamento.set(cep8, pendente);
      }
      return pendente;
    },
  };
}
