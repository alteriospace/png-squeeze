// Row filter choices: a form's samples written as PNG's filtered data (each row a filter byte, then its bytes), with
// every row one fixed filter or each row the filter a heuristic picks.

import { filterRow } from './png.js';

/** The filtered data of `form` with filter `pick(y, candidates)` for each row; candidates[f] is row y under filter f. */
function filtered(form, height, choose) {
  const { samples, stride, bpp } = form;
  const out = new Uint8Array(height * (stride + 1));
  const rows = [0, 1, 2, 3, 4].map(() => new Uint8Array(stride));
  for (let y = 0; y < height; y++) {
    for (let f = 0; f < 5; f++) filterRow(samples, y, stride, bpp, f, rows[f]);
    const f = choose(y, rows);
    out[y * (stride + 1)] = f;
    out.set(rows[f], y * (stride + 1) + 1);
  }
  return out;
}

/** Every row filter f. */
export function fixed(form, height, f) {
  const { samples, stride, bpp } = form;
  const out = new Uint8Array(height * (stride + 1));
  const row = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    filterRow(samples, y, stride, bpp, f, row);
    out[y * (stride + 1)] = f;
    out.set(row, y * (stride + 1) + 1);
  }
  return out;
}

/** The PNG specification's minimum sum of absolute signed differences. */
export function minSum(form, height) {
  return filtered(form, height, (y, rows) => {
    let best = 0;
    let bestSum = Infinity;
    for (let f = 0; f < 5; f++) {
      let s = 0;
      const r = rows[f];
      for (let x = 0; x < r.length; x++) s += r[x] < 128 ? r[x] : 256 - r[x];
      if (s < bestSum) {
        bestSum = s;
        best = f;
      }
    }
    return best;
  });
}

/** The filter whose row has the lowest byte entropy (bits a byte by the row's own histogram). */
export function minEntropy(form, height) {
  const hist = new Uint32Array(256);
  return filtered(form, height, (y, rows) => {
    let best = 0;
    let bestBits = Infinity;
    for (let f = 0; f < 5; f++) {
      hist.fill(0);
      const r = rows[f];
      for (let x = 0; x < r.length; x++) hist[r[x]]++;
      let bits = 0;
      for (let v = 0; v < 256; v++) if (hist[v]) bits -= hist[v] * Math.log2(hist[v] / r.length);
      if (bits < bestBits) {
        bestBits = bits;
        best = f;
      }
    }
    return best;
  });
}

/** The filter whose row has the fewest distinct bytes, then the smallest sum (strong for few-colour images). */
export function fewestDistinct(form, height) {
  const seen = new Uint8Array(256);
  return filtered(form, height, (y, rows) => {
    let best = 0;
    let bestKey = Infinity;
    for (let f = 0; f < 5; f++) {
      seen.fill(0);
      const r = rows[f];
      let distinct = 0;
      let s = 0;
      for (let x = 0; x < r.length; x++) {
        if (!seen[r[x]]) {
          seen[r[x]] = 1;
          distinct++;
        }
        s += r[x] < 128 ? r[x] : 256 - r[x];
      }
      const k = distinct * 1e9 + s;
      if (k < bestKey) {
        bestKey = k;
        best = f;
      }
    }
    return best;
  });
}

/** Every filtering worth weighing for `form`: name and data. */
export function filteringsOf(form, height) {
  const out = [];
  for (let f = 0; f < 5; f++) out.push({ name: `f${f}`, data: fixed(form, height, f) });
  out.push({ name: 'minsum', data: minSum(form, height) });
  out.push({ name: 'entropy', data: minEntropy(form, height) });
  out.push({ name: 'distinct', data: fewestDistinct(form, height) });
  return out;
}

/**
 * Brute force: each row's filter is the one whose filtered row, deflated after the (up to) `window` bytes of filtered
 * data before it, makes the shortest stream. zlib at `level` measures it.
 */
export function bruteForce(form, height, deflate, window = 32768, level = 6) {
  const { samples, stride, bpp } = form;
  const out = new Uint8Array(height * (stride + 1));
  const rows = [0, 1, 2, 3, 4].map(() => new Uint8Array(stride + 1));
  for (let y = 0; y < height; y++) {
    const at = y * (stride + 1);
    const from = Math.max(0, at - window);
    const buf = new Uint8Array(at - from + stride + 1);
    buf.set(out.subarray(from, at), 0);
    let best = 0;
    let bestLen = Infinity;
    for (let f = 0; f < 5; f++) {
      rows[f][0] = f;
      filterRow(samples, y, stride, bpp, f, rows[f].subarray(1));
      buf.set(rows[f], at - from);
      const len = deflate(buf, level);
      if (len < bestLen) {
        bestLen = len;
        best = f;
      }
    }
    out.set(rows[best], at);
  }
  return out;
}
