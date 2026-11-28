// An optimal-parsing deflate (in the spirit of zopfli): find every useful match at every position, choose the parse
// that costs the fewest bits under a cost model by dynamic programming, re-estimate the model from that parse and
// choose again, then cut the symbols into blocks that each get their own Huffman codes. Output is a zlib stream.

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** Length 3..258 -> its length code index 0..28 (symbol 257 + index). */
const LEN_SYM = new Uint8Array(259);
for (let c = 0; c < 29; c++) {
  const end = c === 28 ? 259 : LEN_BASE[c + 1];
  for (let l = LEN_BASE[c]; l < end && l < 259; l++) LEN_SYM[l] = c;
}
LEN_SYM[258] = 28;
/** Distance 1..32768 -> its distance code 0..29. */
const DIST_SYM = new Uint8Array(32769);
for (let c = 0; c < 30; c++) {
  const end = c === 29 ? 32769 : DIST_BASE[c + 1];
  for (let d = DIST_BASE[c]; d < end; d++) DIST_SYM[d] = c;
}

const WINDOW = 32768;
const MAX_LEN = 258;

/**
 * Every position's matches: for position i, the pairs (len, dist) at matchLen/matchDist[start[i] .. start[i+1]), each
 * longer than the one before and at a greater distance, so the shortest distance for any length l is that of the
 * first pair whose len >= l. `chain` bounds the hash chain walked a position; inside a match of at least `nice`
 * bytes the positions take that match's tail alone and are not searched.
 */
export function findMatches(data, chain, nice, hints = [], runCut = 0) {
  const n = data.length;
  // run[i]: how many bytes from i on equal data[i] (capped). Deep inside a long run a position joins no hash chain:
  // the run itself (distance 1) covers it, and chains not crowded by run bytes reach farther back.
  const run = new Uint16Array(n + 1);
  for (let i = n - 1; i >= 0; i--) run[i] = i + 1 < n && data[i + 1] === data[i] ? Math.min(run[i + 1] + 1, 65535) : 1;
  const start = new Uint32Array(n + 1);
  let cap = Math.max(1024, n * 2);
  let mLen = new Uint16Array(cap);
  let mDist = new Uint16Array(cap);
  let count = 0;
  const push = (l, d) => {
    if (count === cap) {
      cap *= 2;
      const x = new Uint16Array(cap);
      x.set(mLen);
      mLen = x;
      const y = new Uint16Array(cap);
      y.set(mDist);
      mDist = y;
    }
    mLen[count] = l;
    mDist[count] = d;
    count++;
  };
  const HBITS = 16;
  const head = new Int32Array(1 << HBITS).fill(-1);
  const prev = new Int32Array(WINDOW).fill(-1);
  const hashAt = (i) => (((data[i] << 10) ^ (data[i + 1] << 5) ^ data[i + 2]) * 2654435761) >>> (32 - HBITS);
  // The matches found at a position, before they are reduced to the longer-and-farther list.
  const foundLen = new Int32Array(chain + hints.length + 2);
  const foundDist = new Int32Array(chain + hints.length + 2);
  const matchLen = (p, i, maxLen) => {
    let l = 0;
    while (l < maxLen && data[p + l] === data[i + l]) l++;
    return l;
  };
  let tailLen = 0;
  let tailDist = 0;
  for (let i = 0; i < n; i++) {
    start[i] = count;
    if (i + 3 > n) continue;
    const h = hashAt(i);
    const maxLen = Math.min(MAX_LEN, n - i);
    if (tailLen >= nice) {
      // Inside a long match: its tail is this position's match.
      push(Math.min(tailLen, maxLen), tailDist);
      tailLen--;
    } else {
      let found = 0;
      let best = 2;
      // The hinted distances first (the row above, the pixel before): the chain may never reach them.
      for (const d of hints) {
        if (d > i || d > WINDOW) continue;
        const l = matchLen(i - d, i, maxLen);
        if (l >= 3) {
          foundLen[found] = l;
          foundDist[found++] = d;
          if (l > best) best = l;
        }
      }
      // The chain, nearest first, records each match longer than the chain's own best so far: a nearer, shorter
      // match than a hinted one can still be the cheaper step.
      let p = head[h];
      let left = chain;
      let cbest = 2;
      while (cbest < maxLen && p >= 0 && i - p <= WINDOW && left-- > 0) {
        if (data[p + cbest] === data[i + cbest] && data[p] === data[i] && data[p + 1] === data[i + 1]) {
          const l = matchLen(p, i, maxLen);
          if (l > cbest) {
            cbest = l;
            if (l > best) best = l;
            foundLen[found] = l;
            foundDist[found++] = i - p;
          }
        }
        const q = prev[p & (WINDOW - 1)];
        if (q >= p) break;
        p = q;
      }
      // Keep, by increasing distance, each match longer than every nearer one.
      if (found > 0) {
        for (let x = 1; x < found; x++) {
          const fl = foundLen[x];
          const fd = foundDist[x];
          let y = x - 1;
          while (y >= 0 && foundDist[y] > fd) {
            foundLen[y + 1] = foundLen[y];
            foundDist[y + 1] = foundDist[y];
            y--;
          }
          foundLen[y + 1] = fl;
          foundDist[y + 1] = fd;
        }
        let longest = 2;
        let lastDist = 0;
        for (let x = 0; x < found; x++) {
          if (foundLen[x] > longest && foundDist[x] !== lastDist) {
            longest = foundLen[x];
            lastDist = foundDist[x];
            push(longest, lastDist);
          }
        }
        if (longest >= nice) {
          tailLen = longest - 1;
          tailDist = lastDist;
        } else tailLen = 0;
      } else tailLen = 0;
    }
    if (runCut === 0 || run[i] <= runCut || (i > 0 && data[i - 1] !== data[i])) {
      prev[i & (WINDOW - 1)] = head[h];
      head[h] = i;
    }
  }
  start[n] = count;
  return { start, mLen, mDist };
}

