/** Limite simples por janela fixa, em memória (uma instância da API). Chaves antigas são varridas aos poucos. */
export function criarLimiteTaxa(max: number, janelaMs: number, agora: () => number = Date.now) {
  const contagens = new Map<string, { ate: number; n: number }>();
  return (chave: string): boolean => {
    const t = agora();
    if (contagens.size > 10_000) for (const [k, v] of contagens) if (v.ate <= t) contagens.delete(k);
    const c = contagens.get(chave);
    if (!c || c.ate <= t) {
      contagens.set(chave, { ate: t + janelaMs, n: 1 });
      return true;
    }
    c.n += 1;
    return c.n <= max;
  };
}
