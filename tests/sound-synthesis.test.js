'use strict';

const test = require('node:test');
const { describe } = test;
const assert = require('node:assert');
const crypto = require('node:crypto');

const { sumInto, voice, room, formant, bowed, reed, friction, bubble, reverb, impact } = require('../core/sound.js');
const { rng } = require('../core/rand.js');
const { fakeAudio } = require('./fake-media.js');
const { RATE, arrivals, hear, tone, plucked, fundamental, rmsAt } = require('./sound-helpers.js');

const hashSamples = (a) => crypto.createHash('sha256').update(Buffer.from(a.buffer, a.byteOffset, a.byteLength)).digest('hex');

// Welch Hann-windowed band power (25 ms frames, 50% overlap, 40 Hz mainlobe) so no harmonic hides between grid bins.
const bandPower = (x, fromSec, toSec, loHz, hiHz) => {
  const i0 = Math.max(0, Math.round(fromSec * RATE));
  const i1 = Math.min(x.length, Math.round(toSec * RATE));
  const frameLen = Math.min(Math.max(32, i1 - i0), Math.round(0.025 * RATE));
  const hop = Math.max(16, frameLen >> 1);
  const stepHz = Math.max(25, RATE / frameLen);
  let total = 0, frames = 0;
  for (let start = i0; start + frameLen <= i1 || (frames === 0 && start < i1); start += hop) {
    const len = Math.min(frameLen, i1 - start);
    let binSum = 0, bins = 0;
    for (let hz = loHz; hz <= hiHz; hz += stepHz) {
      let re = 0, im = 0;
      const w = (2 * Math.PI * hz) / RATE;
      for (let k = 0; k < len; k++) {
        const win = 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / len);
        const s = x[start + k] * win;
        re += s * Math.cos(w * k);
        im += s * Math.sin(w * k);
      }
      binSum += (re * re + im * im) / (len * len);
      bins++;
    }
    if (bins > 0) { total += binSum / bins; frames++; }
  }
  return frames > 0 ? total / frames : 0;
};

const toneAmp = (x, fromSec, toSec, hz) => {
  const i0 = Math.max(0, Math.round(fromSec * RATE));
  const i1 = Math.min(x.length, Math.round(toSec * RATE));
  const len = Math.max(1, i1 - i0);
  let re = 0, im = 0;
  const w = (2 * Math.PI * hz) / RATE;
  for (let i = i0; i < i1; i++) {
    re += x[i] * Math.cos(w * i);
    im += x[i] * Math.sin(w * i);
  }
  return (2 * Math.hypot(re, im)) / len;
};

const blindVowel = (x) => {
  const lowF1 = bandPower(x, 0.15, 0.55, 220, 420, 20);
  const highF1 = bandPower(x, 0.15, 0.55, 620, 860, 20);
  const midF2 = bandPower(x, 0.15, 0.55, 780, 1220, 25);
  const highF2 = bandPower(x, 0.15, 0.55, 1950, 2650, 35);
  if (highF1 > 1.3 * lowF1) return 'a';
  return highF2 > 0.35 * midF2 ? 'i' : 'u';
};

const halfPeriod = (x, hz, from) => {
  const lag = RATE / hz / 2, L = Math.floor(lag), f = lag - L, a = Math.round(from * RATE);
  let xy = 0, xx = 0, yy = 0;
  for (let i = a; i < a + 0.1 * RATE; i++) {
    const v = x[i + L] * (1 - f) + x[i + L + 1] * f;
    xy += x[i] * v; xx += x[i] * x[i]; yy += v * v;
  }
  return xy / Math.sqrt(xx * yy);
};
const sung = (fn, spec, seed, name = 'held') => {
  const { Context } = fakeAudio();
  return fn(new Context(1, RATE * 3, RATE), rng(seed), name, 0, spec).buffer.getChannelData(0);
};

