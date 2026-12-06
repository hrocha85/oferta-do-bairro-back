import { distanciaM as haversineM } from '../domain/geo.js';

/** LP-41: confirmação "perto da loja" decidida no servidor a partir das coordenadas da loja. */
export const RAIO_PERTO_M_PADRAO = 300;
/** GPS com erro maior que isso não serve para afirmar que a pessoa estava na loja. */
export const PRECISAO_MAXIMA_M = 500;

export interface Proximidade { distanciaM: number; perto: boolean }

/** Distância até a loja e se conta como "perto" (desconta até 100 m da imprecisão do GPS). */
export function avaliarProximidade(
  usuario: { lat: number; lng: number; precisaoM?: number | null | undefined },
  loja: { lat: number; lng: number },
  raioM = RAIO_PERTO_M_PADRAO,
): Proximidade {
  const distanciaM = Math.round(haversineM(usuario, loja));
  const precisao = usuario.precisaoM ?? 0;
  const perto = precisao <= PRECISAO_MAXIMA_M && distanciaM - Math.min(precisao, 100) <= raioM;
  return { distanciaM, perto };
}
