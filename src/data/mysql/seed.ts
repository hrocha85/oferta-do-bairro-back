import type { MercadoGeo, Oferta } from '../../domain/types.js';
import { carregarSeed } from '../repository.js';
import { COLS_INSERT_OFERTA, valoresOferta } from './catalogo.js';
import type { DbMy } from './conexao.js';

const COLS_MERCADO = `id, nome, nome_curto, endereco, bairro, cep, lat, lng, horario, horario_osm, aberto_agora,
  contato, tipo, origem, verificado, ficticio, legado`;

// Em conflito de id só atualiza dados do OSM ainda não verificados: nunca sobrescreve o que foi cadastrado/confirmado à mão.
const PODE = "origem = 'osm' AND verificado = 0 AND VALUES(origem) = 'osm'";
const ATUALIZAVEIS = ['nome', 'nome_curto', 'endereco', 'bairro', 'cep', 'lat', 'lng', 'horario', 'horario_osm', 'contato', 'tipo'];

export async function importarMercadosMysql(db: DbMy, mercados: readonly MercadoGeo[], legados: ReadonlyMap<string, object> = new Map()) {
  const atualizar = [...ATUALIZAVEIS.map((c) => `${c} = IF(${PODE}, VALUES(${c}), ${c})`), `atualizado_em = IF(${PODE}, CURRENT_TIMESTAMP(3), atualizado_em)`].join(', ');
  for (const m of mercados) {
    await db.run(
      `INSERT INTO mercados (${COLS_MERCADO}) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE ${atualizar}`,
      [
        m.id, m.nome, m.nomeCurto, m.endereco, m.bairro ?? null, m.cep ?? null, m.lat, m.lng, m.horario ?? '',
        m.horarioOsm ?? null, m.abertoAgora ?? null, JSON.stringify(m.contato ?? {}), m.tipo ?? null, m.origem,
        m.verificado, m.ficticio, legados.has(m.id) ? JSON.stringify(legados.get(m.id)) : null,
      ],
    );
  }
}

export async function importarOfertasMysql(db: DbMy, ofertas: readonly Oferta[]) {
  for (const o of ofertas) {
    await db.run(`INSERT INTO ofertas (${COLS_INSERT_OFERTA}) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE id = id`, valoresOferta(o));
  }
}

/** Carrega mercados de demonstração, mercados do OSM e ofertas do seed. Pode rodar mais de uma vez. */
export async function semearBancoMysql(db: DbMy) {
  const seed = carregarSeed();
  const legados = new Map(
    seed.demo.map((m) => [m.id, { distanciaM: m.distanciaM, arte: m.arte, arteSemPlaca: m.arteSemPlaca, pino: m.pino }] as const),
  );
  await importarMercadosMysql(db, seed.geo, legados);
  await importarOfertasMysql(db, seed.ofertas);
  // lojas de demonstração nascem ocultas
  await db.run('UPDATE mercados SET ativo = 0 WHERE ficticio = 1');
  return { mercados: seed.geo.length, ofertas: seed.ofertas.length };
}

/** No primeiro start (tabela vazia) carrega o seed sozinho; depois nunca mais mexe. */
export async function semearSeVazio(db: DbMy) {
  const [r] = await db.query<{ n: number | string }>('SELECT COUNT(*) AS n FROM mercados');
  if (Number(r?.n ?? 0) > 0) return undefined;
  return semearBancoMysql(db);
}
