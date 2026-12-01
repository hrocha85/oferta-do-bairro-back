/**
 * Importa mercados de Santos/SP do OpenStreetMap (Overpass) para src/data/seed/mercados-osm-santos.json.
 * Rode manualmente, de vez em quando: `npm run importar:osm`. NÃO chame o Overpass no caminho de uma requisição.
 *
 * Dados © OpenStreetMap contributors, licença ODbL (https://www.openstreetmap.org/copyright).
 */
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { MercadoGeo } from '../src/domain/types.js';

const ENDPOINTS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const UA = 'oferta-do-bairro-importador/0.1 (https://github.com/hrocha85/oferta-do-bairro-back)';
const QUERY = `[out:json][timeout:60];
area["name"="Santos"]["boundary"="administrative"]["admin_level"="8"]->.a;
nwr["shop"~"^(supermarket|convenience|greengrocer|butcher)$"](area.a);
out center tags;`;

interface ElementoOsm { type: string; id: number; lat?: number; lon?: number; center?: { lat: number; lon: number }; tags?: Record<string, string> }

async function consultar(): Promise<ElementoOsm[]> {
  for (let tentativa = 1; tentativa <= 5; tentativa++) {
    for (const ep of ENDPOINTS) {
      try {
        const r = await fetch(`${ep}?data=${encodeURIComponent(QUERY)}`, { headers: { 'User-Agent': UA, Accept: '*/*' }, signal: AbortSignal.timeout(90_000) });
        if (r.ok) return ((await r.json()) as { elements: ElementoOsm[] }).elements;
        console.warn(`${ep}: HTTP ${r.status} (tentativa ${tentativa})`);
      } catch (e) {
        console.warn(`${ep}: ${(e as Error).message} (tentativa ${tentativa})`);
      }
    }
    await new Promise((res) => setTimeout(res, 10_000 * tentativa)); // backoff
  }
  throw new Error('Overpass indisponível após várias tentativas');
}

const montarEndereco = (t: Record<string, string>) => {
  const rua = [t['addr:street'], t['addr:housenumber']].filter(Boolean).join(', ');
  return [rua, t['addr:suburb'], 'Santos - SP'].filter(Boolean).join(' - ') || 'Santos - SP';
};

const elementos = await consultar();
const mercados = elementos
  .filter((e) => e.tags?.name)
  .map((e) => {
    const t = e.tags!;
    const lat = e.lat ?? e.center?.lat;
    const lng = e.lon ?? e.center?.lon;
    return {
      id: `osm-${e.type[0]}${e.id}`,
      nome: t.name,
      nomeCurto: t.name,
      endereco: montarEndereco(t),
      ...(t['addr:suburb'] ? { bairro: t['addr:suburb'] } : {}),
      cep: t['addr:postcode'],
      lat,
      lng,
      horario: t.opening_hours ? t.opening_hours : '',
      ...(t.opening_hours ? { horarioOsm: t.opening_hours } : {}),
      contato: {
        ...((t.phone ?? t['contact:phone']) ? { telefone: t.phone ?? t['contact:phone'] } : {}),
        ...((t.website ?? t['contact:website']) ? { site: t.website ?? t['contact:website'] } : {}),
      },
      tipo: t.shop,
      origem: 'osm',
      verificado: false,
      ficticio: false,
    };
  })
  .filter((m) => typeof m.lat === 'number' && typeof m.lng === 'number')
  .sort((a, b) => a.id.localeCompare(b.id));

const destino = fileURLToPath(new URL('../src/data/seed/mercados-osm-santos.json', import.meta.url));
await writeFile(destino, JSON.stringify(mercados, null, 2) + '\n', 'utf8');
console.log(`${mercados.length} mercados gravados em ${destino}`);

// Com --db (e DATABASE_URL) grava também no banco. Mercados já verificados/cadastrados à mão não são sobrescritos.
if (process.argv.includes('--db')) {
  if (!process.env.DATABASE_URL) throw new Error('--db exige DATABASE_URL');
  const { conectar } = await import('../src/data/conexao.js');
  const { migrar } = await import('../src/data/migrations.js');
  const { importarMercados } = await import('../src/data/seed-db.js');
  const db = conectar(process.env.DATABASE_URL);
  try {
    await migrar(db);
    await importarMercados(db, mercados as unknown as MercadoGeo[]);
    console.log(`${mercados.length} mercados do OSM gravados no banco`);
  } finally {
    await db.fechar();
  }
}