describe('sound: physical synthesis and DSP', { concurrency: true }, () => {
test('formant (PAF and FOF) anchors vowel spectral peaks across octave pitch shifts, morphs diphthongs, and passes blind planted-mix classification', () => {
  const renderFormant = (spec, seed = 1, name = 'vox', at = 0) => {
    const { Context } = fakeAudio();
    const src = formant(new Context(1, RATE * 2, RATE), rng(seed), name, at, spec);
    assert.equal(src.kind, 'bufferSource');
    assert.equal(src.at, at);
    return src.buffer.getChannelData(0);
  };

  // Control: fixed harmonic partials shift their spectral centroid 2x when pitch doubles.
  const harmonicControl = (f0) => {
    const n = Math.round(0.6 * RATE), out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      for (const [r, a] of [[1, 0.2], [5, 1], [9, 0.4]]) out[i] += a * Math.sin((2 * Math.PI * f0 * r * i) / RATE);
    }
    return out;
  };
  const centroid = (x) => {
    let num = 0, den = 0;
    for (let hz = 150; hz <= 3600; hz += 30) {
      const p = bandPower(x, 0.1, 0.5, hz, hz, 50);
      num += hz * p;
      den += p;
    }
    return num / den;
  };
  const ctrlShift = centroid(harmonicControl(220)) / centroid(harmonicControl(110));
  assert.ok(ctrlShift > 1.85, `harmonic control shifts centroid with pitch (${ctrlShift.toFixed(2)}x)`);

  for (const mode of ['paf', 'fof']) {
    const aLow = renderFormant({ pitch: 110, formants: 'a', mode, hold: 0.5, breath: 0, jitter: 0 });
    const aHigh = renderFormant({ pitch: 220, formants: 'a', mode, hold: 0.5, breath: 0, jitter: 0 });
    const fShift = centroid(aHigh) / centroid(aLow);
    assert.ok(fShift > 0.8 && fShift < 1.25, `${mode}: formant centroid stays anchored when pitch doubles (${fShift.toFixed(2)}x vs control ${ctrlShift.toFixed(2)}x)`);

    // Zero DC drift, finite samples, exact peak level, and 80 ms fade to silence.
    const mean = aLow.reduce((s, v) => s + v, 0) / aLow.length;
    assert.ok(Math.abs(mean) < 1e-3, `${mode}: DC mean ${mean}`);
    assert.ok(aLow.every(Number.isFinite));
    assert.equal(aLow[aLow.length - 1], 0);

    // Blind classification across planted shuffled (vowel, pitch) pairs.
    const planted = [];
    for (const v of ['a', 'i', 'u']) {
      for (const pitch of [110, 155, 220]) {
        const pcm = renderFormant({ pitch, formants: v, mode, hold: 0.55, jitter: 0.004, breath: 0.02 }, 7, `${v}-${pitch}`);
        planted.push({ truth: v, pitch, got: blindVowel(pcm) });
      }
    }
    const misses = planted.filter(({ truth, got }) => got !== truth).map((m) => `${m.truth}@${m.pitch}->${m.got}`);
    assert.deepEqual(misses, [], `${mode}: blind vowel classifier misses`);
  }

  // Planted 2-voice simultaneous choir mix: low 'u' (110 Hz) + high 'i' (247 Hz) vs solo 'u'.
  const lowU = renderFormant({ pitch: 110, formants: 'u', mode: 'paf', hold: 0.55, level: 0.5 });
  const highI = renderFormant({ pitch: 247, formants: 'i', mode: 'fof', hold: 0.55, level: 0.5 });
  const duet = Float32Array.from({ length: lowU.length }, (_, i) => lowU[i] + (highI[i] || 0));
  assert.ok(bandPower(duet, 0.15, 0.5, 2100, 2500, 25) > 8 * bandPower(lowU, 0.15, 0.5, 2100, 2500, 25),
    'planted choir duet carries the second voice F2 peak at ~2290 Hz');

  // Diphthong morph 'a' -> 'i' shifts upper formant energy over time.
  const morph = renderFormant({ pitch: 140, formants: 'a', to: 'i', mode: 'paf', attack: 0.03, hold: 0.7, breath: 0 });
  const hiRatio = (t0, t1) => bandPower(morph, t0, t1, 2050, 2550, 25) / bandPower(morph, t0, t1, 650, 1150, 25);
  assert.ok(hiRatio(0.55, 0.72) > 8 * hiRatio(0.05, 0.22), 'a -> i diphthong opens F2 and lowers F1');

  // Determinism, silent shortcut, and validation refusals.
  assert.equal(hashSamples(renderFormant({ pitch: 180, formants: 'e' }, 3, 'v1')), hashSamples(renderFormant({ pitch: 180, formants: 'e' }, 3, 'v1')));
  assert.notEqual(hashSamples(renderFormant({ pitch: 180, formants: 'e' }, 3, 'v1')), hashSamples(renderFormant({ pitch: 180, formants: 'e' }, 4, 'v1')));
  assert.equal(renderFormant({ pitch: 180, velocity: 0 }).reduce((m, v) => Math.max(m, Math.abs(v)), 0), 0);
  for (const [spec, msg] of [
    [null, /formant x: spec must be an object/],
    [{ pitch: 220, mode: 'lpc' }, /formant x: mode must be 'paf' or 'fof'/],
    [{ pitch: 220, formants: 'y' }, /formant x: formants must be one of a, e, i, o, u/],
    [{ pitch: 220, formants: [] }, /formant x: formants must be/],
    [{ pitch: 220, formants: [[600, 80, 1]], to: 'a' }, /formant x: to must have 1 formants/],
    [{ pitch: 220, breath: 2 }, /formant x: breath must be from 0 to 1/],
  ]) assert.throws(() => renderFormant(spec, 1, 'x'), msg);
});

test('bowed and reed waveguides sustain pitched oscillation, obey bow-position and odd-harmonic physics, and separate cleanly from pluck in blind classification', () => {
  const run = (fn, spec, seed = 2, name = 'wg') => {
    const { Context } = fakeAudio();
    return fn(new Context(1, RATE * 3, RATE), rng(seed), name, 0, spec).buffer.getChannelData(0);
  };
  const winRms = (x, t0, t1) => {
    const i0 = Math.round(t0 * RATE), i1 = Math.round(t1 * RATE);
    let s = 0;
    for (let i = i0; i < Math.min(x.length, i1); i++) s += x[i] * x[i];
    return Math.sqrt(s / Math.max(1, i1 - i0));
  };

  // Blind articulation & harmonic-parity classifier (reads raw PCM + f0 only):
  // - pluck falls > 8 dB between [0.2, 0.35] s and [0.65, 0.85] s;
  // - sustained reed suppresses even harmonics relative to odd (even/odd < 0.22);
  // - sustained bowed excites strong even + odd harmonics.
  const blindKind = (x, f0) => {
    const sustainDb = 20 * Math.log10(winRms(x, 0.65, 0.85) / Math.max(1e-9, winRms(x, 0.2, 0.35)));
    if (sustainDb < -8) return 'pluck';
    const odd = toneAmp(x, 0.3, 0.8, f0) + toneAmp(x, 0.3, 0.8, 3 * f0) + toneAmp(x, 0.3, 0.8, 5 * f0);
    const even = toneAmp(x, 0.3, 0.8, 2 * f0) + toneAmp(x, 0.3, 0.8, 4 * f0);
    return even / odd < 0.22 ? 'reed' : 'bowed';
  };

  for (const pitch of [110, 220, 440]) {
    const b = run(bowed, { pitch, attack: 0.08, hold: 0.85, decay: 0.25, body: false });
    const r = run(reed, { pitch, attack: 0.05, hold: 0.88, decay: 0.2 });
    const p = plucked({ pitch, decay: 0.9 }, 2, 'wg').buffer.getChannelData(0);

    for (const [label, x] of [['bowed', b], ['reed', r]]) {
      const cents = 1200 * Math.log2(fundamental(x, Math.round(0.35 * RATE), 4096, pitch) / pitch);
      assert.ok(Math.abs(cents) < 12, `${label} ${pitch} Hz pitch error ${cents.toFixed(2)} cents`);
      const holdDrift = Math.abs(20 * Math.log10(winRms(x, 0.65, 0.85) / winRms(x, 0.25, 0.45)));
      assert.ok(holdDrift < 2.5, `${label} ${pitch} Hz sustains flat during hold (drift ${holdDrift.toFixed(2)} dB)`);
      const tailDrop = 20 * Math.log10(winRms(x, 1.12, 1.18) / winRms(x, 0.65, 0.85));
      assert.ok(tailDrop < -25, `${label} ${pitch} Hz decays cleanly on release (${tailDrop.toFixed(1)} dB)`);
      const mean = x.reduce((s, v) => s + v, 0) / x.length;
      assert.ok(Math.abs(mean) < 1e-3, `${label} DC mean ${mean}`);
      assert.equal(x[x.length - 1], 0);
    }

    // Bore-filtered noise could pass the checks above; a blown reed is periodic and as loud as its start.
    for (const [label, x] of [['bowed', b], ['reed', r]]) {
      const lag = Math.round(RATE / pitch), i0 = Math.round(0.4 * RATE), N = Math.round(0.3 * RATE);
      let c = 0, e1 = 0, e2 = 0;
      for (let i = i0; i < i0 + N; i++) { c += x[i] * x[i + lag]; e1 += x[i] * x[i]; e2 += x[i + lag] * x[i + lag]; }
      assert.ok(c / Math.sqrt(e1 * e2) > 0.9, `${label} ${pitch} Hz repeats each period during the hold (${(c / Math.sqrt(e1 * e2)).toFixed(3)})`);
      let peak = 0;
      for (let t = 0; t < 0.9; t += 0.025) peak = Math.max(peak, winRms(x, t, t + 0.05));
      assert.ok(winRms(x, 0.3, 0.85) > peak / 2, `${label} ${pitch} Hz hold within 6 dB of its loudest moment`);
    }

    assert.equal(blindKind(b, pitch), 'bowed', `blind classifier on bowed ${pitch} Hz`);
    assert.equal(blindKind(r, pitch), 'reed', `blind classifier on reed ${pitch} Hz`);
    assert.equal(blindKind(p, pitch), 'pluck', `blind classifier on pluck ${pitch} Hz`);
  }

  // Bowed string node law: bowing at beta = 1/5 suppresses the 5th harmonic relative to beta = 0.12.
  const bNear = run(bowed, { pitch: 200, hold: 0.7, position: 0.12, body: false });
  const bFifth = run(bowed, { pitch: 200, hold: 0.7, position: 0.2, body: false });
  const h5Share = (x) => toneAmp(x, 0.25, 0.65, 1000) / toneAmp(x, 0.25, 0.65, 200);
  assert.ok(h5Share(bNear) > 2.5 * h5Share(bFifth), `beta=0.2 suppresses H5: ${h5Share(bFifth).toFixed(4)} vs ${h5Share(bNear).toFixed(4)}`);

  assert.equal(hashSamples(run(bowed, { pitch: 220 }, 5, 's')), hashSamples(run(bowed, { pitch: 220 }, 5, 's')));
  assert.equal(hashSamples(run(reed, { pitch: 220 }, 5, 's')), hashSamples(run(reed, { pitch: 220 }, 5, 's')));
  assert.throws(() => run(bowed, { pitch: 220, position: 0.8 }), /bowed wg: position must be/);
  assert.throws(() => run(bowed, { pitch: 220, body: 'wood' }), /bowed wg: body must be true or false/);
  assert.throws(() => run(reed, { pitch: 220, stiffness: 2 }), /reed wg: stiffness must be from 0 to 1/);
});

test('reed self-oscillates with no breath noise: the hold sustains within 6 dB of the note and sounds its pitch within 1%', () => {
  for (const sr of [44100, 48000]) {
    for (const pitch of [110, 220, 440, 880]) {
      for (const stiffness of [0, 0.5, 1]) {
        const { Context } = fakeAudio();
        const x = reed(new Context(1, sr * 3, sr), rng(2), 'blown', 0, { pitch, attack: 0.05, hold: 0.88, decay: 0.2, breath: 0, stiffness }).buffer.getChannelData(0);
        const rms = (t0, t1) => {
          let s = 0;
          const i0 = Math.round(t0 * sr), i1 = Math.round(t1 * sr);
          for (let i = i0; i < i1; i++) s += x[i] * x[i];
          return Math.sqrt(s / (i1 - i0));
        };
        let peak = 0;
        for (let t = 0; t < 0.9; t += 0.025) peak = Math.max(peak, rms(t, t + 0.05));
        const holdDb = 20 * Math.log10(rms(0.3, 0.85) / peak);
        const at = `${sr} Hz, ${pitch} Hz, stiffness ${stiffness}`;
        assert.ok(holdDb > -6, `${at}: hold ${holdDb.toFixed(1)} dB under the loudest moment`);
        const from = Math.round(0.4 * sr), len = 4096;
        const r = (lag) => { let s = 0; for (let i = from; i < from + len; i++) s += x[i] * x[i + lag]; return s; };
        let best = 0, top = -Infinity;
        for (let lag = Math.floor((sr / pitch) * 0.8); lag <= Math.ceil((sr / pitch) * 1.25); lag++) {
          const v = r(lag);
          if (v > top) [best, top] = [lag, v];
        }
        const [a, c] = [r(best - 1), r(best + 1)];
        const hz = sr / (best + (0.5 * (a - c)) / (a - 2 * top + c));
        assert.ok(Math.abs(hz / pitch - 1) < 0.01, `${at}: sounds ${hz.toFixed(2)} Hz`);
      }
    }
  }
});

test('bowed slips once per written period at every pitch, bow setting, envelope and seed, so no note sounds its octave', () => {
  const cases = [];
  // The defaults, then attack 0.1 and decay 0.3, on many seeds: 293.7 to 587 Hz sounded an octave high on them all.
  for (const pitch of [196, 261.6, 293.7, 392, 587, 784]) {
    for (let seed = 1; seed <= 12; seed++) cases.push([{ pitch, ...(seed % 2 ? {} : { attack: 0.1, decay: 0.3 }) }, seed]);
  }
  for (const pitch of [65.4, 98, 233.1, 415.3, 1046.5]) {
    for (const extra of [{ velocity: 0.1 }, { velocity: 0.5 }, { pressure: 0.05 }, { pressure: 1 }, { attack: 0.01 }, { attack: 0.4 },
      { decay: 0.05 }, { decay: 4 }, { rosin: 0.2 }, { bend: [[0, -700], [0.15, 0]] }]) cases.push([{ pitch, ...extra }, 21]);
    for (const position of [0.05, 0.07, 0.1, 0.2, 0.27, 0.29, 0.333, 0.4, 0.44, 0.48]) cases.push([{ pitch, position, pressure: position * 2 }, 22]);
  }
  const wrong = [];
  for (const [spec, seed] of cases) {
    const x = sung(bowed, { body: false, ...spec }, seed), { pitch, attack = 0.08 } = spec;
    for (const from of [attack + 0.1, attack + 0.36]) {
      const half = halfPeriod(x, pitch, from), h = [];
      for (let k = 1; k <= 8; k++) h.push(toneAmp(x, from, from + Math.round(0.1 * pitch) / pitch, pitch * k));
      if (!(half < 0.3 && h[0] >= Math.max(...h))) wrong.push(`${JSON.stringify(spec)} seed ${seed} at ${from.toFixed(2)} s: half-period ${half.toFixed(2)}, harmonic ${h.indexOf(Math.max(...h)) + 1} strongest`);
    }
  }
  assert.equal(wrong.length, 0, `${wrong.length} of ${cases.length * 2} readings are off the written period:\n${wrong.slice(0, 8).join('\n')}`);
});

test('bowed keeps its sustained tone whatever its decay, and is brighter as the bow nears the bridge', () => {
  const ratio = (x, pitch, n) => 20 * Math.log10(toneAmp(x, 0.3, 0.5, n * pitch) / toneAmp(x, 0.3, 0.5, pitch));
  for (const [pitch, position] of [[98, 0.07], [98, 0.13], [392, 0.13]]) {
    const [short, long] = [0.3, 0.4].map((decay) => ratio(sung(bowed, { pitch, position, decay }, 3), pitch, 7));
    assert.ok(Math.abs(short - long) < 0.1, `${pitch} Hz at ${position}: harmonic 7 against 1 is ${short.toFixed(1)} dB at decay 0.3 and ${long.toFixed(1)} dB at 0.4`);
  }
  const bright = [0.05, 0.07, 0.1, 0.13].map((position) => ratio(sung(bowed, { pitch: 98, position, body: false }, 3), 98, 4));
  for (let k = 1; k < bright.length; k++) assert.ok(bright[k - 1] > bright[k] + 0.5, `harmonic 4 against 1, bridge outwards: ${bright.map((v) => v.toFixed(1)).join(', ')} dB`);
});

test('reed speaks within its attack and on its fundamental at every pitch, setting and seed', () => {
  const wrong = [];
  const check = (spec, seed) => {
    const x = sung(reed, { attack: 0.06, hold: 0.8, ...spec }, seed), { pitch, attack = 0.06 } = spec;
    const level = (from, to) => Math.sqrt(x.subarray(Math.round(from * RATE), Math.round(to * RATE)).reduce((s, v) => s + v * v, 0) / Math.round((to - from) * RATE));
    const held = level(0.6, 0.8);
    let at = 0;
    while (at < 0.5 && level(at, at + 0.01) < held * 10 ** (-3 / 20)) at += 0.01;
    const third = [attack + 0.02, 0.5].map((from) => {
      const to = from + Math.round(0.12 * pitch) / pitch;
      return 20 * Math.log10(toneAmp(x, from, to, 3 * pitch) / toneAmp(x, from, to, pitch));
    });
    if (at > attack || third.some((v) => v > -6)) wrong.push(`${JSON.stringify(spec)} seed ${seed}: speaks at ${at.toFixed(2)} s, harmonic 3 at ${third.map((v) => v.toFixed(1)).join(' and ')} dB`);
  };
  for (const pitch of [110, 146.8, 220, 440]) for (let seed = 1; seed <= 20; seed++) check({ pitch }, seed);
  for (const pitch of [65.4, 123.5, 311.1, 932.3]) {
    for (const extra of [{ breath: 0 }, { breath: 0.3 }, { stiffness: 0 }, { stiffness: 1 }, { velocity: 0.1 }, { velocity: 0.5 }, { attack: 0.02 }, { attack: 0.2 }, { bend: [[0, -200], [0.1, 0]] }]) check({ pitch, ...extra }, 31);
  }
  assert.equal(wrong.length, 0, `${wrong.length} notes speak late or off their fundamental:\n${wrong.slice(0, 8).join('\n')}`);
});

test('friction stick-slip cadence tracks speed, bubble obeys Minnaert 3260/r and upward chirp, and blind detectors recover planted foley mixes', () => {
  const make = (fn, spec, seed = 3, name = 'fx') => {
    const { Context } = fakeAudio();
    return fn(new Context(1, RATE * 3, RATE), rng(seed), name, 0, spec).buffer.getChannelData(0);
  };

  // Stick-slip: zero speed produces silence; higher speed produces proportionally denser slip peaks.
  assert.equal(make(friction, { length: 0.5, speed: 0 }).reduce((m, v) => Math.max(m, Math.abs(v)), 0), 0);
  const countEnvelopePeaks = (x, t0, t1) => {
    const win = Math.round(0.002 * RATE);
    const env = [];
    for (let i = Math.round(t0 * RATE); i + win <= Math.round(t1 * RATE); i += win) {
      let p = 0;
      for (let k = 0; k < win; k++) p = Math.max(p, Math.abs(x[i + k]));
      env.push(p);
    }
    const maxP = Math.max(...env, 1e-9);
    let peaks = 0;
    for (let i = 1; i < env.length - 1; i++) {
      if (env[i] > 0.2 * maxP && env[i] > env[i - 1] && env[i] >= env[i + 1]) peaks++;
    }
    return peaks;
  };
  const slowCreak = make(friction, { length: 1.5, speed: 0.12, rough: 0.05, stiffness: 60, modes: [[1100, 0.006, 1]] });
  const fastCreak = make(friction, { length: 1.5, speed: 0.75, rough: 0.05, stiffness: 60, modes: [[1100, 0.006, 1]] });
  assert.ok(countEnvelopePeaks(fastCreak, 0.1, 1.3) > 3 * countEnvelopePeaks(slowCreak, 0.1, 1.3),
    `stick-slip rate grows with speed: ${countEnvelopePeaks(fastCreak, 0.1, 1.3)} vs ${countEnvelopePeaks(slowCreak, 0.1, 1.3)}`);
  assert.ok(bandPower(slowCreak, 0.1, 1.3, 1000, 1200, 25) > 15 * bandPower(slowCreak, 0.1, 1.3, 2400, 2800, 25),
    'stick-slip rings at its declared modal frequencies');

  // Minnaert law: f0 = 3260 / radius_mm, faster damping on smaller bubbles, upward Laplace chirp.
  const decaySpan = (x) => {
    let peak = 0;
    for (const v of x) peak = Math.max(peak, Math.abs(v));
    let last = 0;
    for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) > peak * 0.01) last = i;
    return last / RATE;
  };
  for (const rMm of [1, 2, 4]) {
    const b = make(bubble, { radius: rMm, rise: 0 });
    const expectedHz = 3260 / rMm;
    const estHz = fundamental(b, Math.round(0.001 * RATE), Math.min(512, Math.floor(b.length / 3)), expectedHz);
    assert.ok(Math.abs(estHz - expectedHz) / expectedHz < 0.03, `r=${rMm} mm: ${estHz.toFixed(1)} Hz vs Minnaert ${expectedHz} Hz`);
  }
  assert.ok(decaySpan(make(bubble, { radius: 1, rise: 0 })) < 0.4 * decaySpan(make(bubble, { radius: 4, rise: 0 })),
    'smaller bubbles damp faster than larger ones');

  const chirped = make(bubble, { radius: 3, rise: 0.3 });
  const fEarly = fundamental(chirped, Math.round(0.001 * RATE), 256, 1087);
  const fLate = fundamental(chirped, Math.round(0.018 * RATE), 256, 1300);
  assert.ok(fLate > 1.08 * fEarly, `rising bubble chirps upward: ${fEarly.toFixed(1)} -> ${fLate.toFixed(1)} Hz`);

  // Planted foley scene: friction [0.1..0.6 s], silent pause [0.65..0.95 s], planted 2 mm bubble at 1.05 s.
  const sceneFriction = make(friction, {
    length: 1.5, speed: [[0, 0.6], [0.55, 0.6], [0.56, 0], [1.5, 0]],
    modes: [[650, 0.01, 1]], level: 0.6,
  });
  const pop = make(bubble, { radius: 2, rise: 0.2, level: 0.8 });
  const foleyMix = new Float32Array(Math.round(1.5 * RATE));
  foleyMix.set(sceneFriction.subarray(0, foleyMix.length));
  const popStart = Math.round(1.05 * RATE);
  for (let i = 0; i < pop.length && popStart + i < foleyMix.length; i++) foleyMix[popStart + i] += pop[i];
  assert.ok(bandPower(foleyMix, 0.1, 0.5, 580, 720, 20) > 50 * bandPower(foleyMix, 0.7, 0.95, 580, 720, 20),
    'friction stops cleanly when speed reaches 0');
  assert.ok(bandPower(foleyMix, 1.05, 1.1, 1550, 1950, 25) > 50 * bandPower(foleyMix, 0.7, 0.95, 1550, 1950, 25),
    'blind band detector locates the planted 2 mm bubble onset in the mix');

  // Stream mode with rate curve.
  const stream = make(bubble, { length: 1.6, rate: [[0, 5], [1.6, 120]], radius: [1, 4], level: 0.5 });
  assert.equal(stream[stream.length - 1], 0);

  // A stream fills its whole length, even when its largest bubble rings longer than it.
  const energy = (x, a, b) => { let s = 0; for (let i = Math.round(a * RATE); i < Math.round(b * RATE); i++) s += x[i] * x[i]; return s; };
  for (const spec of [{ length: 1, rate: 50, radius: [0.8, 25] }, { length: 0.2, rate: 50 }]) {
    const x = make(bubble, spec);
    const half = spec.length / 2;
    assert.ok(energy(x, half, spec.length) > 0.05 * energy(x, 0, half), `${JSON.stringify(spec)} sounds in both halves`);
  }
  // A rate curve's bubbles fall where the curve says: none before it rises at 0.8 s, and on to the end.
  const late = make(bubble, { length: 1, rate: [[0, 0], [0.8, 0], [1, 200]], radius: [1, 3] });
  assert.equal(energy(late, 0, 0.79), 0);
  assert.ok(energy(late, 0.9, 0.98) > 0.2 * energy(late, 0.8, 0.9), 'late bubbles reach the end of the curve');

  // Slips push one way, yet the friction output carries no DC.
  for (const spec of [{ length: 1, speed: 1 }, { length: 1, speed: 1, pressure: 1, stiffness: 5000 }]) {
    const x = make(friction, spec);
    let s = 0, e = 0;
    for (const v of x) { s += v; e += v * v; }
    const share = Math.abs(s / x.length) / Math.sqrt(e / x.length);
    assert.ok(share < 0.02, `friction ${JSON.stringify(spec)} mean/rms ${share.toFixed(4)}`);
  }
  // A slip in the last samples is cut short, not inflated: the loudest sample is not at the end.
  for (const length of [1, 1.001, 1.002, 1.005]) {
    const x = make(friction, { length, speed: 1, pressure: 1, stiffness: 5000 }, 2);
    let p = 0;
    for (const v of x) p = Math.max(p, Math.abs(v));
    assert.ok(p > 0.999, `friction length ${length} peaks at its level before the closing fade, got ${p}`);
  }
  assert.throws(() => make(bubble, { length: 1 }), /bubble fx: rate is required when length is given/);
  assert.throws(() => make(bubble, { radius: 0.05 }), /bubble fx: radius must be millimetres/);
  assert.throws(() => make(friction, { length: 1, speed: 2 }), /friction fx: speed must be from 0 to 1/);
});

