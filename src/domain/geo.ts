export interface Ponto { lat: number; lng: number }

const RAIO_TERRA_M = 6_371_000;
const rad = (g: number) => (g * Math.PI) / 180;

/** Distância em metros entre dois pontos (fórmula de haversine), arredondada. */
export function distanciaM(a: Ponto, b: Ponto): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * RAIO_TERRA_M * Math.asin(Math.sqrt(h)));
}

/**
 * Caixa grosseira em volta de Santos. Serve só para descartar geocodificações que caíram em
 * outra cidade (homônimos, falha do provedor), não para decidir se o endereço é de Santos.
 */
export const CAIXA_SANTOS = { latMin: -24.1, latMax: -23.8, lngMin: -46.5, lngMax: -46.15 };

export const dentroDeSantos = (p: Ponto) =>
  p.lat >= CAIXA_SANTOS.latMin && p.lat <= CAIXA_SANTOS.latMax && p.lng >= CAIXA_SANTOS.lngMin && p.lng <= CAIXA_SANTOS.lngMax;
