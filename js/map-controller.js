// Owns the Leaflet map instance, all data layers, the road-network routing graph,
// the draggable gate marker, and unit/block highlight + ETA popup behavior.
import { installPhoneGestureControl } from "./phone-map-gestures.js?v=20261130-gesture-balance";
import {
  buildRoadGraph,
  connectSnapNodesIfSameSegment,
  findGateNodeKey,
  findRoute,
  largestComponentKeys,
  snapPointToGraph,
  unsnapPoint,
  WALK_HIGHWAYS,
} from "./graph.js";
import {
  contextRoadCasingStyle,
  contextRoadStyle,
  contextRoadCenterlineStyle,
  contextWaterCoreStyle,
  contextWaterEdgeStyle,
  groupForCategory,
  pointToLayer,
  roadCasingStyle,
  roadStyle,
  roadCenterlineStyle,
  roadVergeStyle,
  styleForFeature,
} from "./style.js";
import { escapeHtml, numericCompare } from "./utils.js";

const ETA_SPEEDS_KMH = { car: 20, motorcycle: 25, bicycle: 15, walk: 5 };
const MIN_REPOSITION_ROUTE_KM = 0.01;
const ROAD_TAP_MAX_SNAP_PX = 16;
const REROUTE_PICK_BANNER_TEXT = "Tap the road segment you want to avoid.";
const ROUTE_DEBUG_STORAGE_KEY = "ecoverde:route-debug";
const TREE_ROUTE_FADE_MAX_PX = 14;
const ADMIN_PIN_OVERLAP_PX = 26;
const WHEEL_ZOOM_COOLDOWN_MS = 170;
const TREE_NEIGHBOR_ROTATION_CLEARANCE_METERS = 14;
const TREE_ROTATION_VARIANTS = [
  { className: "tree-icon--rot-neg30", deg: -30 },
  { className: "tree-icon--rot-neg24", deg: -24 },
  { className: "tree-icon--rot-neg18", deg: -18 },
  { className: "tree-icon--rot-neg12", deg: -12 },
  { className: "tree-icon--rot-neg6", deg: -6 },
  { className: "tree-icon--rot-6", deg: 6 },
  { className: "tree-icon--rot-12", deg: 12 },
  { className: "tree-icon--rot-18", deg: 18 },
  { className: "tree-icon--rot-24", deg: 24 },
  { className: "tree-icon--rot-30", deg: 30 },
];
const TREE_ROTATION_CLASSES = TREE_ROTATION_VARIANTS.map((v) => v.className);
const TREE_ROTATION_DEG_BY_CLASS = Object.fromEntries(
  TREE_ROTATION_VARIANTS.map((v) => [v.className, v.deg]),
);

function blockageMarkerIconSvg() {
  return '<svg class="avoid-marker-icon" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="24" height="24" fill="none" viewBox="0 0 24 24"><path stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm-4.5 9h9"/></svg>';
}

function parkingMarkerIconSvg() {
  return '<svg class="parking-pin-icon" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="24" height="24" fill="currentColor" viewBox="0 0 24 24"><path fill-rule="evenodd" d="M4 4a2 2 0 0 0-2 2v9a1 1 0 0 0 1 1h.535a3.5 3.5 0 1 0 6.93 0h3.07a3.5 3.5 0 1 0 6.93 0H21a1 1 0 0 0 1-1v-4a.999.999 0 0 0-.106-.447l-2-4A1 1 0 0 0 19 6h-5a2 2 0 0 0-2-2H4Zm14.192 11.59.016.02a1.5 1.5 0 1 1-.016-.021Zm-10 0 .016.02a1.5 1.5 0 1 1-.016-.021Zm5.806-5.572v-2.02h4.396l1 2.02h-5.396Z" clip-rule="evenodd"/></svg>';
}

function placePinHtml(category, content, label) {
  return `<span class="place-pin place-pin--${category}" title="${escapeHtml(label)}"><svg class="place-pin-shape" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M11.906 1.994a8.002 8.002 0 0 1 8.09 8.421 7.996 7.996 0 0 1-1.297 3.957.996.996 0 0 1-.133.204l-.108.129c-.178.243-.37.477-.573.699l-5.112 6.224a1 1 0 0 1-1.545 0L5.982 15.26l-.002-.002a18.146 18.146 0 0 1-.309-.38l-.133-.163a.999.999 0 0 1-.13-.202 7.995 7.995 0 0 1 6.498-12.518Z"/></svg><span class="place-pin-content">${content}</span></span>`;
}

function parkingTooltipLabel() {
  return "Parking";
}

