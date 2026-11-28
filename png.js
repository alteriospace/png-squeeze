// PNG reading and writing for the squeeze: decode the stored input to RGBA, write the forms an image can take
// (palette, grey, grey and alpha, RGB, RGBA, a tRNS key), filter rows, and frame the chunks.

import { inflateSync } from 'node:zlib';

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

export function crc32(bytes, start = 0, end = bytes.length) {
  let c = -1;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

export function adler32(bytes) {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; ) {
    const end = Math.min(bytes.length, i + 5552);
    for (; i < end; i++) {
      a += bytes[i];
      b += a;
    }
    a %= 65521;
    b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/** The image of a PNG file (bit depth 8, not interlaced) as { width, height, rgba }. */
export function decode(file) {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  let at = 8;
  let width = 0;
  let height = 0;
  let ct = 6;
  let plte = null;
  let trns = null;
  const idat = [];
  while (at < file.length) {
    const len = view.getUint32(at);
    const type = String.fromCharCode(file[at + 4], file[at + 5], file[at + 6], file[at + 7]);
    const data = file.subarray(at + 8, at + 8 + len);
    if (type === 'IHDR') {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      ct = data[9];
    } else if (type === 'PLTE') plte = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    at += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const ch = CHANNELS[ct];
  const stride = width * ch;
  const samples = new Uint8Array(height * stride);
  unfilter(raw, samples, height, stride, ch);
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, s = 0, d = 0; i < width * height; i++, s += ch, d += 4) {
    if (ct === 6) {
      rgba[d] = samples[s];
      rgba[d + 1] = samples[s + 1];
      rgba[d + 2] = samples[s + 2];
      rgba[d + 3] = samples[s + 3];
    } else if (ct === 2) {
      rgba[d] = samples[s];
      rgba[d + 1] = samples[s + 1];
      rgba[d + 2] = samples[s + 2];
      rgba[d + 3] = 255;
      if (trns && samples[s] === trns[1] && samples[s + 1] === trns[3] && samples[s + 2] === trns[5]) rgba[d + 3] = 0;
    } else if (ct === 0) {
      rgba[d] = rgba[d + 1] = rgba[d + 2] = samples[s];
      rgba[d + 3] = trns && samples[s] === trns[1] ? 0 : 255;
    } else if (ct === 4) {
      rgba[d] = rgba[d + 1] = rgba[d + 2] = samples[s];
      rgba[d + 3] = samples[s + 1];
    } else {
      const p = samples[s];
      rgba[d] = plte[3 * p];
      rgba[d + 1] = plte[3 * p + 1];
      rgba[d + 2] = plte[3 * p + 2];
      rgba[d + 3] = trns && p < trns.length ? trns[p] : 255;
    }
  }
  return { width, height, rgba };
}

function unfilter(raw, out, height, stride, bpp) {
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const row = y * stride;
    const prev = row - stride;
    for (let x = 0; x < stride; x++) {
      const v = raw[src + x];
      const a = x >= bpp ? out[row + x - bpp] : 0;
      const b = y > 0 ? out[prev + x] : 0;
      const c = x >= bpp && y > 0 ? out[prev + x - bpp] : 0;
      let p = 0;
      if (f === 1) p = a;
      else if (f === 2) p = b;
      else if (f === 3) p = (a + b) >> 1;
      else if (f === 4) p = paeth(a, b, c);
      out[row + x] = (v + p) & 255;
    }
  }
}

export function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Row y of `samples` filtered with filter f into out[0..stride) (the filter byte not included). */
export function filterRow(samples, y, stride, bpp, f, out) {
  const row = y * stride;
  const prev = row - stride;
  const up = y > 0;
  for (let x = 0; x < stride; x++) {
    const v = samples[row + x];
    const a = x >= bpp ? samples[row + x - bpp] : 0;
    const b = up ? samples[prev + x] : 0;
    let p = 0;
    if (f === 1) p = a;
    else if (f === 2) p = b;
    else if (f === 3) p = (a + b) >> 1;
    else if (f === 4) p = paeth(a, b, x >= bpp && up ? samples[prev + x - bpp] : 0);
    out[x] = (v - p) & 255;
  }
}

/** The chunk list of a PNG: signature, then each [type, data] with its length and CRC. */
export function pngOf(chunks) {
  let size = 8;
  for (const [, data] of chunks) size += 12 + data.length;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  out.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  let at = 8;
  for (const [type, data] of chunks) {
    view.setUint32(at, data.length);
    for (let i = 0; i < 4; i++) out[at + 4 + i] = type.charCodeAt(i);
    out.set(data, at + 8);
    view.setUint32(at + 8 + data.length, crc32(out, at + 4, at + 8 + data.length));
    at += 12 + data.length;
  }
  return out;
}

export function ihdr(width, height, ct) {
  const d = new Uint8Array(13);
  const v = new DataView(d.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  d[8] = 8;
  d[9] = ct;
  return d;
}
