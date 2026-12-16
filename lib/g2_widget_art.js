// Images for the G2 Dashboard widget card: the next-meeting ring (100x100) and the homelab
// icon (24x24). Drawn as SVG and rendered to PNG with resvg; the Even app takes base64 PNG,
// scales it to the container, maps it to 16 green levels and shows transparency as black.
// White is the brightest level. No fonts are used: the few characters the ring needs
// (digits, ":", "m", "h", "now") are drawn as strokes below, so rendering is identical on
// any server.

const { Resvg } = require('@resvg/resvg-js');

const BRIGHT = '#ffffff';
const MID = '#a0a0a0';
const TRACK = '#262626';

// Stroke glyphs on a 10 x 16 grid (baseline at 16), absolute M/L/Q/Z commands only, so
// every number pair is a point. [width, path].
const GLYPHS = {
  0: [10, 'M3 0 L7 0 Q10 0 10 3 L10 13 Q10 16 7 16 L3 16 Q0 16 0 13 L0 3 Q0 0 3 0 Z'],
  1: [6, 'M1 3 L5 0 L5 16'],
  2: [10, 'M0 3.5 Q0 0 5 0 Q10 0 10 4 Q10 7 6 10 L0 16 L10 16'],
  3: [10, 'M0 0.5 L10 0.5 L5 6.5 Q10 6.5 10 11.5 Q10 16 5 16 Q1 16 0 13.5'],
  4: [10, 'M7.5 16 L7.5 0 L0 11 L10 11'],
  5: [10, 'M10 0.5 L1 0.5 L0 7.5 Q2 6 5 6 Q10 6 10 11 Q10 16 5 16 Q1 16 0 14'],
  6: [10, 'M9 1.5 Q7.5 0 5 0 Q0 0 0 8 L0 11 Q0 16 5 16 Q10 16 10 11 Q10 6 5 6 Q1 6 0 9'],
  7: [10, 'M0 0.5 L10 0.5 L4 16'],
  8: [10, 'M5 7 Q1 7 1 3.5 Q1 0 5 0 Q9 0 9 3.5 Q9 7 5 7 Q0 7 0 11.5 Q0 16 5 16 Q10 16 10 11.5 Q10 7 5 7 Z'],
  9: [10, 'M10 7 Q9 10 5 10 Q0 10 0 5 Q0 0 5 0 Q10 0 10 5 L10 8 Q10 16 5 16 Q2.5 16 1 14.5'],
  ':': [2, 'M1 3.5 L1 5.5 M1 10.5 L1 12.5'],
  m: [12, 'M0 16 L0 6 M0 9 Q0 6 3 6 Q6 6 6 9 L6 16 M6 9 Q6 6 9 6 Q12 6 12 9 L12 16'],
  h: [9, 'M0 0 L0 16 M0 9.5 Q0 6 4.5 6 Q9 6 9 9.5 L9 16'],
  n: [9, 'M0 16 L0 6 M0 9.5 Q0 6 4.5 6 Q9 6 9 9.5 L9 16'],
  o: [9, 'M4.5 6 Q9 6 9 11 Q9 16 4.5 16 Q0 16 0 11 Q0 6 4.5 6 Z'],
  w: [12, 'M0 6 L3 16 L6 8 L9 16 L12 6'],
};

const r1 = (n) => Math.round(n * 100) / 100;

// Width in px of `str` drawn `size` px tall.
function textWidth(str, size) {
  const s = size / 16;
  const gap = 4.5;
  return [...str].reduce((w, ch, i) => w + (GLYPHS[ch]?.[0] ?? 6) * s + (i ? gap * s : 0), 0);
}

// SVG strokes for `str`, centred on cx, baseline at y, `size` px tall.
function drawText(str, cx, y, size, color = BRIGHT) {
  const s = size / 16;
  let x = cx - textWidth(str, size) / 2;
  const parts = [];
  for (const ch of str) {
    const g = GLYPHS[ch];
    if (g) {
      const nums = [];
      const d = g[1].replace(/-?[\d.]+/g, (n) => {
        nums.push(n);
        return nums.length % 2 ? r1(x + n * s) : r1(y - size + n * s);
      });
      parts.push(d);
    }
    x += ((g?.[0] ?? 6) + 4.5) * s;
  }
  const sw = r1(Math.max(2, size / 7.5));
  return `<path d="${parts.join(' ')}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/>`;
}