/** The cost model of symbol counts: bits a literal/length symbol and a distance symbol take (entropy, not codes). */
function entropyModel(litCounts, distCounts) {
  const lit = new Float64Array(286);
  const dist = new Float64Array(30);
  const fill = (counts, out) => {
    let sum = 0;
    for (let i = 0; i < out.length; i++) sum += counts[i];
    const log2sum = Math.log2(sum || 1);
    for (let i = 0; i < out.length; i++) out[i] = counts[i] ? log2sum - Math.log2(counts[i]) : log2sum + 1;
  };
  fill(litCounts, lit);
  fill(distCounts, dist);
  return { lit, dist };
}

function fixedModel() {
  const lit = new Float64Array(286);
  const dist = new Float64Array(30).fill(5);
  for (let i = 0; i < 286; i++) lit[i] = i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8;
  return { lit, dist };
}

/**
 * The cheapest parse of data under `model` by dynamic programming. Returns per position the step taken to reach it
 * from its predecessor as (len, dist), len 1 for a literal. Long ranges of lengths are sampled: every length up to
 * `dense` past the previous pair, then each length-code boundary and the pair's own length.
 */
function cheapestParse(data, matches, model, dense, p0 = 0, p1 = data.length) {
  // Positions are relative to p0 inside; matches are clipped so none runs past p1.
  const n = p1 - p0;
  const { start, mLen, mDist } = matches;
  const cost = new Float64Array(n + 1).fill(Infinity);
  const stepLen = new Uint16Array(n + 1);
  const stepDist = new Uint16Array(n + 1);
  cost[0] = 0;
  const lenBits = new Float64Array(259);
  for (let l = 3; l <= 258; l++) lenBits[l] = model.lit[257 + LEN_SYM[l]] + LEN_EXTRA[LEN_SYM[l]];
  const distBits = new Float64Array(30);
  for (let c = 0; c < 30; c++) distBits[c] = model.dist[c] + DIST_EXTRA[c];
  const litBits = model.lit;
  for (let i = 0; i < n; i++) {
    const c = cost[i];
    const lc = c + litBits[data[p0 + i]];
    if (lc < cost[i + 1]) {
      cost[i + 1] = lc;
      stepLen[i + 1] = 1;
    }
    let lo = 3;
    const room = n - i;
    for (let k = start[p0 + i]; k < start[p0 + i + 1] && lo <= room; k++) {
      const L = mLen[k] < room ? mLen[k] : room;
      const D = mDist[k];
      const base = c + distBits[DIST_SYM[D]];
      if (L - lo <= dense) {
        for (let l = lo; l <= L; l++) {
          const v = base + lenBits[l];
          if (v < cost[i + l]) {
            cost[i + l] = v;
            stepLen[i + l] = l;
            stepDist[i + l] = D;
          }
        }
      } else {
        const upto = lo + dense;
        for (let l = lo; l < upto; l++) {
          const v = base + lenBits[l];
          if (v < cost[i + l]) {
            cost[i + l] = v;
            stepLen[i + l] = l;
            stepDist[i + l] = D;
          }
        }
        for (let s = LEN_SYM[upto] + 1; s < 29 && LEN_BASE[s] < L; s++) {
          const l = LEN_BASE[s];
          const v = base + lenBits[l];
          if (v < cost[i + l]) {
            cost[i + l] = v;
            stepLen[i + l] = l;
            stepDist[i + l] = D;
          }
          const e = l - 1;
          if (e >= upto) {
            const w = base + lenBits[e];
            if (w < cost[i + e]) {
              cost[i + e] = w;
              stepLen[i + e] = e;
              stepDist[i + e] = D;
            }
          }
        }
        const v = base + lenBits[L];
        if (v < cost[i + L]) {
          cost[i + L] = v;
          stepLen[i + L] = L;
          stepDist[i + L] = D;
        }
      }
      lo = L + 1;
    }
  }
  // Walk back to the symbols in order: lens[k], dists[k] (dist 0 = literal data[pos]).
  let k = 0;
  for (let i = n; i > 0; i -= stepLen[i]) k++;
  const lens = new Uint16Array(k);
  const dists = new Uint16Array(k);
  const pos = new Uint32Array(k + 1);
  for (let i = n, j = k - 1; i > 0; j--) {
    const l = stepLen[i];
    lens[j] = l;
    dists[j] = l === 1 ? 0 : stepDist[i];
    i -= l;
    pos[j] = p0 + i;
  }
  pos[k] = p1;
  return { lens, dists, pos, bits: cost[n] };
}

