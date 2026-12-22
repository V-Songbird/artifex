'use strict';

// Pure soundtrack picture, profile, stem and silence metrics shared between
// tools/contact-sheet.js and tools/film-cli.js. Each function serialized into
// a browser page reads only its own arguments and SOUND_HELPERS (soundSquares
// and soundFft).

// A --sound strip's soundtrack picture: the waveform's height and the
// spectrogram's rows, in canvas pixels.
const SOUND_WAVE = 128, SOUND_ROWS = 192;

/**
 * The running sum of the channels' mean power per sample, `n + 1` long: the mean
 * power over samples a to b is (squares[b] - squares[a]) / (b - a). soundPicture
 * and soundProfile take it as an optional last argument, so a page builds it
 * once for both. Serialized with them.
 */
function soundSquares(channels) {
  const n = channels.length ? channels[0].length : 0, C = channels.length;
  const squares = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (const ch of channels) sum += ch[i] * ch[i];
    squares[i + 1] = squares[i] + sum / C;
  }
  return squares;
}

/**
 * An in-place radix-2 transform of `N` points (a power of two), as a function of
 * the real and imaginary arrays: the bit-reversal swaps are listed once here,
 * not rebuilt per call. Serialized with soundPicture and soundProfile.
 */
function soundFft(N) {
  const swapList = [];
  for (let i = 1, j = 0; i < N; i++) {
    let bit = N >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) swapList.push(i, j);
  }
  const swaps = Int32Array.from(swapList);
  const cosTab = new Float64Array(N);
  const sinTab = new Float64Array(N);
  for (let len = 2; len <= N; len <<= 1) {
    const half = len >> 1;
    for (let k = 0; k < half; k++) {
      const ang = (-2 * Math.PI * k) / len;
      cosTab[half + k] = Math.cos(ang);
      sinTab[half + k] = Math.sin(ang);
    }
  }
  return (re, im) => {
    for (let s = 0; s < swaps.length; s += 2) {
      const i = swaps[s], j = swaps[s + 1];
      let tmp = re[i]; re[i] = re[j]; re[j] = tmp;
      tmp = im[i]; im[i] = im[j]; im[j] = tmp;
    }
    for (let len = 2; len <= N; len <<= 1) {
      const half = len >> 1;
      for (let i = 0; i < N; i += len) {
        for (let k = 0; k < half; k++) {
          const cr = cosTab[half + k], ci = sinTab[half + k];
          const p = i + k, q = p + half, tr = re[q] * cr - im[q] * ci, ti = re[q] * ci + im[q] * cr;
          re[q] = re[p] - tr; im[q] = im[p] - ti; re[p] += tr; im[p] += ti;
        }
      }
    }
  };
}

// The source a page needs to run soundPicture or soundProfile: their two helpers.
// Every page that serializes either one puts this before it.
const SOUND_HELPERS = `${soundSquares.toString()}\n${soundFft.toString()}\n`;

