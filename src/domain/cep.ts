import { cepInvalido, foraDaRegiao } from './erros.js';

/** Código IBGE de Santos/SP. */
export const IBGE_SANTOS = '3548500';

/** Faixa de CEPs de Santos (Correios): 11000-000 a 11099-999. */
export const FAIXA_CEP_SANTOS = { min: 11_000_000, max: 11_099_999 };

/** Aceita "11060-470", "11060470", " 11060 470 "; devolve só os 8 dígitos. */
export function normalizarCep(entrada: string): string {
  const d = entrada.replace(/\D/g, '');
  if (d.length !== 8) throw cepInvalido();
  return d;
}

export const formatarCep = (cep8: string) => `${cep8.slice(0, 5)}-${cep8.slice(5)}`;

/** Filtro barato, antes de qualquer chamada de rede. A confirmação final é a cidade devolvida pelo ViaCEP. */
export function garantirFaixaSantos(cep8: string) {
  const n = Number(cep8);
  if (n < FAIXA_CEP_SANTOS.min || n > FAIXA_CEP_SANTOS.max) throw foraDaRegiao();
}
