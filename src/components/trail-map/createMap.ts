import type { LngLatBoundsLike, Map as MapLibreMap } from "maplibre-gl";
import type { MapLibre } from "./types";

export const TRAIL_BOUNDS: LngLatBoundsLike = [
  [16.43375, 46.75996],
  [21.62471, 48.57967],
];

export function createTrailMap(maplibregl: MapLibre, element: HTMLElement, attribution: string): MapLibreMap {
  maplibregl.setWorkerUrl("/maplibre/maplibre-gl-worker.mjs");
  const m = new maplibregl.Map({
    container: element,
    style: {
      version: 8,
      sources: {
        osm: {
          type: "raster",
          tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
          tileSize: 256,
          maxzoom: 19,
          attribution,
        },
      },
      layers: [{ id: "osm", type: "raster", source: "osm" }],
    },
    bounds: TRAIL_BOUNDS,
    fitBoundsOptions: { padding: 30 },
  });
  m.addControl(new maplibregl.NavigationControl({ showCompass: false }));
  return m;
}
