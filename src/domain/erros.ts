/** Erro com status HTTP e mensagem seguras para devolver ao cliente. */
export class ErroApi extends Error {
  constructor(readonly statusCode: number, readonly codigo: string, mensagem: string) {
    super(mensagem);
  }
}

export const cepInvalido = () => new ErroApi(400, 'CEP_INVALIDO', 'CEP inválido: informe 8 dígitos, com ou sem hífen.');
export const cepNaoEncontrado = () => new ErroApi(404, 'CEP_NAO_ENCONTRADO', 'CEP não encontrado.');
export const foraDaRegiao = () => new ErroApi(422, 'FORA_DA_REGIAO', 'Por enquanto atendemos apenas Santos/SP.');
export const provedorIndisponivel = (detalhe: string) => new ErroApi(503, 'PROVEDOR_INDISPONIVEL', `Não foi possível localizar o CEP agora (${detalhe}). Tente novamente em instantes.`);
