#!/usr/bin/env node
'use strict';
/*@LAYOUT_INDEX*/
// New takes of a recording, as WAV files, in plain Node.
//   signal        fft, echo, room, loudness, cells
//   events        where a recording's sounds start, found from its own levels
//   learn         band levels and lasting tones; core/sound-shape.js fills them
//   partsOf       the recording cut at its events
//   takesOf       the takes of one call; pack the shape a piece plays
//   parseArgs     with main, the command
// A signal is a list of one or two Float64Array channels at 48000 Hz.

const fs = require('node:fs');
const path = require('node:path');
const { rng } = require('../core/rand.js');
const { DSP } = require('../core/sound-shape.js');
const native = require('./lib/native-read.js');
const { wav } = require('./lib/native-write.js');
const { beside, writeBeside, swap, HELD } = require('./lib/save.js');
const { callerDirectory, shown } = require('./piece-input.js');
const { success, cli } = require('./record.js');

const USAGE = 'usage: artifex sound <recording.wav> [--takes N] [--way changed|imitated|both] [--seed N] [--pitch semitones] [--length ratio] [--echo seconds] [--reverb seconds] [--out folder] [--json] | artifex sound <recording.wav> --shape [--out folder] [--json]';
const { SR, TAU, gain, each, round, mono, filter, varispeed, both, BANDS, WIDE, SPARSE, STEP, envelope, power, sing, swell, imitate, retake, LEVELS, HOP, LOUD_HOP, held } = DSP;
const MAX_SECONDS = 30;
const WAYS = ['changed', 'imitated'];

const db = (v) => 20 * Math.log10(Math.max(1e-12, v));
const peak = (sig) => sig.reduce((m, ch) => ch.reduce((a, v) => Math.max(a, Math.abs(v)), m), 0);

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

const SPAN = 2048, SURE = 10; // samples of a tone's spectrum, and points that prove it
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
  const loudest = hits.reduce((m, h) => Math.max(m, h.top), -Infinity);
  for (const h of hits) h.lesser = hits.some((o) => Math.abs(o.p.from - h.p.from) < 0.35 * SR && o.top > h.top + 3);
  // One inside a sound that goes on would be moved with a piece of it, leaving it cut at both places.
  const loud = swell(x);
  for (const h of hits) h.alone = db(loud.slice(h.p.from, Math.min(h.p.to - 240, h.p.from + 0.1 * SR)).reduce((m, v) => Math.max(m, v), 0)) - db(loud[Math.max(0, h.p.from - 480)]) > 15;
  // Nor may it land where another sound goes on behind it, or where it is louder or quieter: one of the two parts that meet would start at once.
  const same = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0) / Math.sqrt(power(a) * power(b) || 1) > 0.5;
  parts.forEach((p, i) => { p.twin = i; });
  hits.forEach(({ p, ...own }) => {
    // One of its strikes stands for the recording when it is no scuff beside a louder one, nor far quieter than the rest.
    p.main = !own.lesser && own.top > loudest - 12;
    if (!own.alone) return;
    const i = parts.indexOf(p), long = p.to - p.from;
    const group = groups.find((g) => g.lesser === own.lesser && Math.abs(g.top - own.top) < 8 && Math.max(g.long / long, long / g.long) < 1.5 && g.all.reduce((s, v, b) => s + Math.abs(v - own.all[b]), 0) / g.all.length < 6 && same(g.bed, own.bed) && Math.abs(g.start - own.start) < 6 && Math.abs(g.end - own.end) < 6);
    if (group) p.twin = group.i; else groups.push({ ...own, long, i });
  });
  return parts;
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

/** What a piece needs to play new imitated takes of `sig` with core/sound-shape.js: plain data, holding no sample of it. */
function pack(sig) {
  const whole = mono(sig), parts = partsOf(whole);
  // A first sound with next to nothing before it starts the shape, so it lands on its time exactly.
  const lead = parts[0].kind === 'opening' ? 0 : events(whole)[0].at, x = whole.slice(lead), { n, tracks, loud, bands } = learn(x), top = bands.reduce((m, b) => b.reduce((a, v) => Math.max(a, v), m), 0), most = peak([x]);
  const line = (list, count, step, over) => Array.from({ length: count }, (_, i) => LEVELS[Math.max(0, Math.min(LEVELS.length - 1, Math.round(LEVELS.length - 1 + db(list[Math.min(list.length - 1, i * step)] / over))))]).join('');
  return {
    kind: 'artifex sound shape 1', samples: n, peak: most, top,
    parts: parts.map(({ from, kind, twin, main }) => ({ from: Math.max(0, from - lead), kind, twin, ...(main ? { main } : {}) })),
    tones: tracks.map((t) => [t[0][0], t.map((q) => round(q[1], 1)), t.map((q) => round(db(q[2]), 1))]),
    loud: line(loud, held(n, LOUD_HOP), LOUD_HOP, most),
    bands: bands.map((b, k) => line(b, held(n, HOP[k]), HOP[k] / SPARSE, top)).join(''),
  };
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
    if (!NUMBERS[a] && !['--way', '--out', '--json', '--shape'].includes(a)) throw refuse('unknown option ' + a);
    if (seen.has(a)) throw refuse(`give ${a} only once`);
    seen.add(a);
    if (a === '--json' || a === '--shape') { out[a.slice(2)] = true; continue; }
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
  const idle = out.shape && [...seen].find((a) => a === '--way' || NUMBERS[a]);
  if (idle) throw refuse(`--shape saves what every take is made from, so ${idle} changes nothing in it; give the piece's imitation its pitch, length and seed`);
  return out;
}

