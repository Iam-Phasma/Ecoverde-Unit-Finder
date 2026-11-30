const VIEWPORT_MARGIN_PX = 12;

export function installPhonePanRendererRefresh(map, renderers, isGestureActive) {
  let dragging = false;

  map.on("dragstart", () => {
    dragging = true;
  });
  map.on("moveend", () => {
    dragging = false;
  });
  map.on("move", () => {
    if (!dragging || isGestureActive() || map._animatingZoom) return;

    const size = map.getSize();
    const margin = VIEWPORT_MARGIN_PX;
    const corners = [
      [-margin, -margin],
      [size.x + margin, -margin],
      [-margin, size.y + margin],
      [size.x + margin, size.y + margin],
    ].map((point) => map.containerPointToLayerPoint(point));

    for (const renderer of renderers) {
      if (renderer._map !== map || !renderer._bounds) continue;
      if (corners.some((corner) => !renderer._bounds.contains(corner))) {
        // Leaflet normally refreshes renderer bounds only when movement ends.
        renderer._update();
      }
    }
  });
}
