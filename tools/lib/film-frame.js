'use strict';

/**
 * Runs in the page. Seeks the film in `video` to `time`, in seconds, and
 * resolves to { frame }, the frame that starts at `from`, as a VideoFrame for
 * the caller to close; or to what kept the browser from it, { seekTimeoutMs }
 * when the seek did not end or { readTimeoutMs, error, readyState,
 * currentTime } when the element never held that frame.
 *
 * A VideoFrame made from the element carries the pixels the film holds; drawing
 * the element itself put a software-decoded frame's blue up to 12 levels off in
 * Edge. The browser can report a seek done before it holds a frame, and the
 * VideoFrame then throws InvalidStateError for up to about 80 ms. It can also
 * still hold the frame it showed before, for up to 160 ms: with four browsers
 * open, 4 of 144 reads made 60 ms after the seek were of another frame. Each
 * said so in its timestamp, and no frame with the right one held another
 * picture, in 576 reads. So the frame is asked for every 20 ms, 100 times at
 * most, until it starts within `slack` seconds of `from`: half its length, where
 * `time` is its middle, as an MP4's grid of whole ticks can put a frame of a slow
 * film over a millisecond from its place. Any other error is the read's own.
 */
async function seekFrame(video, time, from, slack = time - from) {
  const sought = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 10000);
    video.onseeked = () => { clearTimeout(timer); resolve(true); };
    video.currentTime = time;
  });
  if (!sought) return { seekTimeoutMs: 10000 };
  let error = null;
  for (let tries = 0; tries < 100; tries++) {
    if (tries) await new Promise((resolve) => setTimeout(resolve, 20));
    let frame = null;
    try { frame = new VideoFrame(video); } catch (e) { if (e.name !== 'InvalidStateError') throw e; error = e.message; continue; }
    const start = frame.timestamp / 1e6;
    if (Math.abs(start - from) <= slack) return { frame };
    frame.close();
    error = 'it still held the frame that starts at ' + start + ' s, not ' + from + ' s';
  }
  return { readTimeoutMs: 2000, error, readyState: video.readyState, currentTime: video.currentTime };
}

/**
 * Runs in the page. How near `got`, the film's frame i as decoded, lies to its
 * own redraw, `psnr` in dB, and to other frames': `neighbours`. `drawn(j)` is
 * frame j's redraw at the same size, taken over black, as every film is.
 *
 * Frame i is held against each other of `frames`, the ones compared, and against
 * those 1, 2, 4... away on each side, as far as the next one compared or the
 * first that `got` plainly is not. Only a colour that changes by 8 levels or
 * more between the two redraws tells them apart: a codec rounds a smaller
 * change away, or leaves it for a later frame. `times` is how much nearer the
 * other redraw lies than frame i's own, in squared error over the colours that
 * tell, with 2000 squared levels added to each so that a few colours prove
 * nothing; `psnr` counts every other colour as frame i's own. The closest
 * neighbour is kept, and the one nearer by the most times.
 */
function likeness(got, i, frames, drawn) {
  const own = drawn(i), dB = (error) => (error ? +(10 * Math.log10((255 * 255 * got.length * 0.75) / error)).toFixed(2) : 99);
  let whole = 0;
  const against = (j) => {
    const other = drawn(j);
    let mine = 0, its = 0;
    whole = 0;
    for (let k = 0; k < got.length; k += 4) for (let c = 0; c < 3; c++) {
      const a = (own[k + c] * own[k + 3]) / 255, b = (other[k + c] * other[k + 3]) / 255, off = (got[k + c] - a) ** 2;
      whole += off;
      if (Math.abs(b - a) >= 8) { mine += off; its += (got[k + c] - b) ** 2; }
    }
    return mine + its ? { frame: j, psnr: dB(whole - mine + its), times: +((mine + 2000) / (its + 2000)).toFixed(2) } : null;
  };
  against(i);
  const psnr = dB(whole), found = new Map(frames.filter((j) => j !== i).map((j) => [j, against(j)]));
  for (const side of [-1, 1]) {
    const next = frames[frames.indexOf(i) + side];
    for (let d = 1; d < Math.abs(next - i); d *= 2) {
      const near = against(i + side * d);
      found.set(i + side * d, near);
      if (near && near.times <= 0.2) break;
    }
  }
  const most = (key) => [...found.values()].reduce((best, n) => (n && n[key] > (best ? best[key] : 0) ? n : best), null);
  return { psnr, neighbours: [...new Set([most('psnr'), most('times')])].filter(Boolean) };
}

/** How many frames `likeness` has drawn to judge `frames` where nothing tells one from another: the most it can ask for. */
function mostDrawn(frames) {
  const drawn = new Set(frames);
  frames.slice(1).forEach((next, k) => { for (let d = 1; d < next - frames[k]; d *= 2) drawn.add(frames[k] + d).add(next - d); });
  return drawn.size;
}

/** The source of `reader`, a function that runs in the page and calls seekFrame, likeness or any of `others`, as an expression to call there. */
const withSeekFrame = (reader, ...others) => `(() => {\n${[seekFrame, likeness, ...others].join('\n')}\nreturn ${reader};\n})()`;

module.exports = { seekFrame, likeness, mostDrawn, withSeekFrame };
