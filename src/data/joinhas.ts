import type { Db } from './db.js';

/** Dados opcionais de "confirmei perto da loja" (usados numa funcionalidade futura). */
export interface GeoJoinha {
  lat?: number | undefined;
  lng?: number | undefined;
  distanciaM?: number | undefined;
  perto?: boolean | undefined;
  /** precisão do GPS em metros */
  precisaoM?: number | undefined;
  /** loja da oferta (o servidor calcula distância/perto a partir dela) */
  mercadoId?: string | undefined;
  /** quem deu o joinha, quando logado (o aparelho continua sendo a chave) */
  usuarioId?: string | undefined;
}

export interface ContagemJoinha {
  total: number;
  /** quantos dos joinhas vieram de quem estava perto da loja */
  perto: number;
}

/**
 * Joinhas ("Valeu!") por oferta. Não há chave estrangeira para `ofertas`: o front publica ofertas
 * a partir de JSON estático, então o id da oferta é só um texto. 1 joinha por (oferta, dispositivo).
 */
export interface JoinhaRepository {
  /** idempotente: repetir o mesmo dispositivo não soma de novo (só atualiza os dados de proximidade) */
  votar(ofertaId: string, deviceId: string, geo?: GeoJoinha): Promise<ContagemJoinha>;
  /** idempotente: remover quem não votou não muda nada */
  remover(ofertaId: string, deviceId: string): Promise<ContagemJoinha>;
  contar(ids: readonly string[]): Promise<Map<string, ContagemJoinha>>;
  /** ids (entre `ids`) em que o dispositivo já deu joinha */
  votadosPor(deviceId: string, ids: readonly string[]): Promise<Set<string>>;
}

const vazio = (): ContagemJoinha => ({ total: 0, perto: 0 });

export class JoinhasEmMemoria implements JoinhaRepository {
  private readonly porOferta = new Map<string, Map<string, GeoJoinha>>();

  private contagem(ofertaId: string): ContagemJoinha {
    const votos = this.porOferta.get(ofertaId);
    if (!votos) return vazio();
    return { total: votos.size, perto: [...votos.values()].filter((g) => g.perto === true).length };
  }

  async votar(ofertaId: string, deviceId: string, geo: GeoJoinha = {}) {
    let votos = this.porOferta.get(ofertaId);
    if (!votos) this.porOferta.set(ofertaId, (votos = new Map()));
    // repetir o voto não soma; só mantém o primeiro registro de proximidade verdadeiro
    const antes = votos.get(deviceId);
    votos.set(deviceId, antes?.perto ? antes : { ...geo });
    return this.contagem(ofertaId);
  }

  async remover(ofertaId: string, deviceId: string) {
    this.porOferta.get(ofertaId)?.delete(deviceId);
    return this.contagem(ofertaId);
  }

  async contar(ids: readonly string[]) {
    return new Map(ids.map((id) => [id, this.contagem(id)] as const));
  }

  async votadosPor(deviceId: string, ids: readonly string[]) {
    return new Set(ids.filter((id) => this.porOferta.get(id)?.has(deviceId)));
  }
}

export class JoinhasPostgres implements JoinhaRepository {
  constructor(private readonly db: Db) {}

  async votar(ofertaId: string, deviceId: string, geo: GeoJoinha = {}) {
    await this.db.query(
      `INSERT INTO joinhas (oferta_id, device_id, lat, lng, distancia_m, perto)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (oferta_id, device_id) DO UPDATE
         SET lat = COALESCE(joinhas.lat, EXCLUDED.lat), lng = COALESCE(joinhas.lng, EXCLUDED.lng),
             distancia_m = COALESCE(joinhas.distancia_m, EXCLUDED.distancia_m),
             perto = joinhas.perto OR EXCLUDED.perto`,
      [ofertaId, deviceId, geo.lat ?? null, geo.lng ?? null, geo.distanciaM ?? null, geo.perto === true],
    );
    return (await this.contar([ofertaId])).get(ofertaId) ?? vazio();
  }

  async remover(ofertaId: string, deviceId: string) {
    await this.db.query('DELETE FROM joinhas WHERE oferta_id = $1 AND device_id = $2', [ofertaId, deviceId]);
    return (await this.contar([ofertaId])).get(ofertaId) ?? vazio();
  }

  async contar(ids: readonly string[]) {
    const mapa = new Map(ids.map((id) => [id, vazio()] as const));
    if (!ids.length) return mapa;
    const rows = await this.db.query<{ oferta_id: string; total: string | number; perto: string | number }>(
      `SELECT oferta_id, count(*) AS total, count(*) FILTER (WHERE perto) AS perto
         FROM joinhas WHERE oferta_id = ANY($1::text[]) GROUP BY oferta_id`,
      [[...ids]],
    );
    for (const r of rows) mapa.set(r.oferta_id, { total: Number(r.total), perto: Number(r.perto) });
    return mapa;
  }

  async votadosPor(deviceId: string, ids: readonly string[]) {
    if (!ids.length) return new Set<string>();
    const rows = await this.db.query<{ oferta_id: string }>(
      'SELECT oferta_id FROM joinhas WHERE device_id = $1 AND oferta_id = ANY($2::text[])',
      [deviceId, [...ids]],
    );
    return new Set(rows.map((r) => r.oferta_id));
  }
}
