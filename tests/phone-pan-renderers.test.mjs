import test from "node:test";
import assert from "node:assert/strict";
import { installPhonePanRendererRefresh } from "../js/phone-pan-renderers.js";

function fixture() {
  const listeners = {};
  let offset = 0;
  let gestureActive = false;
  let redraws = 0;
  const map = {
    on(name, callback) { listeners[name] = callback; },
    getSize: () => ({ x: 100, y: 200 }),
    containerPointToLayerPoint: ([x, y]) => ({ x: x + offset, y }),
  };
  let left = -50;
  let right = 150;
  const renderer = {
    _map: map,
    _bounds: {
      contains: ({ x, y }) => x >= left && x <= right && y >= -50 && y <= 250,
    },
    _update() {
      redraws++;
      left = offset - 50;
      right = offset + 150;
    },
  };
  installPhonePanRendererRefresh(map, [renderer], () => gestureActive);
  return {
    map,
    renderer,
    fire: (name) => listeners[name](),
    setOffset: (value) => { offset = value; },
    setGestureActive: (value) => { gestureActive = value; },
    redraws: () => redraws,
  };
}

test("redraws only when a drag approaches the rendered edge", () => {
  const f = fixture();
  f.fire("dragstart");
  f.setOffset(20);
  f.fire("move");
  assert.equal(f.redraws(), 0);
  f.setOffset(40);
  f.fire("move");
  assert.equal(f.redraws(), 1);
  f.setOffset(55);
  f.fire("move");
  assert.equal(f.redraws(), 1);
  f.fire("moveend");
  f.fire("move");
  assert.equal(f.redraws(), 1);
});

test("does not redraw inactive renderers or interfere with zoom gestures", () => {
  const f = fixture();
  f.fire("dragstart");
  f.setOffset(40);
  f.setGestureActive(true);
  f.fire("move");
  f.setGestureActive(false);
  f.map._animatingZoom = true;
  f.fire("move");
  f.map._animatingZoom = false;
  f.renderer._map = null;
  f.fire("move");
  assert.equal(f.redraws(), 0);
});

test("checks all viewport corners when the map is rotated", () => {
  const f = fixture();
  f.map.containerPointToLayerPoint = ([x, y]) => ({ x: 100 - y / 2, y: x + 150 });
  f.fire("dragstart");
  f.fire("move");
  assert.equal(f.redraws(), 1);
});
