#!/usr/bin/env node
'use strict';
/*@LAYOUT_INDEX*/
// New takes of a recording, as WAV files, in plain Node.
//   signal        filter, varispeed, stretch, fft, echo, room, loudness, cells
//   events        where a recording's sounds start, found from its own levels
//   learn/imitate band levels and lasting tones, filled with new seeded noise
//   retake        cut at the events, each part changed on its own and rejoined
//   takesOf       the takes of one call; parseArgs and main are the command
// A signal is a list of one or two Float64Array channels at 48000 Hz.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { rng } = require('../core/rand.js');
const native = require('./lib/native-read.js');
const { wav } = require('./lib/native-write.js');
const { callerDirectory, shown } = require('./piece-input.js');
const { success, cli } = require('./record.js');

const USAGE = 'usage: artifex sound <recording.wav> [--takes N] [--way changed|imitated|both] [--seed N] [--pitch semitones] [--length ratio] [--echo seconds] [--reverb seconds] [--out folder] [--json]';
const SR = 48000, TAU = Math.PI * 2, MAX_SECONDS = 30;
const WAYS = ['changed', 'imitated'];
const JOIN = 0.004; // seconds two neighbouring parts share while one fades out: over more, what goes on through both is heard twice

const db = (v) => 20 * Math.log10(Math.max(1e-12, v)), gain = (d) => 10 ** (d / 20);
const semis = (v) => 2 ** (v / 12);
const each = (sig, fn) => sig.map(fn);
const peak = (sig) => sig.reduce((m, ch) => ch.reduce((a, v) => Math.max(a, Math.abs(v)), m), 0);
/** One channel that stands for the sound: the middle, or the louder side when the two cancel out. */
function mono(sig) {
  if (sig.length === 1) return sig[0];
  const middle = sig[0].map((v, i) => (v + sig[1][i]) / 2), [left, right] = sig.map(power);
  return power(middle) < 0.1 * Math.max(left, right) ? sig[left >= right ? 0 : 1] : middle;
}
const round = (v, digits = 2) => Number(v.toFixed(digits));

/** One second-order section: 'low', 'high', 'band', 'lowshelf' or 'highshelf'. */
function filter(sig, kind, hz, { q = 0.7071, boost = 0 } = {}) {
  const w = (TAU * Math.min(hz, SR * 0.47)) / SR, c = Math.cos(w), al = Math.sin(w) / (2 * q), A = 10 ** (boost / 40), s = 2 * Math.sqrt(A) * al;
  const [b0, b1, b2, a0, a1, a2] = {
    low: [(1 - c) / 2, 1 - c, (1 - c) / 2, 1 + al, -2 * c, 1 - al],
    high: [(1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + al, -2 * c, 1 - al],
    band: [al, 0, -al, 1 + al, -2 * c, 1 - al],
    lowshelf: [A * (A + 1 - (A - 1) * c + s), 2 * A * (A - 1 - (A + 1) * c), A * (A + 1 - (A - 1) * c - s), A + 1 + (A - 1) * c + s, -2 * (A - 1 + (A + 1) * c), A + 1 + (A - 1) * c - s],
    highshelf: [A * (A + 1 + (A - 1) * c + s), -2 * A * (A - 1 + (A + 1) * c), A * (A + 1 + (A - 1) * c - s), A + 1 - (A - 1) * c + s, 2 * (A - 1 - (A + 1) * c), A + 1 - (A - 1) * c - s],
  }[kind].map((v, _, all) => v / all[3]);
  return each(sig, (x) => {
    const y = new Float64Array(x.length);
    for (let i = 0, x1 = 0, x2 = 0, y1 = 0, y2 = 0; i < x.length; i++) {
      const v = (b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
      x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
    }
    return y;
  });
}

/** Tape speed: pitch and length move together. */
function varispeed(sig, rate) {
  if (rate === 1) return sig;
  const src = rate > 1 ? filter(filter(sig, 'low', (SR * 0.45) / rate), 'low', (SR * 0.45) / rate) : sig;
  return each(src, (x) => {
    const n = Math.max(1, Math.round(x.length / rate)), y = new Float64Array(n), at = (k) => x[Math.min(x.length - 1, Math.max(0, k))];
    for (let i = 0; i < n; i++) {
      const p = i * rate, k = Math.floor(p), f = p - k, a = at(k - 1), b = at(k), c = at(k + 1), d = at(k + 2);
      y[i] = b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)));
    }
    return y;
  });
}

/**
 * Length without pitch: overlapped windows, each taken where it best continues
 * the last. The first `hold` seconds, the attack, are copied as they are.
 */
function stretch(sig, ratio, hold = 0) {
  if (ratio === 1) return sig;
  const n = sig[0].length, total = Math.max(1, Math.round(n * ratio));
  const keep = Math.min(Math.round(hold * SR), Math.floor(Math.min(n, total) / 4)), rest = Math.min(n, total) - keep;
  // Under 5 ms there is no window to repeat, and no pitch to hear move.
  if (rest < 256) return varispeed(sig, n / total);
  let N = 2048;
  while (N * 2 > rest) N /= 2;
  const x = mono(sig), H = N / 2, seek = Math.min(480, N / 4), body = (total - keep) / (n - keep);
  const out = each(sig, () => new Float64Array(total + N)), sum = new Float64Array(total + N);
  const win = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((TAU * (i + 0.5)) / N));
  const put = (from, to, first) => {
    for (let i = 0; i < N && to + i < total + N; i++) {
      const w = first && i < H ? 1 : win[i], s = from + i;
      sum[to + i] += w;
      if (s >= 0 && s < n) sig.forEach((ch, c) => { out[c][to + i] += ch[s] * w; });
    }
  };
  let last = keep;
  put(keep, keep, true);
  for (let to = keep + H; to < total; to += H) {
    // No window reads the held attack again, or past the end of the sound, which would stop it dead: the last ones end where it ends.
    const far = n - Math.min(N, total - to), aim = Math.min(far, keep + Math.round((to - keep) / body)), next = last + H;
    let best = 0, score = -Infinity;
    for (let d = Math.max(-seek, keep - aim); d <= Math.min(seek, far - aim); d += 4) {
      let dot = 0, e = 1e-9;
      for (let i = 0; i < H; i += 4) { const a = x[aim + d + i] || 0; dot += a * (x[next + i] || 0); e += a * a; }
      if (dot / Math.sqrt(e) > score) { score = dot / Math.sqrt(e); best = d; }
    }
    last = aim + best;
    put(last, to, false);
  }
  return each(sig, (ch, c) => Float64Array.from({ length: total }, (_, i) => (i < keep ? ch[i] : out[c][i] / Math.max(0.05, sum[i]))));
}

