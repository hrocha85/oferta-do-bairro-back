import type { MercadoGeo, Oferta } from '../domain/types.js';
import { norm } from '../domain/texto.js';
import type { Db } from './db.js';
import { carregarSeed } from './repository.js';

const COLS_MERCADO = `id, nome, nome_curto, endereco, bairro, cep, lat, lng, horario, horario_osm, aberto_agora,
  contato, tipo, origem, verificado, ficticio, legado`;

/**
 * Grava mercados novos. Em conflito de id só atualiza dados que vieram do OSM e ainda não foram
 * verificados: nunca sobrescreve o que alguém cadastrou/confirmou à mão.
 */
export async function importarMercados(db: Db, mercados: readonly MercadoGeo[], legados: ReadonlyMap<string, object> = new Map()) {
  for (const m of mercados) {
    await db.query(
      `INSERT INTO mercados (${COLS_MERCADO}) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,$16,$17::jsonb)
       ON CONFLICT (id) DO UPDATE SET nome = EXCLUDED.nome, nome_curto = EXCLUDED.nome_curto, endereco = EXCLUDED.endereco,
         bairro = EXCLUDED.bairro, cep = EXCLUDED.cep, lat = EXCLUDED.lat, lng = EXCLUDED.lng, horario = EXCLUDED.horario,
         horario_osm = EXCLUDED.horario_osm, contato = EXCLUDED.contato, tipo = EXCLUDED.tipo, atualizado_em = now()
       WHERE mercados.origem = 'osm' AND mercados.verificado = false AND EXCLUDED.origem = 'osm'`,
      [
        m.id, m.nome, m.nomeCurto, m.endereco, m.bairro ?? null, m.cep ?? null, m.lat, m.lng, m.horario ?? '',
        m.horarioOsm ?? null, m.abertoAgora ?? null, JSON.stringify(m.contato ?? {}), m.tipo ?? null, m.origem,
        m.verificado, m.ficticio, legados.has(m.id) ? JSON.stringify(legados.get(m.id)) : null,
      ],
    );
  }
}

export async function importarOfertas(db: Db, ofertas: readonly Oferta[]) {
  for (const o of ofertas) {
    const [novo] = await db.query<{ id: string }>(
      `INSERT INTO ofertas (id, mercado_id, nome, preco, media_bairro, categoria, foto, arte, foto_url, fonte, validade,
         validade_ate, confirmacoes, destaque, criada_pelo_usuario)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) ON CONFLICT (id) DO NOTHING RETURNING id`,
      [
        o.id, o.mercadoId, o.nome, o.preco, o.mediaBairro, o.categoria, o.foto, o.arte ?? null, o.fotoUrl ?? null, o.fonte,
        o.validade ?? null, o.validadeAte ?? null, o.confirmacoes, o.destaque ?? null, o.criadaPeloUsuario ?? null,
      ],
    );
    if (novo) {
      await db.query('INSERT INTO precos_historico (chave, mercado_id, preco) VALUES ($1, $2, $3)', [norm(o.nome), o.mercadoId, o.preco]);
    }
  }
}

/** Carrega mercados de demonstração, mercados do OSM e ofertas do seed. Pode rodar mais de uma vez. */
export async function semearBanco(db: Db) {
  const seed = carregarSeed();
  const legados = new Map(
    seed.demo.map((m) => [m.id, { distanciaM: m.distanciaM, arte: m.arte, arteSemPlaca: m.arteSemPlaca, pino: m.pino }] as const),
  );
  await importarMercados(db, seed.geo, legados);
  await importarOfertas(db, seed.ofertas);
  return { mercados: seed.geo.length, ofertas: seed.ofertas.length };
}
