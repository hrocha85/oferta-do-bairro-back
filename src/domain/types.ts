/** Tipos espelhados de `oferta-do-bairro/src/data/types.ts` (contrato com o front). */

export const CATEGORIAS = ['hortifruti', 'acougue', 'limpeza', 'mercearia'] as const;
export type Categoria = (typeof CATEGORIAS)[number];
export type Fonte = 'Instagram' | 'Site' | 'Comunidade';
export type TipoFoto = 'ia' | 'comunidade';

export interface Mercado {
  id: string;
  nome: string;
  nomeCurto: string;
  distanciaM: number;
  endereco: string;
  abertoAgora: boolean;
  horario: string;
  arte: string;
  arteSemPlaca: string;
  pino: { x: number; y: number; cor?: 'verde' };
  contato: { whatsapp?: string; telefone?: string; instagram?: string; site?: string };
  ficticio: boolean;
  /** coordenadas (só os mercados com localização real entram na busca por CEP) */
  lat?: number;
  lng?: number;
}

/**
 * Mercado com localização, usado na busca por proximidade. Não tem `distanciaM` fixo:
 * a distância é calculada a partir da origem (CEP) de cada requisição.
 */
export interface MercadoGeo {
  id: string;
  nome: string;
  nomeCurto: string;
  endereco: string;
  bairro?: string;
  cep?: string;
  lat: number;
  lng: number;
  /** texto livre para exibir ("até 21h"); pode ser vazio */
  horario: string;
  /** opening_hours do OpenStreetMap, quando existe e dá para interpretar */
  horarioOsm?: string;
  /** só para os mercados de demonstração, que têm um valor fixo */
  abertoAgora?: boolean;
  contato: Mercado['contato'];
  tipo?: string;
  origem: 'seed' | 'osm' | 'cadastro';
  /** false = dado importado e ainda não confirmado pelo mercado */
  verificado: boolean;
  ficticio: boolean;
}

export interface Oferta {
  id: string;
  mercadoId: string;
  nome: string;
  preco: number;
  mediaBairro: number;
  categoria: Categoria;
  foto: TipoFoto;
  arte?: string;
  fotoUrl?: string;
  fonte: Fonte;
  /** texto de exibição ("dd/mm"), como no front */
  validade?: string;
  /** vencimento completo (AAAA-MM-DD) das ofertas cadastradas pela API; oferta vencida some das buscas */
  validadeAte?: string;
  confirmacoes: number;
  destaque?: boolean;
  criadaPeloUsuario?: boolean;
}

export interface Avaliacao { id: string; mercadoId: string; autor: string; nota: number; texto: string; quando: string }
export interface Comentario { id: string; ofertaId: string; autor: string; texto: string; quando: string; foto?: string }

export interface Catalogo {
  mercados: Mercado[];
  ofertas: Oferta[];
  comentarios: Comentario[];
  avaliacoes: Avaliacao[];
  niveis: unknown[];
  conquistas: unknown[];
  pontos: unknown;
  usuario: unknown;
}

/** Oferta enriquecida para listagens (evita o front cruzar com mercados). */
export interface OfertaView extends Oferta {
  mercado: Pick<Mercado, 'id' | 'nome' | 'nomeCurto' | 'distanciaM' | 'abertoAgora' | 'horario'>;
  /** Economia vs. média do bairro, em reais e em %. */
  economia: { valor: number; percentual: number };
}