function fft(re, im, back = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let b = n >> 1;
    for (; j & b; b >>= 1) j ^= b;
    j ^= b;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const h = len >> 1, a = ((back ? 1 : -1) * TAU) / len, cs = new Float64Array(h), sn = new Float64Array(h);
    for (let k = 0; k < h; k++) { cs[k] = Math.cos(a * k); sn[k] = Math.sin(a * k); }
    for (let i = 0; i < n; i += len) for (let k = 0; k < h; k++) {
      const p = i + k, q = p + h, xr = re[q] * cs[k] - im[q] * sn[k], xi = re[q] * sn[k] + im[q] * cs[k];
      re[q] = re[p] - xr; im[q] = im[p] - xi; re[p] += xr; im[p] += xi;
    }
  }
  if (back) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

/** The spectrum of `x` through a window of `W` samples around sample `at`: the size of each of N / 2 bins. */
function spectrum(x, at, N, W = N) {
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let i = 0; i < W; i++) re[i] = (x[at + i - W / 2] || 0) * (0.5 - 0.5 * Math.cos((TAU * i) / W));
  fft(re, im);
  return Float64Array.from({ length: N / 2 }, (_, k) => Math.hypot(re[k], im[k]));
}

/** Repeats `time` seconds apart, each quieter and duller than the last. */
function echo(sig, time, times = 6) {
  const step = Math.round(time * SR), out = each(sig, (x) => { const y = new Float64Array(x.length + step * times); y.set(x); return y; });
  for (let k = 1, turn = sig; k <= times; k++) {
    turn = filter(turn, 'low', 2600);
    const g = 0.6 * 0.45 ** (k - 1);
    turn.forEach((x, c) => { for (let i = 0; i < x.length; i++) out[c][i + k * step] += x[i] * g; });
  }
  return out;
}

/** The sound inside a room whose tail takes `seconds` to fall 60 dB, in stereo. */
function room(sig, seconds, R) {
  const n = Math.round(seconds * 1.1 * SR), size = 0.012 + 0.012 * Math.min(3, seconds);
  return [0, 1].map((side) => {
    const x = sig[side] || sig[0], ir = new Float64Array(n);
    for (let k = 0; k < 12; k++) {
      const i = Math.round(size * (0.4 + k * 0.45 + 0.4 * R(`room early ${side}`, 'at', k)) * SR);
      if (i < n) ir[i] += (R(`room early ${side}`, 'sign', k) < 0.5 ? -0.5 : 0.5) * 0.8 ** k;
    }
    for (const [b, hz, part] of [[0, 220, 1], [1, 800, 0.9], [2, 2600, 0.65], [3, 7000, 0.35]]) {
      const raw = Float64Array.from({ length: n }, (_, i) => { const t = i / SR; return (2 * R(`room tail ${side} ${b}`, 'n', i) - 1) * Math.exp((-6.9 * t) / (seconds * part)) * Math.min(1, t / (size * 3)); });
      filter([raw], 'band', hz, { q: 0.6 })[0].forEach((v, i) => { ir[i] += v * 0.05; });
    }
    const wet = filter([ir], 'high', 90)[0], len = x.length + n, N = 2 ** Math.ceil(Math.log2(len));
    const ar = new Float64Array(N), ai = new Float64Array(N), br = new Float64Array(N), bi = new Float64Array(N);
    ar.set(x); br.set(wet); fft(ar, ai); fft(br, bi);
    for (let i = 0; i < N; i++) { const r = ar[i] * br[i] - ai[i] * bi[i]; ai[i] = ar[i] * bi[i] + ai[i] * br[i]; ar[i] = r; }
    fft(ar, ai, true);
    return Float64Array.from({ length: len }, (_, i) => (x[i] || 0) + ar[i]);
  });
}

const fade = (sig, inS, outS) => each(sig, (x) => x.map((v, i) => v * Math.min(1, i / Math.max(1, inS * SR), (x.length - 1 - i) / Math.max(1, outS * SR))));

/**
 * Loudest 400 ms as the broadcast rule weighs it, in LUFS; a shorter sound is padded. The channels
 * are averaged, since a mono file plays on both sides: equal numbers sound equally loud.
 */
function loudness(sig) {
  const w = filter(filter(sig, 'highshelf', 1682, { q: 0.71, boost: 4 }), 'high', 38, { q: 0.5 }), W = Math.round(0.4 * SR), n = Math.max(W, sig[0].length);
  const s = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) s[i + 1] = s[i] + w.reduce((a, ch) => a + (ch[i] || 0) ** 2, 0) / w.length;
  let top = 0;
  for (let i = 0; i + W <= n; i += 480) top = Math.max(top, (s[i + W] - s[i]) / W);
  return -0.691 + 10 * Math.log10(Math.max(1e-12, top));
}