// Estimate brief rises from each channel's level and first difference.
// Keep the channels separate so opposite polarities cannot cancel. Serialized
// into the film page alongside soundPicture.
function soundRises(channels, rate) {
  const hop = Math.max(1, Math.round(rate * 0.005)), candidates = [];
  let levelPeak = 0;
  const tracks = channels.map((channel) => {
    const level = new Float64Array(Math.ceil(channel.length / hop));
    const change = new Float64Array(level.length);
    for (let i = 0; i < level.length; i++) {
      let power = 0, difference = 0;
      const end = Math.min(channel.length, (i + 1) * hop);
      for (let j = i * hop; j < end; j++) {
        const x = channel[j], delta = x - (j ? channel[j - 1] : 0);
        power += x * x;
        // A step down to silence has a large delta but no new signal.
        // Limit its contribution to the power present after the step.
        difference += Math.min(delta * delta, x * x);
      }
      level[i] = Math.sqrt(power / hop);
      change[i] = Math.sqrt(difference / hop);
      levelPeak = Math.max(levelPeak, level[i]);
    }
    return { level, change };
  });
  const current = (values, i) => 0.6 * values[i] + 0.4 * (values[i + 1] || 0);
  const aboveFloor = (value, peak) => value >= 0.001 && value > 0.04 * peak;
  // A faint channel can have the strongest difference over bass. Only frames
  // that pass the level gate can set the difference peak for all channels.
  let changePeak = 0;
  for (const { level, change } of tracks) {
    for (let i = 0; i < level.length; i++) {
      if (aboveFloor(current(level, i), levelPeak)) {
        // The smoothed value can include a larger next frame that fails the gate.
        changePeak = Math.max(changePeak, change[i], current(change, i));
      }
    }
  }
  for (const { level, change } of tracks) {
    for (const [envelope, peak] of [[level, levelPeak], [change, changePeak]]) {
      if (!peak) continue;
      for (let i = 0; i < envelope.length; i++) {
        const now = current(envelope, i);
        if (!aboveFloor(now, peak) || !aboveFloor(current(level, i), levelPeak)) continue;
        let past = 0;
        for (let j = 1; j <= 10; j++) past += (envelope[i - j] || 0) / 10;
        const before = Math.max(past, 0.85 * (envelope[i - 1] || 0));
        const rise = (now - before) / (before + 0.023 * peak);
        if (rise > 0.85) {
          const score = Math.log1p(rise) * Math.sqrt(now / peak);
          if (score >= 0.39) candidates.push({ sample: i * hop, score });
        }
      }
    }
  }
  const selected = [];
  for (const { sample } of candidates.sort((a, b) => b.score - a.score)) {
    if (selected.every((s) => Math.abs(sample - s) > 0.075 * rate)) selected.push(sample);
    if (selected.length === 4) break;
  }
  return selected.sort((a, b) => a - b).map((s) => s / rate);
}

/**
 * A soundtrack's picture, `columns` wide across its whole length, from its
 * channels' Float32Arrays at `rate` samples a second. Each column holds the
 * lowest and highest sample of any channel (`low`, `high`); `rms`, the RMS
 * over 50 ms around the column's middle in dBFS, the loudness envelope; and a
 * spectrogram column of `rows` bands spaced evenly in log frequency from
 * `from` to `to` Hz, bottom row first, each band its loudest bin of a
 * 4096-point Hann-windowed transform around the column's middle, in dB where
 * a full-scale sine reads 0. Levels are the channels' mean power, so a sound
 * panned to one side is not halved and one in antiphase does not vanish.
 * Serialized into the strip page, so beyond its arguments it reads only
 * soundSquares and soundFft, so a page puts SOUND_HELPERS before it. `squares` is optional, the prefix soundSquares builds, so
 * a caller that also runs soundProfile builds it once. A
 * soundtrack with no samples has no time axis to draw, so it is refused by name.
 */
function soundPicture(channels, rate, columns, rows, squares) {
  const n = channels.length ? channels[0].length : 0, C = channels.length;
  if (!n) throw new Error('the soundtrack holds no samples, so there is nothing to draw');
  if (!squares) squares = soundSquares(channels);
  const N = 4096, fft = soundFft(N), from = 40, to = Math.min(16000, rate / 2), half = Math.round(rate * 0.025);
  const hann = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  // Each row's bins: those nearest its band's edges, at least one.
  const bins = Array.from({ length: rows }, (_, r) => {
    const k0 = Math.round((from * (to / from) ** (r / rows) * N) / rate);
    return [k0, Math.max(k0, Math.round((from * (to / from) ** ((r + 1) / rows) * N) / rate) - 1)];
  });
  const low = new Float32Array(columns), high = new Float32Array(columns), rms = new Float32Array(columns);
  const spectrum = new Float32Array(columns * rows), re = new Float64Array(N), im = new Float64Array(N), power = new Float64Array(N / 2 + 1);
  for (let c = 0; c < columns; c++) {
    const a = Math.floor((c * n) / columns), b = Math.max(a + 1, Math.floor(((c + 1) * n) / columns)), mid = (a + b) >> 1;
    let lo = Infinity, hi = -Infinity;
    for (const ch of channels) for (let i = a; i < Math.min(b, n); i++) { lo = Math.min(lo, ch[i]); hi = Math.max(hi, ch[i]); }
    low[c] = lo; high[c] = hi;
    const w0 = Math.max(0, mid - half), w1 = Math.min(n, mid + half);
    rms[c] = 10 * Math.log10(Math.max(1e-12, (squares[w1] - squares[w0]) / Math.max(1, w1 - w0)));
    power.fill(0);
    if (C === 2) {
      const ch0 = channels[0], ch1 = channels[1];
      for (let i = 0, s = mid - N / 2; i < N; i++, s++) {
        if (s >= 0 && s < n) { const w = hann[i]; re[i] = ch0[s] * w; im[i] = ch1[s] * w; }
        else { re[i] = 0; im[i] = 0; }
      }
      fft(re, im);
      const mask = N - 1;
      for (let k = 0; k <= N / 2; k++) {
        const m = (N - k) & mask;
        power[k] = 0.25 * (re[k] * re[k] + im[k] * im[k] + re[m] * re[m] + im[m] * im[m]);
      }
    } else {
      for (const ch of channels) {
        for (let i = 0, s = mid - N / 2; i < N; i++, s++) { re[i] = s >= 0 && s < n ? ch[s] * hann[i] : 0; im[i] = 0; }
        fft(re, im);
        for (let k = 0; k <= N / 2; k++) power[k] += (re[k] * re[k] + im[k] * im[k]) / C;
      }
    }
    // A full-scale sine centred on a bin peaks at N / 4 through the window.
    for (let r = 0; r < rows; r++) {
      let top = 0;
      for (let k = bins[r][0]; k <= bins[r][1]; k++) top = Math.max(top, power[k]);
      spectrum[c * rows + r] = 10 * Math.log10(Math.max(1e-12, (top * 16) / (N * N)));
    }
  }
  return { columns, rows, from, to, seconds: n / rate, low, high, rms, spectrum };
}

