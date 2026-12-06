import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ErroApi } from '../domain/erros.js';

export const FOTO_MAX_BYTES_PADRAO = 5 * 1024 * 1024;

const TIPOS: { mime: string; ext: string; confere: (b: Buffer) => boolean }[] = [
  { mime: 'image/jpeg', ext: 'jpg', confere: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/png', ext: 'png', confere: (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: 'image/webp', ext: 'webp', confere: (b) => b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP' },
];

export interface ArquivoFoto { buffer: Buffer; mime: string; ext: string; bytes: number; sha256: string }

/**
 * Lê `data:image/...;base64,...` (o formato que o app já usa para as fotos) e confere o conteúdo
 * pelos bytes iniciais: só JPEG, PNG ou WebP, até `maxBytes`.
 */
export function lerDataUrl(dataUrl: string, maxBytes = FOTO_MAX_BYTES_PADRAO): ArquivoFoto {
  const m = /^data:([a-z0-9.+/-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl);
  if (!m) throw new ErroApi(400, 'FOTO_INVALIDA', 'Envie a foto como data URL base64 (JPEG, PNG ou WebP).');
  if (Math.floor((m[2]!.length * 3) / 4) > maxBytes + 4) throw fotoGrande(maxBytes);
  const buffer = Buffer.from(m[2]!, 'base64');
  if (buffer.length > maxBytes) throw fotoGrande(maxBytes);
  const tipo = TIPOS.find((t) => t.confere(buffer));
  if (!tipo) throw new ErroApi(415, 'FOTO_TIPO_NAO_ACEITO', 'Formato não aceito: use JPEG, PNG ou WebP.');
  return { buffer, mime: tipo.mime, ext: tipo.ext, bytes: buffer.length, sha256: createHash('sha256').update(buffer).digest('hex') };
}

const fotoGrande = (max: number) => new ErroApi(413, 'FOTO_GRANDE', `Foto maior que ${Math.round(max / 1024 / 1024)} MB.`);

/** Fotos no disco do servidor, fora da pasta do release (que é trocada a cada deploy). */
export class ArmazemFotos {
  constructor(readonly dir: string) {}

  async salvar(f: ArquivoFoto, agora = new Date()): Promise<string> {
    const sub = `${agora.getUTCFullYear()}/${String(agora.getUTCMonth() + 1).padStart(2, '0')}`;
    const nome = `${sub}/${randomUUID()}.${f.ext}`;
    await mkdir(path.join(this.dir, sub), { recursive: true, mode: 0o755 });
    await writeFile(path.join(this.dir, nome), f.buffer, { mode: 0o644 });
    return nome;
  }

  async ler(arquivo: string): Promise<Buffer> {
    const alvo = path.resolve(this.dir, arquivo);
    if (!alvo.startsWith(path.resolve(this.dir) + path.sep)) throw new ErroApi(404, 'FOTO_NAO_ENCONTRADA', 'Foto não encontrada.');
    return readFile(alvo);
  }
}