export function createMapController({
  enableRotation = false,
  isPhone = false,
} = {}) {
  const isPhoneViewport = window.matchMedia("(max-width: 720px)");
  // Keep rotated phone canvases within mobile browser size limits.
  const rendererPadding = enableRotation ? 0.25 : 0.95;
  const bakedRenderer = L.canvas({ padding: rendererPadding });
  const buildingRenderer = L.svg({ padding: rendererPadding });
  const routeRenderer = L.svg({ padding: rendererPadding });
  const map = L.map("map", {
    zoomControl: false,
    attributionControl: false,
    keyboard: false,
    minZoom: isPhoneViewport.matches ? 17 : 15,
    maxZoom: isPhoneViewport.matches ? 20 : 22,
    preferCanvas: true,
    renderer: bakedRenderer,
    zoomAnimation: true,
    fadeAnimation: true,
    markerZoomAnimation: true,
    zoomSnap: 1,
    zoomDelta: 1,
    scrollWheelZoom: false,
    doubleClickZoom: !window.matchMedia("(pointer: coarse)").matches,
    ...(enableRotation && {
      rotate: true,
      touchRotate: true,
      touchPitch: false,
      shiftKeyRotate: false,
      pitchDrag: false,
      rotateControl: {
        position: "bottomright",
        closeOnZeroBearing: true,
        visualizePitch: false,
      },
    }),
  });
  if (enableRotation) installPhoneGestureControl(map);
  // Keep the non-interactive building canvas above the base map, below SVG overlays.
  bakedRenderer.addTo(map);
  map.whenReady(() => {
    map.getContainer()
      .querySelectorAll(".leaflet-control a, .leaflet-control button")
      .forEach((control) => control.setAttribute("tabindex", "-1"));

    const pane = map.createPane("buildingFootprints", map.getPane("overlayPane"));
    pane.style.zIndex = "150";
    pane.style.pointerEvents = "none";

    // Customize compass reset button icon on phones
    if (enableRotation && isPhone) {
      const rotateControl = document.querySelector(".leaflet-control-rotate a");
      if (rotateControl) {
        rotateControl.innerHTML = '<svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="24" height="24" fill="currentColor" viewBox="0 0 24 24"><path fill-rule="evenodd" d="M12 2a1 1 0 0 1 .932.638l7 18a1 1 0 0 1-1.326 1.281L13 19.517V13a1 1 0 1 0-2 0v6.517l-5.606 2.402a1 1 0 0 1-1.326-1.281l7-18A1 1 0 0 1 12 2Z" clip-rule="evenodd"/></svg>';
        rotateControl.setAttribute("title", "Reset north");
        rotateControl.setAttribute("aria-label", "Reset north");
        const compassIcon = rotateControl.querySelector("svg");
        let lastBearing = typeof map.getBearing === "function" ? map.getBearing() : 0;
        let cumulativeBearing = lastBearing;
        const updateCompass = () => {
          if (!compassIcon) return;
          const bearing = typeof map.getBearing === "function" ? map.getBearing() : 0;
          let delta = bearing - lastBearing;
          if (delta > 180) delta -= 360;
          if (delta < -180) delta += 360;
          cumulativeBearing += delta;
          lastBearing = bearing;
          compassIcon.style.transform = `rotate(${-cumulativeBearing}deg)`;
        };
        updateCompass();
        map.on("rotate", updateCompass);
      }
    }
  });
  const buildingCanvas = L.canvas({
    padding: rendererPadding,
    pane: "buildingFootprints",
  });
  let lastWheelZoomAt = 0;

  function installSingleStepWheelZoom() {
    const container = map.getContainer();
    container.addEventListener(
      "wheel",
      (evt) => {
        if (!evt || typeof evt.deltaY !== "number" || evt.deltaY === 0) return;
        evt.preventDefault();

        const now = performance.now();
        if (now - lastWheelZoomAt < WHEEL_ZOOM_COOLDOWN_MS) return;
        lastWheelZoomAt = now;

        const step = evt.deltaY < 0 ? 1 : -1;
        const nextZoom = Math.max(
          map.getMinZoom(),
          Math.min(map.getMaxZoom(), map.getZoom() + step),
        );
        if (nextZoom !== map.getZoom()) map.setZoom(nextZoom);
      },
      { passive: false },
    );
  }
  installSingleStepWheelZoom();

  const navControl = L.control({ position: "bottomright" });
  navControl.onAdd = function () {
    const container = L.DomUtil.create(
      "div",
      "leaflet-bar leaflet-control recenter-control",
    );

    const zoomIn = L.DomUtil.create("a", "", container);
    zoomIn.href = "#";
    zoomIn.title = "Zoom in";
    zoomIn.setAttribute("role", "button");
    zoomIn.setAttribute("aria-label", "Zoom in");
    zoomIn.innerHTML =
      '<svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="24" height="24" fill="none" viewBox="0 0 24 24"><path stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 12h14m-7 7V5"/></svg>';

    const center = L.DomUtil.create("a", "", container);
    center.href = "#";
    center.title = "Center map";
    center.setAttribute("role", "button");
    center.setAttribute("aria-label", "Center map");
    center.innerHTML =
      '<svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="24" height="24" fill="none" viewBox="0 0 24 24"><path stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 8h4V4m12 4h-4V4M4 16h4v4m12-4h-4v4"/></svg>';

    const zoomOut = L.DomUtil.create("a", "", container);
    zoomOut.href = "#";
    zoomOut.title = "Zoom out";
    zoomOut.setAttribute("role", "button");
    zoomOut.setAttribute("aria-label", "Zoom out");
    zoomOut.innerHTML =
      '<svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="24" height="24" fill="none" viewBox="0 0 24 24"><path stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 12h14"/></svg>';

    L.DomEvent.disableClickPropagation(container);
    L.DomEvent.on(zoomIn, "click", (e) => {
      L.DomEvent.preventDefault(e);
      map.zoomIn();
    });
    L.DomEvent.on(center, "click", (e) => {
      L.DomEvent.preventDefault(e);
      recenterMap();
    });
    L.DomEvent.on(zoomOut, "click", (e) => {
      L.DomEvent.preventDefault(e);
      map.zoomOut();
    });
    return container;
  };
  navControl.addTo(map);

  const layers = {
    context: L.layerGroup().addTo(map),
    landuse: L.layerGroup().addTo(map),
    leisure: L.layerGroup().addTo(map),
    leisureCourts: L.layerGroup().addTo(map),
    leisureDots: L.layerGroup().addTo(map),
    roadNames: L.layerGroup().addTo(map),
    cityBlocks: L.layerGroup().addTo(map),
    contextWaterEdge: L.layerGroup().addTo(map),
    contextWaterCore: L.layerGroup().addTo(map),
    footpathsCasing: L.layerGroup().addTo(map),
    footpaths: L.layerGroup().addTo(map),
    roadsVerge: L.layerGroup().addTo(map),
    roadsCasing: L.layerGroup().addTo(map),
    roads: L.layerGroup().addTo(map),
    roadsCenter: L.layerGroup().addTo(map),
    contextRoadsCasing: L.layerGroup().addTo(map),
    contextRoads: L.layerGroup().addTo(map),
    contextRoadsCenter: L.layerGroup().addTo(map),
    obstacle: L.layerGroup(),
    administrative: L.layerGroup().addTo(map),
    amenities: L.layerGroup().addTo(map),
    buildings: L.layerGroup().addTo(map),
    parking: L.layerGroup().addTo(map),
    parkingIcons: L.layerGroup().addTo(map),
    barriers: L.layerGroup().addTo(map),
    wallBarriers: L.layerGroup().addTo(map),
    pois: L.layerGroup().addTo(map),
    route: L.layerGroup().addTo(map),
    gate: L.layerGroup().addTo(map),
  };

  const buildingLayerById = new Map(); // "block|lot" (lowercased) -> { layer, props }
  const cityBlockLayersByKey = new Map(); // block key (e.g. "18", "14A") -> { layers: [...], props }
  const blockSelect = document.getElementById("block-select");
  const lotSelect = document.getElementById("lot-select");
  const routePanel = document.getElementById("route-panel");
  const routeUnitEl = document.getElementById("route-unit");
  const routeMetaEl = document.getElementById("route-meta");
  const routeEtaRowsEl = document.getElementById("route-eta-rows");
  const routeNarrativeEl = document.getElementById("route-narrative");
  const routeDismissBtn = document.getElementById("route-dismiss");
  const routeClearBtn = document.getElementById("route-clear");
  const routeRerouteBtn = document.getElementById("route-reroute");
  const routeInfoBtn = document.getElementById("route-info-toggle");
  const rerouteBanner = document.getElementById("reroute-banner");

  let highlighted = null;
  let dataBounds = null;

  // road-network graph used to animate a route from the subdivision gate to a house
  let roadGraph = null; // drivable roads only, footways/paths excluded
  let roadNameByEdge = new Map(); // undirected edge "a|b" -> road name
  let roadNameCandidates = []; // [{ name, latlng }]
  let mainRoadComponent = null;
  let gateNodeKey = null;
  let gateMarker = null; // draggable marker letting the user relocate the route's starting point
  let gateMoved = false; // true once the user drags the gate marker away from its default position
  let routeAnimId = null;
  let routeAnimPauseLocks = 0;
  let activeDest = null; // { destCenter, bounds } for the currently highlighted building
  let lastEtaInfo = null; // { latlng, distanceMeters, pathLatLngs } for reopening route details
  let avoidMode = false;
  let rerouteBlocked = false;
  let avoidMarker = null;
  let avoidedEdgeKeys = new Set();
  let avoidPickHandler = null;
  let panelHideTimer = null;
  let panelMode = "route"; // "route" | "block"
  let unitCountByBlock = new Map();
  let routeDebugEnabled = readRouteDebugEnabled();
  let activeRoutePathLatLngs = null;
  let administrativeSourceMarkers = [];
  let welcomeDriftActive = false;
  let lastWelcomeLabelRefresh = -Infinity;

  function setWelcomeDriftActive(active) {
    welcomeDriftActive = active;
    map.getContainer().classList.toggle("welcome-drift-active", active);
    lastWelcomeLabelRefresh = -Infinity;
    if (!active) refreshRoadNameLabels();
  }

  function syncRouteAnimationPauseClass() {
    map
      .getContainer()
      .classList.toggle("route-animation-paused", routeAnimPauseLocks > 0);
  }

  function pauseRouteAnimation() {
    routeAnimPauseLocks++;
    syncRouteAnimationPauseClass();
  }

  function resumeRouteAnimation() {
    routeAnimPauseLocks = Math.max(0, routeAnimPauseLocks - 1);
    syncRouteAnimationPauseClass();
  }

  function shouldHideVehicleEtaRows() {
    return panelMode === "block" || isPhoneViewport.matches;
  }

  function syncVehicleEtaRowsVisibility() {
    if (routeEtaRowsEl) routeEtaRowsEl.hidden = shouldHideVehicleEtaRows();
  }

  const handlePhoneViewportChange = () => {
    if (panelMode === "route") syncVehicleEtaRowsVisibility();
  };
  if (typeof isPhoneViewport.addEventListener === "function") {
    isPhoneViewport.addEventListener("change", handlePhoneViewportChange);
  } else if (typeof isPhoneViewport.addListener === "function") {
    isPhoneViewport.addListener(handlePhoneViewportChange);
  }
  let administrativeClusterMarkers = [];
  let amenitiesSourceMarkers = [];
  let amenitiesClusterMarkers = [];

  // Small console API for debugging route narrative decisions.
  if (typeof window !== "undefined") {
    window.ecoverdeRouteDebug = {
      get enabled() {
        return routeDebugEnabled;
      },
      set enabled(value) {
        routeDebugEnabled = setRouteDebugEnabled(Boolean(value));
      },
      toggle() {
        routeDebugEnabled = setRouteDebugEnabled(!routeDebugEnabled);
        return routeDebugEnabled;
      },
    };
  }

  routeInfoBtn?.addEventListener("click", () => {
    if (isRoutePanelVisible()) {
      hideRoutePanel();
    } else {
      showRoutePanel();
    }
  });
  routeDismissBtn?.addEventListener("click", () => {
    hideRoutePanel();
    if (isPhone && routeInfoBtn && !routeInfoBtn.hidden) {
      routeInfoBtn.focus({ preventScroll: true });
    }
  });
  routeClearBtn?.addEventListener("click", () => clearSelection());
  routeRerouteBtn?.addEventListener("click", () => {
    if (avoidMode) {
      endAvoidRoadPickMode();
      return;
    }
    beginAvoidRoadPick();
  });
  updateRerouteButtonState();
  let phoneGestureActive = false;
  let deferredZoomRefresh = false;
  let deferredMoveRefresh = false;
  let deferredRotationRefresh = false;

  function refreshAfterZoom() {
    refreshRoadNameLabels();
    applyBuildingStrokeScale();
    applyRoadStrokeScale();
    applyTreeSizeScale();
    clearTreeZoomAnimationScale();
    updateTreeRouteOcclusion(activeRoutePathLatLngs);
    updateAdministrativeClusters();
    updateAmenitiesClusters();
    bringGroupToFront(layers.roadNames);
  }
  function refreshAfterMove() {
    if (welcomeDriftActive) {
      const now = performance.now();
      if (now - lastWelcomeLabelRefresh < 500) return;
      lastWelcomeLabelRefresh = now;
    }
    refreshRoadNameLabels();
    bringGroupToFront(layers.roadNames);
  }
  function refreshAfterRotation() {
    refreshRoadNameLabels();
    updateTreeRouteOcclusion(activeRoutePathLatLngs);
    updateAdministrativeClusters();
    updateAmenitiesClusters();
  }

  map.on("zoomend", () => {
    if (phoneGestureActive && enableRotation) {
      deferredZoomRefresh = true;
      return;
    }
    if (phoneGestureActive) {
      phoneGestureActive = false;
      deferredMoveRefresh = false;
      map.getContainer().classList.remove("phone-gesture-active");
    }
    refreshAfterZoom();
  });
  map.on("moveend", () => {
    if (phoneGestureActive) {
      deferredMoveRefresh = true;
      return;
    }
    refreshAfterMove();
  });
  if (enableRotation) {
    let rotationRefreshTimer = null;
    map.on("phonegesturestart", () => {
      phoneGestureActive = true;
      clearTimeout(rotationRefreshTimer);
    });
    map.on("phonegestureend", () => {
      phoneGestureActive = false;
      if (deferredZoomRefresh) {
        refreshAfterZoom();
      } else if (deferredRotationRefresh) {
        refreshAfterRotation();
      } else if (deferredMoveRefresh) {
        refreshAfterMove();
      }
      deferredZoomRefresh = deferredMoveRefresh = deferredRotationRefresh = false;
    });
    map.on("rotate", () => {
      clearTimeout(rotationRefreshTimer);
      if (phoneGestureActive) {
        deferredRotationRefresh = true;
        return;
      }
      rotationRefreshTimer = setTimeout(refreshAfterRotation, 120);
    });
    map.on("unload", () => clearTimeout(rotationRefreshTimer));
  } else if (isPhone) {
    map.on("zoomstart", () => {
      phoneGestureActive = true;
      map.getContainer().classList.add("phone-gesture-active");
    });
    map.on("unload", () => {
      map.getContainer().classList.remove("phone-gesture-active");
    });
  }
  map.on("dragstart", pauseRouteAnimation);
  map.on("dragend", resumeRouteAnimation);
  map.on("zoomanim", (event) => {
    applyTreeZoomAnimationScale(2 ** (event.zoom - map.getZoom()));
  });

  function loadData(url) {
    fetch(url, { cache: "no-store" })
      .then((res) => res.json())
      .then(renderData)
      .catch((err) => console.error("Failed to load map data", err));
  }

  function renderData(collection) {
    layers.leisureDots.clearLayers();
    layers.roadNames.clearLayers();
    layers.obstacle.clearLayers();
    layers.administrative.clearLayers();
    layers.amenities.clearLayers();
    layers.parking.clearLayers();
    layers.parkingIcons.clearLayers();
    layers.footpathsCasing.clearLayers();
    layers.footpaths.clearLayers();
    layers.barriers.clearLayers();
    layers.wallBarriers.clearLayers();
    administrativeSourceMarkers = [];
    administrativeClusterMarkers = [];
    amenitiesSourceMarkers = [];
    amenitiesClusterMarkers = [];
    roadNameByEdge = new Map();
    roadNameCandidates = [];
    const lotsByBlock = new Map(); // block -> Set(lot)

    const geoJsonLayer = L.geoJSON(collection, {
      style: (feature) => {
        const style = styleForFeature(feature);
        if (feature.properties?.category !== "building") return style;
        return {
          ...style,
          renderer: buildingCanvas,
          interactive: false,
          smoothFactor: 0,
        };
      },
      pointToLayer: pointToLayer,
      renderer: bakedRenderer,
      onEachFeature: (feature, layer) => {
        const props = feature.properties || {};

        if (props.category === "building" && props.block && props.lot) {
          buildingLayerById.set(`${props.block}|${props.lot}`.toLowerCase(), {
            layer,
            props,
          });
          if (!lotsByBlock.has(props.block))
            lotsByBlock.set(props.block, new Set());
          lotsByBlock.get(props.block).add(props.lot);
        }
        if (props.category === "cityblock" && props.block) {
          if (!cityBlockLayersByKey.has(props.block))
            cityBlockLayersByKey.set(props.block, { layers: [], props });
          cityBlockLayersByKey.get(props.block).layers.push(layer);
        }
        if (props.category === "road") {
          indexRoadEdgeNames(feature);
          const isWalkHighway = WALK_HIGHWAYS.has(
            String(props.highway || "").toLowerCase(),
          );
          const roadStyleContext = {
            zoom: map.getZoom(),
            lat: layer.getBounds().getCenter().lat,
          };
          layer._roadRefLat = roadStyleContext.lat;
          const vergeStyle = roadVergeStyle(props, roadStyleContext);
          if (vergeStyle) {
            const vergeLayer = L.polyline(layer.getLatLngs(), {
              ...vergeStyle,
              renderer: bakedRenderer,
              noClip: true,
            });
            vergeLayer.feature = layer.feature;
            vergeLayer._roadRefLat = roadStyleContext.lat;
            layers.roadsVerge.addLayer(vergeLayer);
          }
          const casingStyle = roadCasingStyle(props, roadStyleContext);
          if (casingStyle) {
            const casingLayer = L.polyline(layer.getLatLngs(), {
              ...casingStyle,
              renderer: bakedRenderer,
              noClip: true,
            });
            casingLayer.feature = layer.feature;
            casingLayer._roadRefLat = roadStyleContext.lat;
            if (isWalkHighway) {
              layers.footpathsCasing.addLayer(casingLayer);
            } else {
              layers.roadsCasing.addLayer(casingLayer);
            }
          }
          const centerlineStyle = roadCenterlineStyle(props, roadStyleContext);
          if (centerlineStyle) {
            const centerLayer = L.polyline(layer.getLatLngs(), {
              ...centerlineStyle,
              renderer: bakedRenderer,
              noClip: true,
            });
            centerLayer.feature = layer.feature;
            centerLayer._roadRefLat = roadStyleContext.lat;
            layers.roadsCenter.addLayer(centerLayer);
          }
          if (props.name) {
            const candidate = createRoadNameCandidate(layer, props.name);
            if (candidate) roadNameCandidates.push(candidate);
          }
        }
        if (props.category === "context-road") {
          const styleContext = {
            zoom: map.getZoom(),
            lat: layer.getBounds().getCenter().lat,
          };
          layer._roadRefLat = styleContext.lat;

          layers.contextRoadsCasing.addLayer(
            Object.assign(
              L.polyline(layer.getLatLngs(), {
                ...contextRoadCasingStyle(props, styleContext),
                renderer: bakedRenderer,
                noClip: true,
              }),
              { feature: layer.feature, _roadRefLat: styleContext.lat },
            ),
          );
          const centerStyle = contextRoadCenterlineStyle(props, styleContext);
          if (centerStyle) {
            layers.contextRoadsCenter.addLayer(
              Object.assign(
                L.polyline(layer.getLatLngs(), {
                  ...centerStyle,
                  renderer: bakedRenderer,
                  noClip: true,
                }),
                { feature: layer.feature, _roadRefLat: styleContext.lat },
              ),
            );
          }
        }
        if (props.category === "context-water") {
          const styleContext = {
            zoom: map.getZoom(),
            lat: layer.getBounds().getCenter().lat,
          };

          layers.contextWaterEdge.addLayer(
            Object.assign(
              L.polyline(layer.getLatLngs(), {
                ...contextWaterEdgeStyle(props, styleContext),
                renderer: bakedRenderer,
                noClip: true,
              }),
              { feature: layer.feature, _roadRefLat: styleContext.lat },
            ),
          );
          layers.contextWaterCore.addLayer(
            Object.assign(
              L.polyline(layer.getLatLngs(), {
                ...contextWaterCoreStyle(props, styleContext),
                renderer: bakedRenderer,
                noClip: true,
              }),
              { feature: layer.feature, _roadRefLat: styleContext.lat },
            ),
          );
        }
      },
    });

    dataBounds = null; // computed below, excluding "context-*" features so they don't skew the default fit

    geoJsonLayer.eachLayer((layer) => {
      const category = layer.feature.properties.category;
      const props = layer.feature?.properties || {};

      if (category === "parking" && typeof layer.getBounds === "function") {
        const center = layer.getBounds().getCenter();
        const label = parkingTooltipLabel(props);
        const marker = L.marker(center, {
          icon: L.divIcon({
            className: "admin-pin parking-pin",
            html: placePinHtml("amenity", parkingMarkerIconSvg(), label),
            iconSize: [36, 36],
            iconAnchor: [18, 33],
          }),
          keyboard: false,
          zIndexOffset: 900,
        }).bindTooltip(label, {
          direction: "top",
          offset: [0, -33],
          opacity: 0.92,
        });
        amenitiesSourceMarkers.push(marker);
        layers.parkingIcons.addLayer(marker);
      }

      let group = layers[groupForCategory(category)] || layers.buildings;
      if (category === "barrier" && String(props.barrier || "") === "wall") {
        group = layers.wallBarriers;
      }
      if (
        category === "road" &&
        WALK_HIGHWAYS.has(String(props.highway || "").toLowerCase())
      ) {
        group = layers.footpaths;
      }
      if (
        category === "leisure" &&
        (props.sport === "basketball" || props.surface === "concrete")
      ) {
        // Draw hard courts above generic leisure fills so they remain visible.
        group = layers.leisureCourts;
      }
      group.addLayer(layer);
      if (category === "leisure") {
        if (props.leisure === "park" || props.leisure === "garden") {
          addParkCenterShade(layer);
        }
        if (
          !(props.sport === "basketball" || props.surface === "concrete") &&
          props.leisure !== "garden" &&
          props.leisure !== "park"
        ) {
          addLeisureTextureDots(layer);
        }
      }

      if (!category.startsWith("context-")) {
        const layerBounds = layer.getBounds
          ? layer.getBounds()
          : L.latLngBounds([layer.getLatLng(), layer.getLatLng()]);
        dataBounds = dataBounds ? dataBounds.extend(layerBounds) : layerBounds;
      }
    });

    populateBlockSelect(lotsByBlock, cityBlockLayersByKey);
    unitCountByBlock = new Map(
      [...lotsByBlock.entries()].map(([block, lots]) => [block, lots.size]),
    );

    roadGraph = buildRoadGraph(collection.features);
    mainRoadComponent = largestComponentKeys(roadGraph);
    gateNodeKey = findGateNodeKey(
      collection.features,
      roadGraph,
      mainRoadComponent,
    );
    initGateMarker();

    map.fitBounds(dataBounds, { padding: [20, 20] });
    // pad by 50% so panning can push the subdivision halfway off-screen, but never fully away
    map.setMaxBounds(dataBounds.pad(0.5));
    updateMinZoom();
    if (gateMarker) {
      // +log2(1.5) zoom levels magnifies the view by 50%
      map.setView(
        gateMarker.getLatLng(),
        map.getMaxZoom() - 3 + Math.log2(1.5),
        { animate: false },
      );
      // shift the view north and west so the gate sits near the bottom, slightly right of center
      map.panBy([-map.getSize().x * 0.1, -map.getSize().y * 0.3], {
        animate: false,
      });
    }
    window.addEventListener("resize", updateMinZoom);
    populateObstaclePins(collection.features);
    populateAdministrativePins(collection.features);
    ensureScrapyardPattern();
    updateAdministrativeClusters();
    applyBuildingStrokeScale();
    applyRoadStrokeScale();
    applyRoadLayerOrder();
    refreshRoadNameLabels();
    applyTreeNeighborRotationDiversity();
    applyTreeSizeScale();
  }

  function bringGroupToFront(group) {
    if (!group || typeof group.eachLayer !== "function") return;
    group.eachLayer((layer) => layer?.bringToFront && layer.bringToFront());
  }

  function bringGroupToBack(group) {
    if (!group || typeof group.eachLayer !== "function") return;
    group.eachLayer((layer) => layer?.bringToBack && layer.bringToBack());
  }

  function applyRoadLayerOrder() {
    // Keep water under footpaths and both under regular roads.
    bringGroupToBack(layers.contextWaterCore);
    bringGroupToBack(layers.contextWaterEdge);
    bringGroupToFront(layers.footpathsCasing);
    bringGroupToFront(layers.footpaths);
    bringGroupToFront(layers.roadsVerge);
    bringGroupToFront(layers.roadsCasing);
    bringGroupToFront(layers.roads);
    bringGroupToFront(layers.roadsCenter);

    // Highways from context-road should sit above all other road layers.
    bringGroupToFront(layers.contextRoadsCasing);
    bringGroupToFront(layers.contextRoads);
    bringGroupToFront(layers.contextRoadsCenter);

    // Parking should remain visible over roads.
    bringGroupToFront(layers.parking);
    bringGroupToFront(layers.parkingIcons);
    bringGroupToFront(layers.leisureCourts);
    bringGroupToFront(layers.amenities);

    // Keep walls above other vector overlays. Fences remain in the normal barrier layer.
    bringGroupToFront(layers.wallBarriers);

    // Road names should render above all map overlays.
    bringGroupToFront(layers.roadNames);
  }

  function ensureScrapyardPattern() {
    const svg = map.getPanes()?.overlayPane?.querySelector("svg");
    if (!svg) return;

    let defs = svg.querySelector("defs");
    if (!defs) {
      defs = document.createElementNS("http://www.w3.org/2000/svg", "defs");
      svg.insertBefore(defs, svg.firstChild || null);
    }

    if (defs.querySelector("#scrapyard-stripes-pattern")) return;

    const pattern = document.createElementNS(
      "http://www.w3.org/2000/svg",
      "pattern",
    );
    pattern.setAttribute("id", "scrapyard-stripes-pattern");
    pattern.setAttribute("patternUnits", "userSpaceOnUse");
    pattern.setAttribute("width", "38");
    pattern.setAttribute("height", "38");
    pattern.setAttribute("patternTransform", "rotate(-25)");

    const bg = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    bg.setAttribute("x", "0");
    bg.setAttribute("y", "0");
    bg.setAttribute("width", "38");
    bg.setAttribute("height", "38");
    bg.setAttribute("fill", "#b9d89a");

    const stripe = document.createElementNS(
      "http://www.w3.org/2000/svg",
      "rect",
    );
    stripe.setAttribute("x", "0");
    stripe.setAttribute("y", "0");
    stripe.setAttribute("width", "16");
    stripe.setAttribute("height", "38");
    stripe.setAttribute("fill", "#a5cb74");

    pattern.appendChild(bg);
    pattern.appendChild(stripe);
    defs.appendChild(pattern);
  }

  function roadStyleContextForLayer(layer) {
    let lat = Number.isFinite(layer?._roadRefLat) ? layer._roadRefLat : null;
    if (!Number.isFinite(lat)) {
      if (typeof layer?.getBounds === "function") {
        const bounds = layer.getBounds();
        lat =
          bounds?.isValid && bounds.isValid() ? bounds.getCenter().lat : null;
      }
    }
    if (!Number.isFinite(lat) && typeof layer?.getLatLng === "function") {
      lat = layer.getLatLng()?.lat;
    }
    return { zoom: map.getZoom(), lat: Number.isFinite(lat) ? lat : 14.5 };
  }

  function treePixelSizeForMeters(sizeMeters, lat) {
    const latRad = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180;
    const metersPerPixel =
      (156543.03392 * Math.cos(latRad)) / Math.pow(2, map.getZoom());
    return sizeMeters / Math.max(metersPerPixel, 1e-9);
  }

  function buildTreeDivIcon(variant, sizePx) {
    const glyphClasses = `${variant.assetClass} ${variant.rotationClass}${variant.flipped ? " tree-icon--flip" : ""}`;
    return L.divIcon({
      className: "tree-icon",
      html: `<span class="tree-icon__glyph ${glyphClasses}"></span>`,
      iconSize: [sizePx, sizePx],
      iconAnchor: [sizePx / 2, sizePx * 0.9],
    });
  }

  function rotationSeedIndex(latlng) {
    const a = Math.round((latlng.lat + 90) * 100000);
    const b = Math.round((latlng.lng + 180) * 100000);
    const seed = Math.abs((a * 31 + b * 17) ^ (a * 13));
    return seed % TREE_ROTATION_CLASSES.length;
  }

  function rotationDistanceScore(className, usedClasses) {
    const deg = TREE_ROTATION_DEG_BY_CLASS[className];
    if (!Number.isFinite(deg) || !usedClasses.length) return Infinity;
    let minDist = Infinity;
    for (const used of usedClasses) {
      const usedDeg = TREE_ROTATION_DEG_BY_CLASS[used];
      if (!Number.isFinite(usedDeg)) continue;
      const dist = Math.abs(deg - usedDeg);
      if (dist < minDist) minDist = dist;
    }
    return minDist;
  }

  function applyTreeNeighborRotationDiversity() {
    const markers = [];
    const collect = (group) => {
      group.eachLayer((layer) => {
        if (!layer?._treeVariant || typeof layer.getLatLng !== "function")
          return;
        markers.push(layer);
      });
    };

    collect(layers.pois);
    if (!markers.length) return;

    // Stable order keeps layout consistent across re-renders.
    markers.sort((a, b) => {
      const pa = a.getLatLng();
      const pb = b.getLatLng();
      if (pa.lat !== pb.lat) return pa.lat - pb.lat;
      return pa.lng - pb.lng;
    });

    const placed = [];
    for (const marker of markers) {
      const here = marker.getLatLng();
      const usedByNeighbors = [];
      for (const prev of placed) {
        const there = prev.getLatLng();
        if (
          map.distance(here, there) <= TREE_NEIGHBOR_ROTATION_CLEARANCE_METERS
        ) {
          usedByNeighbors.push(prev._treeVariant.rotationClass);
        }
      }

      const start = rotationSeedIndex(here);
      let chosen = marker._treeVariant.rotationClass;
      let bestScore = rotationDistanceScore(chosen, usedByNeighbors);
      for (let i = 0; i < TREE_ROTATION_CLASSES.length; i++) {
        const candidate =
          TREE_ROTATION_CLASSES[(start + i) % TREE_ROTATION_CLASSES.length];
        const score = rotationDistanceScore(candidate, usedByNeighbors);
        if (score > bestScore) {
          chosen = candidate;
          bestScore = score;
        }
      }

      if (marker._treeVariant.rotationClass !== chosen) {
        marker._treeVariant.rotationClass = chosen;
        const sizePx =
          marker._treePixelSize ||
          treePixelSizeForMeters(marker._treeVariant.sizeMeters, here.lat);
        marker.setIcon(buildTreeDivIcon(marker._treeVariant, sizePx));
        marker._treePixelSize = sizePx;
      }

      placed.push(marker);
    }
  }

  function updateTreeMarkerElementSize(layer, sizePx) {
    const iconEl = layer && layer._icon;
    if (!iconEl) return false;

    iconEl.style.width = `${sizePx}px`;
    iconEl.style.height = `${sizePx}px`;
    iconEl.style.marginLeft = `${-(sizePx / 2)}px`;
    iconEl.style.marginTop = `${-(sizePx * 0.9)}px`;

    return true;
  }

  // Driven by one CSS variable (see .leaflet-zoom-anim in style.css) instead of
  // touching every tree element on each zoom, which caused lag on large datasets.
  function applyTreeZoomAnimationScale(scale) {
    map.getContainer().style.setProperty("--tree-zoom-scale", String(scale));
  }

  function clearTreeZoomAnimationScale() {
    map.getContainer().style.removeProperty("--tree-zoom-scale");
  }
  function applyTreeSizeScale() {
    const scaleLayer = (layerGroup) => {
      layerGroup.eachLayer((layer) => {
        const variant = layer?._treeVariant;
        if (
          !variant ||
          typeof layer.getLatLng !== "function" ||
          typeof layer.setIcon !== "function"
        )
          return;
        const lat = layer.getLatLng()?.lat;
        if (!Number.isFinite(lat)) return;
        const sizePx = treePixelSizeForMeters(variant.sizeMeters, lat);
        if (Math.abs((layer._treePixelSize ?? 0) - sizePx) < 0.12) return;

        // Update live DOM size first for smooth zoom animation; only rebuild icon when needed.
        const resizedInPlace = updateTreeMarkerElementSize(layer, sizePx);
        if (!resizedInPlace) {
          layer.setIcon(buildTreeDivIcon(variant, sizePx));
        }

        if (layer.options?.icon?.options) {
          layer.options.icon.options.iconSize = [sizePx, sizePx];
          layer.options.icon.options.iconAnchor = [sizePx / 2, sizePx * 0.9];
        }
        layer._treePixelSize = sizePx;
      });
    };

    scaleLayer(layers.pois);
  }

  function applyRoadStrokeScale() {
    layers.contextRoads.eachLayer((layer) => {
      const props = layer.feature?.properties;
      if (
        !props ||
        props.category !== "context-road" ||
        typeof layer.setStyle !== "function"
      )
        return;
      layer.setStyle(contextRoadStyle(props, roadStyleContextForLayer(layer)));
    });

    layers.contextRoadsCasing.eachLayer((layer) => {
      const props = layer.feature?.properties;
      if (
        !props ||
        props.category !== "context-road" ||
        typeof layer.setStyle !== "function"
      )
        return;
      layer.setStyle(
        contextRoadCasingStyle(props, roadStyleContextForLayer(layer)),
      );
    });

    layers.contextRoadsCenter.eachLayer((layer) => {
      const props = layer.feature?.properties;
      if (
        !props ||
        props.category !== "context-road" ||
        typeof layer.setStyle !== "function"
      )
        return;
      const centerStyle = contextRoadCenterlineStyle(
        props,
        roadStyleContextForLayer(layer),
      );
      if (centerStyle) layer.setStyle(centerStyle);
    });

    layers.contextWaterEdge.eachLayer((layer) => {
      const props = layer.feature?.properties;
      if (
        !props ||
        props.category !== "context-water" ||
        typeof layer.setStyle !== "function"
      )
        return;
      layer.setStyle(
        contextWaterEdgeStyle(props, roadStyleContextForLayer(layer)),
      );
    });

    layers.contextWaterCore.eachLayer((layer) => {
      const props = layer.feature?.properties;
      if (
        !props ||
        props.category !== "context-water" ||
        typeof layer.setStyle !== "function"
      )
        return;
      layer.setStyle(
        contextWaterCoreStyle(props, roadStyleContextForLayer(layer)),
      );
    });

    layers.footpathsCasing.eachLayer((layer) => {
      const props = layer.feature?.properties;
      if (
        !props ||
        props.category !== "road" ||
        typeof layer.setStyle !== "function"
      )
        return;
      layer.setStyle(roadCasingStyle(props, roadStyleContextForLayer(layer)));
    });

    layers.footpaths.eachLayer((layer) => {
      const props = layer.feature?.properties;
      if (
        !props ||
        props.category !== "road" ||
        typeof layer.setStyle !== "function"
      )
        return;
      layer.setStyle(roadStyle(props, roadStyleContextForLayer(layer)));
    });

    layers.roads.eachLayer((layer) => {
      const props = layer.feature?.properties;
      if (
        !props ||
        props.category !== "road" ||
        typeof layer.setStyle !== "function"
      )
        return;
      layer.setStyle(roadStyle(props, roadStyleContextForLayer(layer)));
    });

    layers.roadsVerge.eachLayer((layer) => {
      const props = layer.feature?.properties;
      if (!props || typeof layer.setStyle !== "function") return;
      layer.setStyle(roadVergeStyle(props, roadStyleContextForLayer(layer)));
    });

    layers.roadsCasing.eachLayer((layer) => {
      const props = layer.feature?.properties;
      if (!props || typeof layer.setStyle !== "function") return;
      layer.setStyle(roadCasingStyle(props, roadStyleContextForLayer(layer)));
    });

    layers.roadsCenter.eachLayer((layer) => {
      const props = layer.feature?.properties;
      if (!props || typeof layer.setStyle !== "function") return;
      const centerStyle = roadCenterlineStyle(
        props,
        roadStyleContextForLayer(layer),
      );
      if (centerStyle) layer.setStyle(centerStyle);
    });
  }

  function applyBuildingStrokeScale() {
    const highlightedLayers = new Set(highlighted?.layers || []);
    layers.buildings.eachLayer((layer) => {
      const props = layer.feature?.properties;
      if (
        !props ||
        props.category !== "building" ||
        typeof layer.setStyle !== "function" ||
        highlightedLayers.has(layer)
      )
        return;
      layer.setStyle(styleForFeature(layer.feature, { zoom: map.getZoom() }));
    });
  }

  function populateObstaclePins(features) {
    if (!Array.isArray(features)) return;
    for (const feature of features) {
      const pin = obstaclePinMetaForFeature(feature);
      if (!pin) continue;
      const latlng = featureCenterLatLng(feature);
      if (!latlng) continue;
      layers.obstacle.addLayer(createObstaclePin(latlng, pin));
    }
  }

  function obstaclePinMetaForFeature(feature) {
    const props = feature?.properties || {};
    const trafficCalming = String(props.traffic_calming || "").toLowerCase();
    const noExit = String(props.noexit || props.no_exit || "").toLowerCase();

    if (
      trafficCalming === "hump" ||
      trafficCalming === "speed_bump" ||
      trafficCalming === "speed hump" ||
      trafficCalming === "bump" ||
      trafficCalming === "table" ||
      trafficCalming === "speed_table"
    ) {
      return { type: "speedBump", label: "Speed Bump" };
    }
    if (noExit === "yes" || noExit === "true" || noExit === "1") {
      return { type: "noExit", label: "No Exit" };
    }
    return null;
  }

  function obstacleIconSvg(type) {
    const common =
      'class="obstacle-pin-icon" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="24" height="24" fill="none" viewBox="0 0 24 24"';
    if (type === "noExit") {
      return `<svg ${common}><path stroke="currentColor" stroke-linecap="round" stroke-width="2.6" d="m6 6 12 12m3-6a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z"/></svg>`;
    }
    return `<svg ${common}><path stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.6" d="M16.881 16H7.119a1 1 0 0 1-.772-1.636l4.881-5.927a1 1 0 0 1 1.544 0l4.88 5.927a1 1 0 0 1-.77 1.636Z"/></svg>`;
  }

  function createObstaclePin(latlng, pin) {
    const toneClass =
      pin.type === "noExit"
        ? "obstacle-pin-badge--no-exit"
        : "obstacle-pin-badge--speed-bump";
    const iconHtml = obstacleIconSvg(pin.type);
    return L.marker(latlng, {
      icon: L.divIcon({
        className: "obstacle-pin",
        html: `<span class="obstacle-pin-badge ${toneClass}" title="${escapeHtml(pin.label)}">${iconHtml}</span>`,
        iconSize: [28, 28],
        iconAnchor: [14, 14],
      }),
      keyboard: false,
    }).bindTooltip(pin.label, {
      direction: "top",
      offset: [0, -20],
      opacity: 0.92,
    });
  }

  function populateAdministrativePins(features) {
    if (!Array.isArray(features)) return;
    const bestByType = new Map();
    const amenityPins = [];
    const modelUnitPins = [];
    const realEstatePins = [];
    const adminOfficePins = [];
    const gazeboPins = [];
    const amenityTypes = new Set([
      "basketball",
      "restroom",
      "pavilion",
      "gazebo",
    ]);
    for (const feature of features) {
      const pin = pinMetaForFeature(feature);
      if (!pin) continue;
      if (amenityTypes.has(pin.type)) {
        amenityPins.push({ feature, pin });
        continue;
      }
      if (pin.type === "modelUnit") {
        modelUnitPins.push({ feature, pin });
        continue;
      }
      if (pin.type === "realEstate") {
        realEstatePins.push({ feature, pin });
        continue;
      }
      if (pin.type === "adminOffice") {
        adminOfficePins.push({ feature, pin });
        continue;
      }
      if (pin.type === "gazebo") {
        gazeboPins.push({ feature, pin });
        continue;
      }
      const existing = bestByType.get(pin.type);
      if (!existing || pin.score > existing.pin.score) {
        bestByType.set(pin.type, { feature, pin });
      }
    }

    for (const { feature, pin } of bestByType.values()) {
      const latlng = featureCenterLatLng(feature);
      if (!latlng) continue;
      const marker = createAdministrativePin(latlng, pin);
      administrativeSourceMarkers.push(marker);
      layers.administrative.addLayer(marker);
    }

    for (const { feature, pin } of amenityPins) {
      const latlng = featureCenterLatLng(feature);
      if (!latlng) continue;
      const marker = createAdministrativePin(latlng, pin, "amenity");
      amenitiesSourceMarkers.push(marker);
      layers.amenities.addLayer(marker);
    }

    for (const { feature, pin } of modelUnitPins) {
      const latlng = featureCenterLatLng(feature);
      if (!latlng) continue;
      const marker = createAdministrativePin(latlng, pin);
      administrativeSourceMarkers.push(marker);
      layers.administrative.addLayer(marker);
    }

    for (const { feature, pin } of realEstatePins) {
      const latlng = featureCenterLatLng(feature);
      if (!latlng) continue;
      const marker = createAdministrativePin(latlng, pin);
      administrativeSourceMarkers.push(marker);
      layers.administrative.addLayer(marker);
    }

    for (const { feature, pin } of adminOfficePins) {
      const latlng = featureCenterLatLng(feature);
      if (!latlng) continue;
      const marker = createAdministrativePin(latlng, pin);
      administrativeSourceMarkers.push(marker);
      layers.administrative.addLayer(marker);
    }

    for (const { feature, pin } of gazeboPins) {
      const latlng = featureCenterLatLng(feature);
      if (!latlng) continue;
      const marker = createAdministrativePin(latlng, pin);
      administrativeSourceMarkers.push(marker);
      layers.administrative.addLayer(marker);
    }
  }

  function setAdministrativeMarkerVisible(marker, visible) {
    marker.setOpacity(visible ? 1 : 0);
    const el = marker.getElement && marker.getElement();
    if (el) el.style.pointerEvents = visible ? "" : "none";
  }

  function clearAdministrativeClusterMarkers() {
    for (const marker of administrativeClusterMarkers) {
      layers.administrative.removeLayer(marker);
    }
    administrativeClusterMarkers = [];
  }

  function setAmenitiesMarkerVisible(marker, visible) {
    marker.setOpacity(visible ? 1 : 0);
    const el = marker.getElement && marker.getElement();
    if (el) el.style.pointerEvents = visible ? "" : "none";
  }

  function clearAmenitiesClusterMarkers() {
    for (const marker of amenitiesClusterMarkers) {
      layers.amenities.removeLayer(marker);
    }
    amenitiesClusterMarkers = [];
  }

  function createAmenitiesClusterMarker(latlng, count) {
    return L.marker(latlng, {
      icon: L.divIcon({
        className: "admin-pin admin-pin-cluster",
        html: placePinHtml(
          "amenity",
          `<span class="place-pin-count">${count}</span>`,
          `${count} overlapping amenities`,
        ),
        iconSize: [36, 36],
        iconAnchor: [18, 33],
      }),
      interactive: false,
      keyboard: false,
    });
  }

  function updateAmenitiesClusters() {
    clearAmenitiesClusterMarkers();

    for (const marker of amenitiesSourceMarkers) {
      setAmenitiesMarkerVisible(marker, true);
    }

    if (
      (!map.hasLayer(layers.amenities) && !map.hasLayer(layers.parkingIcons)) ||
      amenitiesSourceMarkers.length < 2
    ) {
      return;
    }

    const points = amenitiesSourceMarkers.map((marker) =>
      map.latLngToContainerPoint(marker.getLatLng()),
    );
    const visited = new Array(amenitiesSourceMarkers.length).fill(false);

    for (let i = 0; i < amenitiesSourceMarkers.length; i++) {
      if (visited[i]) continue;
      const stack = [i];
      visited[i] = true;
      const groupIndexes = [];

      while (stack.length > 0) {
        const idx = stack.pop();
        groupIndexes.push(idx);

        for (let j = 0; j < amenitiesSourceMarkers.length; j++) {
          if (visited[j]) continue;
          if (points[idx].distanceTo(points[j]) <= ADMIN_PIN_OVERLAP_PX) {
            visited[j] = true;
            stack.push(j);
          }
        }
      }

      if (groupIndexes.length < 2) continue;

      let latSum = 0;
      let lngSum = 0;
      for (const idx of groupIndexes) {
        const marker = amenitiesSourceMarkers[idx];
        setAmenitiesMarkerVisible(marker, false);
        const ll = marker.getLatLng();
        latSum += ll.lat;
        lngSum += ll.lng;
      }

      const center = L.latLng(
        latSum / groupIndexes.length,
        lngSum / groupIndexes.length,
      );
      const clusterMarker = createAmenitiesClusterMarker(
        center,
        groupIndexes.length,
      );
      amenitiesClusterMarkers.push(clusterMarker);
      layers.amenities.addLayer(clusterMarker);
    }

    // Avoid cross-category icon overlap: if an amenities icon sits on top of a
    // currently visible administrative marker/cluster, hide the amenities icon.
    if (map.hasLayer(layers.administrative)) {
      const adminPoints = [];
      layers.administrative.eachLayer((layer) => {
        if (typeof layer?.getLatLng !== "function") return;
        if (
          typeof layer?.getOpacity === "function" &&
          layer.getOpacity() <= 0.01
        )
          return;
        adminPoints.push(map.latLngToContainerPoint(layer.getLatLng()));
      });

      if (adminPoints.length > 0) {
        for (const marker of amenitiesSourceMarkers) {
          const point = map.latLngToContainerPoint(marker.getLatLng());
          const overlapsAdmin = adminPoints.some(
            (adminPoint) =>
              point.distanceTo(adminPoint) <= ADMIN_PIN_OVERLAP_PX,
          );
          if (overlapsAdmin) setAmenitiesMarkerVisible(marker, false);
        }
      }
    }
  }

  function createAdministrativeClusterMarker(latlng, count) {
    return L.marker(latlng, {
      icon: L.divIcon({
        className: "admin-pin admin-pin-cluster",
        html: placePinHtml(
          "building",
          `<span class="place-pin-count">${count}</span>`,
          `${count} overlapping administrative points`,
        ),
        iconSize: [36, 36],
        iconAnchor: [18, 33],
      }),
      interactive: false,
      keyboard: false,
    });
  }

  function updateAdministrativeClusters() {
    clearAdministrativeClusterMarkers();

    for (const marker of administrativeSourceMarkers) {
      setAdministrativeMarkerVisible(marker, true);
    }

    if (
      !map.hasLayer(layers.administrative) ||
      administrativeSourceMarkers.length < 2
    )
      return;

    const points = administrativeSourceMarkers.map((marker) =>
      map.latLngToContainerPoint(marker.getLatLng()),
    );
    const visited = new Array(administrativeSourceMarkers.length).fill(false);

    for (let i = 0; i < administrativeSourceMarkers.length; i++) {
      if (visited[i]) continue;
      const stack = [i];
      visited[i] = true;
      const groupIndexes = [];

      while (stack.length > 0) {
        const idx = stack.pop();
        groupIndexes.push(idx);

        for (let j = 0; j < administrativeSourceMarkers.length; j++) {
          if (visited[j]) continue;
          if (points[idx].distanceTo(points[j]) <= ADMIN_PIN_OVERLAP_PX) {
            visited[j] = true;
            stack.push(j);
          }
        }
      }

      if (groupIndexes.length < 2) continue;

      let latSum = 0;
      let lngSum = 0;
      for (const idx of groupIndexes) {
        const marker = administrativeSourceMarkers[idx];
        setAdministrativeMarkerVisible(marker, false);
        const ll = marker.getLatLng();
        latSum += ll.lat;
        lngSum += ll.lng;
      }

      const center = L.latLng(
        latSum / groupIndexes.length,
        lngSum / groupIndexes.length,
      );
      const clusterMarker = createAdministrativeClusterMarker(
        center,
        groupIndexes.length,
      );
      administrativeClusterMarkers.push(clusterMarker);
      layers.administrative.addLayer(clusterMarker);
    }
  }

  function pinMetaForFeature(feature) {
    const props = feature?.properties || {};
    const name = String(props.name || "");
    const office = String(props.office || "");
    const amenity = String(props.amenity || "");
    const lowerName = name.toLowerCase();
    const lowerOffice = office.toLowerCase();

    if (props.sport === "basketball" || props.leisure === "pitch") {
      return { type: "basketball", label: "Basketball Court", score: 1 };
    }
    if (props.man_made === "water_tower") {
      return { type: "waterTower", label: "Water Tower", score: 1 };
    }
    if (amenity === "toilets") {
      return { type: "restroom", label: "Restroom", score: 1 };
    }
    if (lowerOffice.includes("security") || lowerName.includes("guard")) {
      return { type: "guard", label: "Guard Shack", score: 2 };
    }
    if (
      lowerOffice.includes("estate_agent") ||
      lowerOffice.includes("estate") ||
      lowerName.includes("real estate") ||
      lowerName.includes("admin building")
    ) {
      const score = props.category === "poi-office" ? 3 : 2;
      return { type: "realEstate", label: "Real State Office", score };
    }
    if (
      (lowerOffice && lowerOffice !== "no" && lowerOffice !== "security") ||
      lowerName.includes("office") ||
      lowerName.includes("admin")
    ) {
      return {
        type: "adminOffice",
        label: name || "Admin Office",
        score: props.category === "poi-office" ? 3 : 2,
      };
    }
    if (lowerName.includes("model unit")) {
      return {
        type: "modelUnit",
        label: "Model Unit",
        score: 2,
      };
    }
    if (props.building === "gazebo") {
      return { type: "gazebo", label: "Waiting Shed", score: 2 };
    }
    if (props.building === "pavilion") {
      const score = name.toLowerCase().includes("club house") ? 3 : 1;
      return { type: "pavilion", label: "Club House", score };
    }
    return null;
  }

  function administrativeIconSvg(type) {
    const common =
      'class="admin-pin-icon" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"';
    switch (type) {
      case "basketball":
        return `<svg class="admin-pin-icon" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="24" height="24" fill="currentColor" viewBox="0 0 640 640"><path fill="rgb(255, 255, 255)" d="M156.7 122.8L235.1 201.2C253.3 176.2 264 145.3 264 112C264 97.9 262.1 84.3 258.5 71.4C220.5 80.8 185.9 98.6 156.7 122.8zM122.8 156.7C98.6 185.9 80.8 220.5 71.4 258.5C84.3 262.1 97.9 264 112 264C145.3 264 176.1 253.3 201.2 235.1L122.8 156.7zM320 64C315.4 64 310.8 64.1 306.3 64.4C310 79.7 312 95.6 312 112C312 158.6 296.1 201.4 269.4 235.4L320 286.1L483.3 122.8C438.9 86.1 382.1 64 320 64zM112 312C95.6 312 79.6 310 64.4 306.3C64.2 310.8 64 315.4 64 320C64 382.1 86.1 438.9 122.8 483.3L286.1 320L235.4 269.4C201.4 296.1 158.6 312 112 312zM575.6 333.7C575.8 329.2 576 324.6 576 320C576 257.9 553.9 201.1 517.2 156.7L353.9 320L404.6 370.6C438.6 343.9 481.5 328 528 328C544.4 328 560.4 330 575.6 333.7zM568.5 381.5C555.6 377.9 542 376 527.9 376C494.6 376 463.8 386.7 438.7 404.9L517.1 483.3C541.3 454.1 559.1 419.5 568.5 381.5zM404.9 438.8C386.7 463.8 376 494.7 376 528C376 542.1 377.9 555.7 381.5 568.6C419.5 559.2 454.1 541.4 483.3 517.2L404.9 438.8zM370.6 404.5L320 353.9L156.7 517.2C201 553.9 257.9 576 320 576C324.6 576 329.2 575.9 333.7 575.6C330 560.3 328 544.4 328 528C328 481.4 343.9 438.6 370.6 404.6z"/></svg>`;
      case "waterTower":
        return `<svg ${common} fill="currentColor"><path fill-rule="evenodd" d="M9 3c0-.55228.44772-1 1-1h5c.5523 0 1 .44772 1 1v2c0 .55228-.4477 1-1 1h-5c-.55228 0-1-.44772-1-1V3Zm-.12662 5c-.79243.57264-1.76284 1.55553-1.86463 3H17.9913c-.1018-1.44447-1.0723-2.42736-1.8647-3H8.87338Zm8.88162 5H7.24496c.15128.4553.35264.7798.54427 1.0396.05399.0733.09613.1308.12882.1755l.04722.0644c-.03725.0584-.08278.1174-.15764.2145-.02941.0382-.06333.0822-.10306.1343-.22586.2965-.54312.7403-.6595 1.3717H17.9549c-.1163-.6314-.4336-1.0752-.6595-1.3717-.0397-.0521-.0736-.0961-.103-.1343-.0749-.0971-.1204-.1562-.1577-.2145l.0472-.0644c.0327-.0446.0749-.1022.1289-.1755.1916-.2598.393-.5843.5442-1.0396ZM18 18H7v1c0 1.611 1.57732 3 3.5 3 .8707 0 1.5288-.2471 2-.5549.4712.3078 1.1293.5549 2 .5549 1.9227 0 3.5-1.389 3.5-3v-1Z" clip-rule="evenodd"/></svg>`;
      case "realEstate":
        return `<svg ${common} fill="currentColor"><path fill-rule="evenodd" d="M10.915 2.345a2 2 0 0 1 2.17 0l7 4.52A2 2 0 0 1 21 8.544V9.5a1.5 1.5 0 0 1-1.5 1.5H19v6h1a1 1 0 1 1 0 2H4a1 1 0 1 1 0-2h1v-6h-.5A1.5 1.5 0 0 1 3 9.5v-.955a2 2 0 0 1 .915-1.68l7-4.52ZM17 17v-6h-2v6h2Zm-6-6h2v6h-2v-6Zm-2 6v-6H7v6h2Z" clip-rule="evenodd"/><path d="M2 21a1 1 0 0 1 1-1h18a1 1 0 1 1 0 2H3a1 1 0 0 1-1-1Z"/></svg>`;
      case "adminOffice":
        return `<svg ${common} fill="currentColor"><path fill-rule="evenodd" d="M11.293 3.293a1 1 0 0 1 1.414 0l6 6 2 2a1 1 0 0 1-1.414 1.414L19 12.414V19a2 2 0 0 1-2 2h-3a1 1 0 0 1-1-1v-3h-2v3a1 1 0 0 1-1 1H7a2 2 0 0 1-2-2v-6.586l-.293.293a1 1 0 0 1-1.414-1.414l2-2 6-6Z" clip-rule="evenodd"/></svg>`;
      case "restroom":
        return `<svg ${common} fill="currentColor"><path fill-rule="evenodd" d="M8.586 2.586A2 2 0 0 1 10 2h4a2 2 0 0 1 2 2v2h3a1 1 0 1 1 0 2v12a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V8a1 1 0 0 1 0-2h3V4a2 2 0 0 1 .586-1.414ZM10 6h4V4h-4v2Zm1 4a1 1 0 1 0-2 0v8a1 1 0 1 0 2 0v-8Zm4 0a1 1 0 1 0-2 0v8a1 1 0 1 0 2 0v-8Z" clip-rule="evenodd"/></svg>`;
      case "guard":
        return `<svg ${common} fill="currentColor"><path d="M12.356 3.066a1 1 0 0 0-.712 0l-7 2.666A1 1 0 0 0 4 6.68a17.695 17.695 0 0 0 2.022 7.98 17.405 17.405 0 0 0 5.403 6.158 1 1 0 0 0 1.15 0 17.406 17.406 0 0 0 5.402-6.157A17.694 17.694 0 0 0 20 6.68a1 1 0 0 0-.644-.949l-7-2.666Z"/></svg>`;
      case "modelUnit":
        return `<svg ${common} fill="currentColor"><path fill-rule="evenodd" d="M11.293 3.293a1 1 0 0 1 1.414 0l6 6 2 2a1 1 0 0 1-1.414 1.414L19 12.414V19a2 2 0 0 1-2 2h-3a1 1 0 0 1-1-1v-3h-2v3a1 1 0 0 1-1 1H7a2 2 0 0 1-2-2v-6.586l-.293.293a1 1 0 0 1-1.414-1.414l2-2 6-6Z" clip-rule="evenodd"/></svg>`;
      case "gazebo":
        return `<svg ${common} fill="currentColor"><path fill-rule="evenodd" d="M2 12C2 6.477 6.477 2 12 2s10 4.477 10 10-4.477 10-10 10S2 17.523 2 12Zm11-4a1 1 0 1 0-2 0v4a1 1 0 0 0 .293.707l3 3a1 1 0 0 0 1.414-1.414L13 11.586V8Z" clip-rule="evenodd"/></svg>`;
      case "pavilion":
        return `<svg ${common} fill="currentColor">
          <path fill-rule="evenodd" d="M7.50001 6.49476c-.00222.00067-.00443.00134-.00665.00202-1.36964.41615-2.57189 1.22541-3.40555 1.89335-.42318.33907-.76614.65372-1.00483.88517-.11959.11596-.21369.21169-.2793.27999-.03283.03417-.05857.06153-.07687.08118l-.02184.02361-.00665.00728-.00225.00247-.00152.00167c-.23565.26049-.31736.6255-.21524.9616l1.88966 6.2193c.28122.9255.90731 1.6328 1.59535 2.159.68925.5272 1.4966.9166 2.25327 1.198.76111.2832 1.50814.4708 2.10341.5791.2973.054.5684.0904.7934.1077.1117.0085.2238.0133.3286.0113.0814-.0016.2434-.0076.4111-.0586.1678-.051.3057-.1361.3743-.18.0882-.0566.1786-.123.2667-.1923.1774-.1395.3824-.3205.5994-.5309-.076-.0369-.1525-.0755-.2297-.1152-.6068-.312-1.3433-.7546-2.0675-1.3064-.4898-.3733-1.01068-.8242-1.48988-1.3492-.28662.4467-.87678.5935-1.34124.3253-.47829-.2761-.64217-.8877-.36603-1.366.01906-.033.03873-.0675.05915-.1034.10835-.1902.23774-.4173.40797-.6498C7.73454 14.6941 7.5 13.8935 7.5 13V6.5l.00001-.00524ZM5.72195 11.0461c-.52844.1606-.82665.7191-.6661 1.2476.16056.5284.7191.8266 1.24753.6661l.00957-.003c.52843-.1605.82665-.7191.66609-1.2475-.16056-.5284-.7191-.8266-1.24753-.6661l-.00956.0029Z" clip-rule="evenodd"/>
          <path fill-rule="evenodd" d="M15 4c-1.4315 0-2.8171.42479-3.8089.82152-.5035.2014-.9231.40276-1.21876.55482-.14814.07618-.26601.14043-.34864.1867-.04134.02315-.07393.04184-.09715.05533l-.02775.01624-.00849.00502-.00286.00171-.00195.00117C9.1843 5.82323 9 6.14874 9 6.5V13c0 .9673.39342 1.8261.89875 2.5296.50625.7048 1.16555 1.312 1.80765 1.8013.646.4922 1.3062.8889 1.8442 1.1655.2688.1382.5176.2518.7279.3338.1044.0407.2102.0778.3111.1063.0784.0222.2351.0635.4104.0635.1753 0 .332-.0413.4104-.0635.1009-.0285.2067-.0656.3111-.1063.2103-.082.4591-.1956.7279-.3338.538-.2766 1.1982-.6733 1.8442-1.1655.6421-.4893 1.3014-1.0965 1.8076-1.8013C20.6066 14.8261 21 13.9673 21 13V6.5c0-.35126-.1852-.67728-.4864-.85801l-.001-.00065-.0029-.00171-.0085-.00502-.0278-.01624c-.0232-.01349-.0558-.03218-.0971-.05533-.0826-.04627-.2005-.11052-.3486-.1867-.2957-.15206-.7153-.35342-1.2188-.55482C17.8171 4.42479 16.4315 4 15 4Zm5 2.5.5136-.85801S20.5145 5.64251 20 6.5ZM13 7c-.5523 0-1 .44772-1 1s.4477 1 1 1h.01c.5523 0 1-.44772 1-1s-.4477-1-1-1H13Zm4 0c-.5523 0-1 .44772-1 1s.4477 1 1 1h.01c.5523 0 1-.44772 1-1s-.4477-1-1-1H17Zm-4.7071 4.2929c-.3905.3905-.3905 1.0237 0 1.4142.0269.027.0549.0552.0838.0845.4776.4831 1.243 1.2574 2.6233 1.2574 1.3803 0 2.1457-.7743 2.6232-1.2573.029-.0294.057-.0576.0839-.0846.3905-.3905.3905-1.0237 0-1.4142-.3905-.3905-1.0237-.3905-1.4142 0-.5293.5293-.757.7561-1.2929.7561-.5359 0-.7636-.2268-1.2929-.7561-.3905-.3905-1.0237-.3905-1.4142 0Z" clip-rule="evenodd"/>
        </svg>`;
      default:
        return "";
    }
  }

  function featureCenterLatLng(feature) {
    const geometry = feature?.geometry;
    if (!geometry || !geometry.type) return null;

    if (geometry.type === "Point") {
      const [lng, lat] = geometry.coordinates || [];
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
      return L.latLng(lat, lng);
    }

    if (geometry.type === "Polygon" || geometry.type === "MultiPolygon") {
      const polygonLayer = L.geoJSON(feature);
      const bounds = polygonLayer.getBounds && polygonLayer.getBounds();
      if (!bounds || !bounds.isValid()) return null;
      return bounds.getCenter();
    }

    return null;
  }

  function createAdministrativePin(latlng, pin, category = "building") {
    const iconHtml = administrativeIconSvg(pin.type);
    return L.marker(latlng, {
      icon: L.divIcon({
        className: "admin-pin",
        html: placePinHtml(category, iconHtml, pin.label),
        iconSize: [36, 36],
        iconAnchor: [18, 33],
      }),
      keyboard: false,
    }).bindTooltip(pin.label, {
      direction: "top",
      offset: [0, -33],
      opacity: 0.92,
    });
  }

  function addLeisureTextureDots(layer) {
    const ring = getOuterRingLatLngs(layer);
    if (!ring || ring.length < 3) return;

    const lats = ring.map((p) => p.lat);
    const lons = ring.map((p) => p.lng);
    const minLat = Math.min(...lats);
    const maxLat = Math.max(...lats);
    const minLon = Math.min(...lons);
    const maxLon = Math.max(...lons);

    const spacingMeters = 4.8;
    const meanLat = (minLat + maxLat) / 2;
    const metersPerDegLat = 111320;
    const metersPerDegLon = Math.max(
      1,
      Math.abs(Math.cos((meanLat * Math.PI) / 180) * 111320),
    );
    const dLat = spacingMeters / metersPerDegLat;
    const dLon = spacingMeters / metersPerDegLon;

    const polygon = ring.map((p) => [p.lat, p.lng]);
    let count = 0;
    const maxDots = 2400;
    let rowIndex = 0;

    for (let lat = minLat + dLat * 0.5; lat <= maxLat; lat += dLat) {
      const rowOffset = rowIndex % 2 === 0 ? dLon * 0.5 : dLon;
      for (let lon = minLon + rowOffset; lon <= maxLon; lon += dLon) {
        if (count >= maxDots) break;
        if (!pointInPolygon([lat, lon], polygon)) continue;
        layers.leisureDots.addLayer(
          L.circleMarker([lat, lon], {
            radius: 1.1,
            color: "#a7c56a",
            weight: 0,
            fillColor: "#a7c56a",
            fillOpacity: 0.72,
            interactive: false,
          }),
        );
        count++;
      }
      rowIndex++;
      if (count >= maxDots) break;
    }
  }

  // Adds a subtle darker middle tone for park polygons, without texture dots.
  function addParkCenterShade(layer) {
    const ring = getOuterRingLatLngs(layer);
    if (!ring || ring.length < 3) return;

    const center = ring.reduce(
      (acc, p) => ({ lat: acc.lat + p.lat, lng: acc.lng + p.lng }),
      { lat: 0, lng: 0 },
    );
    center.lat /= ring.length;
    center.lng /= ring.length;

    const innerRingOuter = smoothClosedRing(
      scaleRingTowardsCenter(ring, center, 0.74),
      2,
    );
    const innerRingCore = smoothClosedRing(
      scaleRingTowardsCenter(ring, center, 0.52),
      2,
    );

    layers.leisure.addLayer(
      L.polygon(innerRingOuter, {
        stroke: false,
        fillColor: "#80b24f",
        fillOpacity: 0.16,
        interactive: false,
        renderer: bakedRenderer,
      }),
    );

    layers.leisure.addLayer(
      L.polygon(innerRingCore, {
        stroke: false,
        fillColor: "#74a546",
        fillOpacity: 0.2,
        interactive: false,
        renderer: bakedRenderer,
      }),
    );
  }

  function scaleRingTowardsCenter(ring, center, scale) {
    return ring.map((p) =>
      L.latLng(
        center.lat + (p.lat - center.lat) * scale,
        center.lng + (p.lng - center.lng) * scale,
      ),
    );
  }

  // Chaikin corner-cutting for a softer rounded polygon silhouette.
  function smoothClosedRing(ring, iterations = 1) {
    let points = Array.isArray(ring) ? ring.slice() : [];
    if (points.length < 3) return points;

    for (let k = 0; k < iterations; k++) {
      const next = [];
      for (let i = 0; i < points.length; i++) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        next.push(
          L.latLng(a.lat * 0.75 + b.lat * 0.25, a.lng * 0.75 + b.lng * 0.25),
        );
        next.push(
          L.latLng(a.lat * 0.25 + b.lat * 0.75, a.lng * 0.25 + b.lng * 0.75),
        );
      }
      points = next;
    }

    return points;
  }

  function getOuterRingLatLngs(layer) {
    if (!layer.getLatLngs) return null;
    const ll = layer.getLatLngs();
    if (!Array.isArray(ll) || ll.length === 0) return null;

    let ring = null;
    if (ll[0] && typeof ll[0].lat === "number") {
      ring = ll;
    } else if (Array.isArray(ll[0])) {
      if (ll[0].length > 0 && Array.isArray(ll[0][0])) {
        ring = ll[0][0];
      } else {
        ring = ll[0];
      }
    }
    return ring || null;
  }

  function pointInPolygon(point, polygon) {
    const x = point[1];
    const y = point[0];
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const xi = polygon[i][1];
      const yi = polygon[i][0];
      const xj = polygon[j][1];
      const yj = polygon[j][0];
      const intersects =
        yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
      if (intersects) inside = !inside;
    }
    return inside;
  }

  function createRoadNameCandidate(roadLayer, name) {
    const latlngs = roadLayer.getLatLngs ? roadLayer.getLatLngs() : null;
    if (!Array.isArray(latlngs) || latlngs.length === 0) return null;

    const flat = Array.isArray(latlngs[0]) ? latlngs.flat() : latlngs;
    if (flat.length < 2) return null;
    return { name, latlngs: flat };
  }

  function pointAlongPx(pts, cum, d) {
    let i = 1;
    while (i < pts.length - 1 && cum[i] < d) i++;
    const segLen = cum[i] - cum[i - 1];
    const t = segLen > 0 ? (d - cum[i - 1]) / segLen : 0;
    return L.point(
      pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t,
      pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t,
    );
  }

  // Label positions along one road: centred first, then repeated at a fixed screen spacing.
  function roadLabelSpotsPx(candidate, textWidth, spacing) {
    const pts = candidate.latlngs.map((ll) => map.latLngToContainerPoint(ll));
    const cum = [0];
    for (let i = 1; i < pts.length; i++)
      cum.push(cum[i - 1] + pts[i - 1].distanceTo(pts[i]));
    const total = cum[cum.length - 1];
    const half = textWidth / 2 + 4;
    if (total < textWidth + 8) return [];

    const offsets = [0];
    for (let k = 1; total / 2 - k * spacing >= half; k++)
      offsets.push(k * spacing, -k * spacing);

    const spots = [];
    for (const off of offsets) {
      const d = total / 2 + off;
      if (d < half || d > total - half) continue;
      const a = pointAlongPx(pts, cum, d - textWidth / 2);
      const b = pointAlongPx(pts, cum, d + textWidth / 2);
      const chord = a.distanceTo(b);
      if (chord < textWidth * 0.9) continue;
      let bent = false;
      for (let i = 0; i < pts.length; i++) {
        if (cum[i] <= d - textWidth / 2 || cum[i] >= d + textWidth / 2)
          continue;
        const dev =
          Math.abs(
            (b.x - a.x) * (a.y - pts[i].y) - (a.x - pts[i].x) * (b.y - a.y),
          ) / chord;
        if (dev > textWidth * 0.1) {
          bent = true;
          break;
        }
      }
      if (bent) continue;
      let deg = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
      if (deg > 90) deg -= 180;
      else if (deg < -90) deg += 180;
      spots.push({ point: pointAlongPx(pts, cum, d), angle: deg });
    }
    return spots;
  }

  function createRoadNameLabel(latlng, name, angleDeg) {
    return L.marker(latlng, {
      icon: L.divIcon({
        className: "road-name-label",
        html: `<span class="road-name-text" style="transform: translate(-50%, -50%) rotate(${angleDeg.toFixed(1)}deg)">${escapeHtml(name)}</span>`,
        iconSize: [0, 0],
      }),
      interactive: false,
      keyboard: false,
      zIndexOffset: 5000,
    });
  }

  function estimateRoadLabelSize(name) {
    const text = String(name || "");
    const width = Math.max(30, Math.min(200, text.length * 6.2 + 8));
    return { width, height: 14 };
  }

  function boxIntersects(a, b) {
    return !(
      a.right <= b.left ||
      a.left >= b.right ||
      a.bottom <= b.top ||
      a.top >= b.bottom
    );
  }

  function roadLabelBoxAt(point, size) {
    const halfW = size.width / 2;
    const halfH = size.height / 2;
    return {
      left: point.x - halfW,
      right: point.x + halfW,
      top: point.y - halfH,
      bottom: point.y + halfH,
    };
  }

  function collectObstacleBoxesPx() {
    const boxes = [];
    layers.obstacle.eachLayer((layer) => {
      if (!layer?.getLatLng) return;
      const ll = layer.getLatLng();
      const pt = map.latLngToContainerPoint(ll);
      const r = 18;
      boxes.push({
        left: pt.x - r,
        right: pt.x + r,
        top: pt.y - r,
        bottom: pt.y + r,
      });
    });
    return boxes;
  }

  function refreshRoadNameLabels() {
    if (!map.hasLayer(layers.roadNames) || roadNameCandidates.length === 0) {
      layers.roadNames.clearLayers();
      return;
    }

    // Reuse visible markers with the same text and rotation. Keep no spare pool:
    // labels no longer needed are removed at the end of this refresh.
    const reusableLabels = new Map();
    layers.roadNames.eachLayer((marker) => {
      const key = marker._roadLabelKey;
      if (!reusableLabels.has(key)) reusableLabels.set(key, []);
      reusableLabels.get(key).push(marker);
    });

    const spacing = mergePixelsForZoom(map.getZoom());
    const obstacleBoxes = collectObstacleBoxesPx();
    const usedLabelBoxes = [];
    const placedByName = new Map();
    const size = map.getSize();
    const placedSpots = new Set();

    const isInViewport = (point) =>
      point.x >= 0 && point.y >= 0 && point.x <= size.x && point.y <= size.y;

    function projectLabelBox(point, angle, textSize) {
      const rad = (angle * Math.PI) / 180;
      return roadLabelBoxAt(point, {
        width:
          textSize.width * Math.abs(Math.cos(rad)) +
          textSize.height * Math.abs(Math.sin(rad)),
        height:
          textSize.width * Math.abs(Math.sin(rad)) +
          textSize.height * Math.abs(Math.cos(rad)),
      });
    }

    function placeSpot(
      candidateIndex,
      name,
      textSize,
      spot,
      allowOverlap = false,
    ) {
      const { point, angle } = spot;
      if (!isInViewport(point)) return false;
      const box = projectLabelBox(point, angle, textSize);
      if (obstacleBoxes.some((o) => boxIntersects(box, o))) return false;
      if (!allowOverlap && usedLabelBoxes.some((o) => boxIntersects(box, o)))
        return false;

      const key = `${candidateIndex}|${Math.round(point.x)}|${Math.round(point.y)}|${Math.round(angle * 10)}`;
      if (placedSpots.has(key)) return false;

      placedSpots.add(key);
      usedLabelBoxes.push(box);
      const labelKey = JSON.stringify([name, angle.toFixed(1)]);
      const reusable = reusableLabels.get(labelKey)?.pop();
      const latlng = map.containerPointToLatLng(point);
      if (reusable) {
        if (!reusable.getLatLng().equals(latlng)) reusable.setLatLng(latlng);
      } else {
        const marker = createRoadNameLabel(latlng, name, angle);
        marker._roadLabelKey = labelKey;
        layers.roadNames.addLayer(marker);
      }
      return true;
    }

    // Pass 1: guarantee at least one visible label per visible road candidate.
    for (let i = 0; i < roadNameCandidates.length; i++) {
      const candidate = roadNameCandidates[i];
      const name = candidate.name;
      const textSize = estimateRoadLabelSize(name);
      const spots = roadLabelSpotsPx(candidate, textSize.width, spacing).filter(
        (s) => isInViewport(s.point),
      );
      if (spots.length === 0) continue;

      for (const spot of spots) {
        if (!placeSpot(i, name, textSize, spot, true)) continue;
        const sameName = placedByName.get(name) || [];
        sameName.push(spot.point);
        placedByName.set(name, sameName);
        break;
      }
    }

    // Pass 2: place additional labels with collision limits for readability.
    for (let i = 0; i < roadNameCandidates.length; i++) {
      const candidate = roadNameCandidates[i];
      const name = candidate.name;
      const textSize = estimateRoadLabelSize(name);
      const sameName = placedByName.get(name) || [];
      placedByName.set(name, sameName);

      for (const spot of roadLabelSpotsPx(candidate, textSize.width, spacing)) {
        const { point } = spot;
        if (!isInViewport(point)) continue;
        if (sameName.some((q) => q.distanceTo(point) < spacing * 0.7)) continue;
        if (!placeSpot(i, name, textSize, spot)) continue;
        sameName.push(point);
      }
    }

    for (const markers of reusableLabels.values()) {
      for (const marker of markers) layers.roadNames.removeLayer(marker);
    }
  }

  function mergePixelsForZoom(zoom) {
    if (zoom <= 17) return 900;
    if (zoom === 18) return 520;
    if (zoom === 19) return 360;
    if (zoom === 20) return 260;
    return 210;
  }

  function indexRoadEdgeNames(feature) {
    const props = feature.properties || {};
    const roadName = props.name;
    if (
      !roadName ||
      !feature.geometry ||
      feature.geometry.type !== "LineString"
    )
      return;
    const coords = feature.geometry.coordinates;
    for (let i = 0; i < coords.length - 1; i++) {
      const a = coordGraphKey(coords[i]);
      const b = coordGraphKey(coords[i + 1]);
      roadNameByEdge.set(edgeNameKey(a, b), roadName);
    }
  }

  function coordGraphKey(coord) {
    return `${coord[0].toFixed(6)},${coord[1].toFixed(6)}`;
  }

  function edgeNameKey(a, b) {
    return a < b ? `${a}|${b}` : `${b}|${a}`;
  }

  function setLayerVisibility(key, visible) {
    const mapping = {
      obstacle: layers.obstacle,
      roadNames: layers.roadNames,
      administrative: layers.administrative,
      amenities: layers.amenities,
      decoration: layers.pois,
    };
    const layerGroup = mapping[key];
    if (!layerGroup) return;

    if (key === "amenities") {
      const amenityGroups = [layers.amenities, layers.parkingIcons];
      if (visible) {
        for (const group of amenityGroups) {
          if (!map.hasLayer(group)) group.addTo(map);
        }
      } else {
        for (const group of amenityGroups) {
          if (map.hasLayer(group)) map.removeLayer(group);
        }
      }
      updateAmenitiesClusters();
      return;
    }

    if (visible) {
      if (!map.hasLayer(layerGroup)) layerGroup.addTo(map);
      if (key === "roadNames") refreshRoadNameLabels();
      if (key === "administrative") updateAdministrativeClusters();
    } else if (map.hasLayer(layerGroup)) {
      map.removeLayer(layerGroup);
      if (key === "administrative") updateAdministrativeClusters();
    }
  }

  /** Locks zooming out past the point where the whole subdivision already fits on screen. */
  function updateMinZoom() {
    if (!dataBounds) return;
    const fitZoom = map.getBoundsZoom(dataBounds, false, [20, 20]);
    map.setMinZoom(fitZoom);
    if (map.getZoom() < fitZoom) map.setZoom(fitZoom);
  }

  /** Centers on the whole subdivision, or on the active route's start/end if one is drawn. */
  function recenterMap() {
    if (lastEtaInfo && activeDest && gateMarker) {
      const bounds = L.latLngBounds([
        gateMarker.getLatLng(),
        lastEtaInfo.latlng,
      ]);
      if (activeDest.bounds) bounds.extend(activeDest.bounds);
      // extra top padding reserves room for the ETA popup, which sits above the destination
      map.fitBounds(bounds, {
        maxZoom: 19,
        paddingTopLeft: [60, 180],
        paddingBottomRight: [60, 60],
      });
    } else if (dataBounds) {
      map.fitBounds(dataBounds, { padding: [20, 20] });
    }
  }

  function updateRerouteButtonState() {
    if (!routeRerouteBtn) return;
    routeRerouteBtn.disabled = !activeDest || !roadGraph || !gateNodeKey;
    routeRerouteBtn.textContent = avoidMode
      ? "Cancel"
      : rerouteBlocked
        ? "Pick another"
        : "Re-route";
    routeRerouteBtn.title = avoidMode
      ? "Cancel road selection"
      : rerouteBlocked
        ? "Pick another road to avoid"
        : "Pick a road point to avoid and recalculate route";

    if (routeClearBtn) routeClearBtn.disabled = avoidMode;
    if (routeDismissBtn) routeDismissBtn.disabled = avoidMode;

    if (rerouteBanner) {
      if (avoidMode) {
        rerouteBanner.textContent = REROUTE_PICK_BANNER_TEXT;
        rerouteBanner.classList.remove("hidden");
      } else if (rerouteBlocked) {
        rerouteBanner.innerHTML = `No alternate route from this start point. Tap the <span class="reroute-banner-icon" aria-hidden="true">${blockageMarkerIconSvg()}</span> marker to remove avoidance, or move the start point.`;
        rerouteBanner.classList.remove("hidden");
      } else {
        rerouteBanner.textContent = REROUTE_PICK_BANNER_TEXT;
        rerouteBanner.classList.add("hidden");
      }
    }
  }

  function clearAvoidance() {
    avoidedEdgeKeys.clear();
    rerouteBlocked = false;
    if (avoidMarker) {
      layers.route.removeLayer(avoidMarker);
      avoidMarker = null;
    }
  }

  function endAvoidRoadPickMode() {
    if (avoidPickHandler) {
      map.off("click", avoidPickHandler);
      avoidPickHandler = null;
    }
    avoidMode = false;
    updateRerouteButtonState();
  }

  function clearAvoidanceAndReroute() {
    clearAvoidance();
    if (activeDest) {
      showRoute({ fromReroute: true });
    }
  }

  function removeBlockedEdgesForRouting(blockedEdgeKeys) {
    if (!roadGraph || !blockedEdgeKeys || blockedEdgeKeys.size === 0) {
      return () => {};
    }

    const removed = [];
    for (const edgeKey of blockedEdgeKeys) {
      const parts = String(edgeKey).split("|");
      if (parts.length !== 2) continue;
      const [a, b] = parts;
      const aEdges = roadGraph.adj.get(a);
      const bEdges = roadGraph.adj.get(b);
      if (!aEdges || !bEdges) continue;

      for (let i = aEdges.length - 1; i >= 0; i--) {
        if (aEdges[i].to === b) {
          removed.push({ from: a, edge: aEdges[i] });
          aEdges.splice(i, 1);
        }
      }
      for (let i = bEdges.length - 1; i >= 0; i--) {
        if (bEdges[i].to === a) {
          removed.push({ from: b, edge: bEdges[i] });
          bEdges.splice(i, 1);
        }
      }
    }

    return () => {
      for (const item of removed) {
        const edges = roadGraph.adj.get(item.from);
        if (!edges) continue;
        edges.push(item.edge);
      }
    };
  }

  function runRouteWithAvoidance(startKey, endKey) {
    const restore = removeBlockedEdgesForRouting(avoidedEdgeKeys);
    const route = findRoute(roadGraph, startKey, endKey);
    restore();
    return route;
  }

  function beginAvoidRoadPick() {
    if (!activeDest || !roadGraph || !gateNodeKey || avoidMode) return;
    rerouteBlocked = false;
    avoidMode = true;
    updateRerouteButtonState();
    if (isPhone || isPhoneViewport.matches) {
      hideRoutePanel();
    }

    if (avoidPickHandler) {
      map.off("click", avoidPickHandler);
      avoidPickHandler = null;
    }

    avoidPickHandler = (evt) => {
      if (!avoidMode || !evt?.latlng) return;

      const snapKey = snapPointToGraph(
        roadGraph,
        [evt.latlng.lng, evt.latlng.lat],
        mainRoadComponent,
      );
      if (!snapKey) return;

      const snapMeta = roadGraph.snapMeta?.get(snapKey);
      const snapCoord = roadGraph.nodes.get(snapKey);
      if (!snapMeta?.edgeKey || !snapCoord) {
        unsnapPoint(roadGraph, snapKey);
        return;
      }

      const tapPoint = map.latLngToContainerPoint(evt.latlng);
      const snapLatLng = L.latLng(snapCoord[1], snapCoord[0]);
      const snappedPoint = map.latLngToContainerPoint(snapLatLng);
      const tapDistancePx = tapPoint.distanceTo(snappedPoint);
      if (tapDistancePx > ROAD_TAP_MAX_SNAP_PX) {
        unsnapPoint(roadGraph, snapKey);
        return;
      }

      unsnapPoint(roadGraph, snapKey);
      clearAvoidance();
      avoidedEdgeKeys.add(snapMeta.edgeKey);

      avoidMarker = L.marker(snapLatLng, {
        icon: L.divIcon({
          className: "avoid-marker",
          html: `<div class="avoid-marker-badge" title="Tap to remove avoided road">${blockageMarkerIconSvg()}</div>`,
          iconSize: [26, 26],
          iconAnchor: [13, 13],
        }),
        title: "Tap to remove avoided road",
        keyboard: false,
      })
        .addTo(layers.route)
        .on("click", () => clearAvoidanceAndReroute());

      endAvoidRoadPickMode();
      showRoute({ fromReroute: true });
    };

    map.on("click", avoidPickHandler);
  }

  function clearRoute(options = {}) {
    const {
      preservePanel = false,
      preserveAvoidMarker = false,
      preserveInfo = false,
    } = options;
    if (routeAnimId) {
      cancelAnimationFrame(routeAnimId);
      routeAnimId = null;
    }
    layers.route.clearLayers();
    activeRoutePathLatLngs = null;
    updateTreeRouteOcclusion(null);
    lastEtaInfo = null;
    if (!preserveInfo) setRouteInfoAvailable(false);
    if (!preserveAvoidMarker) {
      clearAvoidance();
      avoidMarker = null;
    }
    if (!preservePanel) hideRoutePanel();
  }

  function showGateMarker() {
    if (!gateMarker || map.hasLayer(gateMarker)) return;
    gateMarker.addTo(layers.gate);
  }

  function hideGateMarker() {
    if (!gateMarker || !map.hasLayer(gateMarker)) return;
    layers.gate.removeLayer(gateMarker);
  }

  /** Creates the draggable marker for the route's starting point (the subdivision gate). */
  function initGateMarker() {
    if (!roadGraph || !gateNodeKey) return;
    const [lon, lat] = roadGraph.nodes.get(gateNodeKey);
    gateMarker = L.marker([lat, lon], {
      icon: L.divIcon({
        className: isPhone ? "gate-marker gate-marker--phone" : "gate-marker",
        html: '<div class="gate-marker-handle">✥</div>',
        iconSize: isPhone ? [44, 44] : [26, 26],
        iconAnchor: isPhone ? [22, 22] : [13, 13],
      }),
      draggable: true,
      autoPan: !isPhone,
      title: "Drag to move the starting point",
    });
    gateMarker.on("dragstart", pauseRouteAnimation);
    gateMarker.on("dragend", () => {
      relocateGate(gateMarker.getLatLng());
      resumeRouteAnimation();
    });
  }

  /** Re-snaps the gate to the nearest drivable road point and redraws the active route from there. */
  function relocateGate(latlng) {
    if (!roadGraph) return;
    const newKey = snapPointToGraph(
      roadGraph,
      [latlng.lng, latlng.lat],
      mainRoadComponent,
    );
    if (!newKey) return;

    if (activeDest?.destCenter) {
      const destSnapKey = snapPointToGraph(
        roadGraph,
        [activeDest.destCenter.lng, activeDest.destCenter.lat],
        mainRoadComponent,
      );
      if (destSnapKey) {
        connectSnapNodesIfSameSegment(roadGraph, newKey, destSnapKey);
        const trialRoute = findRoute(roadGraph, newKey, destSnapKey);
        unsnapPoint(roadGraph, destSnapKey);
        const trialKm = (trialRoute?.distance || 0) / 1000;
        if (trialKm <= MIN_REPOSITION_ROUTE_KM) {
          unsnapPoint(roadGraph, newKey);
          if (gateNodeKey && roadGraph.nodes.has(gateNodeKey) && gateMarker) {
            const [oldLon, oldLat] = roadGraph.nodes.get(gateNodeKey);
            gateMarker.setLatLng([oldLat, oldLon]);
          }
          return;
        }
      }
    }

    if (gateNodeKey) unsnapPoint(roadGraph, gateNodeKey);
    gateNodeKey = newKey;
    gateMoved = true;

    const [lon, lat] = roadGraph.nodes.get(gateNodeKey);
    gateMarker.setLatLng([lat, lon]);

    if (activeDest) showRoute({ fitRoute: !isPhone });
  }

  /** Recomputes and (re)draws the route to the active destination, always using drivable roads. */
  function showRoute(options = {}) {
    const { fromReroute = false, fitRoute = true } = options;
    if (!activeDest) return;
    const keepPhonePanelOpen =
      isPhone && panelMode === "route" && isRoutePanelVisible();
    showGateMarker();
    clearRoute({
      preservePanel: fromReroute || keepPhonePanelOpen,
      preserveAvoidMarker: true,
      preserveInfo: true,
    });

    if (fromReroute && avoidedEdgeKeys.size > 0 && avoidMarker) {
      avoidMarker.addTo(layers.route);
    }

    const { destCenter, bounds } = activeDest;
    let route = null;
    let destSnapKey = null;
    if (roadGraph && gateNodeKey && destCenter) {
      destSnapKey = snapPointToGraph(
        roadGraph,
        [destCenter.lng, destCenter.lat],
        mainRoadComponent,
      );
      if (destSnapKey) {
        connectSnapNodesIfSameSegment(roadGraph, gateNodeKey, destSnapKey);
        route = runRouteWithAvoidance(gateNodeKey, destSnapKey);
      }
    }

    if (route) {
      rerouteBlocked = false;
      const pathLatLngs = route.keys.map((k) => {
        const [lon, lat] = roadGraph.nodes.get(k);
        return L.latLng(lat, lon);
      });
      activeRoutePathLatLngs = pathLatLngs;
      unsnapPoint(roadGraph, destSnapKey);
      const routeBounds = L.latLngBounds(pathLatLngs);
      if (bounds) routeBounds.extend(bounds);
      if (!fromReroute && fitRoute) {
        map.fitBounds(routeBounds, { maxZoom: 19, padding: [60, 60] });
      }
      animateRoute(pathLatLngs, route.keys, destCenter, {
        animatePanel: !fromReroute,
        showPanel: !isPhone || keepPhonePanelOpen,
      });
      updateTreeRouteOcclusion(pathLatLngs);
    } else {
      activeRoutePathLatLngs = null;
      updateTreeRouteOcclusion(null);
      if (fromReroute) {
        rerouteBlocked = true;
        hideRoutePanel();
      }
      unsnapPoint(roadGraph, destSnapKey);
      if (fromReroute && gateMarker && destCenter) {
        const blockedBounds = L.latLngBounds([
          gateMarker.getLatLng(),
          destCenter,
        ]);
        if (bounds) blockedBounds.extend(bounds);
        map.fitBounds(blockedBounds, { maxZoom: 19, padding: [60, 60] });
      } else if (bounds && fitRoute) {
        map.fitBounds(bounds, { maxZoom: 20, padding: [80, 80] });
      }
      if (isPhone) {
        renderUnavailableRoutePanel();
        if (keepPhonePanelOpen && !fromReroute) showRoutePanel();
        else hideRoutePanel({ immediate: true });
      }
    }
    updateRerouteButtonState();
  }

  function updateTreeRouteOcclusion(pathLatLngs) {
    const segmentPoints = [];
    if (Array.isArray(pathLatLngs) && pathLatLngs.length > 1) {
      for (let i = 0; i < pathLatLngs.length - 1; i++) {
        segmentPoints.push([
          map.latLngToContainerPoint(pathLatLngs[i]),
          map.latLngToContainerPoint(pathLatLngs[i + 1]),
        ]);
      }
    }

    layers.pois.eachLayer((layer) => {
      const props = layer.feature?.properties;
      if (
        !props ||
        props.category !== "poi-tree" ||
        typeof layer.getLatLng !== "function"
      )
        return;
      const el = layer.getElement && layer.getElement();
      if (!el) return;

      let shouldFade = false;
      if (segmentPoints.length > 0) {
        const treePoint = map.latLngToContainerPoint(layer.getLatLng());
        for (const [a, b] of segmentPoints) {
          const distPx = L.LineUtil.pointToSegmentDistance(treePoint, a, b);
          if (distPx <= TREE_ROUTE_FADE_MAX_PX) {
            shouldFade = true;
            break;
          }
        }
      }

      el.classList.toggle("tree-icon--faded", shouldFade);
    });
  }

  /** Animates a marker along the route, then updates route details in the corner panel. */
  function animateRoute(
    pathLatLngs,
    pathNodeKeys,
    destLatLng,
    options = {},
  ) {
    L.polyline(pathLatLngs, {
      renderer: routeRenderer,
      className: "route-casing",
      color: "#1a1a1a",
      weight: 8,
      opacity: 0.9,
      lineCap: "round",
      lineJoin: "round",
    }).addTo(layers.route);

    L.polyline(pathLatLngs, {
      renderer: routeRenderer,
      className: "route-flow",
      color: "#e0a800",
      weight: 5,
      opacity: 1,
      dashArray: "14,12",
      lineCap: "round",
      lineJoin: "round",
    }).addTo(layers.route);

    // Route is redrawn dynamically; re-apply wall priority each time.
    bringGroupToFront(layers.wallBarriers);

    const cumulative = [0];
    for (let i = 1; i < pathLatLngs.length; i++) {
      cumulative.push(
        cumulative[i - 1] + pathLatLngs[i - 1].distanceTo(pathLatLngs[i]),
      );
    }
    const total = cumulative[cumulative.length - 1] || 0;

    const marker = L.marker(pathLatLngs[0], {
      icon: L.divIcon({
        className: "route-marker",
        html: '<div class="route-marker-badge"><svg class="route-marker-icon" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="currentColor" viewBox="0 0 24 24"><path d="M13.849 4.22c-.684-1.626-3.014-1.626-3.698 0L8.397 8.387l-4.552.361c-1.775.14-2.495 2.331-1.142 3.477l3.468 2.937-1.06 4.392c-.413 1.713 1.472 3.067 2.992 2.149L12 19.35l3.897 2.354c1.52.918 3.405-.436 2.992-2.15l-1.06-4.39 3.468-2.938c1.353-1.146.633-3.336-1.142-3.477l-4.552-.36-1.754-4.17Z"/></svg></div>',
        iconSize: [26, 26],
        iconAnchor: [13, 13],
      }),
      interactive: false,
    }).addTo(layers.route);

    const VISUAL_SPEED_MPS = 70; // fast-forwarded, purely for the animation
    const duration = Math.min(
      4000,
      Math.max(1200, (total / VISUAL_SPEED_MPS) * 1000),
    );
    const start = performance.now();
    let pausedAt = null;
    let pausedTotalMs = 0;
    renderRoutePanel(destLatLng, total, pathLatLngs, pathNodeKeys, options);

    function step(now) {
      if (routeAnimPauseLocks > 0) {
        if (pausedAt === null) pausedAt = now;
        routeAnimId = requestAnimationFrame(step);
        return;
      }
      if (pausedAt !== null) {
        pausedTotalMs += now - pausedAt;
        pausedAt = null;
      }

      const t = Math.min((now - start - pausedTotalMs) / duration, 1);
      const targetDist = t * total;
      let idx = 0;
      while (idx < cumulative.length - 2 && cumulative[idx + 1] < targetDist)
        idx++;
      const segStart = cumulative[idx];
      const segEnd = cumulative[idx + 1] ?? segStart;
      const segT =
        segEnd > segStart ? (targetDist - segStart) / (segEnd - segStart) : 0;
      const p1 = pathLatLngs[idx];
      const p2 = pathLatLngs[idx + 1] ?? p1;
      marker.setLatLng([
        p1.lat + (p2.lat - p1.lat) * segT,
        p1.lng + (p2.lng - p1.lng) * segT,
      ]);

      if (t < 1) {
        routeAnimId = requestAnimationFrame(step);
      } else {
        routeAnimId = null;
      }
    }
    routeAnimId = requestAnimationFrame(step);
  }

  /** Renders the corner route panel with unit details, ETAs, and short turn-by-turn narrative. */
  function renderRoutePanel(
    latlng,
    distanceMeters,
    pathLatLngs,
    pathNodeKeys,
    options = {},
  ) {
    if (
      !routePanel ||
      !routeUnitEl ||
      !routeMetaEl ||
      !routeEtaRowsEl ||
      !routeNarrativeEl
    )
      return;

    setPanelMode("route");

    lastEtaInfo = { latlng, distanceMeters, pathLatLngs, pathNodeKeys };
    const distanceKm = distanceMeters / 1000;

    const block = highlighted?.props?.block || "-";
    const lot = highlighted?.props?.lot || "-";
    routeUnitEl.textContent = `Block ${block}, Lot ${lot}`;
    routeMetaEl.textContent = `ETA from the ${gateMoved ? "start point" : "gate"} · ${distanceKm.toFixed(2)} km`;

    const rows = [
      ["🚗", "Car", ETA_SPEEDS_KMH.car],
      ["🏍️", "Motorcycle", ETA_SPEEDS_KMH.motorcycle],
      ["🚲", "Bicycle", ETA_SPEEDS_KMH.bicycle],
      ["🚶", "Walk", ETA_SPEEDS_KMH.walk],
    ]
      .map(([icon, label, speed]) => {
        const minutes = (distanceKm / speed) * 60;
        const text = minutes < 1 ? "< 1 min" : `${Math.round(minutes)} min`;
        return `<div class="route-eta-row"><span>${icon} ${label}</span><strong>${text}</strong></div>`;
      })
      .join("");
    routeEtaRowsEl.innerHTML = rows;
    syncVehicleEtaRowsVisibility();

    routeNarrativeEl.innerHTML = buildNarrative(
      pathLatLngs,
      pathNodeKeys,
      distanceMeters,
    );
    setRouteInfoAvailable(true);
    if (options.showPanel ?? !isPhone) showRoutePanel(options);
    else hideRoutePanel({ immediate: true });
  }

  function renderUnavailableRoutePanel() {
    if (
      !routePanel ||
      !routeUnitEl ||
      !routeMetaEl ||
      !routeEtaRowsEl ||
      !routeNarrativeEl
    ) return;
    setPanelMode("route");
    const block = highlighted?.props?.block || "-";
    const lot = highlighted?.props?.lot || "-";
    routeUnitEl.textContent = `Block ${block}, Lot ${lot}`;
    routeMetaEl.textContent = "Route unavailable";
    routeEtaRowsEl.innerHTML = "";
    routeNarrativeEl.textContent = rerouteBlocked
      ? "No alternate route is available. Remove the road avoidance or move the start point."
      : "Route guidance is unavailable for this destination.";
    setRouteInfoAvailable(true);
  }

  /** Renders the corner panel for block-only search with block details and unit count. */
  function renderBlockPanel(entry) {
    if (!routePanel || !routeUnitEl || !routeMetaEl) return;
    setPanelMode("block");

    const block = entry?.props?.block || "-";
    const units = unitCountByBlock.get(block);
    routeUnitEl.textContent = `Block ${block}`;
    routeMetaEl.textContent = Number.isFinite(units)
      ? `${units} unit${units === 1 ? "" : "s"}`
      : "Unit count unavailable";

    showRoutePanel();
  }

  function setPanelMode(mode) {
    panelMode = mode;
    if (!routePanel) return;

    const isBlockMode = mode === "block";
    routePanel.classList.toggle("route-panel--block", isBlockMode);

    syncVehicleEtaRowsVisibility();
    const narrativeWrap = routeNarrativeEl?.closest(".route-narrative-wrap");
    if (narrativeWrap) narrativeWrap.hidden = isBlockMode;
    if (routeRerouteBtn) routeRerouteBtn.hidden = isBlockMode;

    if (routeClearBtn) {
      routeClearBtn.textContent = isBlockMode ? "Close" : "End Route";
      routeClearBtn.setAttribute(
        "aria-label",
        isBlockMode ? "Close block selection" : "End route",
      );
      routeClearBtn.title = isBlockMode
        ? "Clear block selection"
        : "End route and clear selection";
    }

    if (routeDismissBtn) {
      routeDismissBtn.textContent = "Hide Card";
      routeDismissBtn.setAttribute("aria-label", "Hide Card");
      routeDismissBtn.title = "Hide card";
    }
  }

  function isRoutePanelVisible() {
    return (
      Boolean(routePanel) &&
      routePanel.classList.contains("is-visible") &&
      !routePanel.classList.contains("hidden") &&
      !routePanel.classList.contains("is-hiding")
    );
  }

  function setRouteInfoExpanded(expanded) {
    if (!routeInfoBtn) return;
    const label = expanded ? "Hide route information" : "Show route information";
    routeInfoBtn.setAttribute("aria-expanded", String(expanded));
    routeInfoBtn.setAttribute("aria-label", label);
    routeInfoBtn.title = label;
  }

  function setRouteInfoAvailable(available) {
    if (!routeInfoBtn) return;
    routeInfoBtn.hidden = !isPhone || !available;
    if (!available) setRouteInfoExpanded(false);
  }

  function showRoutePanel(options = {}) {
    const { animatePanel = true } = options;
    if (!routePanel) return;
    setRouteInfoExpanded(true);
    if (panelHideTimer) {
      clearTimeout(panelHideTimer);
      panelHideTimer = null;
    }

    if (!animatePanel) {
      routePanel.classList.remove("hidden", "is-hiding");
      if (!routePanel.classList.contains("is-visible")) {
        routePanel.classList.add("is-visible");
      }
      return;
    }

    routePanel.classList.remove("hidden", "is-hiding", "is-visible");
    // Restart animation when panel updates for a new destination.
    void routePanel.offsetWidth;
    routePanel.classList.add("is-visible");
  }

  function hideRoutePanel(options = {}) {
    const { immediate = false } = options;
    if (!routePanel) return;
    setRouteInfoExpanded(false);
    if (panelHideTimer) {
      clearTimeout(panelHideTimer);
      panelHideTimer = null;
    }
    if (immediate) {
      routePanel.classList.remove("is-visible", "is-hiding");
      routePanel.classList.add("hidden");
      return;
    }
    if (
      routePanel.classList.contains("hidden") ||
      routePanel.classList.contains("is-hiding")
    )
      return;
    routePanel.classList.remove("is-visible");
    routePanel.classList.add("is-hiding");
    panelHideTimer = setTimeout(() => {
      routePanel.classList.add("hidden");
      routePanel.classList.remove("is-hiding");
      panelHideTimer = null;
    }, 140);
  }

  function buildNarrative(pathLatLngs, pathNodeKeys, distanceMeters) {
    if (!Array.isArray(pathLatLngs) || pathLatLngs.length < 2) {
      return "From your position, route guidance is unavailable for this destination.";
    }

    const steps = [];
    const legs = buildNamedLegs(pathLatLngs, pathNodeKeys);
    const startLabel = gateMoved ? "your position" : "the gate";
    const debugRows = [];

    const firstLeg = legs[0];
    const firstRoad =
      firstLeg && firstLeg.name ? ` on ${formatRoadName(firstLeg.name)}` : "";
    const firstDist = firstLeg
      ? Math.max(5, Math.round(firstLeg.distanceMeters))
      : Math.max(5, Math.round(pathLatLngs[0].distanceTo(pathLatLngs[1])));
    steps.push(
      `From ${startLabel}, head out${firstRoad} for ${firstDist} meters.`,
    );
    if (routeDebugEnabled) {
      debugRows.push({
        step: 0,
        kind: "start",
        from: "start",
        to: firstLeg?.name || "(unnamed)",
        boundary: "-",
        isIntersection: "-",
        turn: "-",
        announcedTurn: "-",
        roadNameChanges: "-",
        crossingsBeforeTurn: "-",
        crossingsWithinLeg: firstLeg
          ? countCrossingsForLeg(
              pathNodeKeys,
              firstLeg.startPointIndex,
              firstLeg.endPointIndex,
            )
          : 0,
        meters: firstDist,
        instruction: steps[steps.length - 1],
      });
    }

    for (let i = 1; i < legs.length; i++) {
      const leg = legs[i];
      const prevLeg = legs[i - 1];
      const boundary = leg.startPointIndex;
      const prev = pathLatLngs[boundary - 1];
      const curr = pathLatLngs[boundary];
      const next = pathLatLngs[boundary + 1];
      const turn = prev && curr && next ? describeTurn(prev, curr, next) : null;
      const boundaryIsIntersection = isRealIntersectionOnPath(
        pathNodeKeys,
        boundary,
      );
      const lastBoundaryBeforeDestination = i === legs.length - 1;
      const roadNameChanges = (prevLeg?.name || null) !== (leg.name || null);
      const notableTurn = isNotableTurn(turn);
      const shouldAnnounceTurn =
        Boolean(turn) &&
        (boundaryIsIntersection ||
          roadNameChanges ||
          (lastBoundaryBeforeDestination && notableTurn));
      const effectiveTurn = shouldAnnounceTurn ? turn : null;
      const roadRef = leg.name ? ` onto ${formatRoadName(leg.name)}` : "";
      const dist = Math.max(5, Math.round(leg.distanceMeters));
      const crossingCount = countCrossingsForLeg(
        pathNodeKeys,
        leg.startPointIndex,
        leg.endPointIndex,
      );
      const turnCrossingCount = prevLeg
        ? countCrossingsForLeg(
            pathNodeKeys,
            prevLeg.startPointIndex,
            prevLeg.endPointIndex,
          )
        : 0;

      if (effectiveTurn) {
        if (turnCrossingCount > 1) {
          steps.push(
            `Then after ${ordinalWord(turnCrossingCount)} intersection, turn ${effectiveTurn} ${formatTurnIcon(effectiveTurn.includes("left") ? "left" : "right")}${roadRef} and continue for ${dist} meters.`,
          );
        } else if (turnCrossingCount === 1) {
          steps.push(
            `Then at intersection, turn ${effectiveTurn} ${formatTurnIcon(effectiveTurn.includes("left") ? "left" : "right")}${roadRef} and continue for ${dist} meters.`,
          );
        } else {
          steps.push(
            `Then turn ${effectiveTurn} ${formatTurnIcon(effectiveTurn.includes("left") ? "left" : "right")}${roadRef} and continue for ${dist} meters.`,
          );
        }
      } else {
        const crossingText =
          crossingCount > 0
            ? ` after ${ordinalWord(crossingCount)} intersection`
            : "";
        if (!crossingText && !roadRef) {
          steps.push(`Then continue for ${dist} meters.`);
        } else if (roadRef && !crossingText) {
          steps.push(
            `Then continue on ${formatRoadName(leg.name)} for ${dist} meters.`,
          );
        } else {
          steps.push(
            `Then continue straight ${formatTurnIcon("straight")}${crossingText}${roadRef} for ${dist} meters.`,
          );
        }
      }

      if (routeDebugEnabled) {
        debugRows.push({
          step: i,
          kind: "leg",
          from: prevLeg?.name || "(unnamed)",
          to: leg.name || "(unnamed)",
          boundary,
          isIntersection: boundaryIsIntersection,
          turn: turn || "none",
          announcedTurn: effectiveTurn || "none",
          roadNameChanges,
          crossingsBeforeTurn: turnCrossingCount,
          crossingsWithinLeg: crossingCount,
          meters: dist,
          instruction: steps[steps.length - 1],
        });
      }
    }

    steps.push(
      `You will arrive after about ${Math.round(distanceMeters)} meters.`,
    );
    if (routeDebugEnabled) {
      logRouteNarrativeDebug({
        startLabel,
        gateMoved,
        totalMeters: Math.round(distanceMeters),
        legsCount: legs.length,
        pathPoints: pathLatLngs.length,
        rows: debugRows,
        finalInstruction: steps[steps.length - 1],
      });
    }
    return steps.join(" ");
  }

  function readRouteDebugEnabled() {
    let fromQuery = null;
    try {
      const params = new URLSearchParams(window.location.search || "");
      const raw = (params.get("routeDebug") || "").toLowerCase();
      if (["1", "true", "yes", "on"].includes(raw)) fromQuery = true;
      if (["0", "false", "no", "off"].includes(raw)) fromQuery = false;
    } catch {
      fromQuery = null;
    }

    if (fromQuery !== null) {
      setRouteDebugEnabled(fromQuery);
      return fromQuery;
    }

    try {
      return window.localStorage.getItem(ROUTE_DEBUG_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  }

  function setRouteDebugEnabled(enabled) {
    const next = Boolean(enabled);
    try {
      if (next) {
        window.localStorage.setItem(ROUTE_DEBUG_STORAGE_KEY, "1");
      } else {
        window.localStorage.removeItem(ROUTE_DEBUG_STORAGE_KEY);
      }
    } catch {
      // Ignore storage errors in private mode or restricted contexts.
    }
    console.info(`[route-debug] ${next ? "enabled" : "disabled"}`);
    return next;
  }

  function logRouteNarrativeDebug(summary) {
    console.groupCollapsed(
      `[route-debug] ${summary.startLabel} -> destination · ${summary.totalMeters}m · ${summary.legsCount} leg(s)`,
    );
    console.log({
      gateMoved: summary.gateMoved,
      pathPoints: summary.pathPoints,
      totalMeters: summary.totalMeters,
      finalInstruction: summary.finalInstruction,
    });
    console.table(summary.rows || []);
    console.groupEnd();
  }

  function formatRoadName(name) {
    return `<span class="route-road-name">${escapeHtml(name)}</span>`;
  }

  function formatTurnIcon(type) {
    const rotation = type === "left" ? "-90" : type === "right" ? "90" : "0";
    return `<span class="route-turn-icon" aria-hidden="true"><svg class="route-turn-icon-svg" xmlns="http://www.w3.org/2000/svg" width="24" height="24" fill="none" viewBox="0 0 24 24" style="transform: rotate(${rotation}deg)"><path stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 6v13m0-13 4 4m-4-4-4 4"/></svg></span>`;
  }

  function buildNamedLegs(pathLatLngs, pathNodeKeys) {
    if (
      !Array.isArray(pathLatLngs) ||
      !Array.isArray(pathNodeKeys) ||
      pathLatLngs.length !== pathNodeKeys.length ||
      pathLatLngs.length < 2
    ) {
      return [];
    }

    const segments = [];
    for (let i = 1; i < pathLatLngs.length; i++) {
      const aKey = pathNodeKeys[i - 1];
      const bKey = pathNodeKeys[i];
      const name = resolveSegmentRoadName(aKey, bKey);
      const distanceMeters = pathLatLngs[i - 1].distanceTo(pathLatLngs[i]);
      segments.push({
        name,
        distanceMeters,
        startPointIndex: i - 1,
        endPointIndex: i,
      });
    }

    const legs = [];
    for (const seg of segments) {
      const prev = legs[legs.length - 1];
      let isStraightContinuation = false;
      let boundaryIsIntersection = false;
      if (prev) {
        const boundary = seg.startPointIndex;
        boundaryIsIntersection = isRealIntersectionOnPath(
          pathNodeKeys,
          boundary,
        );
        const a = pathLatLngs[boundary - 1];
        const b = pathLatLngs[boundary];
        const c = pathLatLngs[boundary + 1];
        const turn = a && b && c ? describeTurn(a, b, c) : null;
        isStraightContinuation = !turn;
      }

      const hasSameNamedRoad =
        Boolean(prev?.name) && Boolean(seg.name) && prev.name === seg.name;
      const isNonIntersectionContinuation =
        Boolean(prev) && !boundaryIsIntersection;
      const isUnnamedStraightContinuation =
        Boolean(prev) &&
        !prev.name &&
        !seg.name &&
        (isStraightContinuation || isNonIntersectionContinuation);
      const isNamedStraightContinuation =
        Boolean(prev) &&
        hasSameNamedRoad &&
        (isStraightContinuation || isNonIntersectionContinuation);
      const isUnnamedNamedStraightContinuation =
        Boolean(prev) &&
        isNonIntersectionContinuation &&
        isStraightContinuation &&
        ((Boolean(prev.name) && !seg.name) ||
          (!prev.name && Boolean(seg.name)));

      if (
        prev &&
        (isNamedStraightContinuation ||
          isUnnamedStraightContinuation ||
          isUnnamedNamedStraightContinuation)
      ) {
        // Preserve whichever segment carries a road name when one side is unnamed.
        if (!prev.name && seg.name) prev.name = seg.name;
        prev.distanceMeters += seg.distanceMeters;
        prev.endPointIndex = seg.endPointIndex;
      } else {
        legs.push({ ...seg });
      }
    }

    // The destination is snapped onto the nearest road segment, which can leave a tiny
    // unnamed tail leg (e.g., 5-10m) that reads as a redundant extra "continue straight".
    // Fold that tail into the previous leg when no real intersection separates them.
    if (legs.length >= 2) {
      const last = legs[legs.length - 1];
      const prev = legs[legs.length - 2];
      const boundary = last.startPointIndex;
      const hasDecisionBoundary = isRealIntersectionOnPath(
        pathNodeKeys,
        boundary,
      );
      const a = pathLatLngs[boundary - 1];
      const b = pathLatLngs[boundary];
      const c = pathLatLngs[boundary + 1];
      const boundaryTurn = a && b && c ? describeTurn(a, b, c) : null;
      const hasNotableBoundaryTurn = isNotableTurn(boundaryTurn);
      const isShortUnnamedTail = !last.name && last.distanceMeters <= 20;
      if (
        isShortUnnamedTail &&
        !hasDecisionBoundary &&
        !hasNotableBoundaryTurn
      ) {
        prev.distanceMeters += last.distanceMeters;
        prev.endPointIndex = last.endPointIndex;
        legs.pop();
      }
    }

    return legs;
  }

  function resolveSegmentRoadName(aKey, bKey) {
    const direct = roadNameByEdge.get(edgeNameKey(aKey, bKey));
    if (direct) return direct;

    const aMeta = roadGraph?.snapMeta?.get(aKey);
    const bMeta = roadGraph?.snapMeta?.get(bKey);

    if (aMeta && (bKey === aMeta.aKey || bKey === aMeta.bKey)) {
      return roadNameByEdge.get(aMeta.edgeKey) || null;
    }
    if (bMeta && (aKey === bMeta.aKey || aKey === bMeta.bKey)) {
      return roadNameByEdge.get(bMeta.edgeKey) || null;
    }
    if (aMeta && bMeta && aMeta.edgeKey === bMeta.edgeKey) {
      return roadNameByEdge.get(aMeta.edgeKey) || null;
    }

    return null;
  }

  function countCrossingsForLeg(pathNodeKeys, startPointIndex, endPointIndex) {
    if (!Array.isArray(pathNodeKeys) || !roadGraph || !roadGraph.adj) return 0;
    let count = 0;
    for (let i = startPointIndex + 1; i < endPointIndex; i++) {
      if (isRealIntersectionOnPath(pathNodeKeys, i)) count++;
    }
    return count;
  }

  function bearingBetweenCoords(a, b) {
    const lat1 = (a[1] * Math.PI) / 180;
    const lat2 = (b[1] * Math.PI) / 180;
    const dLon = ((b[0] - a[0]) * Math.PI) / 180;
    const y = Math.sin(dLon) * Math.cos(lat2);
    const x =
      Math.cos(lat1) * Math.sin(lat2) -
      Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
    const brng = (Math.atan2(y, x) * 180) / Math.PI;
    return (brng + 360) % 360;
  }

  function bearingDeltaDegrees(from, to) {
    let delta = to - from;
    while (delta > 180) delta -= 360;
    while (delta < -180) delta += 360;
    return delta;
  }

  /**
   * Counts only real decision intersections for narrative text.
   * Lane merges/splits near the gate are ignored by requiring an off-route branch
   * with meaningful length and angular separation from the current travel direction.
   */
  function isRealIntersectionOnPath(pathNodeKeys, nodeIndex) {
    if (!Array.isArray(pathNodeKeys) || !roadGraph?.adj || !roadGraph?.nodes) {
      return false;
    }
    const nodeKey = pathNodeKeys[nodeIndex];
    const prevKey = pathNodeKeys[nodeIndex - 1];
    const nextKey = pathNodeKeys[nodeIndex + 1];
    if (!nodeKey || !prevKey || !nextKey) return false;

    const edges = roadGraph.adj.get(nodeKey) || [];
    if (edges.length < 3) return false;

    const nodeCoord = roadGraph.nodes.get(nodeKey);
    const nextCoord = roadGraph.nodes.get(nextKey);
    if (!nodeCoord || !nextCoord) return false;
    const forwardBearing = bearingBetweenCoords(nodeCoord, nextCoord);

    for (const edge of edges) {
      if (edge.to === prevKey || edge.to === nextKey) continue;
      // Tiny connector stubs are usually split/merge geometry, not a navigation decision.
      if ((edge.dist || 0) < 7) continue;
      const branchCoord = roadGraph.nodes.get(edge.to);
      if (!branchCoord) continue;
      const branchBearing = bearingBetweenCoords(nodeCoord, branchCoord);
      const delta = Math.abs(
        bearingDeltaDegrees(forwardBearing, branchBearing),
      );
      // A meaningful side branch indicates a real intersection/junction.
      if (delta >= 35 && delta <= 150) return true;
    }

    return false;
  }

  function ordinalWord(n) {
    const words = [
      "zero",
      "first",
      "second",
      "third",
      "fourth",
      "fifth",
      "sixth",
    ];
    return words[n] || `${n}th`;
  }

  function describeTurn(a, b, c) {
    const bearingAB = bearingDegrees(a, b);
    const bearingBC = bearingDegrees(b, c);
    let delta = bearingBC - bearingAB;
    while (delta > 180) delta -= 360;
    while (delta < -180) delta += 360;

    const abs = Math.abs(delta);
    if (abs < 20) return null;
    if (abs < 55) return delta > 0 ? "slightly right" : "slightly left";
    return delta > 0 ? "right" : "left";
  }

  function isNotableTurn(turn) {
    return turn === "left" || turn === "right";
  }

  function bearingDegrees(from, to) {
    const lat1 = (from.lat * Math.PI) / 180;
    const lat2 = (to.lat * Math.PI) / 180;
    const dLon = ((to.lng - from.lng) * Math.PI) / 180;
    const y = Math.sin(dLon) * Math.cos(lat2);
    const x =
      Math.cos(lat1) * Math.sin(lat2) -
      Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
    const brng = (Math.atan2(y, x) * 180) / Math.PI;
    return (brng + 360) % 360;
  }

  /** Fully clears the current selection: highlight, route, and destination state. */
  function clearSelection() {
    endAvoidRoadPickMode();
    clearHighlight();
    clearRoute();
    hideGateMarker();
    clearAvoidance();
    activeDest = null;
    updateRerouteButtonState();
  }

  function populateBlockSelect(lotsByBlock, cityBlockLayersByKey) {
    const blocks = [
      ...new Set([...lotsByBlock.keys(), ...cityBlockLayersByKey.keys()]),
    ].sort(numericCompare);
    blockSelect.innerHTML =
      '<option value="">Block</option>' +
      blocks
        .map(
          (b) =>
            `<option value="${escapeHtml(b)}">Block ${escapeHtml(b)}</option>`,
        )
        .join("");

    blockSelect.addEventListener("change", () => {
      const lots = lotsByBlock.get(blockSelect.value);
      if (!lots) {
        lotSelect.innerHTML = '<option value="">Lot</option>';
        lotSelect.disabled = true;
        return;
      }
      const sortedLots = [...lots].sort(numericCompare);
      lotSelect.innerHTML =
        '<option value="">Lot</option>' +
        sortedLots
          .map(
            (l) =>
              `<option value="${escapeHtml(l)}">Lot ${escapeHtml(l)}</option>`,
          )
          .join("");
      lotSelect.disabled = false;
    });
  }

  function clearHighlight() {
    if (highlighted) {
      const style = styleForFeature(
        { properties: highlighted.props },
        { zoom: map.getZoom() },
      );
      for (const layer of highlighted.layers) {
        layer.setStyle({ ...style, opacity: 1 });
      }
      for (const overlay of highlighted.overlays || []) overlay.remove();
      highlighted = null;
    }
  }

  /** Reopens the route panel when the highlighted unit is clicked again after dismissing it. */
  function reopenEtaPopupFor(layer) {
    if (!highlighted || !highlighted.layers.includes(layer) || !lastEtaInfo)
      return;
    // Clicking the same active unit while panel is already shown should be a no-op.
    if (
      routePanel &&
      routePanel.classList.contains("is-visible") &&
      !routePanel.classList.contains("hidden")
    )
      return;
    renderRoutePanel(
      lastEtaInfo.latlng,
      lastEtaInfo.distanceMeters,
      lastEtaInfo.pathLatLngs,
      lastEtaInfo.pathNodeKeys,
      { showPanel: true },
    );
  }

  function highlightBuilding(entry) {
    const isSameAsCurrent =
      highlighted &&
      highlighted.props &&
      highlighted.props.block === entry.props.block &&
      highlighted.props.lot === entry.props.lot;

    // Repeated Find on the same unit should not restart route/panel animations.
    // If the panel was dismissed, reopen it using existing route details.
    if (isSameAsCurrent && activeDest && lastEtaInfo) {
      const panelVisible =
        routePanel &&
        routePanel.classList.contains("is-visible") &&
        !routePanel.classList.contains("hidden");
      if (panelVisible) return;
      renderRoutePanel(
        lastEtaInfo.latlng,
        lastEtaInfo.distanceMeters,
        lastEtaInfo.pathLatLngs,
        lastEtaInfo.pathNodeKeys,
        { showPanel: true },
      );
      return;
    }

    clearHighlight();
    clearRoute();
    entry.layer.setStyle({ opacity: 0, fillOpacity: 0 });
    const overlay = L.polygon(entry.layer.getLatLngs(), {
      ...styleForFeature(entry.layer.feature, { zoom: map.getZoom() }),
      renderer: buildingRenderer,
      className: "building-footprint building-highlight",
      smoothFactor: 0,
      color: "#ff5a36",
      weight: 3,
      fillColor: "#ff5a36",
      fillOpacity: 0.7,
    }).addTo(map);
    overlay.on("click", () => reopenEtaPopupFor(entry.layer));
    highlighted = {
      layers: [entry.layer],
      props: entry.props,
      overlays: [overlay],
    };

    const bounds = entry.layer.getBounds ? entry.layer.getBounds() : null;
    const destCenter = bounds ? bounds.getCenter() : null;
    activeDest = destCenter ? { destCenter, bounds } : null;
    clearAvoidance();
    updateRerouteButtonState();

    if (activeDest) {
      showRoute();
    } else if (bounds) {
      map.fitBounds(bounds, { maxZoom: 20, padding: [80, 80] });
    }
  }

  /** Highlights a whole city_block boundary (possibly split across several ways). No route is drawn. */
  function highlightCityBlock(entry) {
    endAvoidRoadPickMode();
    clearHighlight();
    clearRoute();
    hideGateMarker();
    activeDest = null;
    clearAvoidance();
    updateRerouteButtonState();

    let bounds = null;
    const overlays = [];
    for (const layer of entry.layers) {
      // Draw on a separate overlay so the canvas draw order is never altered.
      const overlay = L.polygon(layer.getLatLngs(), {
        renderer: buildingRenderer,
        interactive: false,
        smoothFactor: 0,
        color: "#ff5a36",
        weight: 3,
        opacity: 1,
        dashArray: null,
        fill: true,
        fillColor: "#ff5a36",
        fillOpacity: 0.12,
      }).addTo(map);
      overlays.push(overlay);
      const layerBounds = layer.getBounds ? layer.getBounds() : null;
      if (layerBounds)
        bounds = bounds ? bounds.extend(layerBounds) : layerBounds;
    }
    highlighted = { layers: [], props: entry.props, overlays };

    if (bounds) {
      map.fitBounds(bounds, { maxZoom: 19, padding: [40, 40] });
    }

    renderBlockPanel(entry);
  }

  return {
    map,
    blockSelect,
    lotSelect,
    buildingLayerById,
    cityBlockLayersByKey,
    loadData,
    highlightBuilding,
    highlightCityBlock,
    clearSelection,
    hasActiveRoute: () => Boolean(activeDest && lastEtaInfo),
    setLayerVisibility,
    setWelcomeDriftActive,
    isRoutePanelOpen: () =>
      Boolean(routePanel) &&
      !routePanel.classList.contains("hidden") &&
      !routePanel.classList.contains("is-hiding"),
    hideRoutePanel,
  };
}