function countSymbols(data, parse, from, to, litCounts, distCounts) {
  litCounts.fill(0);
  distCounts.fill(0);
  let pos = parse.pos[from];
  for (let k = from; k < to; k++) {
    const l = parse.lens[k];
    if (l === 1) litCounts[data[pos]]++;
    else {
      litCounts[257 + LEN_SYM[l]]++;
      distCounts[DIST_SYM[parse.dists[k]]]++;
    }
    pos += l;
  }
  litCounts[256] = 1;
}

/** Huffman code lengths of `counts` limited to `limit` bits (package-merge). Unused symbols get 0. */
export function limitedLengths(counts, limit) {
  const n = counts.length;
  const lengths = new Uint8Array(n);
  const used = [];
  for (let i = 0; i < n; i++) if (counts[i] > 0) used.push(i);
  if (used.length === 0) return lengths;
  if (used.length === 1) {
    lengths[used[0]] = 1;
    return lengths;
  }
  used.sort((a, b) => counts[a] - counts[b] || a - b);
  const leaves = used.map((s) => ({ w: counts[s], s: [s] }));
  let list = leaves;
  for (let level = 1; level < limit; level++) {
    const packs = [];
    for (let j = 0; j + 1 < list.length; j += 2) packs.push({ w: list[j].w + list[j + 1].w, s: list[j].s.concat(list[j + 1].s) });
    const merged = [];
    let a = 0;
    let b = 0;
    while (a < leaves.length || b < packs.length) {
      if (b >= packs.length || (a < leaves.length && leaves[a].w <= packs[b].w)) merged.push(leaves[a++]);
      else merged.push(packs[b++]);
    }
    list = merged;
  }
  const take = 2 * used.length - 2;
  for (let j = 0; j < take; j++) for (const s of list[j].s) lengths[s]++;
  return lengths;
}