const THIRDS = Array.from({ length: 25 }, (_, k) => 50 * 2 ** (k / 3));
/** Energy in dB per third of an octave, one row every `hop` samples. */
function cells(x, N, hop) {
  const edge = THIRDS.map((hz) => Math.round((hz * N) / SR)), rows = [];
  for (let at = 0; at < x.length; at += hop) {
    const m = spectrum(x, at, N);
    rows.push(edge.slice(0, -1).map((lo, b) => {
      let e = 1e-14;
      for (let k = Math.max(1, lo); k <= Math.max(1, lo, edge[b + 1] - 1); k++) e += m[k] ** 2;
      return 10 * Math.log10(e);
    }));
  }
  return rows;
}

/**
 * Where the sounds in `x` start: [{ at, kind }], `at` in samples. A 'hit' is a
 * sudden rise across many bands; a 'swell' climbs out of a quiet moment more
 * slowly and starts at its foot. Levels are judged against the recording's own.
 */
function events(x) {
  const H = 240, rows = cells(x, 1024, H), n = rows.length;
  // Under 150 Hz a recording is mostly rumble, which moves without anything happening.
  const heard = rows.map((row) => row.slice(5)), loud = heard.map((row) => 10 * Math.log10(row.reduce((s, v) => s + 10 ** (v / 10), 0)));
  const top = Math.max(...loud), level = loud.map((v) => Math.max(v, top - 60));
  const floor = heard.map((row) => row.map((v) => Math.max(v, top - 62)));
  const mean = (list, a, b) => { let s = 0, c = 0; for (let i = Math.max(0, a); i <= Math.min(n - 1, b); i++) { s += list[i]; c++; } return c ? s / c : top - 60; };
  const most = (list, a, b) => { let m = -Infinity; for (let i = Math.max(0, a); i <= Math.min(n - 1, b); i++) m = Math.max(m, list[i]); return m; };
  const jump = floor.map((row, f) => row.reduce((s, v, b) => s + Math.max(0, v - (f >= 6 ? (floor[f - 6][b] + floor[f - 5][b]) / 2 : top - 62)), 0) / row.length);
  const found = [];
  for (let f = 0; f < n; f++) {
    const high = most(level, f, f + 8), rise = high - mean(level, f - 24, f - 5);
    if (jump[f] >= 6 && jump[f] === most(jump, f - 6, f + 6) && rise >= 9 && high >= top - 32) found.push({ f, rise, kind: 'hit' });
  }
  const kept = [];
  for (const e of found.sort((a, b) => b.rise - a.rise || a.f - b.f)) if (kept.every((k) => Math.abs(k.f - e.f) >= 12)) kept.push(e);
  // Slow starts: over 300 ms the level climbs 18 dB, with no hit to explain it.
  const slow = level.map((_, f) => mean(level, f - 3, f + 3));
  for (let f = 0; f + 60 < n; f++) {
    if (slow.slice(Math.max(0, f - 20), f + 21).some((v) => v < slow[f])) continue;
    const high = most(slow, f, f + 60);
    if (high - slow[f] < 18 || high < top - 32 || kept.some((k) => k.f > f - 8 && k.f < f + 68)) continue;
    let foot = f;
    while (foot + 1 < n && slow[foot + 1] < slow[f] + 3) foot++;
    kept.push({ f: foot, rise: high - slow[f], kind: 'swell' });
  }
  return kept.sort((a, b) => a.f - b.f).map(({ f, kind }) => ({ at: kind === 'hit' ? attack(x, f * H) : f * H, kind }));
}

/** The sample just before the attack near `near` leaves the level it rose from. */
function attack(x, near) {
  const W = 48, from = Math.max(0, near - 1440), count = Math.floor((Math.min(x.length, near + 1200) - from) / W);
  const e = Array.from({ length: count }, (_, k) => { let s = 1e-12; for (let i = 0; i < W; i++) s += x[from + k * W + i] ** 2; return 10 * Math.log10(s / W); });
  let hi = 0;
  for (let k = 1; k < count; k++) if (e[k] > e[hi]) hi = k;
  const before = e.slice(0, Math.max(1, Math.min(hi, 12))).sort((a, b) => a - b), base = before[before.length >> 1], line = base + 0.3 * (e[hi] - base);
  let k = hi;
  while (k > 0 && (e[k - 1] > line || (k > 1 && e[k - 2] > line))) k--;
  return Math.max(0, from + (k - 2) * W);
}

const reversed = (x) => x.slice().reverse();
/** Filtered forwards and backwards, so nothing moves in time. */
const both = (x, kind, hz, q) => reversed(filter([reversed(filter([x], kind, hz, { q })[0])], kind, hz, { q })[0]);
const BANDS = Array.from({ length: 52 }, (_, k) => 36 * (19000 / 36) ** (k / 51)), WIDE = BANDS[1] / BANDS[0] - 1, SPARSE = 16;
/** The level of a band around `hz` at every sample. Plain loops: this runs for every band of every take. */
function envelope(x, hz) {
  const square = new Float64Array(x.length);
  for (let i = 0; i < x.length; i++) square[i] = x[i] * x[i];
  const e = both(square, 'low', Math.min(420, Math.max(12, hz * WIDE * 0.9)), 0.6);
  for (let i = 0; i < e.length; i++) e[i] = Math.sqrt(Math.max(0, e[i]));
  return e;
}
function power(x) { let s = 0; for (let i = 0; i < x.length; i++) s += x[i] * x[i]; return s; }

const STEP = 240, SPAN = 2048, SURE = 10; // samples from one point of a tone to the next, samples of its spectrum, and points that prove it
/**
 * Peaks of one spectrum after another joined into lines, each peak to the nearest one within
 * `reach` octaves. `peaks(m, top, at)` names those of the spectrum `m` seen through `W` samples,
 * `top` being the largest value of all. The spectra are let go once the lines are drawn.
 */