// Largest size up to `max` at which `str` fits `px` wide.
function fitSize(str, px, max) {
  let size = max;
  while (size > 8 && textWidth(str, size) > px) size -= 1;
  return size;
}

// Arc from 12 o'clock, clockwise, covering `frac` of the circle.
function arc(cx, cy, r, frac, color, width) {
  const f = Math.min(1, Math.max(0, frac));
  if (f >= 0.999) return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${color}" stroke-width="${width}"/>`;
  if (f <= 0) return '';
  const a = f * 2 * Math.PI;
  const x = r1(cx + r * Math.sin(a));
  const y = r1(cy - r * Math.cos(a));
  return `<path d="M${cx} ${cy - r} A${r} ${r} 0 ${f > 0.5 ? 1 : 0} 1 ${x} ${y}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round"/>`;
}

const svg = (w, h, body) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`;

// Ring states:
//   { kind: 'countdown', frac, label }   before a meeting: arc = time left of the hour
//   { kind: 'later', label }             over an hour off: a dim full ring, the start time
//   { kind: 'meeting', frac, label }     in a meeting: arc = share elapsed, "now" over time left
//   { kind: 'done' }                     no meeting left today: a check
//   { kind: 'none' }                     no data: the track only
function ringSvg(state = { kind: 'none' }) {
  const C = 50, R = 42, W = 7;
  let body = `<circle cx="${C}" cy="${C}" r="${R}" fill="none" stroke="${TRACK}" stroke-width="${W}"/>`;
  if (state.kind === 'later') {
    body += arc(C, C, R, 1, MID, W);
    body += drawText(state.label, C, C + 9, fitSize(state.label, 58, 20));
  } else if (state.kind === 'countdown') {
    body += arc(C, C, R, state.frac, BRIGHT, W);
    body += drawText(state.label, C, C + 10, fitSize(state.label, 58, 22));
  } else if (state.kind === 'meeting') {
    body += arc(C, C, R, state.frac, BRIGHT, W);
    body += drawText('now', C, C - 5, 11, MID);
    body += drawText(state.label, C, C + 18, fitSize(state.label, 54, 18));
  } else if (state.kind === 'done') {
    body += `<path d="M31 51 L44 64 L69 37" fill="none" stroke="${BRIGHT}" stroke-width="${W}" stroke-linecap="round" stroke-linejoin="round"/>`;
  }
  return svg(100, 100, body);
}

// Homelab icon: { kind: 'up' } server stack, { kind: 'alerts', count } bell with a count,
// { kind: 'unknown' } a dim stack.
function labIconSvg(state = { kind: 'unknown' }) {
  if (state.kind === 'alerts') {
    const n = String(Math.min(state.count, 99));
    return svg(24, 24,
      `<path d="M10 3 Q4.5 3 4.5 10 L4.5 14 L2 18 L18 18 L15.5 14 L15.5 10 Q15.5 3 10 3 Z" fill="none" stroke="${BRIGHT}" stroke-width="2" stroke-linejoin="round"/>`
      + `<path d="M8 21 Q10 23 12 21" fill="none" stroke="${BRIGHT}" stroke-width="2" stroke-linecap="round"/>`
      + `<circle cx="18" cy="6" r="6" fill="${BRIGHT}"/>`
      + drawText(n, 18, 10, n.length > 1 ? 6 : 8, '#000000'));
  }
  const c = state.kind === 'up' ? BRIGHT : TRACK;
  const rack = [2, 9, 16].map((y) => `<rect x="2" y="${y}" width="20" height="6" rx="1.5" fill="none" stroke="${c}" stroke-width="2"/><circle cx="18" cy="${y + 3}" r="1.2" fill="${c}"/>`).join('');
  return svg(24, 24, rack);
}

// PNG as base64, cached by SVG (the same few images repeat minute to minute).
const cache = new Map();
function png64(svgText) {
  let v = cache.get(svgText);
  if (!v) {
    v = new Resvg(svgText, { background: '#000000', font: { loadSystemFonts: false } }).render().asPng().toString('base64');
    if (cache.size > 200) cache.clear();
    cache.set(svgText, v);
  }
  return v;
}

module.exports = { ringSvg, labIconSvg, png64, drawText, textWidth, GLYPHS };