/** Canonical codes of `lengths`, bit-reversed for deflate's LSB-first order. */
function codesOf(lengths) {
  const maxBits = 15;
  const blCount = new Uint16Array(maxBits + 1);
  for (const l of lengths) if (l) blCount[l]++;
  const next = new Uint16Array(maxBits + 1);
  let code = 0;
  for (let b = 1; b <= maxBits; b++) {
    code = (code + blCount[b - 1]) << 1;
    next[b] = code;
  }
  const codes = new Uint16Array(lengths.length);
  for (let i = 0; i < lengths.length; i++) {
    const l = lengths[i];
    if (!l) continue;
    let c = next[l]++;
    let r = 0;
    for (let b = 0; b < l; b++) {
      r = (r << 1) | (c & 1);
      c >>= 1;
    }
    codes[i] = r;
  }
  return codes;
}

/** The code-length sequence of lit+dist lengths run-length coded with 16/17/18: [symbol, extra] pairs. */
function rleLengths(all) {
  const out = [];
  for (let i = 0; i < all.length; ) {
    const v = all[i];
    let run = 1;
    while (i + run < all.length && all[i + run] === v) run++;
    let left = run;
    if (v === 0) {
      while (left >= 11) {
        const r = Math.min(left, 138);
        out.push([18, r - 11]);
        left -= r;
      }
      if (left >= 3) {
        out.push([17, left - 3]);
        left = 0;
      }
      while (left-- > 0) out.push([0, 0]);
    } else {
      out.push([v, 0]);
      left--;
      while (left >= 3) {
        const r = Math.min(left, 6);
        out.push([16, r - 3]);
        left -= r;
      }
      while (left-- > 0) out.push([v, 0]);
    }
    i += run;
  }
  return out;
}

/** A block's dynamic header and codes for its counts: { litLen, distLen, header bits, encode(writer) }. */
function blockCodes(litCounts, distCounts) {
  const litLen = limitedLengths(litCounts, 15);
  let distLen = limitedLengths(distCounts, 15);
  let usedDist = 0;
  for (const l of distLen) if (l) usedDist++;
  if (usedDist < 2) {
    // Give the distance code two symbols of length 1 so it is complete (inflaters differ on a lone code).
    distLen = new Uint8Array(30);
    let first = distCounts.findIndex((c) => c > 0);
    if (first < 0) first = 0;
    distLen[first] = 1;
    distLen[first === 0 ? 1 : 0] = 1;
  }
  let hlit = 286;
  while (hlit > 257 && litLen[hlit - 1] === 0) hlit--;
  let hdist = 30;
  while (hdist > 1 && distLen[hdist - 1] === 0) hdist--;
  const all = [...litLen.subarray(0, hlit), ...distLen.subarray(0, hdist)];
  const rle = rleLengths(all);
  const clCounts = new Uint32Array(19);
  for (const [s] of rle) clCounts[s]++;
  const clLen = limitedLengths(clCounts, 7);
  let hclen = 19;
  while (hclen > 4 && clLen[CL_ORDER[hclen - 1]] === 0) hclen--;
  let headerBits = 5 + 5 + 4 + 3 * hclen;
  for (const [s] of rle) headerBits += clLen[s] + (s === 16 ? 2 : s === 17 ? 3 : s === 18 ? 7 : 0);
  return { litLen, distLen, clLen, rle, hlit, hdist, hclen, headerBits };
}

