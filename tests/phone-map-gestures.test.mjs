import test from "node:test";
import assert from "node:assert/strict";
import { installPhoneGestureControl } from "../js/phone-map-gestures.js";

const originalRequestAnimationFrame = globalThis.requestAnimationFrame;
const originalCancelAnimationFrame = globalThis.cancelAnimationFrame;
test.after(() => {
  globalThis.requestAnimationFrame = originalRequestAnimationFrame;
  globalThis.cancelAnimationFrame = originalCancelAnimationFrame;
});

function event(distance, degrees, center = [200, 300]) {
  const radians = (degrees * Math.PI) / 180;
  const x = Math.cos(radians) * distance / 2;
  const y = Math.sin(radians) * distance / 2;
  return {
    touches: [
      { clientX: center[0] + x, clientY: center[1] + y },
      { clientX: center[0] - x, clientY: center[1] - y },
    ],
    preventDefault() { this.prevented = true; },
  };
}

function fixture() {
  const moves = [];
  const frames = new Map();
  const classes = new Set();
  const events = [];
  const listeners = {};
  let nextFrame = 0;
  globalThis.requestAnimationFrame = (callback) => {
    const id = ++nextFrame;
    frames.set(id, callback);
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => frames.delete(id);
  const handler = {
    disable() {},
    enable() {},
    _onTouchStart(e) { if (e.touches.length === 2) this._gesture = "pinch"; },
    _onTouchMove(e) { moves.push(e); },
    _onTouchEnd() { this._gesture = null; },
  };
  const map = {
    touchGestures: handler,
    getContainer: () => ({
      classList: {
        add: (name) => classes.add(name),
        remove: (name) => classes.delete(name),
      },
    }),
    fire: (name) => events.push(name),
    on: (name, callback) => { listeners[name] = callback; },
  };
  installPhoneGestureControl(map);
  return {
    handler,
    moves,
    frames,
    classes,
    events,
    listeners,
    flush() {
      const callbacks = [...frames.values()];
      frames.clear();
      callbacks.forEach((callback) => callback());
    },
  };
}

function vector(e) {
  const [a, b] = e.touches;
  return { x: a.clientX - b.clientX, y: a.clientY - b.clientY };
}

test("noisy pinch changes distance without changing angle and stays locked", () => {
  const { handler, moves, flush } = fixture();
  handler._onTouchStart(event(120, 0));
  const jitter = event(125, 3);
  handler._onTouchMove(jitter);
  assert.equal(jitter.prevented, true);
  assert.equal(moves.length, 0);
  handler._onTouchMove(event(160, 8, [210, 310]));
  flush();
  handler._onTouchMove(event(180, 35));
  flush();
  assert.equal(moves.length, 2);
  assert.ok(Math.abs(vector(moves[0]).x - 160) < 1e-9);
  assert.ok(Math.abs(vector(moves[0]).y) < 1e-9);
  assert.equal((moves[0].touches[0].clientX + moves[0].touches[1].clientX) / 2, 210);
  assert.ok(Math.abs(vector(moves[1]).y) < 1e-9);
});

test("twist holds distance fixed and the next gesture can zoom", () => {
  const { handler, moves, flush } = fixture();
  handler._onTouchStart(event(120, 0));
  handler._onTouchMove(event(130, 20));
  flush();
  handler._onTouchMove(event(180, 30));
  flush();
  assert.ok(Math.abs(Math.hypot(...Object.values(vector(moves[0]))) - 120) < 1e-9);
  assert.ok(Math.abs(Math.hypot(...Object.values(vector(moves[1]))) - 120) < 1e-9);
  assert.ok(vector(moves[0]).y > 0);
  handler._onTouchEnd();
  handler._onTouchStart(event(120, 0));
  handler._onTouchMove(event(150, -4));
  flush();
  assert.ok(Math.abs(vector(moves[2]).x - 150) < 1e-9);
  assert.ok(Math.abs(vector(moves[2]).y) < 1e-9);
});

test("gradual twist with changing finger distance is not prematurely locked to zoom", () => {
  for (const direction of [1, -1]) {
    const { handler, moves, flush } = fixture();
    handler._onTouchStart(event(120, 0));
    handler._onTouchMove(event(134, 4 * direction));
    flush();
    assert.equal(moves.length, 0);
    handler._onTouchMove(event(140, 8 * direction));
    flush();
    assert.equal(moves.length, 1);
    const { x, y } = vector(moves[0]);
    assert.ok(Math.abs(Math.hypot(x, y) - 120) < 1e-9);
    assert.equal(Math.sign(y), direction);
    handler._onTouchMove(event(170, 15 * direction));
    flush();
    assert.ok(Math.abs(Math.hypot(...Object.values(vector(moves[1]))) - 120) < 1e-9);
  }
});

test("a pinch with angular jitter remains zoom even after a larger twist", () => {
  const { handler, moves, flush } = fixture();
  handler._onTouchStart(event(120, 0));
  handler._onTouchMove(event(140, 3));
  flush();
  handler._onTouchMove(event(160, 20));
  flush();
  assert.equal(moves.length, 2);
  assert.ok(Math.abs(vector(moves[0]).x - 140) < 1e-9);
  assert.ok(Math.abs(vector(moves[1]).x - 160) < 1e-9);
  assert.ok(Math.abs(vector(moves[1]).y) < 1e-9);
});

test("close fingers with a dominant pinch do not trigger rotation", () => {
  const { handler, moves, flush } = fixture();
  handler._onTouchStart(event(80, 0));
  handler._onTouchMove(event(98, 6.5));
  flush();
  assert.equal(moves.length, 0);
  handler._onTouchMove(event(104, 8));
  flush();
  assert.equal(moves.length, 1);
  assert.ok(Math.abs(vector(moves[0]).x - 104) < 1e-9);
  assert.ok(Math.abs(vector(moves[0]).y) < 1e-9);
});

test("recognizes twists across the angle wraparound", () => {
  const { handler, moves, flush } = fixture();
  handler._onTouchStart(event(120, 179));
  handler._onTouchMove(event(120, -179));
  assert.equal(moves.length, 0);
  handler._onTouchMove(event(120, -167));
  flush();
  assert.equal(moves.length, 1);
  assert.ok(Math.abs(Math.hypot(...Object.values(vector(moves[0]))) - 120) < 1e-9);
});

test("two-finger pan preserves the touch midpoint without zooming or turning", () => {
  const { handler, moves } = fixture();
  handler._onTouchStart(event(120, 0));
  handler._onTouchMove(event(125, 3, [220, 315]));
  handler._onTouchMove(event(150, 25, [240, 330]));
  assert.equal(moves.length, 2);
  for (const move of moves) {
    assert.ok(Math.abs(vector(move).x - 120) < 1e-9);
    assert.ok(Math.abs(vector(move).y) < 1e-9);
  }
  assert.equal((moves[0].touches[0].clientX + moves[0].touches[1].clientX) / 2, 220);
  assert.equal((moves[0].touches[0].clientY + moves[0].touches[1].clientY) / 2, 315);
});

test("coalesces gesture updates and flushes the last move before restoring overlays", () => {
  const { handler, moves, frames, classes, events } = fixture();
  handler._onTouchStart(event(120, 0));
  const first = event(150, 2);
  handler._onTouchMove(first);
  handler._onTouchMove(event(180, 5));
  assert.equal(first.prevented, true);
  assert.equal(frames.size, 1);
  assert.equal(moves.length, 0);
  assert.equal(classes.has("phone-gesture-active"), true);
  assert.deepEqual(events, ["phonegesturestart"]);
  handler._onTouchEnd({ type: "touchcancel" });
  assert.equal(frames.size, 0);
  assert.equal(moves.length, 1);
  assert.ok(Math.abs(vector(moves[0]).x - 180) < 1e-9);
  assert.equal(classes.has("phone-gesture-active"), false);
  assert.deepEqual(events, ["phonegesturestart", "phonegestureend"]);
});

test("rotation begins without applying the threshold as a sudden jump", () => {
  for (const degrees of [6.1, -6.1]) {
    const { handler, moves, flush } = fixture();
    handler._onTouchStart(event(120, 0));
    handler._onTouchMove(event(120, degrees));
    flush();
    const { x, y } = vector(moves[0]);
    assert.ok(Math.abs(Math.atan2(y, x) * 180 / Math.PI) < 0.2);
  }
});

test("unload cancels pending frames and restores overlay visibility", () => {
  const { handler, frames, classes, listeners, moves } = fixture();
  handler._onTouchStart(event(120, 0));
  handler._onTouchMove(event(150, 0));
  assert.equal(classes.has("phone-gesture-active"), true);
  listeners.unload();
  assert.equal(frames.size, 0);
  assert.equal(classes.has("phone-gesture-active"), false);
  assert.equal(moves.length, 0);
});
