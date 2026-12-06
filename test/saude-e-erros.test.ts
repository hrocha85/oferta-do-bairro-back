import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { criarApp } from '../src/app.js';
import { criarRegistroErros, limparSegredos } from '../src/services/registroErros.js';

describe('/health', () => {
  it('sem banco (memória) só informa o armazenamento', async () => {
    const r = await (await criarApp({})).inject({ method: 'GET', url: '/health' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ status: 'ok', banco: 'memoria' });
  });

  it('roda o ping do banco e informa; 503 se o banco não responde', async () => {
    let chamadas = 0;
    const ok = await criarApp({ banco: 'mysql', pingBanco: async () => { chamadas++; } });
    const r = await ok.inject({ method: 'GET', url: '/health' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ status: 'ok', banco: 'mysql', bancoOk: true });
    expect(chamadas).toBe(1);
    expect(r.headers['cache-control']).toBe('no-store');

    const ruim = await criarApp({ banco: 'mysql', pingBanco: async () => { throw new Error('connect ECONNREFUSED'); } });
    const f = await ruim.inject({ method: 'GET', url: '/health' });
    expect(f.statusCode).toBe(503);
    expect(f.json()).toMatchObject({ status: 'erro', banco: 'mysql', bancoOk: false });
  });
});

describe('registro de erros 500', () => {
  const pasta = () => mkdtempSync(path.join(os.tmpdir(), 'odb-erros-'));

  it('grava rota, data e stack do 500 (sem segredos e sem query string); 4xx não grava', async () => {
    const arquivo = path.join(pasta(), 'tmp', 'api-error.log');
    const app = await criarApp({ registroErros: criarRegistroErros({ arquivo }) });
    app.get('/boom/:id', async () => { throw new Error('falhou em mysql://usuario:senha-secreta@localhost/odb'); });
    const r = await app.inject({ method: 'GET', url: '/boom/7?token=segredo123' });
    expect(r.statusCode).toBe(500);
    expect(r.json()).toEqual({ erro: 'Erro interno' });
    expect((await app.inject({ method: 'GET', url: '/api/cep/123' })).statusCode).toBe(400);

    const linhas = readFileSync(arquivo, 'utf8').trim().split('\n');
    expect(linhas).toHaveLength(1);
    const e = JSON.parse(linhas[0]!);
    expect(e).toMatchObject({ metodo: 'GET', rota: '/boom/:id', status: 500, erro: 'Error' });
    expect(new Date(e.ts).toISOString()).toBe(e.ts);
    expect(e.stack).toContain('falhou');
    expect(linhas[0]).not.toContain('senha-secreta');
    expect(linhas[0]).not.toContain('segredo123');
  });

  it('gira o arquivo quando passa do limite (arquivo.1) e nunca lança', () => {
    const dir = pasta();
    const arquivo = path.join(dir, 'api-error.log');
    const reg = criarRegistroErros({ arquivo, maxBytes: 300 });
    for (let i = 0; i < 6; i++) reg.registrar({ metodo: 'GET', rota: '/x', status: 500, erro: new Error(`erro ${i}`) });
    expect(existsSync(`${arquivo}.1`)).toBe(true);
    expect(readFileSync(arquivo, 'utf8').length).toBeLessThan(2000);
    writeFileSync(path.join(dir, 'arquivo-dir'), '');
    expect(() => criarRegistroErros({ arquivo: path.join(dir, 'arquivo-dir', 'x', 'y.log') }).registrar({ metodo: 'GET', rota: '/', status: 500, erro: 'x' })).not.toThrow();
  });

  it('limparSegredos', () => {
    expect(limparSegredos('mysql://u:p@h/db e x-api-key: abc123 e Bearer eyJ.a.b')).toBe('mysql://***@h/db e x-api-key: *** e Bearer ***');
  });
});
