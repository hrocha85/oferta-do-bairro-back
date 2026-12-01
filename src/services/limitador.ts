/** Garante um intervalo mínimo entre chamadas (o Nominatim permite no máximo 1 requisição por segundo). */
export function criarLimitador(intervaloMs: number) {
  let fila: Promise<unknown> = Promise.resolve();
  let ultima = 0;
  return <T>(tarefa: () => Promise<T>): Promise<T> => {
    const resultado = fila.then(async () => {
      const espera = ultima + intervaloMs - Date.now();
      if (espera > 0) await new Promise((r) => setTimeout(r, espera));
      try {
        return await tarefa();
      } finally {
        ultima = Date.now();
      }
    });
    fila = resultado.catch(() => undefined);
    return resultado;
  };
}