test('reverb combines 8-channel unitary Hadamard FDN and filtered velvet noise, and couples depth z monotonically for blind depth ranking', () => {
  const makeRev = (opts, seed = 1, name = 'hall') => {
    const { Context } = fakeAudio();
    const conv = reverb(new Context(2, RATE * 4, RATE), rng(seed), name, opts);
    assert.equal(conv.kind, 'convolver');
    assert.equal(conv.normalize, false, 'physical calibration keeps normalize off');
    return conv.buffer;
  };

  const ir = makeRev({ size: 1.6, predelay: 0.024, bright: 7500, dark: 900, z: 0 });
  const [left, right] = [ir.getChannelData(0), ir.getChannelData(1)];
  assert.ok(left.subarray(0, Math.round(0.024 * RATE)).every((v) => v === 0), 'silent before predelay at z=0');
  assert.equal(left[left.length - 1], 0);
  assert.equal(hashSamples(left), hashSamples(makeRev({ size: 1.6, predelay: 0.024, bright: 7500, dark: 900, z: 0 }).getChannelData(0)));
  assert.notEqual(hashSamples(left), hashSamples(makeRev({ size: 1.6, predelay: 0.024, bright: 7500, dark: 900, z: 0 }, 2).getChannelData(0)));

  // Stereo decorrelation & Jot RT60 decay slope (~ -15 dB per quarter of `size` in late FDN tail).
  let lr = 0, ll = 0, rr = 0;
  for (let i = Math.round(0.12 * RATE); i < left.length - Math.round(0.1 * RATE); i++) {
    lr += left[i] * right[i]; ll += left[i] * left[i]; rr += right[i] * right[i];
  }
  assert.ok(Math.abs(lr / Math.sqrt(ll * rr)) < 0.2, 'Hadamard stereo readout is decorrelated');
  const tailSlopeDb = 20 * Math.log10(rmsAt(left, 1.2) / rmsAt(left, 0.8));
  assert.ok(Math.abs(tailSlopeDb + 15) < 3, `late FDN decays ~15 dB per quarter of size, got ${tailSlopeDb.toFixed(2)} dB`);

  // Late FDN echo density is far smoother (lower kurtosis) than the sparse early velvet cluster.
  const kurtosis = (a, t0, t1) => {
    const sub = a.subarray(Math.round(t0 * RATE), Math.round(t1 * RATE));
    const m2 = sub.reduce((s, v) => s + v * v, 0) / sub.length;
    const m4 = sub.reduce((s, v) => s + v ** 4, 0) / sub.length;
    return m4 / (m2 * m2);
  };
  assert.ok(kurtosis(left, 0.5, 1.0) < kurtosis(left, 0.025, 0.075), 'FDN densifies sparse early velvet reflections into a smooth diffuse tail');

  // Convolve a short dry transient-plus-formant source with depth-staged IRs at z = [0, 0.35, 0.7, 1.0].
  const dryLen = Math.round(0.08 * RATE);
  const drySrc = new Float64Array(dryLen);
  const { Context: DryCtx } = fakeAudio();
  const dryVox = impact(new DryCtx(1, RATE, RATE), rng(9), 'clue', 0, {
    modes: [[500, 0.035, 1], [1500, 0.03, 0.9], [4500, 0.025, 0.9]], contact: 0.0002, rough: 0.2,
  }).buffer.getChannelData(0);
  for (let i = 0; i < Math.min(dryLen, dryVox.length); i++) drySrc[i] = dryVox[i];

  const convolveShort = (src, h, outLen) => {
    const out = new Float64Array(outLen);
    for (let i = 0; i < src.length; i++) {
      const s = src[i];
      if (s === 0) continue;
      const lim = Math.min(h.length, outLen - i);
      for (let m = 0; m < lim; m++) out[i + m] += s * h[m];
    }
    return out;
  };

  const depths = [0, 0.35, 0.7, 1];
  const renders = depths.map((z) => {
    const wetBuf = makeRev({ size: 1.4, predelay: 0.032, z, dry: false });
    const stagedBuf = makeRev({ size: 1.4, predelay: 0.032, z, dry: true });
    const wetL = wetBuf.getChannelData(0);
    const firstNonZero = wetL.findIndex((v) => Math.abs(v) > 0);
    const pcm = convolveShort(drySrc, stagedBuf.getChannelData(0), Math.round(0.9 * RATE));
    // Measure DRR (0..8 ms pre-reflection direct arrival vs 40..700 ms reverberant field) and direct air brightness.
    let eDir = 0, eRev = 0;
    for (let i = 0; i < Math.round(0.008 * RATE); i++) eDir += pcm[i] * pcm[i];
    for (let i = Math.round(0.04 * RATE); i < Math.round(0.7 * RATE); i++) eRev += pcm[i] * pcm[i];
    const drrDb = 10 * Math.log10(eDir / eRev);
    const airBright = bandPower(pcm, 0, 0.007, 3800, 5200) / bandPower(pcm, 0, 0.007, 400, 700);
    return { z, firstNonZero, drrDb, airBright, pcm };
  });

  for (let k = 1; k < renders.length; k++) {
    assert.ok(renders[k].firstNonZero < renders[k - 1].firstNonZero,
      `ITDG predelay shrinks monotonically with depth z (${renders[k - 1].firstNonZero} -> ${renders[k].firstNonZero})`);
    assert.ok(renders[k].drrDb < renders[k - 1].drrDb,
      `DRR falls monotonically with depth z (${renders[k - 1].drrDb.toFixed(2)} -> ${renders[k].drrDb.toFixed(2)} dB)`);
    assert.ok(renders[k].airBright < renders[k - 1].airBright,
      `direct air brightness darkens monotonically with depth z (${renders[k - 1].airBright.toFixed(4)} -> ${renders[k].airBright.toFixed(4)})`);
  }
  assert.ok(renders[0].drrDb - renders[3].drrDb > 14, `DRR spans ${(renders[0].drrDb - renders[3].drrDb).toFixed(1)} dB across z=0..1`);

  // Blind depth ranking on shuffled convolved waveforms alone.
  const shuffled = [renders[2], renders[0], renders[3], renders[1]].map(({ z, pcm }) => ({ z, pcm }));
  const blindScore = (pcm) => {
    let eEarly = 0, eLate = 0;
    for (let i = 0; i < Math.round(0.008 * RATE); i++) eEarly += pcm[i] * pcm[i];
    for (let i = 0; i < Math.round(0.7 * RATE); i++) if (i >= Math.round(0.04 * RATE)) eLate += pcm[i] * pcm[i];
    return eLate / eEarly;
  };
  const recovered = [...shuffled].sort((a, b) => blindScore(a.pcm) - blindScore(b.pcm)).map((r) => r.z);
  assert.deepEqual(recovered, [0, 0.35, 0.7, 1], 'blind listener recovers exact depth order from waveform alone');

  assert.throws(() => makeRev({ z: -0.1 }), /reverb hall: z must be depth from 0 to 1/);
  assert.throws(() => makeRev({ z: 1.2 }), /reverb hall: z must be depth from 0 to 1/);
  assert.throws(() => makeRev({ dry: 1 }), /reverb hall: dry must be true or false/);
  assert.throws(() => makeRev({ density: 50 }), /reverb hall: density must be pulses a second from 200 to 10000/);
});

test('reverb sits level with room at size 1.8 and holds its low-mids whatever bright, dark and size are', () => {
  const { Context } = fakeAudio();
  // What the browser plays: a normalizing convolver's impulse scaled as Chromium scales it.
  const played = (conv, sr = RATE) => {
    const buf = conv.buffer, chs = [0, 1].map((c) => buf.getChannelData(c));
    let p = 0;
    for (const x of chs) for (const v of x) p += v * v;
    const scale = conv.normalize ? (10 ** (-58 / 20) * (44100 / sr)) / Math.max(0.000125, Math.sqrt(p / (2 * buf.length))) : 1;
    return chs.map((x) => Float64Array.from(x, (v) => v * scale));
  };
  // Energy through a 0 dB-peak band-pass at `hz`, in dB, averaged over channels.
  const bandDb = (chs, hz, sr = RATE) => {
    const w = (2 * Math.PI * hz) / sr, alpha = Math.sin(w) / 1.4, a0 = 1 + alpha;
    const b0 = alpha / a0, a1 = (-2 * Math.cos(w)) / a0, a2 = (1 - alpha) / a0;
    let e = 0;
    for (const x of chs) {
      let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
      for (const v of x) { const y = b0 * (v - x2) - a1 * y1 - a2 * y2; x2 = x1; x1 = v; y2 = y1; y1 = y; e += y * y; }
    }
    return 10 * Math.log10(e / chs.length);
  };
  // Heard gain over [loHz, hiHz] in dB: mean DFT magnitude |H(f)| across bins and channels.
  const dftGainDb = (chs, sr, loHz = 250, hiHz = 550, startIdx = 0) => {
    let N = 1;
    while (N < chs[0].length) N <<= 1;
    const re = new Float64Array(N), im = new Float64Array(N);
    const k0 = Math.ceil((loHz * N) / sr), k1 = Math.floor((hiHz * N) / sr);
    const bits = Math.round(Math.log2(N));
    let magSum = 0, count = 0;
    for (const x of chs) {
      re.fill(0); im.fill(0);
      for (let i = startIdx; i < x.length; i++) re[i] = x[i];
      for (let i = 0; i < N; i++) {
        let j = 0, m = i;
        for (let b = 0; b < bits; b++) { j = (j << 1) | (m & 1); m >>= 1; }
        if (j > i) { const t = re[i]; re[i] = re[j]; re[j] = t; }
      }
      for (let len = 2; len <= N; len <<= 1) {
        const half = len >> 1, ang = (-2 * Math.PI) / len, wR = Math.cos(ang), wI = Math.sin(ang);
        for (let i = 0; i < N; i += len) {
          let uR = 1, uI = 0;
          for (let j = 0; j < half; j++) {
            const a = i + j, b = a + half;
            const tR = uR * re[b] - uI * im[b], tI = uR * im[b] + uI * re[b];
            re[b] = re[a] - tR; im[b] = im[a] - tI; re[a] += tR; im[a] += tI;
            const nR = uR * wR - uI * wI; uI = uR * wI + uI * wR; uR = nR;
          }
        }
      }
      for (let k = k0; k <= k1; k++) { magSum += Math.hypot(re[k], im[k]); count++; }
    }
    return 20 * Math.log10(magSum / count);
  };
  const make = (f, opts, seed = 1, name = 'hall', sr = RATE) => played(f(new Context(2, sr, sr), rng(seed), name, opts), sr);
  const fixed = (v) => v.toFixed(2);
  const seeds = [[1, 'hall'], [2, 'room'], [7, 'a']];

  // Heard gain over 250-550 Hz across 44.1, 48 and 96 kHz: room() holds flat
  // across sample rates while reverb() rises ~3 dB from 48 to 96 kHz;
  // room grows louder with size, size 0.45 about 9 dB under size 4.
  const meanGain = (f, opts, sr, startIdx = 0) => seeds.reduce((s, [seed, name]) => s
    + dftGainDb(make(f, opts, seed, name, sr), sr, 250, 550, startIdx), 0) / seeds.length;
  const roomRef = meanGain(room, {}, RATE);
  const revRef = meanGain(reverb, {}, RATE);
  for (const sr of [44100, 96000]) {
    const roomShift = meanGain(room, {}, sr) - roomRef;
    assert.ok(Math.abs(roomShift) < 0.8, `room heard gain at ${sr} Hz moves ${fixed(roomShift)} dB from 48 kHz`);
  }
  const rev44 = meanGain(reverb, {}, 44100) - revRef;
  assert.ok(Math.abs(rev44 - 10 * Math.log10(44100 / RATE)) < 0.5,
    `reverb heard gain at 44.1 kHz moves ${fixed(rev44)} dB from 48 kHz`);
  const rev96 = meanGain(reverb, {}, 96000) - revRef;
  assert.ok(rev96 > 2.5 && rev96 < 3.3, `reverb heard gain at 96 kHz rises ${fixed(rev96)} dB from 48 kHz`);
  const roomGrow = bandDb(make(room, { size: 4 }), 400) - bandDb(make(room, { size: 0.45 }), 400);
  assert.ok(roomGrow > 8 && roomGrow < 11, `room size 4 plays ${fixed(roomGrow)} dB over size 0.45`);

  // 100% wet, averaged over seeds, within 1 dB of room() at the same size, in the low-mids and the mids.
  for (const hz of [400, 1500]) {
    const gap = seeds.reduce((s, [seed, name]) => s + bandDb(make(reverb, { size: 1.8 }, seed, name), hz)
      - bandDb(make(room, { size: 1.8 }, seed, name), hz), 0) / seeds.length;
    assert.ok(Math.abs(gap) < 1, `reverb wet sits ${fixed(gap)} dB from room wet at ${hz} Hz`);
  }

  // Low-mids within 1 dB across bright, dark and size; bright and dark still take the highs.
  const spaces = { defaults: {}, dark350: { dark: 350 }, dark4500: { dark: 4500 }, warm: { size: 2, bright: 2800, dark: 350 },
    lit: { size: 2, bright: 12000, dark: 4500 }, small: { size: 0.45, predelay: 0.008 }, hall: { size: 4, predelay: 0.045 } };
  const low = Object.entries(spaces).map(([k, o]) => [k, bandDb(make(reverb, o), 400)]);
  const lows = low.map(([, v]) => v);
  assert.ok(Math.max(...lows) - Math.min(...lows) < 1, `low-mids across spaces: ${low.map(([k, v]) => `${k} ${fixed(v)}`).join(', ')}`);
  const highs = ['warm', 'lit', 'dark350', 'dark4500'].map((k) => bandDb(make(reverb, spaces[k]), 4000));
  assert.ok(highs[1] - highs[0] > 3, `bright 12000 keeps ${fixed(highs[1] - highs[0])} dB more at 4 kHz than bright 2800`);
  assert.ok(highs[3] - highs[2] > 0.5, `dark 4500 keeps ${fixed(highs[3] - highs[2])} dB more at 4 kHz than dark 350`);

  // At 48 kHz with dry: true the wet tail sits 9 to 11.5 dB under the direct arrival,
  // while its heard gain against the 0 dB direct arrival rises ~3 dB from 48 to 96 kHz.
  const staged = make(reverb, { dry: true });
  let wet = 0;
  for (const x of staged) for (let i = 1; i < x.length; i++) wet += x[i] * x[i];
  const wetDb = 10 * Math.log10(wet / 2);
  assert.ok(wetDb < -9 && wetDb > -11.5, `wet energy at 48 kHz ${fixed(wetDb)} dB against the direct arrival`);
  const stagedWetShift = meanGain(reverb, { dry: true }, 96000, 1) - meanGain(reverb, { dry: true }, RATE, 1);
  assert.ok(stagedWetShift > 2.5 && stagedWetShift < 3.3,
    `reverb dry:true wet heard gain rises ${fixed(stagedWetShift)} dB from 48 to 96 kHz against direct arrival`);

  // level scales the whole wet linearly, as a foley send does.
  const halfDb = bandDb(make(reverb, { level: 0.5 }), 400) - bandDb(make(reverb, {}), 400);
  assert.ok(Math.abs(halfDb + 6.0206) < 0.01, `level 0.5 moves the wet ${halfDb.toFixed(4)} dB`);
});

