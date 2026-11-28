// The forms an RGBA image can be written in exactly, each as { ct, bpp, stride, samples, chunks }: the colour type, the
// bytes a pixel holds, a row's bytes, the rows' samples, and the PLTE / tRNS chunks it needs.

/** Whether every pixel is opaque, whether every pixel is grey, and the colours (with counts) when at most 256. */
export function analyse(rgba) {
  const n = rgba.length >>> 2;
  const u32 = new Uint32Array(rgba.buffer, rgba.byteOffset, n);
  let opaque = true;
  let grey = true;
  const counts = new Map();
  const first = new Map();
  let many = false;
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    if (rgba[d + 3] !== 255) opaque = false;
    if (rgba[d] !== rgba[d + 1] || rgba[d] !== rgba[d + 2]) grey = false;
    if (!many) {
      const c = u32[i];
      const k = counts.get(c);
      if (k === undefined) {
        if (counts.size === 256) many = true;
        else {
          counts.set(c, 1);
          first.set(c, i);
        }
      } else counts.set(c, k + 1);
    }
  }
  const colours = many
    ? null
    : [...counts.keys()].map((c) => {
        const b = new Uint8Array(Uint32Array.of(c).buffer);
        return { rgba: [b[0], b[1], b[2], b[3]], word: c, count: counts.get(c), first: first.get(c) };
      });
  return { opaque, grey, colours };
}

/** The one fully transparent value a tRNS key can stand for (every other pixel opaque and of another value), or -1. */
export function transparentKey(rgba, grey) {
  let key = -1;
  for (let d = 0; d < rgba.length; d += 4) {
    const a = rgba[d + 3];
    if (a === 255) continue;
    if (a !== 0) return -1;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (key === -1) key = v;
    else if (key !== v) return -1;
  }
  if (key === -1) return -1;
  for (let d = 0; d < rgba.length; d += 4) {
    if (rgba[d + 3] !== 255) continue;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (v === key) return -1;
  }
  return key;
}

function samplesOf(rgba, ct) {
  if (ct === 6) return rgba;
  const n = rgba.length >>> 2;
  const ch = ct === 0 ? 1 : ct === 4 ? 2 : 3;
  const out = new Uint8Array(n * ch);
  for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += ch) {
    out[s] = rgba[d];
    if (ct === 4) out[s + 1] = rgba[d + 3];
    else if (ct === 2) {
      out[s + 1] = rgba[d + 1];
      out[s + 2] = rgba[d + 2];
    }
  }
  return out;
}

const lum = (c) => 299 * c.rgba[0] + 587 * c.rgba[1] + 114 * c.rgba[2];

/** A palette form with its entries in `order`: the transparent ones first, so tRNS is as short as it can be. */
function paletteForm(rgba, width, colours, order) {
  const sorted = [...colours].sort((x, y) => {
    const tx = x.rgba[3] === 255 ? 1 : 0;
    const ty = y.rgba[3] === 255 ? 1 : 0;
    if (tx !== ty) return tx - ty;
    if (order === 'luminance') return lum(x) - lum(y) || x.word - y.word;
    if (order === 'first') return x.first - y.first;
    return y.count - x.count || x.word - y.word;
  });
  const index = new Map(sorted.map((c, i) => [c.word, i]));
  const n = rgba.length >>> 2;
  const u32 = new Uint32Array(rgba.buffer, rgba.byteOffset, n);
  const samples = new Uint8Array(n);
  for (let i = 0; i < n; i++) samples[i] = index.get(u32[i]);
  const plte = new Uint8Array(sorted.length * 3);
  sorted.forEach((c, i) => plte.set(c.rgba.slice(0, 3), 3 * i));
  const transparent = sorted.filter((c) => c.rgba[3] !== 255).length;
  const chunks = [['PLTE', plte]];
  if (transparent > 0) chunks.push(['tRNS', Uint8Array.from(sorted.slice(0, transparent), (c) => c.rgba[3])]);
  return { name: `palette-${order}`, ct: 3, bpp: 1, stride: width, samples, chunks };
}

/** Every form worth trying for this image. */
export function formsOf(rgba, width) {
  const { opaque, grey, colours } = analyse(rgba);
  const forms = [];
  if (colours) for (const order of ['count', 'luminance', 'first']) forms.push(paletteForm(rgba, width, colours, order));
  const key = opaque ? -1 : transparentKey(rgba, grey);
  if (grey) {
    if (opaque || key !== -1) {
      const chunks = key === -1 ? [] : [['tRNS', Uint8Array.of(0, key)]];
      forms.push({ name: 'grey', ct: 0, bpp: 1, stride: width, samples: samplesOf(rgba, 0), chunks });
    } else forms.push({ name: 'grey-alpha', ct: 4, bpp: 2, stride: width * 2, samples: samplesOf(rgba, 4), chunks: [] });
  } else if (!colours) {
    if (opaque || key !== -1) {
      const chunks = key === -1 ? [] : [['tRNS', Uint8Array.of(0, key >> 16, 0, (key >> 8) & 255, 0, key & 255)]];
      forms.push({ name: 'rgb', ct: 2, bpp: 3, stride: width * 3, samples: samplesOf(rgba, 2), chunks });
    } else forms.push({ name: 'rgba', ct: 6, bpp: 4, stride: width * 4, samples: rgba, chunks: [] });
  }
  return forms;
}