function follow(x, W, reach, peaks) {
  const rows = Array.from({ length: Math.ceil(x.length / STEP) }, (_, f) => spectrum(x, f * STEP, SPAN, W)), top = rows.reduce((m, row) => row.reduce((a, v) => Math.max(a, v), m), 0);
  const lines = [];
  let open = [];
  for (let at = 0; at < x.length; at += STEP) {
    const next = [];
    for (const point of peaks(rows[at / STEP], top, at)) {
      let best = null;
      for (const line of open) {
        const gap = Math.abs(Math.log2(point[1] / line.at(-1)[1]));
        if (gap < reach && !next.includes(line) && (!best || gap < best.gap)) best = { line, gap };
      }
      const line = best ? best.line : [];
      if (!best) lines.push(line);
      line.push(point);
      next.push(line);
    }
    open = next;
  }
  return lines;
}
/** The exact place of the peak at bin `k`, between its neighbours. */
const summit = (m, k) => { const a = Math.log(m[k - 1] + 1e-12), b = Math.log(m[k]), c = Math.log(m[k + 1] + 1e-12); return k + (0.5 * (a - c)) / (a - 2 * b + c); };
/** How much a line bends from point to point, in octaves. Peaks in noise join up too, but they wander; a tone holds its line. */
const bends = (p) => p.slice(2).map((q, i) => Math.abs(Math.log2((q[1] * p[i][1]) / p[i + 1][1] ** 2)));

const near = (a, b, reach) => Math.abs(Math.log2(a / b)) < reach;
/** The stretches of a list whose points pass. */
const runs = (p, pass) => p.reduce((all, q, i) => { if (pass(q, i)) { if (!i || !pass(p[i - 1], i - 1)) all.push([]); all.at(-1).push(q); } return all; }, []);

/**
 * The tones of `x` that last, each a list of [sample, hertz, level]. Steady ones are
 * found through a long window; a chirp or a whoop, which a long window smears
 * into noise, through a shorter one, where it must hold most of the sound around it for 50 ms.
 */
function tones(x) {
  const W = 1536, LOBE = 3;
  const steady = follow(x, SPAN, 0.06, (m, top, at) => {
    const out = [];
    for (let k = 12; k < 600; k++) {
      if (m[k] <= m[k - 1] || m[k] < m[k + 1] || m[k] < top * 0.0006 || m[k] < m.slice(k - 11, k + 12).sort()[11] * 3.2) continue;
      out.push([at, (summit(m, k) * SR) / SPAN, (4 * m[k]) / SPAN]);
    }
    return out;
  }).filter((p) => p.length >= 14 && bends(p).reduce((s, v) => s + v, 0) / (p.length - 2) < 0.006);
  const quick = follow(x, W, 0.18, (m, top, at) => {
    const sum = new Float64Array(m.length + 1), out = [];
    for (let k = 0; k < m.length; k++) sum[k + 1] = sum[k] + m[k] ** 2;
    for (let k = 7; k < 170; k++) {
      if (m[k] <= m[k - 1] || m[k] < m[k + 1] || m[k] < top * 0.01) continue;
      // The peak with its skirts, against the octave below it and the octave above, beyond the share even noise would have there.
      const own = sum[k + LOBE + 1] - sum[Math.max(0, k - LOBE)], luck = (2 * LOBE + 1) / (2 * k - (k >> 1)), share = (own / (sum[2 * k] - sum[k >> 1]) - luck) / (1 - luck);
      if (share >= 0.05) out.push([at, (summit(m, k) * SR) / SPAN, Math.sqrt((own * 32) / (3 * W * SPAN)), share]);
    }
    return out;
  }).flatMap((p) => {
    // A line may run on into the noise beside its tone: only the points inside a stretch that holds its own are kept.
    const held = p.map((_, i) => (i + SURE <= p.length ? p.slice(i, i + SURE).reduce((s, q) => s + q[3], 0) / SURE : 0));
    return runs(p, (_, i) => held.slice(Math.max(0, i - SURE + 1), i + 1).some((v) => v >= 0.75)).filter((r) => bends(r).sort((a, b) => a - b)[(r.length - 2) >> 1] < 0.08);
  });
  return joined(steady, quick);
}

/** Both kinds as one list where each moment of a tone is sung once: what only a quick line holds goes on from the steady one it leaves, or stands alone. */
function joined(steady, quick) {
  const lines = [...steady], known = new Map();
  for (const p of steady) for (const [at, hz] of p) known.set(at, [...(known.get(at) || []), hz]);
  for (const p of quick) for (const run of runs(p, ([at, hz]) => !(known.get(at) || []).some((v) => near(v, hz, 0.12)))) {
    // A steady line smears for a few points where its tone starts to move, so up to that many give way.
    const [first] = run, last = run.at(-1), place = (line, at) => (at - line[0][0]) / STEP;
    const before = lines.find((l) => { const i = place(l, first[0] - STEP); return l[i] && l.length - i <= SURE && near(l[i][1], first[1], 0.18); });
    const after = lines.find((l) => { const i = place(l, last[0] + STEP); return l !== before && l[i] && i < SURE && near(l[i][1], last[1], 0.18); });
    if (!before && !after) { if (run.length >= SURE) lines.push(run); continue; }
    const whole = [...(before ? before.slice(0, place(before, first[0])) : []), ...run, ...(after ? after.slice(place(after, last[0]) + 1) : [])];
    lines[lines.indexOf(before || after)] = whole;
    if (before && after) lines.splice(lines.indexOf(after), 1);
  }
  // Two ends that met on a short run may leave less than proves a tone.
  return lines.filter((l) => l.length >= SURE);
}

/** How a line leaves off at either end: 25 ms on the way it was going, down to nothing. Stopped at once, a tone clicks. */
function ending(line, way) {
  const end = way < 0 ? line[0] : line.at(-1), turn = Math.max(-0.08, Math.min(0.08, Math.log2(end[1] / (way < 0 ? line[3] : line.at(-4))[1]) / 3));
  return [1, 2, 3, 4, 5].map((k) => [end[0] + way * k * STEP, end[1] * 2 ** (turn * k), end[2] * Math.cos((k * Math.PI) / 10)]);
}