test('modes and impact hardness: material decay follows td/f, Gaussian contact eliminates raised-cosine spectral nulls and adds chatter above 0.7, and sub+drive preserve weight above 400 Hz', () => {
  const { modes, impact } = require('../core/sound.js');
  const render = (spec, seed = 1, name = 'hit') => {
    const { Context } = fakeAudio();
    return impact(new Context(1, RATE * 3, RATE), rng(seed), name, 0, spec).buffer.getChannelData(0);
  };

  // 1. Material decay td/f ordering (rubber < wood < glass < steel) and 1/f scaling.
  const mats = ['rubber', 'wood', 'glass', 'steel'].map((material) => modes(300, { material, count: 4 }));
  for (let i = 1; i < mats.length; i++) {
    assert.ok(mats[i][0][1] > mats[i - 1][0][1], `material RT60 increases: ${mats[i - 1][0][1]} -> ${mats[i][0][1]}`);
  }
  const wood = modes(250, { material: 'wood', shape: 'bar', count: 3 });
  assert.ok(Math.abs(wood[1][0] / wood[0][0] - 25 / 9) < 1e-6, 'Euler-Bernoulli free-bar second mode ratio 25/9');
  assert.ok(Math.abs((wood[0][1] * wood[0][0]) - (wood[1][1] * wood[1][0])) < 1e-6, 'decay * frequency is invariant (td/f)');
  const skin = modes(140, { material: 'rubber', shape: 'membrane', count: 3 });
  assert.ok(Math.abs(skin[1][0] / skin[0][0] - 3.83171 / 2.40483) < 1e-3, 'circular membrane Bessel ratio j_11 / j_01');

  // 2. Prediction vs raised-cosine control: raised-cosine contact=0.002 has a spectral zero at 1000 Hz,
  // dropping a mode there >25 dB below 750 Hz; Gaussian hardness=0.35 has zero nulls (<6 dB local step).
  const rcNull = render({ modes: [[750, 0.25, 1], [1000, 0.25, 1]], contact: 0.002, rough: 0 });
  const rcDropDb = 20 * Math.log10(toneAmp(rcNull, 0.01, 0.15, 750) / Math.max(1e-12, toneAmp(rcNull, 0.01, 0.15, 1000)));
  assert.ok(rcDropDb > 25, `raised-cosine control has a deep spectral null at 1/contact (${rcDropDb.toFixed(1)} dB)`);

  const gauss = render({ modes: [[750, 0.25, 1], [1000, 0.25, 1]], hardness: 0.35, rough: 0 });
  const gaussDropDb = Math.abs(20 * Math.log10(toneAmp(gauss, 0.01, 0.15, 750) / Math.max(1e-12, toneAmp(gauss, 0.01, 0.15, 1000))));
  assert.ok(gaussDropDb < 6, `Gaussian hardness pulse eliminates the spectral null (${gaussDropDb.toFixed(2)} dB vs ${rcDropDb.toFixed(1)} dB)`);

  // Brightness rises monotonically with hardness across [0.15, 0.5, 0.85], and hardness > 0.7 adds micro-collision chatter.
  const probeModes = [[320, 0.3, 1], [900, 0.2, 0.8], [3200, 0.12, 0.6]];
  const brightness = [0.15, 0.5, 0.85].map((hardness) => {
    const x = render({ modes: probeModes, hardness, rough: 0 });
    return toneAmp(x, 0.01, 0.1, 3200) / toneAmp(x, 0.01, 0.1, 320);
  });
  assert.ok(brightness[0] < brightness[1] && brightness[1] < brightness[2], `monotonic brightness with hardness: ${brightness}`);

  // Micro-collision chatter test: on a low 90 Hz mode, hardness=0.9 injects secondary impulses in [3..14 ms] that re-excite >2 kHz energy.
  const noChatter = render({ modes: [[90, 0.2, 1], [4200, 0.002, 0.5]], hardness: 0.69, rough: 0 });
  const withChatter = render({ modes: [[90, 0.2, 1], [4200, 0.002, 0.5]], hardness: 0.95, rough: 0 });
  assert.ok(bandPower(withChatter, 0.006, 0.015, 3600, 4800) > 4 * bandPower(noChatter, 0.006, 0.015, 3600, 4800),
    'hardness > 0.7 adds van den Doel 15 ms micro-collision chatter');

  // 3. Sub-bass thump + 4x-oversampled tanh drive: small-speaker (>= 400 Hz) survival rises >20 dB over undriven sub.
  const cleanSub = render({ pitch: 75, material: 'rubber', count: 1, hardness: 0.1, sub: 0.8, drive: 0, rough: 0 });
  const drivenSub = render({ pitch: 75, material: 'rubber', count: 1, hardness: 0.1, sub: 0.8, drive: 0.75, rough: 0 });
  const phoneShareDb = (x) => 10 * Math.log10(bandPower(x, 0.005, 0.18, 400, 3200) / bandPower(x, 0.005, 0.18, 45, 3200));
  assert.ok(phoneShareDb(drivenSub) > phoneShareDb(cleanSub) + 15,
    `oversampled drive lifts >=400 Hz small-speaker harmonics (${phoneShareDb(cleanSub).toFixed(1)} -> ${phoneShareDb(drivenSub).toFixed(1)} dB)`);

  assert.throws(() => modes(0), /modes: pitch must be/);
  assert.throws(() => modes(220, { material: 'plastic' }), /modes: material must be/);
  assert.throws(() => render({ modes: probeModes, hardness: 1.5 }), /impact hit: hardness must be from 0 to 1/);
  assert.throws(() => render({ modes: probeModes, drive: -0.1 }), /impact hit: drive must be from 0 to 1/);
});

test('voice drive and tremolo add 4x WaveShaper saturation and 30-150 Hz roughness while preserving 2-input graph discipline', () => {
  const { Context, record } = fakeAudio();
  const ctx = new Context(2, RATE * 2, RATE);
  const out = voice(ctx, rng(1), 'alarm', 0.2, {
    pitch: 220, partials: [[1, 1], [1.41, 0.6]], hold: 0.4, decay: 0.3,
    drive: 0.5, tremolo: { rate: 65, depth: 0.8, delay: 0.02, rise: 0.04 },
  });
  assert.equal(out.kind, 'stereoPanner');
  for (const [t, k] of arrivals(record)) assert.ok(k <= 2, `a ${t.kind} takes ${k} inputs`);
  const shaper = record.nodes.find((n) => n.kind === 'waveShaper');
  assert.ok(shaper && shaper.oversample === '4x' && shaper.curve.length >= 257, '4x oversampled tanh curve');
  const lfo = record.nodes.find((n) => n.kind === 'oscillator' && n.frequency.value === 65);
  assert.ok(lfo && Math.abs(lfo.at - 0.22) < 1e-9, 'roughness tremolo LFO starts at at + delay at 65 Hz');
  assert.throws(() => voice(ctx, rng(1), 'x', 0, { pitch: 220, drive: 2 }), /voice x: drive must be from 0 to 1/);
  assert.throws(() => voice(ctx, rng(1), 'x', 0, { pitch: 220, tremolo: { rate: 250, depth: 0.5 } }), /voice x: tremolo\.rate must be/);
});

test('wind obeys Selfridge u^8 aeroacoustic wake scaling, Strouhal whistle + 2f drag harmonic, and swing speed curves', () => {
  const { wind } = require('../core/sound.js');
  const make = (spec, seed = 4, name = 'air', channels = 2) => {
    const { Context } = fakeAudio();
    const src = wind(new Context(channels, RATE * 3, RATE), rng(seed), name, 0, spec);
    return src.buffer;
  };
  const rmsRange = (x, t0, t1) => {
    const sub = x.subarray(Math.round(t0 * RATE), Math.round(t1 * RATE));
    return Math.sqrt(sub.reduce((s, v) => s + v * v, 0) / sub.length);
  };

  // Doubling air speed from 0.5 to 1.0 raises wake power by ~24 dB (u^8 intensity => 2^4 = 16x amplitude = 24.08 dB).
  const half = make({ length: 1.2, speed: 0.5, colour: 260, level: 0.8 }).getChannelData(0);
  const full = make({ length: 1.2, speed: 1.0, colour: 260, level: 0.8 }).getChannelData(0);
  const wakeRiseDb = 20 * Math.log10(rmsRange(full, 0.2, 1.0) / rmsRange(half, 0.2, 1.0));
  assert.ok(wakeRiseDb > 20 && wakeRiseDb < 28, `aeroacoustic wake scales as u^8 (~24 dB per speed doubling), got ${wakeRiseDb.toFixed(2)} dB`);

  // Strouhal whistle tracks steady air speed proportionally (gust: 0) and carries a weaker drag tone at 2f.
  const whistled = make({ length: 1.2, speed: 0.8, gust: 0, colour: 200, level: 0.05, whistle: 1000, whistleLevel: 0.7 }).getChannelData(0);
  const fLift = bandPower(whistled, 0.2, 1.0, 760, 840);
  const fDrag = bandPower(whistled, 0.2, 1.0, 1540, 1660);
  const fOff = bandPower(whistled, 0.2, 1.0, 1150, 1250);
  assert.ok(fLift > 20 * fOff, 'Strouhal lift whistle peaks at whistle * speed (800 Hz)');
  assert.ok(fDrag > 2 * fOff && fLift > 8 * fDrag, '2f drag tone sits ~20 dB below lift tone');

  // Object swing curve peaks mid-gesture and ends silent.
  const swing = make({ length: 0.5, speed: [[0, 0.1], [0.22, 1], [0.5, 0.05]], colour: 900, whistle: 1200, whistleLevel: 0.4 }).getChannelData(0);
  assert.ok(rmsRange(swing, 0.16, 0.28) > 8 * rmsRange(swing, 0.01, 0.08), 'swing whoosh peaks with speed curve');
  assert.equal(swing[swing.length - 1], 0);
  assert.equal(hashSamples(swing), hashSamples(make({ length: 0.5, speed: [[0, 0.1], [0.22, 1], [0.5, 0.05]], colour: 900, whistle: 1200, whistleLevel: 0.4 }).getChannelData(0)));
  // Over the whole speed range the soft limit keeps every sample within -1..1, louder as speed grows.
  let lastRms = 0;
  for (const speed of [1, 2, 4]) {
    for (const extra of [{}, { whistle: 400, whistleLevel: 2, gust: 0 }]) {
      const buf = make({ length: 1, speed, ...extra });
      for (let c = 0; c < buf.numberOfChannels; c++) {
        const x = buf.getChannelData(c);
        let p = 0;
        for (const v of x) p = Math.max(p, Math.abs(v));
        assert.ok(p <= 1, `wind speed ${speed} ${JSON.stringify(extra)} peaks at ${p}`);
      }
    }
    const level = rmsRange(make({ length: 1, speed }).getChannelData(0), 0.2, 0.8);
    assert.ok(level > lastRms, `wind at speed ${speed} is louder than slower air (${level.toFixed(4)} vs ${lastRms.toFixed(4)})`);
    lastRms = level;
  }
  assert.throws(() => make({ length: 0.5, speed: -1 }), /wind air: speed must be/);
});

test('chip synthesizes band-limited pulse duties, 32-step triangle, and 15-bit long/short LFSR noise with stepped envelopes', () => {
  const { chip } = require('../core/sound.js');
  const make = (spec, seed = 5, name = 'apu') => {
    const { Context } = fakeAudio();
    return chip(new Context(1, RATE * 2, RATE), rng(seed), name, 0, spec).buffer.getChannelData(0);
  };

  // Naive un-bandlimited pulse at 3520 Hz folds harmonics loudly into inharmonic bins; polyBLEP suppresses foldback >20 dB.
  const naive = new Float64Array(Math.round(0.4 * RATE));
  for (let i = 0, ph = 0; i < naive.length; i++, ph = (ph + 3520 / RATE) % 1) naive[i] = ph < 0.25 ? 0.5 : -0.5;
  const blep = make({ length: 0.4, wave: 'pulse', duty: 0.25, pitch: 3520, quantize: false, stepHz: 0, steps: 0, console: 'raw' });
  // Measure non-harmonic alias floor between fundamental and 2nd harmonic (e.g. 1400..2900 Hz, clear of 3520 Hz).
  const aliasDb = 10 * Math.log10(bandPower(blep, 0.05, 0.32, 1400, 2900) / bandPower(naive, 0.05, 0.32, 1400, 2900));
  assert.ok(aliasDb < -18, `polyBLEP pulse suppresses sub-fundamental alias spurs by ${(-aliasDb).toFixed(1)} dB`);

  // 50% square wave suppresses even harmonics (H2 << H1 and H3), while 12.5% duty excites strong H2.
  const sq = make({ length: 0.4, wave: 'pulse', duty: 0.5, pitch: 440, quantize: false, stepHz: 0, steps: 0, console: 'raw' });
  const thin = make({ length: 0.4, wave: 'pulse', duty: 0.125, pitch: 440, quantize: false, stepHz: 0, steps: 0, console: 'raw' });
  assert.ok(toneAmp(sq, 0.05, 0.3, 880) < 0.05 * toneAmp(sq, 0.05, 0.3, 440), '50% pulse has near-zero 2nd harmonic');
  assert.ok(toneAmp(thin, 0.05, 0.3, 880) > 0.5 * toneAmp(thin, 0.05, 0.3, 440), '12.5% pulse has strong 2nd harmonic');

  // Triangle wave + pitch curve (coin pickup jump).
  const tri = make({ length: 0.35, wave: 'triangle', pitch: [[0, 523.25], [0.08, 523.25], [0.081, 783.99], [0.35, 783.99]], level: 0.6 });
  assert.ok(toneAmp(tri, 0.12, 0.25, 784) > 4 * toneAmp(tri, 0.12, 0.25, 523), 'chip pitch curve steps cleanly to second note');

  // 15-bit LFSR noise: short (93-step) metallic mode concentrates power onto discrete comb harmonics
  // (fundamental 11186 / 93 = 120.3 Hz at rate ~12 kHz), resolved with fine 4 Hz DFT bins, unlike 32767-step long LFSR.
  const flatness = (x) => {
    const bins = [];
    for (let hz = 300; hz <= 6000; hz += 15) bins.push(Math.max(1e-18, toneAmp(x, 0.04, 0.34, hz) ** 2));
    const geo = Math.exp(bins.reduce((s, v) => s + Math.log(v), 0) / bins.length);
    const ari = bins.reduce((s, v) => s + v, 0) / bins.length;
    return geo / ari;
  };
  const hissLong = make({ length: 0.4, wave: 'noise', mode: 'long', pitch: 12000 });
  const buzzShort = make({ length: 0.4, wave: 'noise', mode: 'short', pitch: 12000 });
  assert.ok(flatness(buzzShort) < 0.45 * flatness(hissLong),
    `short 93-step LFSR is metallic/tonal vs 32767-step long LFSR (${flatness(buzzShort).toFixed(3)} vs ${flatness(hissLong).toFixed(3)})`);

  assert.equal(hashSamples(hissLong), hashSamples(make({ length: 0.4, wave: 'noise', mode: 'long', pitch: 12000 })));
  // With default attack and 60 Hz stepping, a blip starts on its first samples, and every length sounds.
  for (const length of [0.005, 0.01, 0.016, 0.2]) {
    const x = make({ length });
    const onset = x.findIndex((v) => Math.abs(v) > 0.01);
    assert.ok(onset >= 0 && onset < Math.round(0.001 * RATE), `chip length ${length} starts within 1 ms, at sample ${onset}`);
    let p = 0;
    for (const v of x) p = Math.max(p, Math.abs(v));
    assert.ok(p > 0.5, `chip length ${length} makes sound, peak ${p}`);
  }
  assert.throws(() => make({ length: 0.3, wave: 'saw' }), /chip apu: wave must be/);
  assert.throws(() => make({ length: 0.3, wave: 'noise', mode: 'mid' }), /chip apu: mode must be/);
});

test('foley renders impact and moving-pan friction cues deterministically with at most two inputs per node', () => {
  const { foley, reverb } = require('../core/sound.js');
  const cues = [
    {
      kind: 'impact', name: 'hit-0', at: 0.12, pan: -0.45, wet: 0.25,
      impact: { pitch: 260, material: 'wood', hardness: 0.7, sub: 0.25, velocity: 0.85, level: 0.6 },
    },
    {
      kind: 'friction', name: 'slip-0', at: 0.12, pan: [[0, -0.45], [0.25, 0.35]], wet: 0.15,
      friction: { length: 0.28, speed: [[0, 0.8], [0.2, 0.2], [0.28, 0]], pressure: [[0, 0.7], [0.28, 0]], level: 0.4 },
    },
    {
      kind: 'impact', name: 'hit-1', at: 0.55, pan: 0.6, wet: 0.2,
      impact: { pitch: 420, material: 'glass', hardness: 0.85, velocity: 0.5, level: 0.5 },
    },
  ];
  const buildGraph = (seed) => {
    const { Context, record } = fakeAudio();
    const ctx = new Context(2, RATE * 2, RATE);
    const R = rng(seed);
    const rev = reverb(ctx, R, 'hall', { z: 0.3, size: 1.4 });
    const out = foley(ctx, R, cues, { room: rev, into: ctx.destination });
    return { record, out };
  };
  const a = buildGraph(7), b = buildGraph(7);
  for (const [t, k] of arrivals(a.record)) assert.ok(k <= 2, `a ${t.kind} takes ${k} inputs`);
  const sourcesA = a.record.nodes.filter((n) => n.kind === 'bufferSource');
  const sourcesB = b.record.nodes.filter((n) => n.kind === 'bufferSource');
  assert.ok(sourcesA.length >= 3, 'impact, friction and reverb impulse buffers created');
  sourcesA.forEach((s, i) => {
    assert.ok(Buffer.from(s.buffer.getChannelData(0).buffer).equals(Buffer.from(sourcesB[i].buffer.getChannelData(0).buffer)),
      `buffer ${i} is deterministic across runs`);
  });
  const panners = a.record.nodes.filter((n) => n.kind === 'stereoPanner');
  assert.equal(panners.length, 3);
  assert.deepEqual(panners[1].pan.events, [
    ['setValueAtTime', -0.45, 0.12],
    ['linearRampToValueAtTime', -0.45, 0.12],
    ['linearRampToValueAtTime', 0.35, 0.37],
  ], 'sliding friction cue ramps stereo pan across its span');
  assert.equal(a.out.duck.length, 3, 'returns ducking descriptors for music sidechain');

  // Empty cue list connects cleanly without throwing.
  const { Context } = fakeAudio();
  const ctx0 = new Context(2, RATE, RATE);
  const empty = foley(ctx0, rng(1), [], { into: ctx0.destination });
  assert.deepEqual(empty.duck, []);
  assert.throws(() => foley(ctx0, rng(1), [{ name: 'bad', at: 0 }], {}), /foley: cue 0 must hold impact or friction/);
});

