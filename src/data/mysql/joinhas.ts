import type { ContagemJoinha, GeoJoinha, JoinhaRepository } from '../joinhas.js';
import type { DbMy } from './conexao.js';

const vazio = (): ContagemJoinha => ({ total: 0, perto: 0 });

export class JoinhasMysql implements JoinhaRepository {
  constructor(private readonly db: DbMy) {}

  async votar(ofertaId: string, deviceId: string, geo: GeoJoinha = {}) {
    // PRIMARY KEY (oferta, dispositivo): repetir não soma; só completa dados de proximidade que ainda não existiam
    await this.db.run(
      `INSERT INTO joinhas (oferta_id, device_id, lat, lng, distancia_m, perto, precisao_m, mercado_id, usuario_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE lat = COALESCE(lat, VALUES(lat)), lng = COALESCE(lng, VALUES(lng)),
         precisao_m = COALESCE(precisao_m, VALUES(precisao_m)), mercado_id = COALESCE(mercado_id, VALUES(mercado_id)),
         usuario_id = COALESCE(usuario_id, VALUES(usuario_id)),
         distancia_m = COALESCE(distancia_m, VALUES(distancia_m)), perto = IF(perto = 1 OR VALUES(perto) = 1, 1, 0)`,
      [ofertaId, deviceId, geo.lat ?? null, geo.lng ?? null, geo.distanciaM ?? null, geo.perto === true ? 1 : 0, geo.precisaoM ?? null, geo.mercadoId ?? null, geo.usuarioId ?? null],
    );
    return (await this.contar([ofertaId])).get(ofertaId) ?? vazio();
  }

  async remover(ofertaId: string, deviceId: string) {
    await this.db.run('DELETE FROM joinhas WHERE oferta_id = ? AND device_id = ?', [ofertaId, deviceId]);
    return (await this.contar([ofertaId])).get(ofertaId) ?? vazio();
  }

  async contar(ids: readonly string[]) {
    const mapa = new Map(ids.map((id) => [id, vazio()] as const));
    if (!ids.length) return mapa;
    const rows = await this.db.query<{ oferta_id: string; total: number | string; perto: number | string | null }>(
      'SELECT oferta_id, COUNT(*) AS total, SUM(perto) AS perto FROM joinhas WHERE oferta_id IN (?) GROUP BY oferta_id',
      [[...ids]],
    );
    for (const r of rows) mapa.set(r.oferta_id, { total: Number(r.total), perto: Number(r.perto ?? 0) });
    return mapa;
  }

  async votadosPor(deviceId: string, ids: readonly string[]) {
    if (!ids.length) return new Set<string>();
    const rows = await this.db.query<{ oferta_id: string }>('SELECT oferta_id FROM joinhas WHERE device_id = ? AND oferta_id IN (?)', [deviceId, [...ids]]);
    return new Set(rows.map((r) => r.oferta_id));
  }
}
