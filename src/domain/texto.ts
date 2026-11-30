/** Normaliza: sem acentos, minúsculas. Igual ao `norm` do front. */
export const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** Quebra em palavras normalizadas, ignorando pontuação simples. */
export const tokens = (s: string) => norm(s).replace(/[(),.]/g, ' ').split(/\s+/).filter(Boolean);