test('formantVisemes maps all five VOWELS and custom F1/F2 formant triples with O/U rounding > AA/IY', () => {
  const { formantVisemes } = require('../core/sound.js');
  const named = formantVisemes([
    { at: 0, length: 0.25, formants: 'a' },
    { at: 0.7, length: 0.25, formants: 'e' },
    { at: 1.4, length: 0.25, formants: 'i' },
    { at: 2.1, length: 0.25, formants: 'o' },
    { at: 2.8, length: 0.25, formants: 'u' },
  ], { hz: 24, hold: 2 });
  assert.deepEqual(named.events.map((e) => e.viseme), ['AA', 'EH', 'IY', 'OH', 'OO']);
  assert.ok(named(2.15).round > named(0.05).round && named(2.85).round > named(1.45).round,
    'O and U vowels carry stronger lip rounding than AA and IY');

  // Custom F1/F2 formant triples (shifted speaker register) classify to nearest (log F1, log F2) vowel.
  const custom = formantVisemes([
    { at: 0, length: 0.25, formants: [[780, 90, 1], [1150, 100, 0.5], [2500, 130, 0.2]] },
    { at: 0.7, length: 0.25, formants: [[520, 75, 1], [1880, 100, 0.45]] },
    { at: 1.4, length: 0.25, formants: [[310, 60, 1], [2350, 100, 0.38]] },
    { at: 2.1, length: 0.25, formants: [[580, 80, 1], [860, 90, 0.48]] },
    { at: 2.8, length: 0.25, formants: [[320, 70, 1], [850, 85, 0.35]] },
  ], { hz: 24, hold: 2 });
  assert.deepEqual(custom.events.map((e) => e.viseme), ['AA', 'EH', 'IY', 'OH', 'OO']);
  assert.ok(custom(2.85).round >= 0.95 && custom(2.15).round >= 0.8);
});

test('formantVisemes syncs attack+hold timing, to glides and onset closures with formant() cues', () => {
  const { formant, formantVisemes } = require('../core/sound.js');
  const hz = 24;
  // Shared vocal cue table: mix of flat formant cue and { at, spec } style.
  const cues = [
    { at: 0.5, onset: 'P', pitch: 180, formants: 'a', to: 'i', attack: 0.05, hold: 0.45, decay: 0.2 },
    { at: 1.5, onset: 'M', spec: { pitch: 190, formants: 'o', attack: 0.04, hold: 0.36, decay: 0.2 } },
  ];
  const track = formantVisemes(cues, { hz, hold: 2 });
  // Cue 0: onset P sits at [10, 12) immediately before frame 12; vocal glide fills [12, 24) (12 frames -> 7 AA + 5 IY).
  assert.equal(track.events[0].viseme, 'MBP');
  assert.equal(track.events[0].startFrame, 10);
  assert.equal(track.events[0].endFrame, 12);
  assert.equal(track.events[1].viseme, 'AA');
  assert.equal(track.events[1].startFrame, 12);
  assert.equal(track.events[1].endFrame - track.events[1].startFrame, 7);
  assert.equal(track.events[2].viseme, 'IY');
  assert.equal(track.events[2].endFrame - track.events[2].startFrame, 5);
  assert.equal(track.events[2].endFrame, 24);

  // Cue 1: { at, spec } with attack + hold = 0.40 s = 10 frames [36..46); onset M sits immediately before at [34, 36).
  assert.equal(track.events[3].viseme, 'MBP');
  assert.equal(track.events[3].startFrame, 34);
  assert.equal(track.events[3].endFrame, 36);
  assert.equal(track.events[4].viseme, 'OH');
  assert.equal(track.events[4].startFrame, 36);
  assert.equal(track.events[4].endFrame, 46);
  assert.equal(track(34 / hz).open, 0);
  assert.equal(track(34 / hz).closure, 1);
  assert.ok(track(35 / hz).round > 0, 'lips pre-round for OH during M closure');

  // Custom formants + onset M at 0.6 s (frame 14): MBP[12,14) then OO[14,26) so mouth opens on frame 14 with audio.
  const moo = formantVisemes([{ at: 0.6, formants: [[300, 60, 1], [870, 80, 0.3]], onset: 'M' }], { hz, hold: 2 });
  assert.deepEqual(moo.events.map((e) => [e.viseme, e.startFrame, e.endFrame]), [['MBP', 12, 14], ['OO', 14, 26]]);

  // Rendering audio with the exact same cue objects leaves formant() output identical to a plain spec.
  const renderOne = (spec) => {
    const { Context } = fakeAudio();
    return formant(new Context(1, RATE * 2, RATE), rng(3), 'vox', 0.5, spec).buffer.getChannelData(0);
  };
  const fromCue = renderOne(cues[0]);
  const plain = renderOne({ pitch: 180, formants: 'a', to: 'i', attack: 0.05, hold: 0.45, decay: 0.2 });
  assert.equal(hashSamples(fromCue), hashSamples(plain), 'formant() audio is unchanged by shared viseme cue fields');
});

test('formantVisemes accepts empty cues and refuses malformed cues or unknown formant specs by name', () => {
  const { formantVisemes } = require('../core/sound.js');
  const empty = formantVisemes([]);
  assert.equal(empty(0.5).viseme, 'REST');
  assert.equal(empty(0.5).relax, 1);

  assert.throws(() => formantVisemes('bad'), /formantVisemes: cues must be a list/);
  assert.throws(() => formantVisemes([], null), /formantVisemes: opts must be/);
  assert.throws(() => formantVisemes([null]), /formantVisemes: cue 0/);
  assert.throws(() => formantVisemes([{ at: -1, formants: 'a' }]), /formantVisemes: cue 0: at must be/);
  assert.throws(() => formantVisemes([{ at: 1, formants: 'a' }, { at: 0.5, formants: 'e' }]), /formantVisemes: cue 1 at 0\.5 comes before cue 0 at 1/);
  assert.throws(() => formantVisemes([{ at: 0, formants: 'z' }]), /formantVisemes: cue 0: formants must be one of a, e, i, o, u/);
  assert.throws(() => formantVisemes([{ at: 0, formants: [] }]), /formantVisemes: cue 0: formants must be one of/);
  assert.throws(() => formantVisemes([{ at: 0, formants: [[10, 80, 1]] }]), /formantVisemes: cue 0: formants 0 frequency/);
  assert.throws(() => formantVisemes([{ at: 0, formants: [[22000, 80, 1]] }]), /formantVisemes: cue 0: formants 0 frequency/);
  assert.throws(() => formantVisemes([{ at: 0, spec: { formants: 'a', to: 'x' } }]), /formantVisemes: cue 0: to must be one of/);
  assert.throws(() => formantVisemes([{ at: 0, formants: 'a', onset: '' }]), /formantVisemes: cue 0: onset must be/);
  assert.throws(() => formantVisemes([{ at: 0, formants: 'a', length: 0 }]), /formantVisemes: cue 0: length must be/);
});

test('virtualBass synthesizes 2f, 3f and 4f missing-fundamental harmonics within input peak headroom', () => {
  const { virtualBass } = require('../core/sound.js');
  const n = Math.round(0.6 * RATE);
  const sub = new Float32Array(n);
  for (let i = 0; i < n; i++) sub[i] = 0.7 * Math.sin((2 * Math.PI * 60 * i) / RATE);
  const beforeHash = hashSamples(sub);

  const enhanced = virtualBass(sub, RATE, { cutoff: 110, strength: 0.6 });
  assert.ok(enhanced instanceof Float32Array && enhanced.length === n && enhanced !== sub);
  assert.equal(hashSamples(sub), beforeHash, 'virtualBass never mutates the input buffer');

  // 2f (120 Hz), 3f (180 Hz) and 4f (240 Hz) harmonics emerge strongly over the pure 60 Hz control.
  const dryH2 = toneAmp(sub, 0.15, 0.55, 120);
  const dryH3 = toneAmp(sub, 0.15, 0.55, 180);
  const dryH4 = toneAmp(sub, 0.15, 0.55, 240);
  const wetH2 = toneAmp(enhanced, 0.15, 0.55, 120);
  const wetH3 = toneAmp(enhanced, 0.15, 0.55, 180);
  const wetH4 = toneAmp(enhanced, 0.15, 0.55, 240);
  assert.ok(wetH2 > Math.max(0.05, 50 * dryH2), `2f (120 Hz) lift: ${wetH2.toFixed(4)} vs dry ${dryH2.toFixed(6)}`);
  assert.ok(wetH3 > Math.max(0.05, 50 * dryH3), `3f (180 Hz) lift: ${wetH3.toFixed(4)} vs dry ${dryH3.toFixed(6)}`);
  assert.ok(wetH4 > Math.max(0.02, 20 * dryH4), `4f (240 Hz) lift: ${wetH4.toFixed(4)} vs dry ${dryH4.toFixed(6)}`);

  // Monotonic harmonic lift with strength, and peak headroom <= input peak across amplitudes and strengths.
  let prevHarmPower = -1;
  for (const strength of [0, 0.25, 0.5, 1]) {
    const out = virtualBass(sub, RATE, { cutoff: 110, strength });
    const p = bandPower(out, 0.15, 0.55, 110, 270);
    assert.ok(p > prevHarmPower, `harmonic band power grows monotonically at strength ${strength}: ${p} <= ${prevHarmPower}`);
    prevHarmPower = p;
  }
  const peakOf = (a) => {
    let p = 0;
    for (let i = 0; i < a.length; i++) {
      const v = Math.abs(a[i]);
      if (v > p) p = v;
    }
    return p;
  };
  for (const amp of [0.1, 0.5, 0.85, 1, 2.5]) {
    const buf = new Float32Array(Math.round(0.3 * RATE));
    for (let i = 0; i < buf.length; i++) buf[i] = amp * Math.sin((2 * Math.PI * 60 * i) / RATE);
    const inPeak = peakOf(buf);
    for (const strength of [0.25, 0.5, 1]) {
      const outPeak = peakOf(virtualBass(buf, RATE, { strength }));
      assert.ok(outPeak <= inPeak, `amp ${amp} strength ${strength}: outPeak ${outPeak} > inPeak ${inPeak}`);
    }
  }
  // Accepts Float64Array and plain Array inputs without exceeding headroom.
  const arr = Array.from({ length: 4800 }, (_, i) => 0.8 * Math.sin((2 * Math.PI * 60 * i) / RATE));
  assert.ok(peakOf(virtualBass(arr, RATE)) <= 0.8 + 1e-6);
  assert.ok(peakOf(virtualBass(Float64Array.from(arr), RATE)) <= 0.8 + 1e-6);

  // High-frequency signal well above cutoff (with smooth 20 ms fade-in so onset carries no sub-bass click) passes through untouched.
  const hi = new Float32Array(n);
  const fadeN = Math.round(0.02 * RATE);
  for (let i = 0; i < n; i++) {
    const env = i < fadeN ? 0.5 - 0.5 * Math.cos((Math.PI * i) / fadeN) : 1;
    hi[i] = 0.6 * env * Math.sin((2 * Math.PI * 1000 * i) / RATE);
  }
  const hiOut = virtualBass(hi, RATE, { cutoff: 110, strength: 0.7 });
  let maxHiDiff = 0;
  for (let i = 0; i < n; i++) maxHiDiff = Math.max(maxHiDiff, Math.abs(hiOut[i] - hi[i]));
  assert.ok(maxHiDiff < 0.002, `high-frequency tone passes through untouched: max diff ${maxHiDiff}`);
  assert.ok(toneAmp(hiOut, 0.15, 0.55, 2000) < 1e-3, 'no spurious 2 kHz harmonic on 1 kHz input');

  // strength = 0, silent buffer and empty buffer bypasses cleanly.
  const zeroStr = virtualBass(sub, RATE, { strength: 0 });
  assert.ok(zeroStr !== sub && hashSamples(zeroStr) === beforeHash);
  assert.equal(virtualBass(new Float32Array(0), RATE).length, 0);
  assert.equal(peakOf(virtualBass(new Float32Array(512), RATE)), 0);

  // Validation refusals.
  assert.throws(() => virtualBass(null, RATE), /virtualBass: signal must be/);
  assert.throws(() => virtualBass([0, NaN], RATE), /virtualBass: signal\[1\] must be/);
  assert.throws(() => virtualBass(sub, 4000), /virtualBass: sr must be/);
  assert.throws(() => virtualBass(sub, RATE, null), /virtualBass: opts must be/);
  assert.throws(() => virtualBass(sub, RATE, { cutoff: 20 }), /virtualBass: cutoff must be/);
  assert.throws(() => virtualBass(sub, RATE, { cutoff: 500 }), /virtualBass: cutoff must be/);
  assert.throws(() => virtualBass(sub, RATE, { strength: -0.1 }), /virtualBass: strength must be/);
  assert.throws(() => virtualBass(sub, RATE, { strength: 1.5 }), /virtualBass: strength must be/);
});

