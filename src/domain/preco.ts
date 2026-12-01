/** Quantos preços registrados (últimos 30 dias, mesmo produto) são necessários para a média ser "do bairro". */
export const MIN_AMOSTRAS_MEDIA = 3;
export const JANELA_MEDIA_DIAS = 30;

export type OrigemMedia = 'historico' | 'informada' | 'preco';

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Média do bairro de um produto. Com histórico suficiente, vale a média dos preços registrados;
 * senão usa o valor informado por quem cadastrou; sem nenhum dos dois, o próprio preço (economia zero).
 */
export function calcularMediaBairro(historico: readonly number[], informada: number | undefined, preco: number): { valor: number; origem: OrigemMedia } {
  if (historico.length >= MIN_AMOSTRAS_MEDIA) {
    return { valor: r2(historico.reduce((s, p) => s + p, 0) / historico.length), origem: 'historico' };
  }
  if (informada !== undefined) return { valor: r2(informada), origem: 'informada' };
  return { valor: r2(preco), origem: 'preco' };
}