// Serialized beside soundPicture: its `pic`'s peak sample in dBFS and the
// lowest and highest of its envelope, { peakDb, rmsDb: { min, max } }.
function soundSummary(pic) {
  let peak = 0, min = Infinity, max = -Infinity;
  for (let c = 0; c < pic.columns; c++) {
    peak = Math.max(peak, -pic.low[c], pic.high[c]);
    min = Math.min(min, pic.rms[c]); max = Math.max(max, pic.rms[c]);
  }
  return { peakDb: 20 * Math.log10(Math.max(1e-12, peak)), rmsDb: { min, max } };
}

/**
 * The film scaffold's sound rows, `rows` (the built state's `cues.sounds`),
 * split into three stems the --sound strip renders apart: `ambience`, the rows
 * with an `ambience`; `bed`, the rows that take 0.5 s or more to swell in, read
 * from a synthesiser's `attack`, a `wind` or `texture` row's `fade` or a
 * `custom` row's `swell`; and `events`, every other row. An `instrument` is
 * always an event: no recipe in core/instruments.js has an attack that long,
 * and the row cannot set one. Rows marked with a `role` (music, sting) go in no
 * stem. Null unless `rows` is a non-empty list of objects, each with one of the
 * scaffold's sound keys. Serialized into the --sound strip page, so it reads
 * nothing beyond its argument.
 */
function soundStems(rows) {
  const object = (o) => o !== null && typeof o === 'object';
  const kinds = ['voice', 'ambience', 'pluck', 'struck', 'subtractive', 'formant', 'bowed', 'reed', 'impact', 'drum', 'shaker', 'friction', 'bubble', 'wind', 'texture', 'chip', 'foley', 'instrument', 'custom'];
  if (!Array.isArray(rows) || !rows.length || !rows.every((r) => object(r) && kinds.some((k) => (k === 'foley' ? Array.isArray(r.foley) : object(r[k]))))) return null;
  // A row that takes this long to swell in is a bed; a caused event starts faster than that.
  const SWELL = 0.5;
  const stems = { events: [], bed: [], ambience: [] };
  for (const r of rows) {
    if (r.role) continue;
    if (object(r.ambience)) stems.ambience.push(r);
    else {
      const attack = r.voice?.attack ?? r.struck?.attack ?? r.subtractive?.attack ?? r.formant?.attack ?? r.bowed?.attack ?? r.reed?.attack ?? r.wind?.fade ?? r.texture?.fade ?? r.custom?.swell ?? 0;
      stems[attack >= SWELL ? 'bed' : 'events'].push(r);
    }
  }
  return stems;
}