test('virtualBass rejects DC, steps and infrasonic drift and limits mixed bass+mid without dry intermodulation distortion', () => {
  const { virtualBass } = require('../core/sound.js');
  const peakOf = (a) => {
    let p = 0;
    for (let i = 0; i < a.length; i++) {
      const v = Math.abs(a[i]);
      if (v > p) p = v;
    }
    return p;
  };
  const maxDiff = (a, b, from = 0) => {
    let d = 0;
    for (let i = from; i < a.length; i++) d = Math.max(d, Math.abs(b[i] - a[i]));
    return d;
  };

  // Constant DC buffer must pass through untouched at every strength (no gain explosion).
  const dc = new Float32Array(24000).fill(0.5);
  for (const strength of [0.25, 0.5, 1]) {
    const out = virtualBass(dc, RATE, { strength });
    const diff = maxDiff(dc, out);
    assert.ok(diff < 1e-6, `DC 0.5 at strength ${strength} moved by ${diff}`);
  }

  // Mid-buffer step stays within headroom and settles to exact 0.5 in steady state.
  const step = new Float32Array(24000);
  step.fill(0.5, 12000);
  const stepOut = virtualBass(step, RATE, { strength: 1 });
  assert.ok(peakOf(stepOut) <= 0.5, `step peak exceeded 0.5: ${peakOf(stepOut)}`);
  assert.ok(maxDiff(step, stepOut, 16000) < 1e-4, `step steady state drifted: ${maxDiff(step, stepOut, 16000)}`);

  // Infrasonic 5 Hz drift and single-sample impulse remain bounded (gain cap prevents blow-up).
  const n = Math.round(0.6 * RATE);
  const infra = new Float32Array(n);
  for (let i = 0; i < n; i++) infra[i] = 0.5 * Math.sin((2 * Math.PI * 5 * i) / RATE);
  const infraOut = virtualBass(infra, RATE, { strength: 1 });
  assert.ok(maxDiff(infra, infraOut) < 0.02, `5 Hz infrasonic drift inflated by ${maxDiff(infra, infraOut)}`);

  const imp = new Float32Array(12000);
  imp[1000] = 0.8;
  const impOut = virtualBass(imp, RATE, { strength: 1 });
  assert.ok(peakOf(impOut) <= peakOf(imp) && maxDiff(imp, impOut) < 0.02, `impulse diff ${maxDiff(imp, impOut)}`);

  // Mixed 60 Hz bass + 1000 Hz mid: strong 2f/3f/4f lift, peak <= input peak, and near-zero THD/IMD on 1 kHz.
  const mix = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    mix[i] = 0.5 * Math.sin((2 * Math.PI * 60 * i) / RATE) + 0.5 * Math.sin((2 * Math.PI * 1000 * i) / RATE);
  }
  const inPeak = peakOf(mix);
  const mixOut = virtualBass(mix, RATE, { cutoff: 110, strength: 0.7 });
  assert.ok(peakOf(mixOut) <= inPeak, `mixed peak ${peakOf(mixOut)} > inPeak ${inPeak}`);
  assert.ok(toneAmp(mixOut, 0.15, 0.55, 120) > 0.12, 'mixed 60 Hz bass gains strong 2f harmonic');
  assert.ok(toneAmp(mixOut, 0.15, 0.55, 180) > 0.03, 'mixed 60 Hz bass gains 3f harmonic');
  assert.ok(toneAmp(mixOut, 0.15, 0.55, 2000) < 1e-4, `dry 1 kHz gained 2 kHz THD: ${toneAmp(mixOut, 0.15, 0.55, 2000)}`);
  assert.ok(toneAmp(mixOut, 0.15, 0.55, 3000) < 1e-4, `dry 1 kHz gained 3 kHz THD: ${toneAmp(mixOut, 0.15, 0.55, 3000)}`);
  assert.ok(toneAmp(mixOut, 0.15, 0.55, 940) < 5e-4 && toneAmp(mixOut, 0.15, 0.55, 1060) < 5e-4,
    `dry 1 kHz gained 60 Hz IMD sidebands: 940=${toneAmp(mixOut, 0.15, 0.55, 940)}, 1060=${toneAmp(mixOut, 0.15, 0.55, 1060)}`);
});

test('haasWidth widens mono signals with exact mono-sum preservation, bass-mono centering and side polarity flip', () => {
  const { haasWidth } = require('../core/sound.js');
  const R = rng(11);
  const n = Math.round(0.5 * RATE);
  const noise = new Float32Array(n);
  const chord = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    noise[i] = 0.5 * (2 * R('haas', 'noise', i) - 1);
    const t = i / RATE;
    chord[i] = 0.2 * (Math.sin(2 * Math.PI * 80 * t) + Math.sin(2 * Math.PI * 330 * t)
      + Math.sin(2 * Math.PI * 550 * t) + Math.sin(2 * Math.PI * 1200 * t));
  }

  const maxMonoErr = (sig, { left, right }) => {
    let err = 0;
    for (let i = 0; i < sig.length; i++) err = Math.max(err, Math.abs(0.5 * (left[i] + right[i]) - sig[i]));
    return err;
  };
  const corrLR = ({ left, right }, from = Math.round(0.05 * RATE)) => {
    let xy = 0, xx = 0, yy = 0;
    for (let i = from; i < left.length; i++) {
      xy += left[i] * right[i];
      xx += left[i] * left[i];
      yy += right[i] * right[i];
    }
    return xy / Math.sqrt(Math.max(1e-24, xx * yy));
  };

  for (const sig of [noise, chord]) {
    for (const delay of [0, 0.0073, 0.012, 0.035]) {
      const res = haasWidth(sig, RATE, { delay, width: 0.7 });
      assert.ok(res.left instanceof Float32Array && res.right instanceof Float32Array);
      const err = maxMonoErr(sig, res);
      assert.ok(err < 1e-5, `haasWidth delay=${delay}: mono-sum max error ${err}`);
    }
  }

  // Stereo decorrelation grows with width.
  const midWide = haasWidth(noise, RATE, { delay: 0.012, width: 0.5 });
  const fullWide = haasWidth(noise, RATE, { delay: 0.012, width: 1 });
  assert.ok(corrLR(midWide) < 0.7, `default width=0.5 decorrelates noise: corr=${corrLR(midWide).toFixed(3)}`);
  assert.ok(Math.abs(corrLR(fullWide)) < 0.15, `width=1 decorrelates noise strongly: corr=${corrLR(fullWide).toFixed(3)}`);

  // bassMono keeps 60 Hz centred while widening 1 kHz.
  const sideRatio = ({ left, right }) => {
    let m2 = 0, s2 = 0;
    const i0 = Math.round(0.1 * RATE);
    for (let i = i0; i < left.length; i++) {
      const m = 0.5 * (left[i] + right[i]);
      const s = 0.5 * (left[i] - right[i]);
      m2 += m * m;
      s2 += s * s;
    }
    return Math.sqrt(s2 / Math.max(1e-24, m2));
  };
  const lowTone = new Float32Array(n);
  const hiTone = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    lowTone[i] = 0.5 * Math.sin((2 * Math.PI * 60 * i) / RATE);
    hiTone[i] = 0.5 * Math.sin((2 * Math.PI * 1000 * i) / RATE);
  }
  const lowWide = haasWidth(lowTone, RATE, { width: 0.8, bassMono: 150 });
  const hiWide = haasWidth(hiTone, RATE, { width: 0.8, bassMono: 150 });
  const lowFull = haasWidth(lowTone, RATE, { width: 0.8, bassMono: 0 });
  assert.ok(sideRatio(lowWide) < 0.2, `60 Hz stays centred under bassMono=150: side/mid=${sideRatio(lowWide).toFixed(3)}`);
  assert.ok(sideRatio(hiWide) > 0.65, `1 kHz stays wide under bassMono=150: side/mid=${sideRatio(hiWide).toFixed(3)}`);
  assert.ok(sideRatio(lowFull) > 0.65, `bassMono=0 widens 60 Hz too: side/mid=${sideRatio(lowFull).toFixed(3)}`);

  // side = -1 swaps left and right identically.
  const pos = haasWidth(noise, RATE, { side: 1 });
  const neg = haasWidth(noise, RATE, { side: -1 });
  assert.equal(hashSamples(pos.left), hashSamples(neg.right));
  assert.equal(hashSamples(pos.right), hashSamples(neg.left));

  // width = 0 and empty bypass.
  const mono = haasWidth(noise, RATE, { width: 0 });
  assert.equal(hashSamples(mono.left), hashSamples(noise));
  assert.equal(hashSamples(mono.right), hashSamples(noise));
  const empty = haasWidth([], RATE);
  assert.equal(empty.left.length, 0);
  assert.equal(empty.right.length, 0);

  // Validation refusals.
  assert.throws(() => haasWidth('bad', RATE), /haasWidth: signal must be/);
  assert.throws(() => haasWidth(noise, 1000), /haasWidth: sr must be/);
  assert.throws(() => haasWidth(noise, RATE, []), /haasWidth: opts must be/);
  assert.throws(() => haasWidth(noise, RATE, { delay: -0.001 }), /haasWidth: delay must be/);
  assert.throws(() => haasWidth(noise, RATE, { delay: 0.05 }), /haasWidth: delay must be/);
  assert.throws(() => haasWidth(noise, RATE, { width: 1.5 }), /haasWidth: width must be/);
  assert.throws(() => haasWidth(noise, RATE, { bassMono: 10 }), /haasWidth: bassMono must be/);
  assert.throws(() => haasWidth(noise, RATE, { side: 0 }), /haasWidth: side must be/);
});

test('decorrelate phase-spreads stereo channels deterministically with exact mono-sum preservation and bass-mono centering', () => {
  const { decorrelate } = require('../core/sound.js');
  const R1 = rng(23);
  const R2 = rng(29);
  const n = Math.round(0.5 * RATE);
  const noise = new Float32Array(n);
  const chord = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    noise[i] = 0.5 * (2 * R1('decor', 'noise', i) - 1);
    const t = i / RATE;
    chord[i] = 0.2 * (Math.sin(2 * Math.PI * 80 * t) + Math.sin(2 * Math.PI * 440 * t)
      + Math.sin(2 * Math.PI * 880 * t) + Math.sin(2 * Math.PI * 1760 * t));
  }

  const maxMonoErr = (sig, { left, right }) => {
    let err = 0;
    for (let i = 0; i < sig.length; i++) err = Math.max(err, Math.abs(0.5 * (left[i] + right[i]) - sig[i]));
    return err;
  };
  const corrLR = ({ left, right }, from = Math.round(0.05 * RATE)) => {
    let xy = 0, xx = 0, yy = 0;
    for (let i = from; i < left.length; i++) {
      xy += left[i] * right[i];
      xx += left[i] * left[i];
      yy += right[i] * right[i];
    }
    return xy / Math.sqrt(Math.max(1e-24, xx * yy));
  };

  // Exact mono-sum preservation with zero comb-notch collapse on noise and chord.
  for (const sig of [noise, chord]) {
    for (const stages of [1, 4, 8]) {
      const out = decorrelate(sig, RATE, R1, 'bed', { stages });
      assert.ok(out.left instanceof Float32Array && out.right instanceof Float32Array);
      const err = maxMonoErr(sig, out);
      assert.ok(err < 1e-5, `decorrelate stages=${stages}: mono-sum max error ${err}`);
    }
  }
  const bed = decorrelate(noise, RATE, R1, 'bed', { width: 0.85 });
  const monoDown = new Float32Array(n);
  for (let i = 0; i < n; i++) monoDown[i] = 0.5 * (bed.left[i] + bed.right[i]);
  const dryPow = bandPower(noise, 0.1, 0.45, 300, 3000);
  const monoPow = bandPower(monoDown, 0.1, 0.45, 300, 3000);
  assert.ok(Math.abs(10 * Math.log10(monoPow / dryPow)) < 0.01, 'mono downmix suffers zero comb-notch loss');

  // Strong L/R decorrelation.
  assert.ok(Math.abs(corrLR(bed)) < 0.35, `width=0.85 achieves strong decorrelation: corr=${corrLR(bed).toFixed(3)}`);
  const full = decorrelate(noise, RATE, R1, 'bed', { width: 1 });
  assert.ok(Math.abs(corrLR(full)) < 0.12, `width=1 approaches orthogonal stereo: corr=${corrLR(full).toFixed(3)}`);

  // bassMono centering on 60 Hz vs 1 kHz.
  const sideRatio = ({ left, right }) => {
    let m2 = 0, s2 = 0;
    const i0 = Math.round(0.1 * RATE);
    for (let i = i0; i < left.length; i++) {
      const m = 0.5 * (left[i] + right[i]);
      const s = 0.5 * (left[i] - right[i]);
      m2 += m * m;
      s2 += s * s;
    }
    return Math.sqrt(s2 / Math.max(1e-24, m2));
  };
  const lowTone = new Float32Array(n);
  const hiTone = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    lowTone[i] = 0.5 * Math.sin((2 * Math.PI * 60 * i) / RATE);
    hiTone[i] = 0.5 * Math.sin((2 * Math.PI * 1000 * i) / RATE);
  }
  assert.ok(sideRatio(decorrelate(lowTone, RATE, R1, 'sub', { bassMono: 150 })) < 0.2, '60 Hz stays centred under bassMono=150');
  assert.ok(sideRatio(decorrelate(hiTone, RATE, R1, 'hi', { bassMono: 150 })) > 0.55, '1 kHz spreads wide under bassMono=150');

  // Seed/name determinism and independence.
  const a1 = decorrelate(noise, RATE, R1, 'pad');
  const a2 = decorrelate(noise, RATE, rng(23), 'pad');
  const bSeed = decorrelate(noise, RATE, R2, 'pad');
  const bName = decorrelate(noise, RATE, R1, 'other');
  assert.equal(hashSamples(a1.left), hashSamples(a2.left));
  assert.equal(hashSamples(a1.right), hashSamples(a2.right));
  assert.notEqual(hashSamples(a1.left), hashSamples(bSeed.left), 'different seed yields different phase spread');
  assert.notEqual(hashSamples(a1.left), hashSamples(bName.left), 'different name yields different phase spread');

  // width = 0 and empty bypass.
  const mono = decorrelate(noise, RATE, R1, 'pad', { width: 0 });
  assert.equal(hashSamples(mono.left), hashSamples(noise));
  assert.equal(hashSamples(mono.right), hashSamples(noise));
  const empty = decorrelate([], RATE, R1, 'pad');
  assert.equal(empty.left.length, 0);
  assert.equal(empty.right.length, 0);

  // Validation refusals.
  assert.throws(() => decorrelate(null, RATE, R1, 'pad'), /decorrelate pad: signal must be/);
  assert.throws(() => decorrelate(noise, 500000, R1, 'pad'), /decorrelate pad: sr must be/);
  assert.throws(() => decorrelate(noise, RATE, null, 'pad'), /decorrelate pad: R must be/);
  assert.throws(() => decorrelate(noise, RATE, R1, ''), /decorrelate: name must be/);
  assert.throws(() => decorrelate(noise, RATE, R1, 'pad', null), /decorrelate pad: opts must be/);
  assert.throws(() => decorrelate(noise, RATE, R1, 'pad', { stages: 0 }), /decorrelate pad: stages must be/);
  assert.throws(() => decorrelate(noise, RATE, R1, 'pad', { stages: 2.5 }), /decorrelate pad: stages must be/);
  assert.throws(() => decorrelate(noise, RATE, R1, 'pad', { width: -0.1 }), /decorrelate pad: width must be/);
  assert.throws(() => decorrelate(noise, RATE, R1, 'pad', { bassMono: 15 }), /decorrelate pad: bassMono must be/);
  assert.throws(() => decorrelate(noise, RATE, R1, 'pad', { spread: 0.001 }), /decorrelate pad: spread must be/);
});