function blockBits(litCounts, distCounts, codes) {
  let bits = codes.headerBits;
  for (let i = 0; i < 286; i++) if (litCounts[i]) bits += litCounts[i] * (codes.litLen[i] + (i >= 257 ? LEN_EXTRA[i - 257] : 0));
  for (let i = 0; i < 30; i++) if (distCounts[i]) bits += distCounts[i] * (codes.distLen[i] + DIST_EXTRA[i]);
  return bits;
}

class BitWriter {
  constructor(size) {
    this.buf = new Uint8Array(Math.max(1024, size));
    this.pos = 0;
    this.bit = 0;
    this.acc = 0;
  }
  write(value, nbits) {
    this.acc |= value << this.bit;
    this.bit += nbits;
    while (this.bit >= 8) {
      if (this.pos === this.buf.length) {
        const b = new Uint8Array(this.buf.length * 2);
        b.set(this.buf);
        this.buf = b;
      }
      this.buf[this.pos++] = this.acc & 255;
      this.acc >>>= 8;
      this.bit -= 8;
    }
  }
  bytes() {
    if (this.bit > 0) this.write(0, 8 - this.bit);
    return this.buf.subarray(0, this.pos);
  }
}

function writeBlock(w, data, parse, from, to, pos, last) {
  const litCounts = new Uint32Array(286);
  const distCounts = new Uint32Array(30);
  countSymbols(data, parse, from, to, litCounts, distCounts);
  const c = blockCodes(litCounts, distCounts);
  const litCodes = codesOf(c.litLen);
  const distCodes = codesOf(c.distLen);
  const clCodes = codesOf(c.clLen);
  w.write(last ? 1 : 0, 1);
  w.write(2, 2);
  w.write(c.hlit - 257, 5);
  w.write(c.hdist - 1, 5);
  w.write(c.hclen - 4, 4);
  for (let i = 0; i < c.hclen; i++) w.write(c.clLen[CL_ORDER[i]], 3);
  for (const [s, extra] of c.rle) {
    w.write(clCodes[s], c.clLen[s]);
    if (s === 16) w.write(extra, 2);
    else if (s === 17) w.write(extra, 3);
    else if (s === 18) w.write(extra, 7);
  }
  for (let k = from; k < to; k++) {
    const l = parse.lens[k];
    if (l === 1) {
      const b = data[pos];
      w.write(litCodes[b], c.litLen[b]);
    } else {
      const ls = LEN_SYM[l];
      w.write(litCodes[257 + ls], c.litLen[257 + ls]);
      if (LEN_EXTRA[ls]) w.write(l - LEN_BASE[ls], LEN_EXTRA[ls]);
      const d = parse.dists[k];
      const ds = DIST_SYM[d];
      w.write(distCodes[ds], c.distLen[ds]);
      if (DIST_EXTRA[ds]) w.write(d - DIST_BASE[ds], DIST_EXTRA[ds]);
    }
    pos += l;
  }
  w.write(litCodes[256], c.litLen[256]);
  return pos;
}

/** Block boundaries (symbol indexes) for `parse`: start from small pieces and merge neighbours while it saves bits. */
function splitBlocks(data, parse, piece) {
  const K = parse.lens.length;
  const bounds = [0];
  for (let k = piece; k < K; k += piece) bounds.push(k);
  bounds.push(K);
  const litCounts = new Uint32Array(286);
  const distCounts = new Uint32Array(30);
  const costOf = (a, b) => {
    countSymbols(data, parse, a, b, litCounts, distCounts);
    return blockBits(litCounts, distCounts, blockCodes(litCounts, distCounts));
  };
  // Greedy: merge the adjacent pair that saves most, until no merge saves.
  let costs = [];
  for (let i = 0; i + 1 < bounds.length; i++) costs.push(costOf(bounds[i], bounds[i + 1]));
  let merged = [];
  for (let i = 0; i + 2 < bounds.length; i++) merged.push(costOf(bounds[i], bounds[i + 2]));
  for (;;) {
    let bestI = -1;
    let bestGain = 0;
    for (let i = 0; i < merged.length; i++) {
      const gain = costs[i] + costs[i + 1] - merged[i];
      if (gain > bestGain) {
        bestGain = gain;
        bestI = i;
      }
    }
    if (bestI < 0) break;
    bounds.splice(bestI + 1, 1);
    costs.splice(bestI, 2, merged[bestI]);
    merged.splice(bestI, 1);
    if (bestI > 0) merged[bestI - 1] = costOf(bounds[bestI - 1], bounds[bestI + 1]);
    if (bestI < merged.length) merged[bestI] = costOf(bounds[bestI], bounds[bestI + 2]);
    if (bestI === merged.length && merged.length > 0) merged.length = Math.min(merged.length, bounds.length - 2);
  }
  return bounds;
}

