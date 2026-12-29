/**
 * Frame-integrated gear — the predicate that closes the equip-picker hole ZF4
 * SOLIDCORE fell through. Real core compendium (all four integrating frames —
 * Sherman, Barbarossa, Lancaster, Raleigh — ship in core data).
 *
 * The completeness test is the load-bearing one: it re-derives the integrated set
 * straight out of the frame records and asserts the predicate agrees, so a data
 * update that adds a fifth integrating frame can't quietly reopen the hole.
 */
import { describe, expect, test } from "bun:test";
import { Compendium, loadCoreCompendium } from "@lancer-vtt/compendium";
import { integratingFrame, isFrameIntegratedItem } from "./frameIntegratedGear";

const compendium: Compendium = loadCoreCompendium();

describe("integratingFrame", () => {
  test("ZF4 SOLIDCORE resolves to the Sherman (core_system.integrated)", () => {
    const frame = integratingFrame("mw_sherman_integrated", compendium);
    expect(frame?.id).toBe("mf_sherman");
    expect(frame?.name).toBe("Sherman");
  });

  test("the Apocalypse Rail resolves to the Barbarossa", () => {
    expect(integratingFrame("mw_barbarossa_integrated", compendium)?.id).toBe("mf_barbarossa");
  });

  test("the Latch Drone resolves to the Lancaster", () => {
    expect(integratingFrame("mw_lancaster_integrated", compendium)?.id).toBe("mf_lancaster");
  });

  test("the M35 Mjolnir resolves to the Raleigh", () => {
    expect(integratingFrame("mw_raleigh_integrated", compendium)?.id).toBe("mf_raleigh");
  });

  test("an open-market weapon resolves to no frame", () => {
    expect(integratingFrame("mw_assault_rifle", compendium)).toBeUndefined();
  });

  test("an unknown id resolves to no frame", () => {
    expect(integratingFrame("mw_not_a_real_weapon", compendium)).toBeUndefined();
  });
});

describe("isFrameIntegratedItem", () => {
  test("true for a frame-hard-mounted weapon, false for a licensed one", () => {
    expect(isFrameIntegratedItem("mw_sherman_integrated", compendium)).toBe(true);
    expect(isFrameIntegratedItem("mw_annihilator", compendium)).toBe(false);
  });

  test("false for talent-integrated gear — that's the OTHER gate's job, not this one", () => {
    // `mw_prototype_1` is auto-granted by Engineer r1, never by a frame. Both predicates block it,
    // but they must block it for their own reason — a frame-side false positive here would mean
    // this module was matching on the id spelling rather than the data.
    expect(isFrameIntegratedItem("mw_prototype_1", compendium)).toBe(false);
    expect(isFrameIntegratedItem("ms_walking_armory_1", compendium)).toBe(false);
  });

  test("catches EVERY id any core frame integrates — re-derived from the frame records", () => {
    const expected = new Set<string>();
    for (const frame of compendium.list("frame")) {
      const f = frame as { integrated?: unknown; core_system?: unknown };
      const collect = (v: unknown) => {
        if (Array.isArray(v)) for (const x of v) if (typeof x === "string") expected.add(x);
      };
      collect(f.integrated);
      if (f.core_system && typeof f.core_system === "object") {
        collect((f.core_system as Record<string, unknown>).integrated);
      }
    }
    // Sanity: the derivation itself found something, so an empty-set bug can't pass this vacuously.
    expect(expected.size).toBeGreaterThan(0);
    for (const id of expected) expect(isFrameIntegratedItem(id, compendium)).toBe(true);
  });

  test("no open-market Main weapon is caught (the picker pool stays intact)", () => {
    const caught = compendium
      .list("weapon")
      .filter((w) => (w as { source?: string }).source && isFrameIntegratedItem(w.id, compendium));
    expect(caught).toEqual([]);
  });
});
