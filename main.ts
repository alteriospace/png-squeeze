// png-squeeze: every screenshot of a set (/input/<id>/image.png) written again losslessly in as few bytes as this
// program can find, as /output/<id>/image.png. For each image it tries every exact form (a palette in several orders,
// grey, grey and alpha, RGB with or without a tRNS key, RGBA) under every row filtering (each fixed filter and three
// per-row heuristics), compresses each with zlib, and keeps the smallest. The work is the same on every run, so two
// runs write the same bytes. Outside the grader MAKEFUN_INPUT_DIR and MAKEFUN_OUTPUT_DIR stand in for /input, /output.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { squeeze } from './squeeze.js';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

for (const id of readdirSync(I).sort()) {
  const png = squeeze(readFileSync(join(I, id, 'image.png')));
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'image.png'), png);
}