test('struck models stiff-string inharmonicity, felt-hammer velocity brightness, two-stage bridge sustain and stereo tremolo', () => {
  const { struck } = require('../core/sound.js');
  const run = (spec, seed = 7, name = 'felt') => {
    const { Context } = fakeAudio();
    return struck(new Context(2, RATE * 4, RATE), rng(seed), name, 0, spec).buffer;
  };

  // 1. Stiff-string partial stretch: f_6 = 6 * f0 * sqrt(1 + B * 36) shifts partial 6 upward when B = 0.006.
  const f0 = 200;
  const harmonic = run({ pitch: f0, inharmonicity: 0, strings: 1, hardness: 0.9, thump: 0, body: false, stereo: false, decay: 1.5 }).getChannelData(0);
  const stiff = run({ pitch: f0, inharmonicity: 0.006, strings: 1, hardness: 0.9, thump: 0, body: false, stereo: false, decay: 1.5 }).getChannelData(0);
  const expectedStiff6 = 6 * f0 * Math.sqrt(1 + 0.006 * 36);
  assert.ok(toneAmp(harmonic, 0.04, 0.35, 6 * f0) > 6 * toneAmp(harmonic, 0.04, 0.35, expectedStiff6),
    'B = 0 places partial 6 at exact 6 * f0');
  assert.ok(toneAmp(stiff, 0.04, 0.35, expectedStiff6) > 6 * toneAmp(stiff, 0.04, 0.35, 6 * f0),
    `B = 0.006 stretches partial 6 to ${expectedStiff6.toFixed(1)} Hz`);

  // 2. Velocity & felt hardness coupling: soft felt strike rolls off upper partials strongly vs hard forte strike.
  const feltSoft = run({ pitch: 261.63, hardness: 0.18, velocity: 0.25, thump: 0, stereo: false }).getChannelData(0);
  const hardLoud = run({ pitch: 261.63, hardness: 0.82, velocity: 0.98, thump: 0, stereo: false }).getChannelData(0);
  const hiRatio = (x) => bandPower(x, 0.01, 0.25, 1600, 5200) / Math.max(1e-18, bandPower(x, 0.01, 0.25, 220, 600));
  assert.ok(10 * Math.log10(hiRatio(hardLoud) / hiRatio(feltSoft)) > 12,
    'hard forte strike excites > 12 dB more upper-harmonic energy than soft felt');

  // 3. Two-stage bridge sustain: bridge > 0 keeps singing aftersound well past prompt decay.
  const singleStage = run({ pitch: 220, decay: 0.28, afterDecay: 2.4, bridge: 0, stereo: false }).getChannelData(0);
  const coupledBridge = run({ pitch: 220, decay: 0.28, afterDecay: 2.4, bridge: 0.32, stereo: false }).getChannelData(0);
  const winRms = (x, t0, t1) => {
    const i0 = Math.round(t0 * RATE), i1 = Math.round(t1 * RATE);
    let s = 0;
    for (let i = i0; i < Math.min(x.length, i1); i++) s += x[i] * x[i];
    return Math.sqrt(s / Math.max(1, i1 - i0));
  };
  assert.ok(winRms(coupledBridge, 0.55, 0.85) > 0.004, 'coupled bridge aftersound sustains above -48 dBFS at 0.55..0.85 s');
  assert.ok(20 * Math.log10(winRms(coupledBridge, 0.55, 0.85) / Math.max(1e-6, winRms(singleStage, 0.55, 0.85))) > 18,
    'coupled bridge sustains > 18 dB louder than single-stage decay in the aftersound tail');

  // 4. Stereo unison + opposite-phase epiano tremolo stay mono-safe on fundamental and fade cleanly to 0.
  const ep = run({ pitch: 329.63, strings: 1, tine: 0.4, bark: 0.3, tremolo: { depth: 0.6, rate: 5, stereo: true }, length: 0.7, release: 0.12 });
  const [epL, epR] = [ep.getChannelData(0), ep.getChannelData(1)];
  assert.equal(ep.numberOfChannels, 2);
  assert.equal(epL[epL.length - 1], 0);
  assert.equal(epR[epR.length - 1], 0);
  let diffPow = 0, sumPow = 0;
  for (let i = 0; i < Math.round(0.6 * RATE); i++) {
    diffPow += (epL[i] - epR[i]) ** 2;
    sumPow += (epL[i] + epR[i]) ** 2;
  }
  assert.ok(diffPow > 0.02 * sumPow && sumPow > 0, 'stereo tremolo pans across L/R without cancelling mono sum');
  assert.equal(hashSamples(epL), hashSamples(run({ pitch: 329.63, strings: 1, tine: 0.4, bark: 0.3, tremolo: { depth: 0.6, rate: 5, stereo: true }, length: 0.7, release: 0.12 }).getChannelData(0)));
  assert.throws(() => run({ pitch: 220, strings: 4 }), /struck felt: strings must be a whole number from 1 to 3/);
});

test('subtractive synthesizes polyBLEP unison waves, -1 octave sub and 2/4-pole ZDF resonant filter envelopes deterministically', () => {
  const { subtractive } = require('../core/sound.js');
  const run = (spec, seed = 11, name = 'syn') => {
    const { Context } = fakeAudio();
    return subtractive(new Context(2, RATE * 3, RATE), rng(seed), name, 0, spec).buffer;
  };

  // 1. Resonant filter envelope opens early spectrum and closes toward sustain.
  const swept = run({
    pitch: 110, wave: 'saw', stereo: false, poles: 4, cutoff: 180, q: 4.5, envAmount: 3.5,
    filterEnv: { attack: 0.005, decay: 0.18, sustain: 0.05, release: 0.12 },
    attack: 0.005, decay: 0.3, sustain: 0.9, hold: 0.4, release: 0.12, drive: 0,
  }).getChannelData(0);
  const earlyBright = bandPower(swept, 0.01, 0.08, 900, 2600) / Math.max(1e-18, bandPower(swept, 0.01, 0.08, 90, 260));
  const lateBright = bandPower(swept, 0.35, 0.55, 900, 2600) / Math.max(1e-18, bandPower(swept, 0.35, 0.55, 90, 260));
  assert.ok(10 * Math.log10(earlyBright / Math.max(1e-18, lateBright)) > 12,
    'filter ADSR envAmount sweeps upper harmonics down > 12 dB from attack to sustain');

  // 2. -1 octave sub-oscillator adds strong f0/2 fundamental weight, and high Q stays finite.
  const noSub = run({ pitch: 160, wave: 'pulse', duty: 0.4, pwm: 0.15, sub: 0, cutoff: 1400, q: 9, stereo: false, length: 0.5 }).getChannelData(0);
  const withSub = run({ pitch: 160, wave: 'pulse', duty: 0.4, pwm: 0.15, sub: 0.7, cutoff: 1400, q: 9, stereo: false, length: 0.5 }).getChannelData(0);
  assert.ok(noSub.every(Number.isFinite) && withSub.every(Number.isFinite));
  assert.ok(20 * Math.log10(toneAmp(withSub, 0.05, 0.4, 80) / Math.max(1e-12, toneAmp(noSub, 0.05, 0.4, 80))) > 18,
    'sub > 0 adds > 18 dB at pitch / 2');

  // 3. Stereo 5-voice unison spreads L/R while preserving strong mono sum, and supports triangle/sine/bandpass/highpass/formant.
  const padBuf = run({
    pitch: 220, wave: 'saw', unison: 5, detune: 16, spread: 0.75, stereo: true,
    cutoff: 1800, q: 1.5, formant: [[1100, 2.5, 5]], length: 0.6,
  });
  const [pL, pR] = [padBuf.getChannelData(0), padBuf.getChannelData(1)];
  let xy = 0, xx = 0, yy = 0, monoE = 0;
  for (let i = Math.round(0.08 * RATE); i < Math.round(0.55 * RATE); i++) {
    xy += pL[i] * pR[i]; xx += pL[i] * pL[i]; yy += pR[i] * pR[i];
    monoE += (0.5 * (pL[i] + pR[i])) ** 2;
  }
  const corr = xy / Math.sqrt(xx * yy);
  assert.ok(corr < 0.92 && monoE > 0.25 * (xx + yy), `unison stereo correlation ${corr.toFixed(3)} stays wide and mono-safe`);
  for (const [wave, filterType, poles] of [['triangle', 'bandpass', 2], ['sine', 'highpass', 4]]) {
    const b = run({ pitch: 330, wave, filterType, poles, cutoff: 600, length: 0.25 }).getChannelData(0);
    assert.ok(b.some((v) => Math.abs(v) > 0.1) && b[b.length - 1] === 0);
  }
  // Driven asymmetric pulse waves stay DC-blocked (< 0.001 FS mean) in both mono and stereo.
  for (const stereo of [false, true]) {
    const pb = run({ pitch: 110, wave: 'pulse', duty: 0.34, drive: 0.35, unison: stereo ? 3 : 1, stereo, length: 0.6 });
    for (let c = 0; c < pb.numberOfChannels; c++) {
      const ch = pb.getChannelData(c);
      const mean = ch.reduce((s, v) => s + v, 0) / ch.length;
      assert.ok(Math.abs(mean) < 0.001, `driven pulse channel ${c} (stereo=${stereo}) stays DC-free, got ${mean}`);
    }
  }
  assert.throws(() => run({ pitch: 220, wave: 'square' }), /subtractive syn: wave must be saw, pulse, triangle or sine/);
  assert.throws(() => run({ pitch: 220, poles: 3 }), /subtractive syn: poles must be 2 or 4/);
});

test('drum synthesizes multi-layer kick, snare and open/closed hat without raw digital white static', () => {
  const { drum } = require('../core/sound.js');
  const hit = (spec, seed = 5, name = 'kit') => {
    const { Context } = fakeAudio();
    return drum(new Context(1, RATE * 2, RATE), rng(seed), name, 0, spec).buffer.getChannelData(0);
  };

  // Kick: pitch sweeps downward from transient attack into sub body, and drive adds audible upper harmonics.
  const kickClean = hit({ kind: 'kick', pitch: 52, punch: 0.75, click: 0, drive: 0 });
  const kickDriven = hit({ kind: 'kick', pitch: 52, punch: 0.75, click: 0.35, drive: 0.45 });
  const zcr = (x, t0, t1) => {
    const i0 = Math.round(t0 * RATE), i1 = Math.round(t1 * RATE);
    let c = 0;
    for (let i = i0 + 1; i < i1; i++) if ((x[i - 1] >= 0) !== (x[i] >= 0)) c++;
    return c / (2 * (t1 - t0));
  };
  assert.ok(zcr(kickClean, 0.001, 0.016) > 2 * zcr(kickClean, 0.06, 0.18), 'kick membrane sweeps downward into f0');
  assert.ok(bandPower(kickDriven, 0.02, 0.18, 140, 900) > 3 * bandPower(kickClean, 0.02, 0.18, 140, 900),
    'kick drive and beater click add audible mid-bass harmonics');

  // Snare: wires add crisp mid-high rattle (1.5-7 kHz) while rolling off harsh > 14 kHz static.
  const snareDry = hit({ kind: 'snare', pitch: 185, wires: 0, snap: 0.2 });
  const snareWired = hit({ kind: 'snare', pitch: 185, wires: 0.75, snap: 0.6 });
  assert.ok(bandPower(snareWired, 0.01, 0.16, 1800, 6500) > 8 * bandPower(snareDry, 0.01, 0.16, 1800, 6500),
    'snare wires populate 1.8-6.5 kHz body');
  assert.ok(bandPower(snareWired, 0.01, 0.16, 1800, 6500) > 6 * bandPower(snareWired, 0.01, 0.16, 14500, 20000),
    'snare wires roll off above 14.5 kHz instead of dumping raw white static');

  // Hat: open: 1 rings far longer than open: 0.
  const energySpan = (x) => {
    let total = 0;
    for (const v of x) total += v * v;
    let acc = 0;
    for (let i = 0; i < x.length; i++) {
      acc += x[i] * x[i];
      if (acc >= 0.9 * total) return i / RATE;
    }
    return x.length / RATE;
  };
  const closedHat = hit({ kind: 'hat', open: 0 });
  const openHat = hit({ kind: 'hat', open: 1 });
  assert.ok(energySpan(openHat) > 3 * energySpan(closedHat),
    `open hat rings longer than closed hat (${energySpan(openHat).toFixed(3)} s vs ${energySpan(closedHat).toFixed(3)} s)`);
  assert.equal(openHat[openHat.length - 1], 0);
  assert.throws(() => hit({ kind: 'cowbell' }), /drum kit: kind must be 'kick', 'snare' or 'hat'/);
});

test('texture renders stereo broadband rain, water, air and ember without metallic resonance spikes, and motionCurve couples kinematics cleanly', () => {
  const { texture, motionCurve, friction } = require('../core/sound.js');
  const { Context } = fakeAudio();

  // 1. motionCurve: stationary -> 0; linear -> exact speed; harmonic -> peak at midpoint; zero-phase smoothing keeps peak centred.
  const stillCurve = motionCurve(1, 0.1, () => [12, -5]);
  assert.ok(stillCurve.every(([, v]) => v === 0), 'stationary trajectory yields exact 0 everywhere');
  assert.equal(stillCurve[0][0], 0);
  assert.equal(stillCurve[stillCurve.length - 1][0], 1);

  const linearRaw = motionCurve(1, 0.25, (t) => [3 * t, 4 * t], { max: null });
  assert.ok(linearRaw.every(([, v]) => Math.abs(v - 5) < 1e-9), 'constant 2D velocity [3, 4] measures raw speed 5');
  const linearNorm = motionCurve(1, 0.25, (t) => [3 * t, 4 * t]);
  assert.ok(linearNorm.every(([, v]) => Math.abs(v - 1) < 1e-9), "max: 'peak' normalises constant speed to 1");

  const oscCurve = motionCurve(2, 0.02, (t) => Math.cos((Math.PI * t) / 2), { smooth: 0.06 });
  let peakIdx = 0;
  for (let i = 1; i < oscCurve.length; i++) if (oscCurve[i][1] > oscCurve[peakIdx][1]) peakIdx = i;
  assert.ok(Math.abs(oscCurve[peakIdx][0] - 1) <= 0.04, `zero-phase smoothed cosine speed peaks near t=1.0 s, got ${oscCurve[peakIdx][0]}`);
  assert.equal(oscCurve[peakIdx][1], 1);
  assert.ok(oscCurve[0][1] < 0.25 && oscCurve[oscCurve.length - 1][1] < 0.25);

  for (const [fn, msg] of [
    [() => motionCurve(0, 0.1, () => 0), /motionCurve: duration must be/],
    [() => motionCurve(1, 2, () => 0), /motionCurve: dt must be/],
    [() => motionCurve(1, 0.1, 'bad'), /motionCurve: sampleFn must be a function/],
    [() => motionCurve(1, 0.5, (t) => (t === 0 ? [1, 2] : [1])), /changed dimension/],
    [() => motionCurve(1, 0.5, () => NaN), /must be finite/],
  ]) assert.throws(fn, msg);

  // 2. Broadband textures: decorrelated stereo, zero narrow metallic spikes, and exact silence where intensity is 0.
  for (const kind of ['rain', 'water', 'air', 'ember']) {
    const buf = texture(new Context(2, RATE * 2, RATE), rng(13), kind, 0, { kind, length: 1.4, intensity: 0.7 }).buffer;
    assert.equal(buf.numberOfChannels, 2);
    const [L, Rch] = [buf.getChannelData(0), buf.getChannelData(1)];
    let xy = 0, xx = 0, yy = 0;
    for (let i = Math.round(0.2 * RATE); i < Math.round(1.2 * RATE); i++) {
      xy += L[i] * Rch[i]; xx += L[i] * L[i]; yy += Rch[i] * Rch[i];
    }
    const corr = Math.abs(xy / Math.sqrt(xx * yy));
    assert.ok(corr < 0.5, `${kind} stereo correlation ${corr.toFixed(3)} is decorrelated`);
    assert.equal(L[L.length - 1], 0);
  }

  // Broadband crest across 24 log-spaced probes in 500..5500 Hz on rain: no narrow shaker-like resonance spike.
  const rainL = texture(new Context(2, RATE * 2, RATE), rng(19), 'rain', 0, { kind: 'rain', length: 1.5, intensity: 0.75 }).buffer.getChannelData(0);
  const bins = Array.from({ length: 24 }, (_, k) => {
    const f = 500 * (5500 / 500) ** (k / 23);
    return bandPower(rainL, 0.2, 1.3, f * 0.94, f * 1.06, 7);
  });
  const sortedBins = [...bins].sort((a, b) => a - b);
  const medianBin = sortedBins[12];
  const maxSpikeDb = 10 * Math.log10(Math.max(...bins) / Math.max(1e-20, medianBin));
  assert.ok(maxSpikeDb < 14, `rain spectrum stays broadband without narrow metallic spikes (max/median = ${maxSpikeDb.toFixed(2)} dB)`);

  // Kinematic coupling: trajectory pausing over [0.6, 1.0] s drives both texture and friction to silence there.
  const gatedMove = motionCurve(1.4, 0.02, (t) => (t < 0.45 ? t * 100 : t < 1.05 ? 45 : 45 + (t - 1.05) * 100));
  const coupledRain = texture(new Context(2, RATE * 2, RATE), rng(3), 'coupled', 0, {
    kind: 'water', length: 1.4, intensity: gatedMove, fade: 0.02,
  }).buffer.getChannelData(0);
  const coupledFric = friction(new Context(1, RATE * 2, RATE), rng(3), 'slide', 0, {
    length: 1.4, speed: gatedMove,
  }).buffer.getChannelData(0);
  const segPow = (x, a, b) => {
    let s = 0;
    for (let i = Math.round(a * RATE); i < Math.round(b * RATE); i++) s += x[i] * x[i];
    return s;
  };
  assert.ok(segPow(coupledRain, 0.6, 0.95) < 1e-12, 'water texture drops below -120 dBFS silence while trajectory rests');
  assert.ok(segPow(coupledRain, 0.08, 0.38) > 1e-3 && segPow(coupledFric, 0.08, 0.38) > 1e-3);
  assert.throws(() => texture(new Context(2, RATE, RATE), rng(1), 'bad', 0, { kind: 'hail', length: 1 }), /texture bad: kind must be/);
});

