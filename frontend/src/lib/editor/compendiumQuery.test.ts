/**
 * The thin shared compendium-query helpers. These tests PIN their behaviour so the single
 * implementation can't drift — especially `licenseSlug`, where a derived license id that
 * disagrees by one character misses the pilot's `licenses` key entirely.
 */
import { describe, expect, test } from "bun:test";
import { filterUnowned, licenseSlug, sortByName } from "./compendiumQuery";

describe("licenseSlug", () => {
  // Pinned outputs — these exact strings are the contract the equip gate keys on.
  test("pins representative slugs", () => {
    expect(licenseSlug("GMS")).toBe("gms");
    expect(licenseSlug("Blackbeard")).toBe("blackbeard");
    expect(licenseSlug("EVEREST")).toBe("everest");
    expect(licenseSlug("Death's Head")).toBe("death-s-head");
    expect(licenseSlug("D/D 288")).toBe("d-d-288");
    expect(licenseSlug("Sherman & Sons")).toBe("sherman-sons");
    expect(licenseSlug("  Lancaster  ")).toBe("lancaster");
    expect(licenseSlug("Mourning Cloak!!!")).toBe("mourning-cloak");
    expect(licenseSlug("Iskander-2")).toBe("iskander-2");
  });

  test("collapses runs and trims edge hyphens", () => {
    expect(licenseSlug("---Foo___Bar---")).toBe("foo-bar");
    expect(licenseSlug("a   b")).toBe("a-b");
  });
});

describe("sortByName", () => {
  test("sorts ascending by name, locale-aware", () => {
    const out = sortByName([{ name: "Beta" }, { name: "alpha" }, { name: "Gamma" }]);
    expect(out.map((i) => i.name)).toEqual(["alpha", "Beta", "Gamma"]);
  });

  test("treats a missing name as the empty string (sorts first)", () => {
    const out = sortByName([{ name: "Zed" }, {}, { name: "Ann" }]);
    expect(out.map((i) => i.name)).toEqual([undefined, "Ann", "Zed"]);
  });

  test("returns a NEW array and does not mutate the input", () => {
    const input = [{ name: "B" }, { name: "A" }];
    const out = sortByName(input);
    expect(out).not.toBe(input);
    expect(input.map((i) => i.name)).toEqual(["B", "A"]);
  });
});

describe("filterUnowned", () => {
  test("keeps only items whose owned count is absent or zero", () => {
    const items = [{ id: "x" }, { id: "y" }, { id: "z" }];
    const owned = { x: 2, z: 0 };
    expect(filterUnowned(items, owned).map((i) => i.id)).toEqual(["y", "z"]);
  });

  test("returns a new array, does not mutate the input", () => {
    const items = [{ id: "a" }, { id: "b" }];
    const out = filterUnowned(items, { a: 1 });
    expect(out).not.toBe(items);
    expect(items.map((i) => i.id)).toEqual(["a", "b"]);
  });
});
