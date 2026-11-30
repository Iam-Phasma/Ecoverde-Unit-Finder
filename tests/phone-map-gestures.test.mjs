import test from "node:test";
import assert from "node:assert/strict";
import { installPhoneGestureControl } from "../js/phone-map-gestures.js";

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
  const handler = {
    disable() {},
    enable() {},
    _onTouchStart(e) { if (e.touches.length === 2) this._gesture = "pinch"; },
    _onTouchMove(e) { moves.push(e); },
    _onTouchEnd() { this._gesture = null; },
  };
  installPhoneGestureControl({ touchGestures: handler });
  return { handler, moves };
}

function vector(e) {
  const [a, b] = e.touches;
  return { x: a.clientX - b.clientX, y: a.clientY - b.clientY };
}

test("noisy pinch changes distance without changing angle and stays locked", () => {
  const { handler, moves } = fixture();
  handler._onTouchStart(event(120, 0));
  const jitter = event(125, 3);
  handler._onTouchMove(jitter);
  assert.equal(jitter.prevented, true);
  assert.equal(moves.length, 0);
  handler._onTouchMove(event(160, 8, [210, 310]));
  handler._onTouchMove(event(180, 35));
  assert.equal(moves.length, 2);
  assert.ok(Math.abs(vector(moves[0]).x - 160) < 1e-9);
  assert.ok(Math.abs(vector(moves[0]).y) < 1e-9);
  assert.equal((moves[0].touches[0].clientX + moves[0].touches[1].clientX) / 2, 210);
  assert.ok(Math.abs(vector(moves[1]).y) < 1e-9);
});

test("twist holds distance fixed and the next gesture can zoom", () => {
  const { handler, moves } = fixture();
  handler._onTouchStart(event(120, 0));
  handler._onTouchMove(event(130, 20));
  handler._onTouchMove(event(180, 30));
  assert.ok(Math.abs(Math.hypot(...Object.values(vector(moves[0]))) - 120) < 1e-9);
  assert.ok(Math.abs(Math.hypot(...Object.values(vector(moves[1]))) - 120) < 1e-9);
  assert.ok(vector(moves[0]).y > 0);
  handler._onTouchEnd();
  handler._onTouchStart(event(120, 0));
  handler._onTouchMove(event(150, -4));
  assert.ok(Math.abs(vector(moves[2]).x - 150) < 1e-9);
  assert.ok(Math.abs(vector(moves[2]).y) < 1e-9);
});

test("recognizes twists across the angle wraparound", () => {
  const { handler, moves } = fixture();
  handler._onTouchStart(event(120, 179));
  handler._onTouchMove(event(120, -179));
  assert.equal(moves.length, 0);
  handler._onTouchMove(event(120, -167));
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
