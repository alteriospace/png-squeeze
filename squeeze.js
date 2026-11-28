// One image's squeeze: decode it, screen every exact form under every row filtering with zlib, then deflate the best
// screened candidates again with the optimal-parsing deflate, and keep the smallest PNG. Every optimal stream is
// inflated back and compared with its data before it is used, so a fault there can only cost bytes, never pixels.

import { constants, deflateSync, inflateSync } from 'node:zlib';
import { decode, ihdr, pngOf } from './png.js';
import { formsOf } from './forms.js';
import { bruteForce, filteringsOf } from './filters.js';
import { deflateOptimal } from './deflate.js';

const zlibBytes = (data, level = 9) => deflateSync(data, { level, memLevel: 9, strategy: constants.Z_DEFAULT_STRATEGY });

/** Every screened candidate: { form, name, data, zlib }, smallest zlib stream first. */
export function screen(image) {
  const out = [];
  for (const form of formsOf(image.rgba, image.width)) {
    const filterings = filteringsOf(form, image.height);
    // Brute force for grey images, where per-row filters pay most.
    if (form.ct === 0 || form.ct === 4) filterings.push({ name: 'brute', data: bruteForce(form, image.height, (b, level) => zlibBytes(b, level).length, 32768, 6) });
    for (const f of filterings) out.push({ form, name: `${form.name}/${f.name}`, data: f.data, zlib: zlibBytes(f.data, 6) });
  }
  return out.sort((a, b) => a.zlib.length - b.zlib.length);
}

/** The settings of the optimal deflate for `bytes` of filtered data: work bounded by the data's size, not a clock. */
function settingsFor(bytes, stride) {
  const big = bytes > 2_000_000;
  return { iterations: 3, blockIterations: 2, chain: big ? 64 : 192, nice: 258, runCut: 16, hints: [stride + 1] };
}

function pngFor(image, form, zlib) {
  return pngOf([['IHDR', ihdr(image.width, image.height, form.ct)], ...form.chunks, ['IDAT', zlib], ['IEND', new Uint8Array(0)]]);
}

/** The smallest PNG of the PNG `file` this program finds; `log` gets a line on each step when given. */
export function squeeze(file, log) {
  const image = decode(file);
  const candidates = screen(image);
  let best = pngFor(image, candidates[0].form, zlibBytes(candidates[0].data, 9));
  if (log) log(`screen ${candidates[0].name} zlib ${best.length}`);
  const top = candidates[0];
  const z = deflateOptimal(top.data, settingsFor(top.data.length, top.form.stride));
  let ok = false;
  try {
    ok = Buffer.compare(inflateSync(z), Buffer.from(top.data.buffer, top.data.byteOffset, top.data.length)) === 0;
  } catch {
    ok = false;
  }
  if (ok) {
    const png = pngFor(image, top.form, z);
    if (log) log(`optimal ${top.name} ${png.length}`);
    if (png.length < best.length) best = png;
  } else if (log) log(`optimal ${top.name} FAILED CHECK, kept zlib`);
  return best;
}