/**
 * The zlib stream of `data`, deflated by optimal parsing: `iterations` rounds of the cost model, matches searched
 * `chain` deep, positions inside a match of `nice` bytes or more not searched, `piece` symbols the smallest block.
 */
export function deflateOptimal(data, { iterations = 6, blockIterations = 4, chain = 64, nice = 128, dense = 24, piece = 2048, hints = [], runCut = 0 } = {}) {
  const matches = findMatches(data, chain, nice, [1, ...hints], runCut);
  let model = fixedModel();
  let best = null;
  const litCounts = new Uint32Array(286);
  const distCounts = new Uint32Array(30);
  for (let it = 0; it < iterations; it++) {
    const parse = cheapestParse(data, matches, model, dense);
    countSymbols(data, parse, 0, parse.lens.length, litCounts, distCounts);
    const size = blockBits(litCounts, distCounts, blockCodes(litCounts, distCounts));
    if (!best || size < best.size) best = { parse, size };
    model = entropyModel(litCounts, distCounts);
  }
  const parse = best.parse;
  const bounds = splitBlocks(data, parse, piece);
  // Each block parsed again under its own cost model, starting from its share of the whole parse; the block keeps
  // whichever of its parses (the whole one's slice or its own) codes in fewer bits.
  const blocks = [];
  for (let b = 0; b + 1 < bounds.length; b++) {
    const from = bounds[b];
    const to = bounds[b + 1];
    const p0 = parse.pos[from];
    const p1 = parse.pos[to];
    const slice = { lens: parse.lens.subarray(from, to), dists: parse.dists.subarray(from, to), pos: parse.pos.subarray(from, to + 1) };
    countSymbols(data, slice, 0, to - from, litCounts, distCounts);
    let bestBlock = { parse: slice, size: blockBits(litCounts, distCounts, blockCodes(litCounts, distCounts)) };
    let m = entropyModel(litCounts, distCounts);
    for (let it = 0; it < blockIterations; it++) {
      const own = cheapestParse(data, matches, m, dense, p0, p1);
      countSymbols(data, own, 0, own.lens.length, litCounts, distCounts);
      const size = blockBits(litCounts, distCounts, blockCodes(litCounts, distCounts));
      if (size < bestBlock.size) bestBlock = { parse: own, size };
      m = entropyModel(litCounts, distCounts);
    }
    blocks.push(bestBlock.parse);
  }
  const w = new BitWriter(data.length >>> 3);
  w.write(0x78, 8);
  w.write(0xda, 8);
  for (let b = 0; b < blocks.length; b++) writeBlock(w, data, blocks[b], 0, blocks[b].lens.length, blocks[b].pos[0], b + 1 === blocks.length);
  const body = w.bytes();
  const out = new Uint8Array(body.length + 4);
  out.set(body);
  let a = 1;
  let s2 = 0;
  for (let i = 0; i < data.length; ) {
    const end = Math.min(data.length, i + 5552);
    for (; i < end; i++) {
      a += data[i];
      s2 += a;
    }
    a %= 65521;
    s2 %= 65521;
  }
  const ad = ((s2 << 16) | a) >>> 0;
  out[body.length] = ad >>> 24;
  out[body.length + 1] = (ad >>> 16) & 255;
  out[body.length + 2] = (ad >>> 8) & 255;
  out[body.length + 3] = ad & 255;
  return out;
}
