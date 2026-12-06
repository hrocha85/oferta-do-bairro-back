import { z } from 'zod';

export const idCliente = z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9._:~-]+$/, 'id inválido');
export const alvoId = z.string().trim().min(1).max(160);
export const lat = z.number().min(-90).max(90);
export const lng = z.number().min(-180).max(180);
export const precisaoM = z.number().min(0).max(100_000).transform((v) => Math.round(v));
export const geo = { lat: lat.optional(), lng: lng.optional(), precisaoM: precisaoM.optional() };
export const juntos = (b: { lat?: number | undefined; lng?: number | undefined }) => (b.lat === undefined) === (b.lng === undefined);
export const msgJuntos = { message: 'informe lat e lng juntos', path: ['lat'] };
export const dataIso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** Oferta postada pelo usuário (o mesmo formato de `Oferta` do app; campos extras vão para `dados`). */
export const postagemEntrada = z.object({
  id: idCliente,
  mercadoId: z.string().trim().max(120).nullable().optional(),
  mercadoNome: z.string().trim().max(255).nullable().optional(),
  nome: z.string().trim().min(2).max(255),
  preco: z.number().positive().max(100_000),
  precoDe: z.number().positive().max(100_000).nullable().optional(),
  categoria: z.string().trim().min(1).max(30),
  unidade: z.string().trim().max(100).nullable().optional(),
  marca: z.string().trim().max(100).nullable().optional(),
  validadeFim: dataIso.nullable().optional(),
  anonima: z.boolean().optional(),
  relacaoComLoja: z.enum(['cliente', 'funcionario', 'dono']).optional(),
  fotoId: z.string().uuid().optional(),
  /** foto junto (data URL); vira uma foto "produto" pendente ligada à postagem */
  fotoUrl: z.string().max(12_000_000).optional(),
  ...geo,
}).refine(juntos, msgJuntos);
export type PostagemEntrada = z.infer<typeof postagemEntrada>;
