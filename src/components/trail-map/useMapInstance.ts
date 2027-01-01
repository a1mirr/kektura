import { useEffect, type RefObject } from "react";
import * as maplibregl from "maplibre-gl";
import type { Restaurant } from "@/lib/map-data";
import type { Route } from "@/lib/route-geometry";
import { addTrailLayers } from "./addTrailLayers";
import { createTrailMap } from "./createMap";
import { listenForFocus } from "./listenForFocus";
import { attachRestaurantPopups } from "./restaurantPopups";
import { attachStampPopups } from "./stampPopups";
import type { LayerToggles, MapContext, MapHandleRef, MapInputs, RouteState } from "./types";
import { watchDetailRoute } from "./watchDetailRoute";

export function useMapInstance({
  container,
  mapRef,
  latest,
  toggles,
  restaurants,
  ctx,
  refreshRoute,
}: {
  container: RefObject<HTMLDivElement | null>;
  mapRef: MapHandleRef;
  latest: RefObject<MapInputs>;
  toggles: RefObject<LayerToggles>;
  restaurants: RefObject<Restaurant[]>;
  ctx: RefObject<MapContext>;
  refreshRoute: () => void;
}) {
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const h = mapRef.current;
    let cancelled = false;
    let stopListeningForFocus: (() => void) | undefined;

    const m = createTrailMap(maplibregl, element, ctx.current.t("mapAttribution"));
    h.map = m;

    const styleReady = m.isStyleLoaded()
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          m.once("style.load", () => resolve());
        });
    const overviewPromise = fetch("/data/okt-route.json").then((r) => r.json() as Promise<Route>);

    Promise.all([styleReady, overviewPromise])
      .then(([, overview]) => {
        if (cancelled) return;
        const route: RouteState = {
          overview,
          detail: null,
          showingDetail: false,
        };
        h.route = route;
        addTrailLayers(m, overview, latest.current, toggles.current, restaurants.current);
        h.ready = true;
        watchDetailRoute(m, route, () => cancelled, refreshRoute);
        attachStampPopups(m, maplibregl, latest, ctx);
        attachRestaurantPopups(m, maplibregl, ctx);
        stopListeningForFocus = listenForFocus(m, maplibregl, element, ctx);
      })
      .catch(() => {
        // leave the base map visible if the route file could not be loaded
      });

    return () => {
      cancelled = true;
      h.ready = false;
      stopListeningForFocus?.();
      h.map?.remove();
      h.map = null;
      h.route = null;
    };
  }, [container, mapRef, latest, toggles, restaurants, ctx, refreshRoute]);
}