/**
 * Each shot's loudest events, bed and ambience, and how far the bed and the
 * ambience sit under the events, against the guide's minimums. `spans` are
 * { shot, start, end } in frames at `hz`; `stems` is { rate, events, bed,
 * ambience }, each of the three soundSquares' prefix of that stem rendered
 * alone. A stem's level in a span is its loudest 50 ms mean power there (in
 * 10 ms steps, the whole span when shorter), in dB to 0.1, null under -90 dB.
 * `bedGapDb` and `ambienceGapDb` are the events' level minus the bed's and the
 * ambience's, null when either is; `short` names 'bed' under 10 dB and
 * 'ambience' under 20 dB. Serialized into the --sound strip page.
 */
function shotGaps(spans, hz, stems) {
  // The guide's minimums: a bed 10 to 20 dB under the events, an ambience 20 dB or more.
  const BED = 10, AMBIENCE = 20;
  const rate = stems.rate, w = Math.round(0.05 * rate), step = Math.max(1, Math.round(0.01 * rate));
  const db = (x) => (x === null ? null : +x.toFixed(1));
  const loudest = (squares, a, b) => {
    b = Math.min(b, squares.length - 1);
    if (b <= a) return null;
    const n = Math.min(w, b - a);
    let top = 0;
    for (let s = a; ; s = Math.min(s + step, b - n)) {
      top = Math.max(top, (squares[s + n] - squares[s]) / n);
      if (s === b - n) break;
    }
    const level = 10 * Math.log10(Math.max(1e-12, top));
    return level < -90 ? null : db(level);
  };
  return spans.map((s) => {
    const a = Math.round((s.start / hz) * rate), b = Math.round((s.end / hz) * rate);
    const eventsDb = loudest(stems.events, a, b), bedDb = loudest(stems.bed, a, b), ambienceDb = loudest(stems.ambience, a, b);
    const gap = (x) => (eventsDb === null || x === null ? null : db(eventsDb - x));
    const bedGapDb = gap(bedDb), ambienceGapDb = gap(ambienceDb);
    const short = [...(bedGapDb !== null && bedGapDb < BED ? ['bed'] : []), ...(ambienceGapDb !== null && ambienceGapDb < AMBIENCE ? ['ambience'] : [])];
    return { shot: s.shot, start: s.start, end: s.end, eventsDb, bedDb, ambienceDb, bedGapDb, ambienceGapDb, short };
  });
}

/**
 * The silent stretches of a soundtrack: where the channels' mean power over
 * consecutive 50 ms blocks (from 0, the last block cut at the track's end)
 * stays under -60 dBFS, the floor of the strip's RMS line, for 0.5 s or more.
 * `squares` is soundSquares' prefix at `rate` samples a second. Each stretch
 * is { from, to } in seconds to 0.001; a silent track is one stretch from 0 to
 * its length, and a track with no samples has none. Serialized into the
 * --sound strip page.
 */
function silentSpans(squares, rate) {
  const FLOOR = -60, LEAST = 0.5;
  const n = squares.length - 1, w = Math.max(1, Math.round(0.05 * rate)), spans = [];
  let start = null;
  for (let a = 0; a < n; a += w) {
    const b = Math.min(n, a + w), quiet = 10 * Math.log10(Math.max(1e-12, (squares[b] - squares[a]) / (b - a))) < FLOOR;
    if (quiet && start === null) start = a;
    if ((!quiet || b === n) && start !== null) {
      const end = quiet ? b : a;
      if ((end - start) / rate >= LEAST) spans.push({ from: +(start / rate).toFixed(3), to: +(end / rate).toFixed(3) });
      start = null;
    }
  }
  return spans;
}

