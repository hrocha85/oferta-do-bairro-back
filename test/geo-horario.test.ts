import { describe, expect, it } from 'vitest';
import { dentroDeSantos, distanciaM } from '../src/domain/geo.js';
import { abertoAgora, interpretarHorario } from '../src/domain/horario.js';
import { vigente } from '../src/domain/proximidade.js';

describe('geo', () => {
  it('calcula distância em metros (haversine)', () => {
    const a = { lat: -23.9647, lng: -46.3302 };
    expect(distanciaM(a, a)).toBe(0);
    const d = distanciaM(a, { lat: -23.9647, lng: -46.32676 }); // ~350 m a leste
    expect(d).toBeGreaterThan(340);
    expect(d).toBeLessThan(360);
  });

  it('reconhece pontos em Santos e rejeita outras cidades', () => {
    expect(dentroDeSantos({ lat: -23.9647, lng: -46.3302 })).toBe(true);
    expect(dentroDeSantos({ lat: -23.55, lng: -46.63 })).toBe(false); // São Paulo
  });
});

// Santos é UTC-3 (sem horário de verão). 2026-12-01 é terça-feira.
const terca15h = new Date('2026-12-01T18:00:00Z');
const terca23h = new Date('2026-12-02T02:00:00Z');
const domingo2130 = new Date('2026-12-07T00:30:00Z'); // domingo 06/12, 21:30 local
const domingo12h = new Date('2026-12-06T15:00:00Z');
const sabado1h = new Date('2026-12-05T04:00:00Z'); // sábado 05/12, 01:00 local

describe('opening_hours do OSM', () => {
  it('24/7 está sempre aberto', () => expect(abertoAgora('24/7', terca23h)).toBe(true));

  it('regras por dia e faixa de horário', () => {
    const h = 'Mo-Sa 07:00-22:00; Su 07:00-21:00';
    expect(abertoAgora(h, terca15h)).toBe(true);
    expect(abertoAgora(h, terca23h)).toBe(false);
    expect(abertoAgora(h, domingo2130)).toBe(false);
  });

  it('sem dias vale para todos os dias', () => expect(abertoAgora('09:00-20:00', terca15h)).toBe(true));

  it('ignora "PH off" e continua interpretando o resto', () => {
    expect(abertoAgora('Mo-Sa 08:00-18:00; PH off', terca15h)).toBe(true);
    expect(abertoAgora('Mo-Sa 08:00-18:00; PH off', domingo12h)).toBe(false);
  });

  it('faixa que vira a madrugada', () => {
    expect(abertoAgora('Fr,Sa 22:00-02:00', sabado1h)).toBe(true);
    expect(abertoAgora('Fr,Sa 22:00-02:00', terca15h)).toBe(false);
  });

  it('devolve null quando não consegue interpretar ou não há horário', () => {
    expect(interpretarHorario('sunrise-sunset')).toBeNull();
    expect(abertoAgora('Mo-Fr sunrise-sunset', terca15h)).toBeNull();
    expect(abertoAgora(undefined, terca15h)).toBeNull();
  });
});

describe('validade da oferta (dd/mm)', () => {
  const hoje = new Date(2026, 11, 1, 12, 0); // 01/12/2026
  it('vigente até o fim do dia da validade', () => {
    expect(vigente('01/12', hoje)).toBe(true);
    expect(vigente('02/12', hoje)).toBe(true);
    expect(vigente('30/11', hoje)).toBe(false);
  });
  it('sem validade ou formato desconhecido conta como vigente', () => {
    expect(vigente(undefined, hoje)).toBe(true);
    expect(vigente('em breve', hoje)).toBe(true);
  });
  it('virada de ano: 05/01 visto em dezembro é do ano seguinte', () => expect(vigente('05/01', hoje)).toBe(true));
});
