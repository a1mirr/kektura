// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

vi.mock("@/app/[locale]/dashboard/actions", () => ({ setExtraStamped: vi.fn(), setPlacesStamped: vi.fn() }));

import { attachStampPopups } from "./stampPopups";

function setup(
  point: { note?: string; movedNote?: string; code?: string | null },
  kind: "place" | "extra" = "place",
  featureCoords?: { lat: number; lng: number },
) {
  let click: (e: unknown) => void = () => {};
  let content: HTMLElement | null = null;
  class Popup {
    setLngLat() { return this; }
    setText() { return this; }
    setDOMContent(node: HTMLElement) { content = node; return this; }
    addTo() { return this; }
    remove() {}
  }
  const map = {
    on: (event: string, _layers: string[], handler: (e: unknown) => void) => {
      if (event === "click") click = handler;
    },
    getCanvas: () => ({ style: {} }),
  };
  const latest = {
    current: {
      points: [
        { placeKey: "P1", name: "Vércverés", lat: 47, lng: 19, km: 12.34, stamped: false, code: "OKTPH_103", ...point },
        { placeKey: "P1", name: "Vércverés", lat: 47.25, lng: 19.25, km: 12.34, stamped: false, code: "OKTPH_103_2" },
      ],
      extras: [{ id: 7, name: "Extra", lat: 47.5, lng: 18.5, stamped: false }],
      doneRanges: [],
    },
  };
  const ctx = {
    current: {
      t: (key: string, values?: { km?: string }) => (values?.km ? `${values.km} km from the start` : key),
      reportHref: (code: string) => `/en/feedback?stamp=${code}`,
    },
  };
  attachStampPopups(map as never, { Popup } as never, latest as never, ctx as never);
  const coords = featureCoords ?? (kind === "place" ? { lat: 47, lng: 19 } : { lat: 47.5, lng: 18.5 });
  const feature =
    kind === "place"
      ? { geometry: { type: "Point", coordinates: [coords.lng + 0.01, coords.lat + 0.01] }, properties: { kind: "place", key: "P1", name: "Vércverés", lat: coords.lat, lng: coords.lng } }
      : { geometry: { type: "Point", coordinates: [coords.lng + 0.01, coords.lat + 0.01] }, properties: { kind: "extra", key: "7", name: "Extra", lat: coords.lat, lng: coords.lng } };
  click({ features: [feature] });
  return content as HTMLElement | null;
}

describe("spec 0003: the popup of a stamp on the map", () => {
  it("AC-22: a new stamp's popup says when it is required from and, if it applies, that the user was not missing it", () => {
    const note = "Stamp required from November 21, 2014 · Not required for your walk";
    const popup = setup({ note });
    expect(popup!.textContent).toContain("12.3 km from the start");
    expect(popup!.textContent).toContain(note);
  });

  it("AC-22: a stamp that was always required has no such line", () => {
    const popup = setup({});
    expect(popup!.textContent).toContain("12.3 km from the start");
    expect(popup!.textContent).not.toContain("required");
    expect(popup!.textContent).not.toContain(" · ");
  });

  it("AC-26: the popup of a stamp that moved carries the note, as a paragraph of its own", () => {
    const popup = setup({ movedNote: "Moved on September 30, 2026. Where it is now: by the lookout" });
    expect(popup!.querySelector("[data-moved-note]")?.textContent).toBe("Moved on September 30, 2026. Where it is now: by the lookout");
  });

  it("AC-26: the popup of a stamp that did not move has no such note", () => {
    expect(setup({})!.querySelector("[data-moved-note]")).toBeNull();
  });

  it("AC-27: every stamp's popup has the report link, carrying only the stamp's code", () => {
    const a = setup({})!.querySelector<HTMLAnchorElement>("a[data-report-link]")!;
    expect(a.textContent).toBe("reportLocation");
    expect(a.getAttribute("href")).toBe("/en/feedback?stamp=OKTPH_103");
  });

  it("AC-27: a row without a code has no link to report", () => {
    expect(setup({ code: null })!.querySelector("a[data-report-link]")).toBeNull();
  });

  it("AC-29: every official and extra stamp's popup has an Open in Google Maps link for its exact coordinates before the report link", () => {
    const placePopup = setup({})!;
    const placeLinks = [...placePopup.querySelectorAll<HTMLAnchorElement>("a")];
    expect(placeLinks.map((a) => a.textContent)).toEqual(["openInGoogleMaps", "reportLocation"]);
    expect(placeLinks[0].getAttribute("href")).toBe("https://www.google.com/maps/search/?api=1&query=47,19");

    const variantPopup = setup({}, "place", { lat: 47.25, lng: 19.25 })!;
    expect(variantPopup.querySelector<HTMLAnchorElement>("a[data-maps-link]")!.getAttribute("href")).toBe(
      "https://www.google.com/maps/search/?api=1&query=47.25,19.25",
    );

    const extraPopup = setup({}, "extra")!;
    const extraMaps = extraPopup.querySelector<HTMLAnchorElement>("a[data-maps-link]")!;
    expect(extraMaps.textContent).toBe("openInGoogleMaps");
    expect(extraMaps.getAttribute("href")).toBe("https://www.google.com/maps/search/?api=1&query=47.5,18.5");
  });
});
