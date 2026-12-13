import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { opcoesPool, sslMysql } from '../src/data/mysql/conexao.js';

const dir = mkdtempSync(path.join(tmpdir(), 'odb-ca-'));
const ca = path.join(dir, 'ca.pem');
writeFileSync(ca, '-----BEGIN CERTIFICATE-----\nTESTE\n-----END CERTIFICATE-----\n');

describe('TLS do MySQL (sslMysql)', () => {
  it('usa a CA indicada em MYSQL_SSL_CA', () => {
    const ssl = sslMysql('mysql://u:p@db.exemplo:3306/b', { MYSQL_SSL_CA: ca });
    expect(ssl?.ca.toString()).toContain('BEGIN CERTIFICATE');
  });

  it('MYSQL_SSL_CA=off desliga o TLS', () => {
    expect(sslMysql('mysql://u:p@localhost:3306/b', { MYSQL_SSL_CA: 'off' })).toBeUndefined();
  });

  it('MYSQL_SSL_CA apontando para arquivo inexistente falha (não cai para conexão sem TLS em silêncio)', () => {
    expect(() => sslMysql('mysql://u:p@localhost:3306/b', { MYSQL_SSL_CA: path.join(dir, 'nao-existe.pem') })).toThrow();
  });

  it('sem MYSQL_SSL_CA, host remoto não usa a CA local', () => {
    expect(sslMysql('mysql://u:p@db.exemplo:3306/b', {})).toBeUndefined();
  });

  it('opcoesPool só inclui ssl quando há CA aplicável', () => {
    const antes = process.env.MYSQL_SSL_CA;
    try {
      process.env.MYSQL_SSL_CA = ca;
      expect((opcoesPool('mysql://u:p@localhost:3306/b') as { ssl?: { ca: Buffer } }).ssl?.ca.toString()).toContain('CERTIFICATE');
      process.env.MYSQL_SSL_CA = 'off';
      expect((opcoesPool('mysql://u:p@localhost:3306/b') as { ssl?: unknown }).ssl).toBeUndefined();
    } finally {
      if (antes === undefined) delete process.env.MYSQL_SSL_CA; else process.env.MYSQL_SSL_CA = antes;
    }
  });
});
