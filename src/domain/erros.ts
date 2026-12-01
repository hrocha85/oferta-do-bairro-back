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

export const escritaDesabilitada = () => new ErroApi(503, 'ESCRITA_DESABILITADA', 'Escrita desabilitada: a API_KEY não está configurada no servidor.');
export const naoAutorizado = () => new ErroApi(401, 'NAO_AUTORIZADO', 'Chave de API ausente ou inválida (header x-api-key).');
export const naoEncontrado = (o: 'Mercado' | 'Oferta') => new ErroApi(404, o === 'Mercado' ? 'MERCADO_NAO_ENCONTRADO' : 'OFERTA_NAO_ENCONTRADA', `${o} não encontrad${o === 'Mercado' ? 'o' : 'a'}.`);
export const mercadoDeDemonstracao = () => new ErroApi(409, 'MERCADO_DE_DEMONSTRACAO', 'Mercados de demonstração não podem ser alterados.');
