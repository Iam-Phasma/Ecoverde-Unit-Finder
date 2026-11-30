const MIN_PINCH_MOVEMENT = 6;
const MIN_TWIST_RADIANS = (10 * Math.PI) / 180;
const MIN_PAN_MOVEMENT = 12;

export function installPhoneGestureControl(map) {
  const handler = map.touchGestures;
  const originalStart = handler._onTouchStart;
  const originalMove = handler._onTouchMove;
  const originalEnd = handler._onTouchEnd;
  let gesture = null;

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
      const turn = Math.abs(Math.atan2(Math.sin(angle), Math.cos(angle)));
      const pinchMovement = Math.abs(distance - gesture.distance) / 2;
      const twistMovement = (turn * gesture.distance) / 2;
      if (
        pinchMovement >= MIN_PINCH_MOVEMENT &&
        (turn < MIN_TWIST_RADIANS || pinchMovement >= twistMovement)
      ) {
        gesture.mode = "zoom";
      } else if (turn >= MIN_TWIST_RADIANS) {
        gesture.mode = "rotate";
      } else if (
        Math.hypot(centerX - gesture.centerX, centerY - gesture.centerY) >=
        MIN_PAN_MOVEMENT
      ) {
        gesture.mode = "pan";
      } else {
        event.preventDefault();
        return;
      }
    }

    // Keep the plugin's gesture lifecycle while suppressing the unintended axis.
    const vectorX = gesture.mode === "zoom"
      ? (gesture.dx / gesture.distance) * distance
      : gesture.mode === "rotate"
        ? (dx / distance) * gesture.distance
        : gesture.dx;
    const vectorY = gesture.mode === "zoom"
      ? (gesture.dy / gesture.distance) * distance
      : gesture.mode === "rotate"
        ? (dy / distance) * gesture.distance
        : gesture.dy;
    originalMove.call(this, {
      touches: [
        { clientX: centerX + vectorX / 2, clientY: centerY + vectorY / 2 },
        { clientX: centerX - vectorX / 2, clientY: centerY - vectorY / 2 },
      ],
      preventDefault: () => event.preventDefault(),
    });
  };
  handler._onTouchEnd = function (event) {
    gesture = null;
    originalEnd.call(this, event);
  };
  handler.enable();
}