const span = (parts, key, unit) => { const v = parts.map((p) => p[key]), lo = Math.min(...v), hi = Math.max(...v); return lo === hi ? `${lo}${unit}` : `${lo} to ${hi}${unit}`; };

/** Which file has this name now, or null: a run that shares the folder may have put its own there. */
const which = (file) => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false })?.ino ?? null;

/**
 * Every finished take under its name, or none: when one cannot go there, the files that were there
 * come back. The new ones stay beside them when another program holds the name, and go otherwise.
 */
function publish(files) {
  const swapped = [];
  let now;
  try {
    for (const { part, target } of files) {
      now = target;
      const there = fs.lstatSync(target, { throwIfNoEntry: false });
      if (there?.isDirectory()) throw Object.assign(new Error('a folder'), { code: 'it is a folder' });
      let old = there ? beside(target, 'old') : null;
      // Another run may set the same file aside first; then there is none to bring back.
      if (old) try { swap(target, old); } catch (e) { if (e.code !== 'ENOENT') throw e; old = null; }
      swapped.push({ part, target, old, own: which(part) });
      swap(part, target);
    }
  } catch (e) {
    const apart = [];
    for (const { part, target, old, own } of swapped.reverse()) {
      try {
        const there = which(target);
        if (there === own) swap(target, part);
        // A file another run finished there since is newer than the one set aside.
        if (old && (there === null || there === own)) swap(old, target); else if (old) fs.rmSync(old, { force: true });
      } catch { apart.push(old ? `the take that was at ${target} is now at ${old}` : `a new take was left at ${target}`); }
    }
    const kept = HELD.includes(e.code) ? files.map((f) => f.part).filter((part) => fs.existsSync(part)) : [];
    if (!kept.length) for (const { part } of files) fs.rmSync(part, { force: true });
    const before = apart.length ? apart.join('; ') : `${kept.length ? 'no take has its name yet' : 'no take was saved'}, and the files that were there are as they were`;
    throw new Error(`sound: could not replace ${now} (${e.code}); ${before}. ${kept.length ? `What was made is whole at ${kept.join(', ')}; close what holds the old one, then rename each` : 'Close or move what has that name, or name another folder with --out'}`, { cause: e });
  }
  for (const { old } of swapped) if (old) fs.rmSync(old, { force: true, maxRetries: 5, retryDelay: 50 });
}

/** Writes the learned shape as a module a piece requires, beside the recording or in the --out folder. */
function saveShape(sig, options, file, stem, cwd, started) {
  const shape = pack(sig), folder = options.out ? path.resolve(cwd, options.out) : path.dirname(file), target = path.join(folder, stem + '.sound.js');
  const text = `// The shape of a sound, learned from a recording by artifex sound --shape. It holds levels and tones, and no sample of it.\n'use strict';\n\nmodule.exports = ${JSON.stringify(shape)};\n`, bytes = Buffer.byteLength(text);
  fs.mkdirSync(folder, { recursive: true });
  publish([{ part: writeBeside(target, text), target }]);
  const heard = shape.parts.filter((p) => p.kind !== 'opening'), starts = heard.map((p) => round(p.from / SR, 3)), strikes = heard.flatMap((p, i) => (p.main ? [i] : []));
  const unchecked = ['how its takes sound: no one has listened to them', 'whether high gliding tones survived, the known weak point of an imitation', 'whether you may publish sound made from this recording'];
  const tell = options.json ? console.error : console.log;
  tell(`sound: ${shown(target)}: ${round(shape.samples / SR)} s learned, ${(bytes / 1000).toFixed(1)} kB; ${starts.length ? `its sounds, event 0 to ${starts.length - 1}, start at ${starts.join(', ')} s; single picks ${strikes.length ? `from event ${strikes.join(', ')}` : 'none, since none is struck'}` : 'no start found, so it plays as one part'}`);
  tell(`  in the piece: const { imitation } = require('artifex/core/sound-shape.js'); imitation(ctx, R, 'hit 0', seconds, { shape: require('./${stem}.sound.js') })`);
  tell('  not checked: ' + unchecked.join('; '));
  if (options.json) console.log(success('sound', { piece: null, seed: null, recording: file, events: starts, strikes, unchecked, outputs: [{ path: target, bytes, seconds: round(shape.samples / SR) }], ms: { total: Date.now() - started } }));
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
  if (options.shape) return saveShape(sig, options, file, stem, cwd, started);
  const folder = options.out ? path.resolve(cwd, options.out) : path.join(path.dirname(file), stem + '-takes');
  const made = takesOf(sig, options), files = [];
  fs.mkdirSync(folder, { recursive: true });
  try {
    for (const { sig: own, ...t } of made.takes) {
      const target = path.join(folder, `${stem}-${t.way}-${t.take}.wav`), data = wav(SR, own, { bits: 24 });
      files.push({ t, target, part: writeBeside(target, data), bytes: data.length, channels: own.length });
    }
  } catch (e) {
    for (const f of files) fs.rmSync(f.part, { force: true });
    throw e;
  }
  publish(files);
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

module.exports = { SR, events, learn, imitate, pack, makeTakes, readRecording, cells, parseArgs, main, USAGE };

if (require.main === module) cli(main);
