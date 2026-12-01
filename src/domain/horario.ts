/**
 * Interpreta um subconjunto simples do `opening_hours` do OpenStreetMap, o suficiente para
 * os casos comuns: "24/7", "Mo-Sa 07:00-22:00; Su 07:00-21:00", "Mo,We 08:00-12:00,14:00-18:00".
 * Qualquer coisa fora disso devolve `null` (desconhecido) em vez de chutar.
 */

const DIAS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'] as const; // índice = Date.getDay()
const FUSO = 'America/Sao_Paulo';

interface Faixa { dias: Set<number>; ini: number; fim: number }

const minutos = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h! * 60 + m!;
};

function diasDe(expr: string): Set<number> | null {
  const dias = new Set<number>();
  for (const parte of expr.split(',')) {
    const [a, b] = parte.trim().split('-');
    const ia = DIAS.indexOf(a as (typeof DIAS)[number]);
    if (ia < 0) return null;
    if (!b) { dias.add(ia); continue; }
    const ib = DIAS.indexOf(b as (typeof DIAS)[number]);
    if (ib < 0) return null;
    for (let i = ia; ; i = (i + 1) % 7) { dias.add(i); if (i === ib) break; }
  }
  return dias;
}

export function interpretarHorario(texto: string): Faixa[] | 'sempre' | null {
  const t = texto.trim();
  if (t === '24/7') return 'sempre';
  const faixas: Faixa[] = [];
  for (const regra of t.split(';').map((r) => r.trim()).filter(Boolean)) {
    // feriados fechado: ignorado (não sabemos o calendário), então em feriado o resultado pode errar
    if (/^PH\s+(off|closed)$/i.test(regra)) continue;
    const m = /^(?:([A-Za-z,\- ]+?)\s+)?((?:\d{1,2}:\d{2}-\d{1,2}:\d{2})(?:\s*,\s*\d{1,2}:\d{2}-\d{1,2}:\d{2})*)$/.exec(regra);
    if (!m) return null;
    // sem dias na regra = todos os dias
    const dias = m[1] ? diasDe(m[1].replace(/\s/g, '')) : new Set([0, 1, 2, 3, 4, 5, 6]);
    if (!dias) return null;
    for (const h of m[2]!.split(',')) {
      const [ini, fim] = h.trim().split('-');
      faixas.push({ dias, ini: minutos(ini!), fim: minutos(fim!) });
    }
  }
  return faixas.length ? faixas : null;
}

/** Dia da semana (0=domingo) e minutos desde 00:00 no fuso de Santos. */
function agoraEmSantos(agora: Date) {
  const partes = new Intl.DateTimeFormat('en-US', { timeZone: FUSO, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(agora);
  const get = (tipo: string) => partes.find((p) => p.type === tipo)!.value;
  const dia = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  return { dia, min: Number(get('hour')) * 60 + Number(get('minute')) };
}

/** true/false se o horário é conhecido e interpretável; `null` se não dá para saber. */
export function abertoAgora(opening: string | undefined, agora: Date): boolean | null {
  if (!opening) return null;
  const f = interpretarHorario(opening);
  if (f === null) return null;
  if (f === 'sempre') return true;
  const { dia, min } = agoraEmSantos(agora);
  const ontem = (dia + 6) % 7;
  return f.some((x) => {
    if (x.fim > x.ini) return x.dias.has(dia) && min >= x.ini && min < x.fim;
    // vira a madrugada (ex.: 22:00-02:00): vale à noite no dia e de madrugada no dia seguinte
    return (x.dias.has(dia) && min >= x.ini) || (x.dias.has(ontem) && min < x.fim);
  });
}