/**
 * The sound events in `channels` at `rate` Hz and the shape of each, so a
 * soundtrack can be compared with a reference by numbers. The envelope is the
 * channels' mean power over 5 ms around each millisecond, in dB, silence at
 * -120 after the track; 5 ms holds half a period of 100 Hz, and a lower tone
 * ripples in it, by about 15 dB at 20 Hz. An event is an envelope peak within
 * 50 dB of the loudest point, the first point within 1 dB of the highest in
 * 50 ms either side (so a held sound peaks where its rise ends), that highest
 * point at least 12 dB above the lowest point in the track's 50 ms before of
 * the power over 25 ms, half a period of 20 Hz, so a steady low tone's ripple
 * is no event and neither is sound that holds its level from the track's start
 * (a peak found the same way in the track's first difference, 0 at the first
 * sample and tilted 6 dB per octave toward the highs, also counts where the
 * whole signal has none within 50 ms, unless one sample's difference holds
 * over half of its 5 ms window's and the first difference's power over the
 * 5 ms after that sample stays under 12 dB over the 5 ms before it, so a
 * bright hit under a loud low bed's ripple, or over a low sound's decaying
 * tail, is one at any phase of that ripple and of its own onset, while a
 * sound cut, stepped or flipped mid-waveform is none, its
 * seconds, attack, decay and span measured on that envelope and its peakDb
 * on the plain one);
 * one there is an event when the level it falls back to is 12 dB under that
 * point: the lowest 25 ms mean while, in 50 ms steps from the peak, one of
 * every two steps ends lower than any before, however slowly. Each
 * event gives `seconds`, that first point, and `peakDb`, the highest point in
 * the 50 ms from it; `attackMs`, from its onset, the last point before
 * `seconds` within 3 dB of the lowest level in the 50 ms before it, or 20 dB
 * under the peak when that is later; `decayMs`, from `seconds` to the first
 * point 20 dB under the peak before the next event; `octaves`, each octave
 * band's share of the power from 31 Hz to 16 kHz over the event's span, from
 * the onset to where the envelope first comes back to either level, at most
 * 8192 samples, weighted fully from its start so an onset keeps its share and
 * faded over its last quarter; and `centroidHz`, that power's mean frequency.
 * An event at the track's start that counts only because it falls takes that
 * level as the level under it, so a bed under it stays out of its attack, span
 * and octaves, short decay or long, as it does for the same hit later in the
 * track, though its attack can read 1 ms shorter, its rise cut by the track's
 * first sample. `median` is each value's median over the events that have it. Serialized
 * into the --sound strip page and the --sound-reference page, each of which
 * must define SOUND_HELPERS (soundSquares and soundFft) beside it.
 * `squares` is optional, as in soundPicture.
 */
