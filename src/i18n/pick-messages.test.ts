import { describe, expect, it } from "vitest";
import { pickMessages } from "./pick-messages";

describe("pickMessages", () => {
  it("returns only the requested top-level namespaces", () => {
    const all = { app: { name: "Kektura" }, home: { signIn: "Sign in" }, dashboard: { title: "Dashboard" } };
    expect(pickMessages(all, ["app", "home"])).toEqual({
      app: { name: "Kektura" },
      home: { signIn: "Sign in" },
    });
  });

  it("ignores keys not present on the source object", () => {
    const all = { app: { name: "Kektura" } } as Record<string, unknown>;
    expect(pickMessages(all, ["app", "missing"])).toEqual({ app: { name: "Kektura" } });
  });
});