/** The tones sung again by sines, each from a new phase. */
function sing(tracks, n, R) {
  const out = new Float64Array(n);
  tracks.forEach((t, j) => {
    let turn = TAU * R('tone', 'phase', j);
    const own = 1 + 0.004 * (2 * R('tone', 'tune', j) - 1), points = [...ending(t, -1).reverse(), ...t, ...ending(t, 1)];
    for (let k = 1; k < points.length; k++) for (let i = 0; i < STEP; i++) {
      const u = i / STEP, at = points[k - 1][0] + i;
      turn += (TAU * own * (points[k - 1][1] + (points[k][1] - points[k - 1][1]) * u)) / SR;
      if (at >= 0 && at < n) out[at] += Math.sin(turn) * (points[k - 1][2] + (points[k][2] - points[k - 1][2]) * u);
    }
  });
  return out;
}

/** Level over 10 ms at every sample. */
function swell(x) {
  const n = x.length, W = 240, s = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) s[i + 1] = s[i] + x[i] * x[i];
  return Float64Array.from({ length: n }, (_, i) => { const a = Math.max(0, i - W), b = Math.min(n, i + W); return Math.sqrt(Math.max(0, s[b] - s[a]) / (b - a)); });
}

let leaks = null;
/** The share of band `k`'s noise that a measurement of band `b` hears: both filters, forwards and backwards. Worked out when first asked for. */
function leak() {
  if (leaks) return leaks;
  const warp = (hz) => Math.tan((Math.PI * hz) / SR), pass = (hz, at, q) => { const w = hz / at; return 1 / (1 + (q * (w - 1 / w)) ** 2) ** 2; };
  const grid = Array.from({ length: 1200 }, (_, i) => 20 * 1100 ** (i / 1199)).filter((hz) => hz < SR * 0.49).map((hz) => [hz, warp(hz)]), at = BANDS.map(warp);
  leaks = at.map((b) => Float64Array.from(at, (k) => { let all = 0, heard = 0; for (const [hz, w] of grid) { const made = hz * pass(w, k, 0.62 / WIDE) * pass(w, k, 0.4 / WIDE); all += made; heard += made * pass(w, b, 0.62 / WIDE); } return heard / all; }));
  return leaks;
}
/** The bands' own levels, once what each hears of its neighbours is taken out: found by correcting a guess until it would be measured the same. */
function cleared(bands) {
  const LEAK = leak(), B = bands.length, REACH = 12, out = bands.map((e) => new Float32Array(e.length)), want = new Float64Array(B), own = new Float64Array(B), ratio = new Float64Array(B);
  const total = BANDS.map((_, k) => { let s = 0; for (let b = Math.max(0, k - REACH); b < Math.min(B, k + REACH + 1); b++) s += LEAK[b][k]; return s; });
  for (let i = 0; i < bands[0].length; i++) {
    for (let b = 0; b < B; b++) { want[b] = bands[b][i] ** 2 + 1e-14; own[b] = want[b] * 0.5; }
    for (let turn = 0; turn < 12; turn++) {
      for (let b = 0; b < B; b++) { let s = 1e-18; for (let k = Math.max(0, b - REACH); k < Math.min(B, b + REACH + 1); k++) s += LEAK[b][k] * own[k]; ratio[b] = want[b] / s; }
      for (let k = 0; k < B; k++) { let s = 0; for (let b = Math.max(0, k - REACH); b < Math.min(B, k + REACH + 1); b++) s += LEAK[b][k] * ratio[b]; own[k] *= s / total[k]; }
    }
    for (let k = 0; k < B; k++) out[k][i] = Math.sqrt(own[k]);
  }
  return out;
}

/** What is kept of a recording: each narrow band's level over time, and its lasting tones. */
function learn(x) {
  const tracks = tones(x), sung = tracks.length ? sing(tracks, x.length, rng(1)) : null;
  const bands = BANDS.map((hz) => {
    const e = envelope(both(x, 'band', hz, 0.62 / WIDE), hz), s = sung && envelope(both(sung, 'band', hz, 0.62 / WIDE), hz);
    // Without the tones' own share: they are sung, so noise must not say them again.
    return Float32Array.from({ length: Math.ceil(x.length / SPARSE) + 1 }, (_, k) => {
      const i = Math.min(x.length - 1, k * SPARSE), v = e[i];
      return s ? Math.sqrt(Math.max(v * v - 1.15 * s[i] * s[i], 0.01 * v * v)) : v;
    });
  });
  return { n: x.length, tracks, loud: swell(x), bands: cleared(bands) };
}

