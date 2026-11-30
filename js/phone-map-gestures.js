const MIN_PINCH_MOVEMENT = 10;
const MIN_TWIST_RADIANS = (6 * Math.PI) / 180;
const TWIST_DOMINANCE = 0.6;
const MIN_PAN_MOVEMENT = 12;

export function installPhoneGestureControl(map) {
  const handler = map.touchGestures;
  const originalStart = handler._onTouchStart;
  const originalMove = handler._onTouchMove;
  const originalEnd = handler._onTouchEnd;
  const container = map.getContainer();
  let gesture = null;
  let pendingMove = null;
  let frame = null;

  function flushMove() {
    frame = null;
    if (!pendingMove) return;
    const event = pendingMove;
    pendingMove = null;
    originalMove.call(handler, event);
  }

  function clearGesture() {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    pendingMove = null;
    gesture = null;
    container.classList.remove("phone-gesture-active");
  }

  handler.disable();
  handler._onTouchStart = function (event) {
    const alreadyActive = Boolean(this._gesture);
    originalStart.call(this, event);
    if (alreadyActive || !this._gesture || event.touches?.length !== 2) return;
    const [first, second] = event.touches;
    const dx = first.clientX - second.clientX;
    const dy = first.clientY - second.clientY;
    const distance = Math.hypot(dx, dy);
    if (!distance) return;
    gesture = {
      dx,
      dy,
      distance,
      angle: Math.atan2(dy, dx),
      centerX: (first.clientX + second.clientX) / 2,
      centerY: (first.clientY + second.clientY) / 2,
      mode: null,
    };
  };
  handler._onTouchMove = function (event) {
    if (!gesture || event.touches?.length !== 2) {
      originalMove.call(this, event);
      return;
    }

    const [first, second] = event.touches;
    const dx = first.clientX - second.clientX;
    const dy = first.clientY - second.clientY;
    const distance = Math.hypot(dx, dy);
    if (!distance) {
      event.preventDefault();
      return;
    }
    const centerX = (first.clientX + second.clientX) / 2;
    const centerY = (first.clientY + second.clientY) / 2;
    if (!gesture.mode) {
      const angle = Math.atan2(dy, dx) - gesture.angle;
      const signedTurn = Math.atan2(Math.sin(angle), Math.cos(angle));
      const turn = Math.abs(signedTurn);
      const pinchMovement = Math.abs(distance - gesture.distance) / 2;
      const twistMovement = (turn * gesture.distance) / 2;
      if (
        turn >= MIN_TWIST_RADIANS &&
        twistMovement >= pinchMovement * TWIST_DOMINANCE
      ) {
        gesture.mode = "rotate";
        gesture.rotationOffset = Math.sign(signedTurn) * MIN_TWIST_RADIANS;
      } else if (pinchMovement >= MIN_PINCH_MOVEMENT) {
        gesture.mode = "zoom";
      } else if (
        Math.hypot(centerX - gesture.centerX, centerY - gesture.centerY) >=
        MIN_PAN_MOVEMENT
      ) {
        gesture.mode = "pan";
      } else {
        event.preventDefault();
        return;
      }
      if (gesture.mode !== "pan") {
        container.classList.add("phone-gesture-active");
        map.fire("phonegesturestart", { mode: gesture.mode });
      }
    }

    // Keep the plugin's gesture lifecycle while suppressing the unintended axis.
    const angle = Math.atan2(dy, dx) - (gesture.rotationOffset || 0);
    const vectorX = gesture.mode === "zoom"
      ? (gesture.dx / gesture.distance) * distance
      : gesture.mode === "rotate"
        ? Math.cos(angle) * gesture.distance
        : gesture.dx;
    const vectorY = gesture.mode === "zoom"
      ? (gesture.dy / gesture.distance) * distance
      : gesture.mode === "rotate"
        ? Math.sin(angle) * gesture.distance
        : gesture.dy;
    const move = {
      touches: [
        { clientX: centerX + vectorX / 2, clientY: centerY + vectorY / 2 },
        { clientX: centerX - vectorX / 2, clientY: centerY - vectorY / 2 },
      ],
      preventDefault() {},
    };
    event.preventDefault();
    if (gesture.mode === "pan") {
      originalMove.call(this, move);
    } else {
      pendingMove = move;
      if (frame === null) frame = requestAnimationFrame(flushMove);
    }
  };
  handler._onTouchEnd = function (event) {
    const active = gesture && gesture.mode !== null && gesture.mode !== "pan";
    try {
      if (frame !== null) {
        cancelAnimationFrame(frame);
        flushMove();
      }
      originalEnd.call(this, event);
    } finally {
      clearGesture();
      if (active) map.fire("phonegestureend");
    }
  };
  handler.enable();
  map.on("unload", clearGesture);
}
