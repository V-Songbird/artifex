'use strict';

const { VectorSurface } = require('../../core/surface-vector.js');

/**
 * A null surface: no painted geometry, with real transform state so adaptive
 * pieces can make the same resolution decisions as on a drawing surface.
 *
 * WHY IT EXISTS. Timing `draw` against the vector surface measures the piece AND
 * the SVG serialiser together, so a change to either moves the number and
 * neither can be read on its own. This one separates them: the difference
 * between a null-surface draw and a vector-surface draw IS the cost of emitting.
 *
 * It is built from the vector surface's own prototype rather than from a hand
 * list, so a method added there cannot quietly go unmeasured here -- the same
 * reason the drift guard in tests/examples.test.js derives its vocabulary.
 */
function nullSurface(size) {
  const g = { width: size.w, height: size.h, calls: 0 };
  const proto = Object.getOwnPropertyNames(VectorSurface.prototype);
  const noop = function () { g.calls++; };
  // Reuse the surface's transform rules without recording any drawing calls.
  // A prototype-derived no-op getTransform would advertise a reader but return
  // undefined, breaking any piece which uses it to choose a detail cutoff.
  const transforms = new VectorSurface(size);
  // Style properties are the getter-and-setter pairs; a getter alone, such as
  // markCount, is a reading of the drawing and gets no slot.
  const slots = [];
  for (const k of proto) {
    if (k === 'constructor' || k === 'toSVG') continue;
    const d = Object.getOwnPropertyDescriptor(VectorSurface.prototype, k);
    if (!d.get !== !d.set) continue;
    if (!d.get) { g[k] = noop; continue; }
    // A plain slot that starts at the surface's own value, so a piece reading
    // globalCompositeOperation back sees 'source-over', not 0. Plain, not an
    // accessor onto the surface: raster stand-ins built on this one set
    // compositing, filters and shadows to values the vector surface refuses,
    // and accessors made the null-surface draw measurably slower.
    slots.push(k); g[k] = transforms[k];
  }
  // save() keeps every slot on a stack of its own, so restore() brings back the
  // outer values as the surface's own save stack does; the line dash lives on
  // the surface and follows its stack.
  const kept = [];
  for (const name of ['transform', 'setTransform', 'resetTransform', 'translate', 'scale', 'rotate', 'setLineDash']) {
    g[name] = (...args) => { g.calls++; transforms[name](...args); };
  }
  g.save = () => { g.calls++; kept.push(slots.map((k) => g[k])); transforms.save(); };
  g.restore = () => { g.calls++; const s = kept.pop(); if (s) slots.forEach((k, i) => { g[k] = s[i]; }); transforms.restore(); };
  // reset() goes to the surface as save and restore do, and every style reads
  // back its default afterwards.
  g.reset = () => { g.calls++; kept.length = 0; transforms.reset(); for (const k of slots) g[k] = transforms[k]; };
  g.getLineDash = () => { g.calls++; return transforms.getLineDash(); };
  g.getTransform = () => { g.calls++; return transforms.getTransform(); };
  g.measureText = () => ({ width: 0 });
  g.createLinearGradient = () => ({ addColorStop() {} });
  g.createRadialGradient = () => ({ addColorStop() {} });
  // Pixel pieces still perform their complete CPU work on the null surface.
  // Only presentation is discarded; returning no buffer would skip or break it.
  g.createImageData = (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) });
  g.putImageData = noop;
  return g;
}

module.exports = { nullSurface };