/** A new sound with that shape, holding no sample of the recording. */
function imitate(shape, R) {
  const { n, loud } = shape, noise = Float64Array.from({ length: n }, (_, i) => 2 * R('noise', 'n', i) - 1), out = new Float64Array(n);
  // Each band leans up to 2 dB by seed, neighbours together.
  const lean = (k) => { const p = k / 7, j = Math.floor(p), u = p - j; return 2 * ((1 - u) * (2 * R('lean', 'b', j) - 1) + u * (2 * R('lean', 'b', j + 1) - 1)); };
  shape.bands.forEach((sparse, k) => {
    const hz = BANDS[k], e = new Float64Array(n);
    for (let i = 0; i < n; i++) { const p = i / SPARSE, j = Math.floor(p); e[i] = sparse[j] + (sparse[j + 1] - sparse[j]) * (p - j); }
    // Each band takes the noise from another place: the same noise in two bands adds up to more than either.
    const from = Math.floor(((k * 0.618034) % 1) * n), turned = new Float64Array(n);
    turned.set(noise.subarray(from));
    turned.set(noise.subarray(0, from), n - from);
    const carrier = both(turned, 'band', hz, 0.62 / WIDE), own = envelope(carrier, hz), floor = 0.25 * Math.sqrt(power(own) / n);
    // Filtering again keeps each band's fast changes inside the band.
    for (let i = 0; i < n; i++) carrier[i] = (carrier[i] * e[i]) / Math.max(own[i], floor, 1e-9);
    const kept = both(carrier, 'band', hz, 0.4 / WIDE);
    const g = Math.sqrt(power(e) / (power(kept) || 1)) * gain(lean(k));
    for (let i = 0; i < n; i++) out[i] += kept[i] * g;
  });
  if (shape.tracks.length) sing(shape.tracks, n, R).forEach((v, i) => { out[i] += v; });
  // Narrow low bands start to swell before a hit: never louder than the recording was then.
  const now = swell(out), sum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) sum[i + 1] = sum[i] + Math.min(1, (1.3 * Math.max(loud[i], loud[Math.max(0, i - 190)], loud[Math.min(n - 1, i + 60)])) / (now[i] + 1e-9));
  // It may start in mid-swing where the recording did not, so its first half millisecond is eased in.
  return out.map((v, i) => { const a = Math.max(0, i - 48), b = Math.min(n, i + 48); return (v * Math.min(1, i / 24) * (sum[b] - sum[a])) / (b - a); });
}

/** The recording's parts, from each event to the next: [{ from, to, kind, twin }], in samples. */
function partsOf(x) {
  const found = events(x), parts = [];
  // What comes before the first event is a part of its own once it is long enough to change.
  if (!found.length || found[0].at > 0.03 * SR) parts.push({ from: 0, kind: 'opening' });
  for (const e of found) parts.push({ from: parts.length ? e.at : 0, kind: e.kind });
  parts.forEach((p, i) => { p.to = i + 1 < parts.length ? parts[i + 1].from : x.length; });
  // Hits that sound alike, such as footsteps, may take each other's place.
  const face = (p) => {
    const rows = cells(x.slice(p.from, Math.min(p.to, p.from + 0.2 * SR)), 1024, 480), all = rows[0].map((_, b) => 10 * Math.log10(rows.reduce((s, r) => s + 10 ** (r[b] / 10), 0) / rows.length));
    const top = Math.max(...all), quiet = spectrum(x, p.from + 1024, 2048).reduce((m, v) => Math.max(m, v), 0) / 1000;
    // What sounds just before it, and how loud that is and its part's end, over a floor 60 dB under the hit: silence is like silence.
    const least = peak([x.slice(p.from, p.to)]) / 1000, level = (to) => { const y = x.slice(Math.max(0, to - 0.04 * SR), to); return db(Math.max(Math.sqrt(power(y) / (y.length || 1)), least)); };
    return { top, start: level(p.from), end: level(p.to), bed: spectrum(x, p.from - 1024, 2048).map((v) => v + quiet), all: all.map((v) => Math.max(v - top, -40)) };
  };
  const groups = [], hits = parts.filter((p) => p.kind === 'hit').map((p) => ({ p, ...face(p) }));
  // A heel and the scuff after it can sound alike, but trading them would break the walk: a hit
  // that a louder one stands close to only trades with others like that.
  for (const h of hits) h.lesser = hits.some((o) => Math.abs(o.p.from - h.p.from) < 0.35 * SR && o.top > h.top + 3);
  // One inside a sound that goes on would be moved with a piece of it, leaving it cut at both places.
  const loud = swell(x);
  for (const h of hits) h.alone = db(loud.slice(h.p.from, Math.min(h.p.to - 240, h.p.from + 0.1 * SR)).reduce((m, v) => Math.max(m, v), 0)) - db(loud[Math.max(0, h.p.from - 480)]) > 15;
  // Nor may it land where another sound goes on behind it, or where it is louder or quieter: one of the two parts that meet would start at once.
  const same = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0) / Math.sqrt(power(a) * power(b) || 1) > 0.5;
  parts.forEach((p, i) => { p.twin = i; });
  hits.forEach(({ p, ...own }) => {
    if (!own.alone) return;
    const i = parts.indexOf(p), long = p.to - p.from;
    const group = groups.find((g) => g.lesser === own.lesser && Math.abs(g.top - own.top) < 8 && Math.max(g.long / long, long / g.long) < 1.5 && g.all.reduce((s, v, b) => s + Math.abs(v - own.all[b]), 0) / g.all.length < 6 && same(g.bed, own.bed) && Math.abs(g.start - own.start) < 6 && Math.abs(g.end - own.end) < 6);
    if (group) p.twin = group.i; else groups.push({ ...own, long, i });
  });
  return parts;
}

/**
 * `sig` cut at `parts`, each part varied by `pick(name, lo, hi)`, a seeded number
 * in a range, and joined again. `pitch` and `length` are asked of the whole take and
 * applied part by part, so each attack stays whole and each start is known.
 * Returns the sound and what was done to each part.
 */