test('bubble bounds upward chirp without runaway laser sweeps and separates submerged cavity churn from surface meniscus pops', () => {
  const { Context } = fakeAudio();
  const makeMono = (spec, seed = 5) => bubble(new Context(1, RATE * 3, RATE), rng(seed), 'liq', 0, spec).buffer.getChannelData(0);

  // Bounded chirp: even at high rise (0.5), instantaneous pitch stays near f0 * (1 + rise), never sweeping 3x-5x.
  const bHigh = makeMono({ radius: 3, rise: 0.5, depth: 0.4, pop: 0 });
  const f0 = 3260 / 3;
  const fStart = fundamental(bHigh, Math.round(0.001 * RATE), 256, f0 * 1.05);
  const fTail = fundamental(bHigh, Math.round(0.032 * RATE), 256, f0 * 1.45);
  assert.ok(fTail > 1.15 * fStart && fTail < 1.65 * f0,
    `bounded upward chirp stays physical: ${fStart.toFixed(1)} -> ${fTail.toFixed(1)} Hz (f0=${f0.toFixed(1)} Hz)`);

  // Submerged deep churn vs surface popping meniscus burst: surface pops carry significantly higher >= 2.2 kHz energy.
  const deep = makeMono({ length: 1.6, rate: 24, radius: [3, 11], depth: 0.85, pop: 0.02 }, 11);
  const surf = makeMono({ length: 1.6, rate: 24, radius: [1.8, 7], depth: 0.05, pop: 0.85 }, 11);
  const hiShare = (x) => bandPower(x, 0.1, 1.45, 2200, 7500, 60) / Math.max(1e-12, bandPower(x, 0.1, 1.45, 160, 1200, 30));
  assert.ok(hiShare(surf) > 6 * hiShare(deep),
    `surface meniscus pops carry >= 6x higher 2.2-7.5 kHz share than deep submerged bubbles (${hiShare(surf).toFixed(3)} vs ${hiShare(deep).toFixed(3)})`);
  assert.ok(bandPower(deep, 0.1, 1.45, 180, 900, 25) > 4 * bandPower(deep, 0.1, 1.45, 2400, 7000, 60),
    'deep submerged stream concentrates energy in warm 180-900 Hz water-cavity register');

  // Stereo stream mode decorrelates left and right bubble placements cleanly.
  const stBuf = bubble(new Context(2, RATE * 2, RATE), rng(9), 'stream', 0, { length: 1.2, rate: 30, stereo: true }).buffer;
  assert.equal(stBuf.numberOfChannels, 2);
  let diffSq = 0;
  const [l, r] = [stBuf.getChannelData(0), stBuf.getChannelData(1)];
  for (let i = 0; i < l.length; i++) diffSq += (l[i] - r[i]) ** 2;
  assert.ok(diffSq > 1e-2, 'stereo bubble stream distributes bubbles across left and right');
  assert.throws(() => makeMono({ radius: 3, depth: 1.4 }), /bubble liq: depth must be from 0 to 1/);
  assert.throws(() => makeMono({ radius: 3, pop: -0.1 }), /bubble liq: pop must be from 0 to 1/);
});

test('spatial and foley scale gain, air lowpass, small-emitter low-cut and room sends by camera distance and emitter mass', () => {
  const { spatial, foley } = require('../core/sound.js');
  // Pure physical evaluation: small caster (0.08 kg at 5 m) vs heavy trunk (32 kg at 0.8 m).
  const casterFar = spatial.at({ distance: 5, refDistance: 1, mass: 0.08, refMass: 4 }, 0);
  const casterNear = spatial.at({ distance: 0.6, refDistance: 1, mass: 0.08, refMass: 4 }, 0);
  const trunkNear = spatial.at({ distance: 0.8, refDistance: 1, mass: 32, refMass: 4 }, 0);
  assert.ok(20 * Math.log10(trunkNear.gain / casterFar.gain) > 22,
    `heavy close trunk sits > 22 dB above distant small caster (${(20 * Math.log10(trunkNear.gain / casterFar.gain)).toFixed(1)} dB)`);
  assert.ok(20 * Math.log10(casterNear.gain / casterFar.gain) > 10,
    `approaching small caster swells > 10 dB (${(20 * Math.log10(casterNear.gain / casterFar.gain)).toFixed(1)} dB)`);
  assert.ok(casterFar.highpassHz > 250 && trunkNear.highpassHz === 0,
    `small emitter engages low-cut highpass (${casterFar.highpassHz.toFixed(0)} Hz) while heavy emitter keeps full low end`);
  assert.ok(casterFar.lowpassHz < 0.45 * casterNear.lowpassHz && casterFar.wet > casterNear.wet,
    `distant emitter darkens through air (${casterFar.lowpassHz.toFixed(0)} vs ${casterNear.lowpassHz.toFixed(0)} Hz) and raises wet send`);

  // Sampled trajectory over Web Audio graph obeys <= 2 inputs per node.
  const { Context, record } = fakeAudio();
  const ctx = new Context(2, RATE * 4, RATE);
  const R = rng(17);
  const hall = reverb(ctx, R, 'deck', { size: 1.8, z: 0.35 });
  const sends = [];
  const rollSrc = friction(ctx, R, 'casters', 0, { length: 3, speed: 0.7, rough: 0.5, modes: [[520, 0.02, 1], [1400, 0.01, 0.5]] });
  const rollOut = spatial(ctx, rollSrc, {
    duration: 3, dt: 0.25, mass: 0.1, refMass: 4, sends,
    sample: (t) => ({ distance: 0.6 + 4.4 * Math.abs(t - 1.5) / 1.5, pan: -0.6 + 0.4 * t }),
  });
  const foleyOut = foley(ctx, R, [
    { name: 'step', at: 0.3, distance: 3.5, mass: 0.4, pan: -0.2, impact: { pitch: 240, material: 'wood', velocity: 0.6 } },
    { name: 'drop', at: 1.1, distance: 0.5, mass: 28, pan: 0.1, impact: { pitch: 130, material: 'wood', sub: 0.3, velocity: 0.9 } },
    { name: 'drip', at: 1.8, distance: 1.4, mass: 0.05, bubble: { radius: 4, rise: 0.18 } },
  ], { sends, refMass: 4 });
  sumInto(ctx, sends, hall);
  sumInto(ctx, [rollOut, foleyOut.node, hall], ctx.destination);
  for (const [node, k] of arrivals(record)) assert.ok(k <= 2, `a ${node.kind} takes ${k} inputs`);
  assert.ok(foleyOut.duck[1].level > 8 * foleyOut.duck[0].level,
    `heavy close impact ducks score >> light distant step (${foleyOut.duck[1].level.toFixed(3)} vs ${foleyOut.duck[0].level.toFixed(3)})`);
  assert.ok(record.nodes.some((n) => n.kind === 'biquadFilter' && n.type === 'highpass'), 'small-mass highpass scheduled');
  assert.ok(record.nodes.some((n) => n.kind === 'biquadFilter' && n.type === 'lowpass' && n.frequency.events.length > 4), 'distance air-absorption lowpass ramped');
  assert.throws(() => spatial(ctx, rollSrc, { distance: -1 }), /spatial: distance must be 0 or more/);
  assert.throws(() => spatial(ctx, rollSrc, { mass: 0 }), /spatial: mass must be a positive emitter mass/);
});

test('spatial sets Butterworth BiquadFilter Q in dB and subdivides distance point curves to match spatial.at', () => {
  const { spatial } = require('../core/sound.js');
  const butterworthDb = 20 * Math.log10(Math.SQRT1_2);
  const paramAt = (p, t) => {
    let v = p.value, t0 = 0;
    for (const [kind, x, when] of p.events) {
      if (when > t) {
        if (kind === 'linearRampToValueAtTime') return v + ((x - v) * (t - t0)) / (when - t0);
        if (kind === 'exponentialRampToValueAtTime') return v * (x / v) ** ((t - t0) / (when - t0));
        return v;
      }
      [v, t0] = [x, when];
    }
    return v;
  };

  // 1. Both highpass (mass < refMass) and lowpass (distance > 0) set Web Audio Q in dB (-3.0103 dB), flat to corner.
  {
    const { Context, record } = fakeAudio();
    const ctx = new Context(1, RATE * 2, RATE);
    const osc = ctx.createOscillator();
    osc.frequency.value = 2400;
    osc.start(0);
    osc.stop(1.5);
    const out = spatial(ctx, osc, { distance: 10, refDistance: 1, airHz: 18000, mass: 0.1, refMass: 4 });
    const hp = record.nodes.find((n) => n.kind === 'biquadFilter' && n.type === 'highpass');
    const lp = record.nodes.find((n) => n.kind === 'biquadFilter' && n.type === 'lowpass');
    assert.ok(hp && Math.abs(hp.Q.value - butterworthDb) <= 1e-6, `hp.Q.value ${hp?.Q.value} !== ${butterworthDb}`);
    assert.ok(lp && Math.abs(lp.Q.value - butterworthDb) <= 1e-6, `lp.Q.value ${lp?.Q.value} !== ${butterworthDb}`);
    // At distance 10, lowpassHz = 18000 / (1 + 6.5) = 2400 Hz; Butterworth passes -3.01 dB of 2400 Hz (after dry gain).
    const snap = spatial.at({ distance: 10, refDistance: 1, airHz: 18000, mass: 0.1, refMass: 4 }, 0, RATE);
    const y = hear(record, out, 1.2);
    const hpFactor = 1 / Math.sqrt(1 + (snap.highpassHz / 2400) ** 4);
    const gotDb = 20 * Math.log10(tone(y, 2400, 0.2, 1.0) / (snap.gain * hpFactor));
    assert.ok(Math.abs(gotDb - butterworthDb) < 0.25, `2400 Hz corner attenuation ${gotDb.toFixed(2)} dB, expected ~${butterworthDb.toFixed(2)} dB`);
  }

  // 2. Sparse [[t, dist], ...] point curves match spatial.at(spec, t) across midpoints for gain, lowpassHz and wet.
  {
    const { Context, record } = fakeAudio();
    const ctx = new Context(2, RATE * 11, RATE);
    const src = ctx.createOscillator();
    const sends = [];
    const spec = { distance: [[0, 0], [10, 20]], refDistance: 1, rolloff: 1, sends };
    const dryOut = spatial(ctx, src, spec);
    const lp = record.nodes.find((n) => n.kind === 'biquadFilter' && n.type === 'lowpass');
    assert.equal(dryOut.kind, 'gain');
    assert.equal(sends.length, 1);

    const mid5 = spatial.at(spec, 5, RATE);
    assert.ok(Math.abs(paramAt(dryOut.gain, 5) - mid5.gain) < 1e-9, `gain at t=5: ${paramAt(dryOut.gain, 5)} vs ${mid5.gain}`);
    assert.ok(Math.abs(paramAt(lp.frequency, 5) - mid5.lowpassHz) < 1e-6, `lowpassHz at t=5: ${paramAt(lp.frequency, 5)} vs ${mid5.lowpassHz}`);
    assert.ok(Math.abs(paramAt(sends[0].gain, 5) - mid5.wet) < 1e-9, `wet at t=5: ${paramAt(sends[0].gain, 5)} vs ${mid5.wet}`);

    for (const probeT of [0.525, 2.525, 5.025, 8.775]) {
      const want = spatial.at(spec, probeT, RATE);
      assert.ok(Math.abs(20 * Math.log10(paramAt(dryOut.gain, probeT) / want.gain)) < 0.05, `off-grid gain at t=${probeT} within 0.05 dB`);
      assert.ok(Math.abs(paramAt(lp.frequency, probeT) - want.lowpassHz) / want.lowpassHz < 0.005, `off-grid lowpassHz at t=${probeT} within 0.5%`);
      assert.ok(Math.abs(paramAt(sends[0].gain, probeT) - want.wet) < 0.005, `off-grid wet at t=${probeT} within 0.005`);
    }
  }

  // 3. Flat segments and pre/post-span regions avoid redundant subdivisions while preserving exact keyframe times and level/pan/wet curves.
  {
    const { Context, record } = fakeAudio();
    const ctx = new Context(2, RATE * 12, RATE);
    const src = ctx.createOscillator();
    const sends = [];
    const spec = {
      at: 1,
      distance: [[2, 4], [5, 4], [9, 16]],
      level: [[0, 0.5], [3.33, 1], [10, 0.2]],
      pan: [[0, -0.8], [6.17, 0.4], [10, 0]],
      wet: [[0, 0.1], [7.41, 0.65]],
      dt: 0.1,
      sends,
    };
    spatial(ctx, src, spec);
    const lp = record.nodes.find((n) => n.kind === 'biquadFilter' && n.type === 'lowpass');
    const panner = record.nodes.find((n) => n.kind === 'stereoPanner');
    const dryGain = record.nodes.find((n) => n.kind === 'gain' && n !== sends[0]);
    const scheduledTimes = lp.frequency.events.map(([, , when]) => Number((when - 1).toFixed(6)));
    // Pre-span [0, 2] and flat [2, 5] carry only exact keyframe knots (0, 2, 3.33, 5), never 0.1 s subdivisions.
    const beforeFive = scheduledTimes.filter((t) => t <= 5);
    assert.deepEqual(beforeFive, [0, 2, 3.33, 5]);
    // Exact interior knots on [5, 10] are preserved alongside dt subdivisions on [5, 9], and nothing subdivides (9, 10].
    for (const exactKnot of [6.17, 7.41, 9, 10]) assert.ok(scheduledTimes.includes(exactKnot), `keeps exact knot ${exactKnot}`);
    assert.deepEqual(scheduledTimes.filter((t) => t > 9), [10]);
    for (const t of [1.5, 3.33, 6.17, 7.41, 9.5]) {
      const want = spatial.at(spec, t, RATE);
      assert.ok(Math.abs(paramAt(dryGain.gain, 1 + t) - want.gain) < 1e-3, `combined gain at t=${t}`);
      assert.ok(Math.abs(paramAt(panner.pan, 1 + t) - want.pan) < 1e-9, `combined pan at t=${t}`);
      assert.ok(Math.abs(paramAt(sends[0].gain, 1 + t) - want.wet) < 1e-9, `combined wet at t=${t}`);
    }
    // Function pan + point-curve distance works cleanly, and non-positive dt is refused.
    assert.doesNotThrow(() => spatial(ctx, src, { distance: [[0, 0], [2, 8]], pan: (t) => t - 1, duration: 2 }));
    assert.throws(() => spatial(ctx, src, { distance: [[0, 0], [2, 8]], dt: 0 }), /spatial: dt must be seconds above 0/);
  }
});
});
