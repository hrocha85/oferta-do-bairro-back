import type { DbMy } from './conexao.js';

const TABELA = 'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci';
const ID = 'VARCHAR(120) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL';
const AGORA = 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)';

/**
 * Migrations do MySQL/MariaDB (espelham as do Postgres). Cada item é um comando só (DDL do MySQL não é transacional).
 * JSON fica em LONGTEXT: funciona igual no MySQL e no MariaDB e a API faz o parse. Nunca edite uma já aplicada.
 */
export const MIGRATIONS_MYSQL: ReadonlyArray<{ id: string; sql: readonly string[] }> = [
  {
    id: '001_catalogo',
    sql: [
      `CREATE TABLE mercados (
        seq BIGINT NOT NULL AUTO_INCREMENT,
        id ${ID},
        nome VARCHAR(255) NOT NULL,
        nome_curto VARCHAR(255) NOT NULL,
        endereco VARCHAR(500) NOT NULL,
        bairro VARCHAR(255) NULL,
        cep VARCHAR(20) NULL,
        lat DOUBLE NOT NULL,
        lng DOUBLE NOT NULL,
        horario VARCHAR(500) NOT NULL DEFAULT '',
        horario_osm TEXT NULL,
        aberto_agora TINYINT(1) NULL,
        contato LONGTEXT NOT NULL,
        tipo VARCHAR(100) NULL,
        origem VARCHAR(20) NOT NULL,
        verificado TINYINT(1) NOT NULL DEFAULT 0,
        ficticio TINYINT(1) NOT NULL DEFAULT 0,
        legado LONGTEXT NULL,
        criado_em ${AGORA},
        atualizado_em ${AGORA},
        PRIMARY KEY (id),
        UNIQUE KEY mercados_seq_uq (seq),
        KEY mercados_lat_lng_idx (lat, lng)
      ) ${TABELA}`,
      `CREATE TABLE ofertas (
        seq BIGINT NOT NULL AUTO_INCREMENT,
        id ${ID},
        mercado_id ${ID},
        nome VARCHAR(255) NOT NULL,
        preco DECIMAL(10, 2) NOT NULL,
        media_bairro DECIMAL(10, 2) NOT NULL,
        categoria VARCHAR(20) NOT NULL,
        foto VARCHAR(20) NOT NULL,
        arte VARCHAR(255) NULL,
        foto_url TEXT NULL,
        fonte VARCHAR(20) NOT NULL,
        validade VARCHAR(20) NULL,
        validade_ate DATE NULL,
        confirmacoes INT NOT NULL DEFAULT 0,
        destaque TINYINT(1) NULL,
        criada_pelo_usuario TINYINT(1) NULL,
        criado_em ${AGORA},
        atualizado_em ${AGORA},
        PRIMARY KEY (id),
        UNIQUE KEY ofertas_seq_uq (seq),
        KEY ofertas_mercado_idx (mercado_id),
        CONSTRAINT ofertas_mercado_fk FOREIGN KEY (mercado_id) REFERENCES mercados (id) ON DELETE CASCADE
      ) ${TABELA}`,
      `CREATE TABLE precos_historico (
        id BIGINT NOT NULL AUTO_INCREMENT,
        chave VARCHAR(255) NOT NULL,
        mercado_id ${ID},
        preco DECIMAL(10, 2) NOT NULL,
        registrado_em DATETIME(3) NOT NULL,
        PRIMARY KEY (id),
        KEY precos_historico_chave_idx (chave, registrado_em)
      ) ${TABELA}`,
    ],
  },
  {
    id: '002_joinhas',
    sql: [
      // 1 joinha por (oferta, dispositivo anônimo). Sem FK: o id da oferta vem do JSON publicado pelo front.
      `CREATE TABLE joinhas (
        oferta_id VARCHAR(120) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
        device_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
        lat DOUBLE NULL,
        lng DOUBLE NULL,
        distancia_m INT NULL,
        perto TINYINT(1) NOT NULL DEFAULT 0,
        criado_em ${AGORA},
        PRIMARY KEY (oferta_id, device_id),
        KEY joinhas_device_idx (device_id)
      ) ${TABELA}`,
    ],
  },
  {
    id: '003_fonte_da_verdade',
    sql: [
      // lojas: o catálogo real (hoje em public/dados/lojas.json) mora na tabela `mercados`
      // loja ainda sem coordenada (endereço conhecido, local não confirmado) existe, mas fica fora das buscas por proximidade
      'ALTER TABLE mercados MODIFY lat DOUBLE NULL, MODIFY lng DOUBLE NULL',
      `ALTER TABLE mercados
        ADD COLUMN rede VARCHAR(100) NULL,
        ADD COLUMN cidade_ibge VARCHAR(10) NULL,
        ADD COLUMN precisao_coordenada VARCHAR(30) NULL,
        ADD COLUMN fonte_endereco TEXT NULL,
        ADD COLUMN observacao TEXT NULL,
        ADD COLUMN logo_url TEXT NULL,
        ADD COLUMN ativo TINYINT(1) NOT NULL DEFAULT 1`,
      // produtos acumulam: o mesmo produto em várias coletas/lojas aponta para uma linha só (preço normal, histórico)
      `CREATE TABLE produtos (
        id BIGINT NOT NULL AUTO_INCREMENT,
        chave VARCHAR(255) NOT NULL,
        nome VARCHAR(255) NOT NULL,
        marca VARCHAR(100) NULL,
        unidade VARCHAR(100) NULL,
        categoria VARCHAR(30) NULL,
        tipo_ilustracao VARCHAR(100) NULL,
        criado_em ${AGORA},
        PRIMARY KEY (id),
        UNIQUE KEY produtos_chave_uq (chave)
      ) ${TABELA}`,
      // log de cada pacote recebido da rotina de coleta
      `CREATE TABLE coletas (
        id BIGINT NOT NULL AUTO_INCREMENT,
        referencia VARCHAR(100) NOT NULL,
        origem VARCHAR(60) NULL,
        descricao TEXT NULL,
        recebido_em ${AGORA},
        coletado_em DATETIME(3) NULL,
        lojas_recebidas INT NOT NULL DEFAULT 0,
        ofertas_recebidas INT NOT NULL DEFAULT 0,
        novas INT NOT NULL DEFAULT 0,
        atualizadas INT NOT NULL DEFAULT 0,
        sem_mudanca INT NOT NULL DEFAULT 0,
        ignoradas INT NOT NULL DEFAULT 0,
        aprovadas_auto INT NOT NULL DEFAULT 0,
        resumo LONGTEXT NULL,
        PRIMARY KEY (id),
        KEY coletas_recebido_idx (recebido_em)
      ) ${TABELA}`,
      // a oferta como a rotina publica (mesmos campos de public/dados/ofertas.json), com moderação
      `CREATE TABLE ofertas_catalogo (
        id VARCHAR(160) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
        produto_id BIGINT NULL,
        nome VARCHAR(255) NOT NULL,
        marca VARCHAR(100) NULL,
        unidade VARCHAR(100) NULL,
        categoria VARCHAR(30) NOT NULL,
        preco DECIMAL(10, 2) NOT NULL,
        preco_de DECIMAL(10, 2) NULL,
        media_bairro DECIMAL(10, 2) NULL,
        preco_app DECIMAL(10, 2) NULL,
        fonte VARCHAR(20) NOT NULL,
        fonte_url TEXT NULL,
        origem VARCHAR(60) NULL,
        validade_inicio DATE NULL,
        validade_fim DATE NULL,
        confirmacoes_base INT NOT NULL DEFAULT 0,
        confianca VARCHAR(20) NULL,
        observacao TEXT NULL,
        foto VARCHAR(20) NOT NULL DEFAULT 'ia',
        foto_url TEXT NULL,
        imagem_loja_url TEXT NULL,
        status VARCHAR(12) NOT NULL DEFAULT 'pendente',
        motivo_rejeicao VARCHAR(500) NULL,
        revisado_por VARCHAR(255) NULL,
        revisado_em DATETIME(3) NULL,
        primeira_vez_em DATETIME(3) NOT NULL,
        coletado_em DATETIME(3) NOT NULL,
        coleta_id BIGINT NULL,
        criado_em ${AGORA},
        atualizado_em ${AGORA},
        PRIMARY KEY (id),
        KEY oc_status_validade_idx (status, validade_fim),
        KEY oc_produto_idx (produto_id),
        KEY oc_coleta_idx (coleta_id),
        CONSTRAINT oc_produto_fk FOREIGN KEY (produto_id) REFERENCES produtos (id) ON DELETE SET NULL,
        CONSTRAINT oc_coleta_fk FOREIGN KEY (coleta_id) REFERENCES coletas (id) ON DELETE SET NULL
      ) ${TABELA}`,
      // a mesma oferta vale em várias lojas (mercadoIds)
      `CREATE TABLE ofertas_catalogo_lojas (
        oferta_id VARCHAR(160) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
        loja_id ${ID},
        PRIMARY KEY (oferta_id, loja_id),
        KEY ocl_loja_idx (loja_id),
        CONSTRAINT ocl_oferta_fk FOREIGN KEY (oferta_id) REFERENCES ofertas_catalogo (id) ON DELETE CASCADE,
        CONSTRAINT ocl_loja_fk FOREIGN KEY (loja_id) REFERENCES mercados (id) ON DELETE CASCADE
      ) ${TABELA}`,
      // histórico: um ponto quando a oferta aparece e a cada mudança de preço
      `CREATE TABLE ofertas_catalogo_precos (
        id BIGINT NOT NULL AUTO_INCREMENT,
        oferta_id VARCHAR(160) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
        preco DECIMAL(10, 2) NOT NULL,
        preco_de DECIMAL(10, 2) NULL,
        coletado_em DATETIME(3) NOT NULL,
        coleta_id BIGINT NULL,
        PRIMARY KEY (id),
        KEY ocp_oferta_idx (oferta_id, coletado_em),
        CONSTRAINT ocp_oferta_fk FOREIGN KEY (oferta_id) REFERENCES ofertas_catalogo (id) ON DELETE CASCADE
      ) ${TABELA}`,
      // contas de quem entra no app (login Google); `nivel` define o acesso ao painel
      `CREATE TABLE usuarios (
        id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
        google_sub VARCHAR(64) NULL,
        email VARCHAR(255) NOT NULL,
        nome VARCHAR(255) NULL,
        foto_url TEXT NULL,
        nivel VARCHAR(20) NOT NULL DEFAULT 'usuario',
        pontos INT NOT NULL DEFAULT 0,
        dados LONGTEXT NULL,
        criado_em ${AGORA},
        ultimo_login_em DATETIME(3) NULL,
        PRIMARY KEY (id),
        UNIQUE KEY usuarios_email_uq (email),
        UNIQUE KEY usuarios_google_uq (google_sub)
      ) ${TABELA}`,
      // quando o joinha vier de alguém logado, guarda quem foi (o aparelho continua sendo a chave anônima)
      `ALTER TABLE joinhas ADD COLUMN usuario_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL, ADD KEY joinhas_usuario_idx (usuario_id)`,
    ],
  },
  {
    id: '004_usuarios_dados',
    sql: [
      // níveis do app: cadastrado | colaborador | moderador | lojista | admin
      "UPDATE usuarios SET nivel = 'cadastrado' WHERE nivel = 'usuario'",
      "ALTER TABLE usuarios ALTER COLUMN nivel SET DEFAULT 'cadastrado'",
      // invalida todas as sessões de um usuário (logout geral) subindo a versão
      'ALTER TABLE usuarios ADD COLUMN sessao_versao INT NOT NULL DEFAULT 0',
      // lista de compras (id vem do aparelho, para a sincronização não duplicar)
      `CREATE TABLE usuario_lista (
        usuario_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
        id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
        texto VARCHAR(300) NOT NULL,
        feito TINYINT(1) NOT NULL DEFAULT 0,
        quantidade INT NULL,
        ordem INT NOT NULL DEFAULT 0,
        criado_em ${AGORA},
        atualizado_em ${AGORA},
        PRIMARY KEY (usuario_id, id),
        CONSTRAINT ul_usuario_fk FOREIGN KEY (usuario_id) REFERENCES usuarios (id) ON DELETE CASCADE
      ) ${TABELA}`,
      // conjuntos simples: favorito, oferta_seguida, oferta_oculta, mercado_seguido, colaborador_seguido
      `CREATE TABLE usuario_marcacoes (
        usuario_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
        tipo VARCHAR(30) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
        alvo_id VARCHAR(160) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
        criado_em ${AGORA},
        PRIMARY KEY (usuario_id, tipo, alvo_id),
        CONSTRAINT um_usuario_fk FOREIGN KEY (usuario_id) REFERENCES usuarios (id) ON DELETE CASCADE
      ) ${TABELA}`,
      // histórico de pontos (joinha, foto, reporte, comentário, oferta); pontos do usuário = soma
      `CREATE TABLE usuario_atividades (
        usuario_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
        id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
        tipo VARCHAR(20) NOT NULL,
        titulo VARCHAR(300) NOT NULL,
        detalhe VARCHAR(300) NOT NULL DEFAULT '',
        pontos INT NOT NULL DEFAULT 0,
        pendente TINYINT(1) NOT NULL DEFAULT 0,
        criado_em ${AGORA},
        PRIMARY KEY (usuario_id, id),
        CONSTRAINT ua_usuario_fk FOREIGN KEY (usuario_id) REFERENCES usuarios (id) ON DELETE CASCADE
      ) ${TABELA}`,
      // avisos sobre uma oferta (acabou, preço divergente...), com o local de quem avisou
      `CREATE TABLE reportes_oferta (
        id BIGINT NOT NULL AUTO_INCREMENT,
        usuario_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
        oferta_id VARCHAR(160) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
        motivo VARCHAR(20) NOT NULL,
        texto VARCHAR(1000) NULL,
        preco_visto VARCHAR(30) NULL,
        lat DOUBLE NULL, lng DOUBLE NULL, precisao_m INT NULL,
        status VARCHAR(12) NOT NULL DEFAULT 'pendente',
        criado_em ${AGORA},
        atualizado_em ${AGORA},
        PRIMARY KEY (id),
        UNIQUE KEY ro_usuario_oferta_uq (usuario_id, oferta_id),
        KEY ro_oferta_idx (oferta_id),
        CONSTRAINT ro_usuario_fk FOREIGN KEY (usuario_id) REFERENCES usuarios (id) ON DELETE CASCADE
      ) ${TABELA}`,
      // fotos enviadas (produto, fachada, logo, perfil): arquivo no disco do servidor, moderadas
      `CREATE TABLE fotos (
        id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
        usuario_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
        tipo VARCHAR(20) NOT NULL,
        alvo_tipo VARCHAR(20) NULL,
        alvo_id VARCHAR(160) NULL,
        arquivo VARCHAR(255) NOT NULL,
        mime VARCHAR(40) NOT NULL,
        bytes INT NOT NULL,
        sha256 CHAR(64) CHARACTER SET ascii NOT NULL,
        lat DOUBLE NULL, lng DOUBLE NULL, precisao_m INT NULL,
        status VARCHAR(12) NOT NULL DEFAULT 'pendente',
        motivo_rejeicao VARCHAR(500) NULL,
        revisado_por VARCHAR(255) NULL, revisado_em DATETIME(3) NULL,
        criado_em ${AGORA},
        PRIMARY KEY (id),
        KEY fotos_status_idx (status, criado_em),
        KEY fotos_alvo_idx (alvo_tipo, alvo_id),
        KEY fotos_usuario_idx (usuario_id)
      ) ${TABELA}`,
      // ofertas postadas por usuários ("compartilhar oferta"): entram pendentes para aprovação
      `CREATE TABLE postagens (
        id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
        cliente_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
        usuario_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
        anonima TINYINT(1) NOT NULL DEFAULT 0,
        mercado_id VARCHAR(120) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
        mercado_nome VARCHAR(255) NULL,
        nome VARCHAR(255) NOT NULL,
        preco DECIMAL(10, 2) NOT NULL,
        preco_de DECIMAL(10, 2) NULL,
        categoria VARCHAR(30) NOT NULL,
        unidade VARCHAR(100) NULL,
        marca VARCHAR(100) NULL,
        validade_fim DATE NULL,
        foto_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
        lat DOUBLE NULL, lng DOUBLE NULL, precisao_m INT NULL, distancia_m INT NULL,
        dados LONGTEXT NULL,
        status VARCHAR(12) NOT NULL DEFAULT 'pendente',
        motivo_rejeicao VARCHAR(500) NULL,
        revisado_por VARCHAR(255) NULL, revisado_em DATETIME(3) NULL,
        oferta_id VARCHAR(160) NULL,
        criado_em ${AGORA},
        atualizado_em ${AGORA},
        PRIMARY KEY (id),
        UNIQUE KEY postagens_cliente_uq (usuario_id, cliente_id),
        KEY postagens_status_idx (status, criado_em),
        KEY postagens_usuario_idx (usuario_id),
        CONSTRAINT postagens_usuario_fk FOREIGN KEY (usuario_id) REFERENCES usuarios (id) ON DELETE CASCADE
      ) ${TABELA}`,
      // comentários em ofertas (moderados como as postagens)
      `CREATE TABLE comentarios (
        id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
        cliente_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
        usuario_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
        oferta_id VARCHAR(160) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
        texto VARCHAR(1000) NOT NULL,
        status VARCHAR(12) NOT NULL DEFAULT 'pendente',
        criado_em ${AGORA},
        PRIMARY KEY (id),
        UNIQUE KEY comentarios_cliente_uq (usuario_id, cliente_id),
        KEY comentarios_oferta_idx (oferta_id, status),
        CONSTRAINT comentarios_usuario_fk FOREIGN KEY (usuario_id) REFERENCES usuarios (id) ON DELETE CASCADE
      ) ${TABELA}`,
      // pedidos que chegam por formulário: sou lojista, contato, verificação de loja, local de loja (nova/correção)
      `CREATE TABLE solicitacoes (
        id BIGINT NOT NULL AUTO_INCREMENT,
        tipo VARCHAR(20) NOT NULL,
        usuario_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
        mercado_id VARCHAR(120) NULL,
        foto_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
        lat DOUBLE NULL, lng DOUBLE NULL, precisao_m INT NULL,
        dados LONGTEXT NOT NULL,
        status VARCHAR(12) NOT NULL DEFAULT 'pendente',
        observacao_admin VARCHAR(1000) NULL,
        revisado_por VARCHAR(255) NULL, revisado_em DATETIME(3) NULL,
        criado_em ${AGORA},
        PRIMARY KEY (id),
        KEY solicitacoes_tipo_idx (tipo, status, criado_em)
      ) ${TABELA}`,
      // joinha com a precisão do GPS (a distância e o "perto" são calculados no servidor)
      'ALTER TABLE joinhas ADD COLUMN precisao_m INT NULL, ADD COLUMN mercado_id VARCHAR(120) NULL',
    ],
  },
  {
    id: '005_painel_admin',
    sql: [
      // usuário bloqueado não usa mais a conta (o token deixa de valer na hora)
      'ALTER TABLE usuarios ADD COLUMN bloqueado TINYINT(1) NOT NULL DEFAULT 0, ADD COLUMN bloqueado_motivo VARCHAR(300) NULL',
      // lojas de demonstração (seed) nunca aparecem para o público
      'UPDATE mercados SET ativo = 0 WHERE ficticio = 1',
      'ALTER TABLE reportes_oferta ADD COLUMN revisado_por VARCHAR(255) NULL, ADD COLUMN revisado_em DATETIME(3) NULL',
      'ALTER TABLE comentarios ADD COLUMN revisado_por VARCHAR(255) NULL, ADD COLUMN revisado_em DATETIME(3) NULL',
      // quem mudou o quê no painel
      `CREATE TABLE admin_log (
        id BIGINT NOT NULL AUTO_INCREMENT,
        quem VARCHAR(255) NOT NULL,
        acao VARCHAR(40) NOT NULL,
        alvo VARCHAR(200) NULL,
        detalhe TEXT NULL,
        criado_em ${AGORA},
        PRIMARY KEY (id),
        KEY admin_log_criado_idx (criado_em)
      ) ${TABELA}`,
    ],
  },
  {
    id: '006_login_email_senha',
    sql: [
      // login com e-mail e senha: hash scrypt (nunca a senha) e quando o e-mail foi confirmado
      'ALTER TABLE usuarios ADD COLUMN senha_hash VARCHAR(255) NULL, ADD COLUMN email_verificado_em DATETIME(3) NULL',
      // quem já entrou pelo Google tem o e-mail comprovado pelo Google
      'UPDATE usuarios SET email_verificado_em = criado_em WHERE google_sub IS NOT NULL',
      // links de confirmar e-mail / redefinir senha: só o hash SHA-256 do token fica no banco; uso único, com validade
      `CREATE TABLE usuario_tokens (
        id BIGINT NOT NULL AUTO_INCREMENT,
        usuario_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
        tipo VARCHAR(20) NOT NULL,
        token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
        expira_em DATETIME(3) NOT NULL,
        usado_em DATETIME(3) NULL,
        criado_em ${AGORA},
        PRIMARY KEY (id),
        UNIQUE KEY ut_hash_uq (token_hash),
        KEY ut_usuario_idx (usuario_id, tipo),
        CONSTRAINT ut_usuario_fk FOREIGN KEY (usuario_id) REFERENCES usuarios (id) ON DELETE CASCADE
      ) ${TABELA}`,
    ],
  },
  {
    id: '007_campanha',
    sql: [
      // nome da promoção publicado pela loja (título do encarte, reel, banner). Nulo se a fonte não trouxer. Preço de clube é outro campo.
      'ALTER TABLE ofertas_catalogo ADD COLUMN campanha VARCHAR(255) NULL',
    ],
  },
  {
    id: '008_preco_clube_loja_online',
    sql: [
      'ALTER TABLE ofertas_catalogo ADD COLUMN preco_clube DECIMAL(10, 2) NULL',
      'ALTER TABLE ofertas_catalogo ADD COLUMN exige_clube VARCHAR(80) NULL',
      'ALTER TABLE ofertas_catalogo ADD COLUMN cashback_clube DECIMAL(10, 2) NULL',
      'ALTER TABLE ofertas_catalogo ADD COLUMN loja_online TINYINT(1) NOT NULL DEFAULT 0',
    ],
  },
  {
    id: '009_ofertas_removidas',
    sql: [
      // oferta que sumiu da última coleta completa da loja: sai da leitura pública, mas a linha (e o histórico de preço) fica
      'ALTER TABLE ofertas_catalogo ADD COLUMN removida_em DATETIME(3) NULL',
      'ALTER TABLE coletas ADD COLUMN removidas INT NOT NULL DEFAULT 0',
    ],
  },
];

/** Aplica as migrations pendentes, em ordem, com lock (seguro se dois processos iniciarem juntos). */
export async function migrarMysql(db: DbMy): Promise<string[]> {
  return db.comTrava('odb_migrar', async () => {
    await db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (id VARCHAR(100) NOT NULL PRIMARY KEY, aplicada_em DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)) ENGINE=InnoDB');
    const feitas = new Set((await db.query<{ id: string }>('SELECT id FROM schema_migrations')).map((r) => r.id));
    const aplicadas: string[] = [];
    for (const m of MIGRATIONS_MYSQL) {
      if (feitas.has(m.id)) continue;
      for (const comando of m.sql) await db.exec(comando);
      await db.run('INSERT INTO schema_migrations (id) VALUES (?)', [m.id]);
      aplicadas.push(m.id);
    }
    return aplicadas;
  });
}