function retake(sig, parts, R, pitch, length) {
  const pick = (name, lo, hi) => lo + (hi - lo) * R(name, 'take', 0), join = Math.round(JOIN * SR);
  const order = parts.map((_, i) => i);
  for (const twin of new Set(parts.map((p) => p.twin))) {
    const slots = order.filter((i) => parts[i].twin === twin), shuffled = [...slots].sort((a, b) => R('order', 'k', a) - R('order', 'k', b));
    slots.forEach((slot, k) => { order[slot] = shuffled[k]; });
  }
  let at = 0;
  const pieces = order.map((from, i) => {
    const p = parts[from], hit = p.kind === 'hit', last = i === order.length - 1;
    const change = { semitones: pick(`pitch ${i}`, -2, 2), length: pick(`length ${i}`, 0.88, 1.16), low: pick(`low ${i}`, -3, 3), high: pick(`high ${i}`, -3, 3), level: pick(`level ${i}`, -3, 1) };
    // A struck thing gets smaller or larger, so its pitch and length move together; a long sound glides.
    // Longer by the join, whose end fades under the next part: nothing of the part that used to follow comes along.
    const long = p.to - p.from, rate = semis(change.semitones + pitch), want = (long * change.length * length) / (hit ? semis(change.semitones) : 1) + (last ? 0 : join);
    let piece = varispeed(stretch(sig.map((ch) => ch.slice(p.from, p.to)), (want * rate) / long, hit ? 0.05 : 0), rate);
    piece = filter(filter(piece, 'lowshelf', 260, { boost: change.low }), 'highshelf', 3200, { boost: change.high });
    piece = fade(piece, i ? 0.002 : 0, last ? 0.03 : JOIN).map((ch) => ch.map((v) => v * gain(change.level)));
    const start = at, lasts = Math.max(1, piece[0].length - (last ? 0 : join));
    at += lasts;
    return { piece, start, done: { part: from + 1, kind: p.kind, at: round(start / SR, 3), ...Object.fromEntries(Object.entries({ ...change, length: lasts / long / length }).map(([k, v]) => [k, round(v)])) } };
  });
  const total = pieces.reduce((m, p) => Math.max(m, p.start + p.piece[0].length), 0);
  const out = sig.map((_, c) => { const y = new Float64Array(total); for (const p of pieces) p.piece[c].forEach((v, i) => { y[p.start + i] += v; }); return y; });
  return { sig: out, parts: pieces.map((p) => p.done) };
}

/**
 * The takes of one recording, made one at a time as they are asked for:
 * { events, takes }, `takes` yielding { way, take, sig, parts, ... }.
 * A take depends on the recording, the seed, its way and its number alone, so
 * asking for more takes leaves the earlier ones as they were.
 */
function takesOf(sig, { takes = 4, way = 'both', seed = 1, pitch = 0, length = 1, echo: wait = 0, reverb = 0 } = {}) {
  const x = mono(sig), parts = partsOf(x), goal = loudness(sig), ways = way === 'both' ? WAYS : [way], draw = rng(seed);
  function* make() {
    const shape = ways.includes('imitated') ? learn(x) : null;
    for (const own of ways) for (let k = 1; k <= takes; k++) {
      const R = (name, key, i) => draw(`${own} ${k} ${name}`, key, i);
      const made = retake(own === 'imitated' ? [imitate(shape, R)] : sig, parts, R, pitch, length);
      let done = made.sig;
      if (wait) done = echo(done, wait);
      if (reverb) done = room(done, reverb, R);
      // As loud as the recording, unless that would pass 1 dB under full scale.
      const g = Math.min(gain(goal - loudness(done)), gain(-1) / (peak(done) || 1));
      done = done.map((ch) => ch.map((v) => v * g));
      yield { way: own, take: k, sig: done, seconds: round(done[0].length / SR), peakDb: round(db(peak(done)), 1), loudness: round(loudness(done), 1), parts: made.parts };
    }
  }
  return { events: parts.filter((p) => p.kind !== 'opening').map((p) => round(p.from / SR, 3)), takes: make() };
}

/** Every take of one recording at once: takesOf with `takes` as a list. */
function makeTakes(sig, options) {
  const { events: found, takes } = takesOf(sig, options);
  return { events: found, takes: [...takes] };
}

/** A WAV file's sound at 48000 Hz; `name` names the file in refusals. */
function readRecording(bytes, name) {
  let file;
  try { file = native.wav(bytes); } catch (e) { throw new Error(`sound: ${name} is not a WAV this tool reads (mono or stereo, PCM, 16 or 24 bits): ${e.message.replace(/^[\w ]+: /, '')}`); }
  if (file.seconds > MAX_SECONDS) throw new Error(`sound: ${name} lasts ${round(file.seconds, 1)} s; use ${MAX_SECONDS} s or less, so cut out the sound you want first`);
  if (file.seconds < 0.05) throw new Error(`sound: ${name} lasts ${round(file.seconds, 3)} s; use 0.05 s or more`);
  const sig = varispeed(file.samples(), file.sampleRate / SR);
  if (peak(sig) < 0.001) throw new Error(`sound: ${name} is silent; its loudest sample is ${round(db(peak(sig)), 1)} dB`);
  return sig;
}

const NUMBERS = {
  '--takes': ['takes', 'a whole number from 1 to 16', (v) => Number.isInteger(v) && v >= 1 && v <= 16],
  '--seed': ['seed', 'a whole number, 0 or more', (v) => Number.isSafeInteger(v) && v >= 0],
  '--pitch': ['pitch', 'semitones from -24 to 24', (v) => v >= -24 && v <= 24],
  '--length': ['length', 'a ratio from 0.25 to 4', (v) => v >= 0.25 && v <= 4],
  '--echo': ['echo', 'the seconds between repeats, from 0.02 to 2', (v) => v >= 0.02 && v <= 2],
  '--reverb': ['reverb', 'the seconds a room takes to go quiet, from 0.1 to 10', (v) => v >= 0.1 && v <= 10],
};