function soundProfile(channels, rate, squares) {
  const C = channels.length, n = C ? channels[0].length : 0;
  const B = Math.max(1, Math.round(rate / 1000)), K = Math.floor(n / B), half = Math.round(2.5 * B);
  if (!squares) squares = soundSquares(channels);
  // `bright` sums the mean square of each channel's first difference, which
  // tilts the spectrum 6 dB per octave toward the highs, so a bright hit
  // rises out of a loud low bed there. The difference is 0 at the first
  // sample, so a track that starts mid-waveform gains no step there.
  const bright = new Float64Array(n + 1);
  for (let i = 1; i < n; i++) {
    let sum = 0;
    for (const ch of channels) { const d = ch[i] - ch[i - 1]; sum += d * d; }
    bright[i + 1] = bright[i] + sum / C;
  }
  // `env` over 5 ms; `mean` over 25 ms, half a period of 20 Hz, where a low tone's ripple in `env` evens out.
  const env = new Float64Array(K), mean = new Float64Array(K), brightEnv = new Float64Array(K), brightMean = new Float64Array(K);
  const level = (sums, mid, h) => 10 * Math.log10(Math.max(1e-12, (sums[Math.min(n, mid + h)] - sums[Math.max(0, mid - h)]) / (2 * h)));
  for (let k = 0; k < K; k++) {
    const mid = k * B + (B >> 1);
    env[k] = level(squares, mid, half); mean[k] = level(squares, mid, 5 * half);
    brightEnv[k] = level(bright, mid, half); brightMean[k] = level(bright, mid, 5 * half);
  }
  let loudest = -Infinity;
  for (let k = 0; k < K; k++) loudest = Math.max(loudest, env[k]);
  // The peaks of envelope `E` with its 25 ms mean `M`, each to be measured on `E`.
  const peaksOf = (E, M) => {
    const found = [];
    for (let k = 0; k < K; k++) {
      if (env[k] < loudest - 50) continue;
      // The first point within 1 dB of the highest in 50 ms either side, so a
      // sound that rises and holds its level peaks where its rise ends, not at
      // whichever ripple of its sustain stands highest.
      let top = -Infinity, low = Infinity;
      for (let j = Math.max(0, k - 50); j <= Math.min(K - 1, k + 50); j++) top = Math.max(top, E[j]);
      let first = E[k] >= top - 1;
      for (let j = Math.max(0, k - 50); first && j < k; j++) first = E[j] < top - 1;
      for (let j = Math.max(0, k - 50); j < k; j++) low = Math.min(low, M[j]);
      // A sound in the track's first 50 ms has no 50 ms before it. Walk its 25 ms
      // mean forward in 50 ms steps for as long as one of every two steps ends
      // lower than any step before, so the walk crosses a quick next hit but not
      // a level that holds: the lowest point on the way, until the walk stops or
      // the track ends, is the level it falls back to. It is an event when that level is 12 dB
      // under its peak, so a hit at the first sample is one, short or long, also
      // when more hits follow; sound that holds its level from the start, a bed
      // or room tone, is no event, nor one that holds and then fades. The walk
      // also stops 23 dB under the peak: from there the event's rest level is
      // 20 dB under its peak however much lower it goes, so a long fade from
      // the first sample costs no more than its first 23 dB.
      let start = false, under = low;
      if (first && k < 50 && low > top - 12) {
        under = Infinity;
        for (let j = k, lowest = top, miss = 0; j < K - 1 && miss < 2 && under > top - 23; ) {
          const to = Math.min(K - 1, j + 50);
          while (j < to) under = Math.min(under, M[++j]);
          if (M[j] < lowest) { lowest = M[j]; miss = 0; } else miss++;
        }
        start = under <= top - 12;
      }
      if (first && (low <= top - 12 || start)) found.push({ k, top, start, under, E });
    }
    return found;
  };
  // A peak of the first difference counts where the whole signal has none
  // within 50 ms: a bright hit that does not rise 12 dB over a loud low bed,
  // also over a low sound's decaying tail. Not where one sample's difference
  // holds over half of the 5 ms window's and nothing new sounds after it: a
  // sound cut, gated, spliced or flipped mid-waveform, to silence or to any
  // level, steps once in its first difference and brings no new sound. A hit
  // that starts abruptly on a sample away from zero steps once too, whatever
  // its phase, and then sounds: the first difference's mean power over the
  // 5 ms after that sample stands 12 dB or more over the 5 ms before it.
  const step = ({ k }) => {
    const mid = k * B + (B >> 1), from = Math.max(1, mid - half), to = Math.min(n, mid + half);
    let most = 0, at = from;
    for (let i = from; i < to; i++) {
      let sum = 0;
      for (const ch of channels) { const d = ch[i] - ch[i - 1]; sum += d * d; }
      if (sum / C > most) { most = sum / C; at = i; }
    }
    if (most <= (bright[to] - bright[from]) / 2) return false;
    // bright[i + 1] - bright[i] is sample i's difference, so both sums leave `at` out.
    const before = bright[at] - bright[Math.max(0, at - 2 * half)], after = bright[Math.min(n, at + 1 + 2 * half)] - bright[at + 1];
    return after < 16 * before;
  };
  const plain = peaksOf(env, mean);
  const peaks = plain.concat(peaksOf(brightEnv, brightMean).filter((p) => plain.every((q) => Math.abs(q.k - p.k) > 50) && !step(p))).sort((a, b) => a.k - b.k);
  const N = 8192, fft = soundFft(N), re = new Float64Array(N), im = new Float64Array(N), power = new Float64Array(N / 2 + 1);
  const keys = [31, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
  const ms = (blocks) => +((blocks * B * 1000) / rate).toFixed(1);
  const events = peaks.map(({ k, top, start, under, E }, e) => {
    const next = e + 1 < peaks.length ? peaks[e + 1].k : K, floor = top - 20;
    // In dBFS whichever envelope found it: the highest point of the whole
    // signal in the 50 ms from the peak, which is `top` for a peak of `env`.
    let peakDb = -Infinity;
    for (let i = k; i <= Math.min(K - 1, k + 50); i++) peakDb = Math.max(peakDb, env[i]);
    // The level under the event: the lowest point of the 50 ms before its peak,
    // silence, a bed or an earlier sound's tail; for an event at the track's
    // start, the level it falls back to, found by the walk above. The onset is
    // the last point before the peak within 3 dB of it, or 20 dB under the peak
    // when that is later; the span ends where the envelope first comes back to either.
    let low = start ? under : Infinity, j = k - 1, d = k + 1, s = k + 1;
    if (!start) for (let i = Math.max(0, k - 50); i < k; i++) low = Math.min(low, E[i]);
    const rest = Math.max(floor, low + 3);
    while (E[j] > rest) j--;
    while (d < next && E[d] > floor) d++;
    while (s < next && E[s] > rest) s++;
    const end = d < next ? d : null;
    const s0 = (j + 1) * B, s1 = Math.min(n, (s < next ? s : Math.min(next, k + 500)) * B, s0 + N), L = s1 - s0, F = L >> 2;
    power.fill(0);
    if (C === 2) {
      const ch0 = channels[0], ch1 = channels[1];
      for (let i = 0; i < N; i++) {
        if (i < L) {
          const w = i < L - F ? 1 : 0.5 + 0.5 * Math.cos((Math.PI * (i - (L - F))) / F);
          re[i] = ch0[s0 + i] * w; im[i] = ch1[s0 + i] * w;
        } else {
          re[i] = 0; im[i] = 0;
        }
      }
      fft(re, im);
      const mask = N - 1;
      for (let i = 0; i <= N / 2; i++) {
        const m = (N - i) & mask;
        power[i] = 0.25 * (re[i] * re[i] + im[i] * im[i] + re[m] * re[m] + im[m] * im[m]);
      }
    } else {
      for (const ch of channels) {
        // Flat from the attack, so an onset transient keeps its weight, then a half-Hann fall over the last quarter.
        for (let i = 0; i < N; i++) { re[i] = i < L ? ch[s0 + i] * (i < L - F ? 1 : 0.5 + 0.5 * Math.cos((Math.PI * (i - (L - F))) / F)) : 0; im[i] = 0; }
        fft(re, im);
        for (let i = 0; i <= N / 2; i++) power[i] += (re[i] * re[i] + im[i] * im[i]) / C;
      }
    }
    // Octave band b, centred on 1000 * 2^b Hz for b from -5 to 4, holds the bins from its centre / sqrt 2 to under its centre * sqrt 2.
    const bands = new Float64Array(keys.length);
    let total = 0, moment = 0;
    for (let i = 1; i <= N / 2; i++) {
      const f = (i * rate) / N, b = Math.floor(Math.log2(f / 1000) + 0.5);
      if (b < -5 || b > 4) continue;
      bands[b + 5] += power[i]; total += power[i]; moment += f * power[i];
    }
    const octaves = {};
    keys.forEach((key, b) => { octaves[key] = total > 0 ? +(bands[b] / total).toFixed(3) : 0; });
    return { seconds: +((k * B + (B >> 1)) / rate).toFixed(3), peakDb: +peakDb.toFixed(1), attackMs: ms(k - j), decayMs: end === null ? null : ms(end - k), centroidHz: total > 0 ? Math.round(moment / total) : null, octaves };
  });
  const median = (values, digits) => {
    const v = values.filter((x) => x !== null).sort((a, b) => a - b), m = v.length >> 1;
    return v.length ? +(v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2).toFixed(digits) : null;
  };
  let octaves = null;
  if (events.length) {
    octaves = {};
    for (const key of keys) octaves[key] = median(events.map((e) => e.octaves[key]), 3);
  }
  return { events, median: { attackMs: median(events.map((e) => e.attackMs), 1), decayMs: median(events.map((e) => e.decayMs), 1), centroidHz: median(events.map((e) => e.centroidHz), 0), octaves } };
}

// Serialized into a --sound strip page: draws soundPicture's `pic` on `g`, the
// waveform over the spectrogram, a frame's line and number at each frame the
// strip shows, and each shot cut as a brighter line with the next shot's name.
// `layout.silences`, when given, are silentSpans' stretches, shaded and
// labelled with their length in the waveform's panel.
function drawSound(g, pic, layout) {
  const W = pic.columns, top = 16, wave = layout.wave, gap = 6, spec = top + wave + gap, H = spec + pic.rows + 18;
  g.fillStyle = '#0c0d10'; g.fillRect(0, 0, W, H);
  const silences = (layout.silences || []).map((s) => {
    const x0 = Math.round((s.from / pic.seconds) * W);
    return { x0, x1: Math.max(x0 + 1, Math.round((s.to / pic.seconds) * W)), seconds: s.to - s.from };
  });
  g.fillStyle = 'rgba(120,190,255,0.18)';
  for (const s of silences) g.fillRect(s.x0, top, s.x1 - s.x0, wave);
  const mid = top + wave / 2;
  g.fillStyle = '#6f89b8';
  for (let c = 0; c < W; c++) {
    const y0 = mid - (pic.high[c] * wave) / 2, y1 = mid - (pic.low[c] * wave) / 2;
    g.fillRect(c, y0, 1, Math.max(1, y1 - y0));
  }
  // The envelope on its own scale, -60 dBFS at the bottom to 0 at the top.
  const level = (db) => top + wave * Math.min(1, Math.max(0, -db / 60));
  g.strokeStyle = 'rgba(255,255,255,0.18)'; g.lineWidth = 1;
  for (const db of [-12, -24, -36, -48]) { g.beginPath(); g.moveTo(0, level(db) + 0.5); g.lineTo(W, level(db) + 0.5); g.stroke(); }
  g.strokeStyle = '#f2c14e'; g.lineWidth = 1.5; g.beginPath();
  for (let c = 0; c < W; c++) g[c ? 'lineTo' : 'moveTo'](c + 0.5, level(pic.rms[c]));
  g.stroke();
  g.fillStyle = '#e7e4dc'; g.font = '11px ui-monospace, Consolas, monospace'; g.textBaseline = 'middle'; g.textAlign = 'left';
  for (const s of silences) g.fillText('silent ' + s.seconds.toFixed(1) + ' s', s.x0 + 3, top + 10);
  // The spectrogram, -96 dB black to 0 dB pale yellow.
  const image = g.createImageData(W, pic.rows), stops = [[0, 0, 0], [60, 20, 110], [190, 50, 90], [245, 140, 40], [255, 245, 190]];
  for (let c = 0; c < W; c++) {
    for (let r = 0; r < pic.rows; r++) {
      const v = Math.min(1, Math.max(0, 1 + pic.spectrum[c * pic.rows + r] / 96)) * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(v)), f = v - i;
      const o = ((pic.rows - 1 - r) * W + c) * 4;
      for (let k = 0; k < 3; k++) image.data[o + k] = stops[i][k] + (stops[i + 1][k] - stops[i][k]) * f;
      image.data[o + 3] = 255;
    }
  }
  g.putImageData(image, 0, spec);
  g.font = '11px ui-monospace, Consolas, monospace'; g.textBaseline = 'middle';
  for (const hz of [100, 1000, 10000]) {
    if (hz < pic.from || hz > pic.to) continue;
    const y = spec + pic.rows * (1 - Math.log(hz / pic.from) / Math.log(pic.to / pic.from));
    g.fillStyle = 'rgba(255,255,255,0.45)'; g.fillRect(0, Math.round(y), 8, 1);
    g.fillStyle = '#e7e4dc'; g.fillText(hz >= 1000 ? hz / 1000 + ' kHz' : hz + ' Hz', 11, y);
  }
  // A frame number too close to the last one drawn is left out; its line stays.
  let labelled = -Infinity;
  for (const m of layout.marks) {
    g.fillStyle = 'rgba(231,228,220,0.55)'; g.fillRect(m.x, top, 1, H - top - 18);
    if (m.x - labelled < 34) continue;
    labelled = m.x;
    g.fillStyle = '#e7e4dc'; g.textAlign = m.x > W - 30 ? 'right' : 'left'; g.fillText(String(m.frame), m.x + (m.x > W - 30 ? -3 : 3), 8);
  }
  for (const cut of layout.cuts) {
    g.fillStyle = '#e8705a'; g.fillRect(cut.x - 1, top, 2, H - top - 16);
    g.textAlign = cut.x > W - 120 ? 'right' : 'left'; g.fillText(cut.shot, cut.x + (cut.x > W - 120 ? -4 : 4), H - 8);
  }
  g.textAlign = 'left';
}

module.exports = {
  SOUND_WAVE, SOUND_ROWS, SOUND_HELPERS,
  soundSquares, soundFft, soundPicture, soundSummary, soundRises,
  soundStems, shotGaps, silentSpans, soundProfile, drawSound,
};
