import type { Db } from './db.js';

/**
 * Migrations em TypeScript (e não em arquivos .sql) para irem junto no `dist` sem passo de cópia.
 * Nunca edite uma migration já aplicada: crie uma nova com id maior.
 */
export const MIGRATIONS: ReadonlyArray<{ id: string; sql: string }> = [
  {
    id: '001_catalogo',
    sql: `
      CREATE TABLE mercados (
        seq bigserial,
        id text PRIMARY KEY,
        nome text NOT NULL,
        nome_curto text NOT NULL,
        endereco text NOT NULL,
        bairro text,
        cep text,
        lat double precision NOT NULL,
        lng double precision NOT NULL,
        horario text NOT NULL DEFAULT '',
        horario_osm text,
        aberto_agora boolean,
        contato jsonb NOT NULL DEFAULT '{}'::jsonb,
        tipo text,
        origem text NOT NULL CHECK (origem IN ('seed', 'osm', 'cadastro')),
        verificado boolean NOT NULL DEFAULT false,
        ficticio boolean NOT NULL DEFAULT false,
        -- campos do contrato antigo do front (distanciaM, arte, pino...), só nos mercados de demonstração
        legado jsonb,
        criado_em timestamptz NOT NULL DEFAULT now(),
        atualizado_em timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX mercados_lat_lng_idx ON mercados (lat, lng);

      CREATE TABLE ofertas (
        seq bigserial,
        id text PRIMARY KEY,
        mercado_id text NOT NULL REFERENCES mercados (id) ON DELETE CASCADE,
        nome text NOT NULL,
        preco numeric(10, 2) NOT NULL CHECK (preco > 0),
        media_bairro numeric(10, 2) NOT NULL CHECK (media_bairro > 0),
        categoria text NOT NULL CHECK (categoria IN ('hortifruti', 'acougue', 'limpeza', 'mercearia')),
        foto text NOT NULL CHECK (foto IN ('ia', 'comunidade')),
        arte text,
        foto_url text,
        fonte text NOT NULL CHECK (fonte IN ('Instagram', 'Site', 'Comunidade')),
        validade text,
        validade_ate date,
        confirmacoes integer NOT NULL DEFAULT 0 CHECK (confirmacoes >= 0),
        destaque boolean,
        criada_pelo_usuario boolean,
        criado_em timestamptz NOT NULL DEFAULT now(),
        atualizado_em timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX ofertas_mercado_idx ON ofertas (mercado_id);

      -- cada preço informado vira uma linha; a média do bairro sai daqui
      CREATE TABLE precos_historico (
        id bigserial PRIMARY KEY,
        chave text NOT NULL,
        mercado_id text NOT NULL,
        preco numeric(10, 2) NOT NULL,
        registrado_em timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX precos_historico_chave_idx ON precos_historico (chave, registrado_em);
    `,
  },
  {
    id: '002_joinhas',
    sql: `
      -- 1 joinha por (oferta, dispositivo anônimo). Sem FK: o id da oferta vem do JSON publicado pelo front.
      CREATE TABLE joinhas (
        oferta_id text NOT NULL,
        device_id text NOT NULL,
        lat double precision,
        lng double precision,
        distancia_m integer,
        perto boolean NOT NULL DEFAULT false,
        criado_em timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (oferta_id, device_id)
      );
      CREATE INDEX joinhas_device_idx ON joinhas (device_id);
    `,
  },
];

/** Aplica as migrations pendentes, em ordem. Seguro para rodar a cada inicialização. */
export async function migrar(db: Db): Promise<string[]> {
  await db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (id text PRIMARY KEY, aplicada_em timestamptz NOT NULL DEFAULT now())');
  const feitas = new Set((await db.query<{ id: string }>('SELECT id FROM schema_migrations')).map((r) => r.id));
  const aplicadas: string[] = [];
  for (const m of MIGRATIONS) {
    if (feitas.has(m.id)) continue;
    await db.exec(`BEGIN; ${m.sql}; INSERT INTO schema_migrations (id) VALUES ('${m.id}'); COMMIT;`);
    aplicadas.push(m.id);
  }
  return aplicadas;
}
