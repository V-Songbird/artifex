'use strict';

// Stand-in browser page host for running the built Artifex page inside a vm
// sandbox, kept separate from tests/fake-media.js so pure audio/canvas tests
// do not pull tools/build-page.js or examples/ into their dependency graph.

const vm = require('node:vm');
const { nullSurface } = require('../tools/lib/null-surface.js');
const { fakeCanvas } = require('./fake-media.js');
const { html, bundle } = require('../tools/build-page.js');

// A PNG's signature and IEND, enough for the page to add its recipe.
const PNG_STUB = () => Uint8Array.of(0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82);

// Precompile the 2 MB base page script once per worker process; per-call module
// overrides run via __artifexOverrides(__def) before the page boots.
let precompiledPageScript = null;
function getPageScript() {
  if (!precompiledPageScript) {
    const hook = '\nif (typeof __artifexOverrides === "function") __artifexOverrides(__def);';
    const src = html(bundle() + hook).match(/<script>([\s\S]*)<\/script>/)[1];
    precompiledPageScript = new vm.Script(src, { filename: 'artifex-fake-page.vm.js' });
  }
  return precompiledPageScript;
}

/**
 * Run the built page in a vm sandbox of the host it needs, as every page test
 * does. Every element is a fakeCanvas over nullSurface, `width` by `height`,
 * that keeps its children, dataset, text, value, markup and attributes; `fields(tag)` adds
 * a test's own fields to each. toBlob hands `png()` back as an image/png Blob
 * through `onBlob(finish)`, and click records the element's download name in
 * `downloads`. Animation frames wait in `frames` until `frame(timestamp)` runs
 * every pending one, as a browser does; timeouts run at once; object URLs
 * record their Blob in `blobs`. `modules` replaces bundled modules by path;
 * `window` and `globals` extend the host, and `globals` wins.
 */
function fakePage({
  modules = {}, width = 300, height = 150, fields = () => ({}), onContext, png = PNG_STUB, onBlob = (finish) => finish(),
  window = {}, globals = {}, replaceState = () => {}, search = '', now = () => 1, downloads = [],
} = {}) {
  const elements = new Map(), frames = new Map(), blobs = [];
  let nextFrame = 0;
  const element = (tag) => fakeCanvas(Object.defineProperties({
    tag, children: [], dataset: {}, textContent: '', value: '', width, height,
    classList: { add() {}, remove() {}, toggle() {} },
    appendChild(child) { this.children.push(child); },
    setAttribute(name, value) { (this.attributes ||= {})[name] = String(value); },
    set innerHTML(value) { this.children = []; this.markup = value; },
    get innerHTML() { return this.markup || ''; },
    toBlob(callback) { onBlob(() => callback(new Blob([png()], { type: 'image/png' }))); },
    click() { downloads.push(this.download); },
  }, Object.getOwnPropertyDescriptors(fields(tag))), nullSurface, { onContext });
  const pngButton = element('button');
  pngButton.dataset.png = '1';
  const overrideEntries = Object.entries(modules);
  const overrideCode = overrideEntries.length
    ? overrideEntries.map(([name, mod]) => `__def(${JSON.stringify(name)}, ${mod.toString()});`).join('\n')
    : '';
  const sandbox = vm.createContext({
    window, Blob,
    document: {
      body: element('body'),
      getElementById(id) { if (!elements.has(id)) elements.set(id, element(id === 'c' ? 'canvas' : 'div')); return elements.get(id); },
      createElement: element,
      querySelectorAll: () => [pngButton],
    },
    history: { replaceState }, location: { search }, performance: { now },
    requestAnimationFrame(callback) { frames.set(++nextFrame, callback); return nextFrame; },
    cancelAnimationFrame(id) { frames.delete(id); },
    URL: { createObjectURL: (blob) => { blobs.push(blob); return 'blob:fixture'; }, revokeObjectURL() {} },
    setTimeout(callback) { callback(); },
    clearTimeout() {},
    addEventListener() {},
    __artifexOverrides: overrideCode
      ? (__def) => vm.runInContext(`(function(__def) {\n${overrideCode}\n})`, sandbox)(__def)
      : undefined,
    ...globals,
  });
  getPageScript().runInContext(sandbox);
  delete sandbox.__artifexOverrides;
  const frame = (timestamp) => {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach((callback) => callback(timestamp));
  };
  return { api: sandbox.window.__artifex, window: sandbox.window, document: sandbox.document, elements, png: pngButton, frames, frame, downloads, blobs };
}

module.exports = { fakePage };