function parseArgs(args) {
  const refuse = (cause) => new Error('sound: ' + cause + '\n' + USAGE);
  const out = { file: null, takes: 4, way: 'both', seed: 1 }, seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('-')) {
      if (out.file !== null) throw refuse(`one recording at a time, got "${out.file}" and "${a}"`);
      out.file = a;
      continue;
    }
    if (!NUMBERS[a] && !['--way', '--out', '--json'].includes(a)) throw refuse('unknown option ' + a);
    if (seen.has(a)) throw refuse(`give ${a} only once`);
    seen.add(a);
    if (a === '--json') { out.json = true; continue; }
    const v = args[i + 1] === undefined || args[i + 1].startsWith('--') ? null : args[++i], got = v === null ? 'nothing' : v;
    if (a === '--out') {
      if (v === null || !v.trim()) throw refuse('--out needs the folder to write the takes in');
      out.out = v;
    } else if (a === '--way') {
      if (![...WAYS, 'both'].includes(v)) throw refuse('--way takes changed, imitated or both, got ' + got);
      out.way = v;
    } else {
      const [key, wants, fits] = NUMBERS[a], number = v === null || !v.trim() ? NaN : Number(v);
      if (!Number.isFinite(number) || !fits(number)) throw refuse(`${a} takes ${wants}, got ${got}`);
      out[key] = number;
    }
  }
  if (out.file === null) throw refuse('name the recording, a .wav file');
  return out;
}

const span = (parts, key, unit) => { const v = parts.map((p) => p[key]), lo = Math.min(...v), hi = Math.max(...v); return lo === hi ? `${lo}${unit}` : `${lo} to ${hi}${unit}`; };

/** Every finished take under its name, or none: when one cannot go there, the files that were there come back. */
function publish(files) {
  const swapped = [];
  let now;
  try {
    for (const { part, target } of files) {
      now = target;
      const there = fs.lstatSync(target, { throwIfNoEntry: false }), old = there && `${part.slice(0, -5)}.old.wav`;
      if (there?.isDirectory()) throw Object.assign(new Error('a folder'), { code: 'it is a folder' });
      if (old) fs.renameSync(target, old);
      swapped.push({ target, old });
      fs.renameSync(part, target);
    }
  } catch (e) {
    const apart = [];
    for (const { target, old } of swapped.reverse()) {
      try { if (old) fs.renameSync(old, target); else fs.rmSync(target, { force: true }); } catch { apart.push(old ? `the take that was at ${target} is now at ${old}` : `a new take was left at ${target}`); }
    }
    throw new Error(`sound: could not replace ${now} (${e.code}); ${apart.length ? apart.join('; ') : 'no take was saved, and the files that were there are as they were'}. Close or move what has that name, or name another folder with --out`, { cause: e });
  }
  for (const { old } of swapped) if (old) fs.rmSync(old, { force: true });
}

// Relative paths resolve from the caller's directory. One take is held at a time:
// each is written under a name of its own, and they take theirs once all are whole.
function main(args = process.argv.slice(2), cwd = callerDirectory()) {
  if (args.includes('--json') && (args.includes('--help') || args.includes('-h'))) return console.log(success('sound', { usage: USAGE }));
  if (args.includes('--help') || args.includes('-h')) return console.log(USAGE);
  const started = Date.now(), options = parseArgs(args), file = path.resolve(cwd, options.file);
  let bytes;
  try { bytes = fs.readFileSync(file); } catch (e) {
    if (e.code === 'ENOENT') throw new Error(`sound: no file at ${file}; name a .wav recording\n${USAGE}`);
    throw e;
  }
  const sig = readRecording(bytes, options.file), stem = path.basename(file, path.extname(file));
  const folder = options.out ? path.resolve(cwd, options.out) : path.join(path.dirname(file), stem + '-takes');
  const made = takesOf(sig, options), files = [];
  fs.mkdirSync(folder, { recursive: true });
  try {
    for (const { sig: own, ...t } of made.takes) {
      const target = path.join(folder, `${stem}-${t.way}-${t.take}.wav`), part = `${target}.${crypto.randomUUID()}.part`, data = wav(SR, own, { bits: 24 });
      const fd = fs.openSync(part, 'wx');
      files.push({ t, target, part, bytes: data.length, channels: own.length });
      try { fs.writeFileSync(fd, data); } finally { fs.closeSync(fd); }
    }
    publish(files);
  } catch (e) {
    for (const f of files) fs.rmSync(f.part, { force: true });
    throw e;
  }
  const unchecked = [
    'how the takes sound: no one has listened to them',
    'whether each start found is the one an ear would choose',
    ...(options.way === 'changed' ? [] : ['whether high gliding tones survived in the imitated takes, their known weak point']),
    ...(options.way === 'changed' || sig.length === 1 ? [] : ['the stereo image: imitated takes are made in mono']),
    'whether you may publish sound made from this recording',
  ];
  const say = options.json ? console.error : console.log;
  say(`sound: ${options.file}: ${made.events.length ? `${made.events.length} sounds start in it, at ${made.events.join(', ')} s` : 'no start found, so it is changed as one part'}`);
  for (const { t, target } of files) {
    say(`  ${shown(target)}: ${t.way}, ${t.seconds} s, peak ${t.peakDb} dB; ${t.parts.length === 1 ? '1 part' : t.parts.length + ' parts'}: pitch ${span(t.parts, 'semitones', ' semitones')}, length ${span(t.parts, 'length', ' times')}, lows ${span(t.parts, 'low', ' dB')}, highs ${span(t.parts, 'high', ' dB')}, level ${span(t.parts, 'level', ' dB')}`);
  }
  const whole = Object.fromEntries(['pitch', 'length', 'echo', 'reverb'].filter((k) => options[k] !== undefined).map((k) => [k, options[k]]));
  if (Object.keys(whole).length) say('  on every take: ' + Object.entries(whole).map(([k, v]) => `${k} ${v}`).join(', '));
  say('  not checked: ' + unchecked.join('; '));
  if (options.json) {
    console.log(success('sound', {
      piece: null, seed: options.seed, recording: file, events: made.events, whole, unchecked,
      outputs: files.map(({ t, target, bytes: size, channels }) => ({ path: target, bytes: size, channels, hz: SR, ...t })),
      ms: { total: Date.now() - started },
    }));
  }
}

module.exports = { SR, events, learn, imitate, makeTakes, readRecording, cells, parseArgs, main, USAGE };

if (require.main === module) cli(main);
