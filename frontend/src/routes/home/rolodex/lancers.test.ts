/**
 * CODEX's LANCERS section as pure data (`decisions/0205` points 4, 6–8): which pilots are
 * lancers, how each joins its codex entry, and how a selection id finds its row.
 */
import { describe, expect, test } from "bun:test";
import type { CodexEntry, PilotData } from "@lancer-vtt/domain";
import { findLancerRow, joinLancers, lancerEntrySkeleton, lancerPilots, mechLine, type Lancer } from "./lancers";

const pilot = (id: string, callsign: string, owner: string | null): PilotData =>
  ({ id, callsign, name: "", owner, mechs: [] }) as unknown as PilotData;

const lancer = (pilotId: string, callsign: string, extra: Partial<Lancer> = {}): Lancer => ({
  pilotId,
  callsign,
  name: "",
  player: "P",
  level: 0,
  mech: null,
  talents: [],
  triggers: [],
  own: false,
  ...extra,
});

const person = (id: string, pilotId?: string): CodexEntry => ({
  id,
  kind: "person",
  name: id,
  aliases: [],
  facts: [],
  links: [],
  ...(pilotId !== undefined ? { pilot: pilotId } : {}),
});

describe("lancerPilots — every pilot a player slot owns, and only those (F4)", () => {
  // Prod's shape on 2026-10-04: player pilots, the GM's Testing pilot under a player slot,
  // an unowned GM-made NPC pilot (Aurelio), and one the GM's own slot created.
  const pilots: Record<string, PilotData> = {
    a: pilot("a", "Whiz", "cass"),
    b: pilot("b", "Aurelio", null),
    c: pilot("c", "blue fox", "luka"),
    d: pilot("d", "Testing", "ben-testing"),
    e: pilot("e", "Gm Made", "gm"),
    f: pilot("f", "Orphan", "deleted-slot"),
  };
  const players = new Set(["cass", "luka", "ben-testing"]);

  test("lists each player-owned pilot, with or without a codex entry, by callsign", () => {
    expect(lancerPilots(pilots, players).map((p) => p.callsign)).toEqual(["blue fox", "Testing", "Whiz"]);
  });

  test("leaves out an unowned pilot, one the GM's slot owns, and one whose slot is gone", () => {
    const ids = lancerPilots(pilots, players).map((p) => p.id);
    expect(ids).not.toContain("b");
    expect(ids).not.toContain("e");
    expect(ids).not.toContain("f");
  });

  test("an empty roster has no lancers", () => {
    expect(lancerPilots({}, players)).toEqual([]);
  });
});

describe("joinLancers — each lancer with the person entry naming its pilot (F8)", () => {
  const lancers = [lancer("p-guvna", "Guvna"), lancer("p-whiz", "Whiz")];

  test("a filed lancer's key is its entry id; an unfiled one's is its pilot id", () => {
    const rows = joinLancers(lancers, [person("beltran"), person("guvna", "p-guvna")]);
    expect(rows.map((r) => [r.key, r.entry?.id])).toEqual([
      ["guvna", "guvna"],
      ["p-whiz", undefined],
    ]);
  });

  test("an entry naming a pilot who isn't a lancer joins nothing — it stays a plain person", () => {
    const rows = joinLancers(lancers, [person("aurelio", "p-aurelio")]);
    expect(rows.every((r) => r.entry === undefined)).toBe(true);
  });

  test("findLancerRow finds a filed lancer by its entry id or its pilot id", () => {
    const rows = joinLancers(lancers, [person("guvna", "p-guvna")]);
    expect(findLancerRow(rows, "guvna")?.lancer.callsign).toBe("Guvna");
    expect(findLancerRow(rows, "p-guvna")?.lancer.callsign).toBe("Guvna");
    expect(findLancerRow(rows, "p-whiz")?.lancer.callsign).toBe("Whiz");
    expect(findLancerRow(rows, "beltran")).toBeUndefined();
  });
});

describe("the lancer file's lines", () => {
  test("mechLine reads NAME · FRAME, or says there is no mech", () => {
    expect(mechLine(lancer("p", "Guvna", { mech: { name: "Armiger", frame: "Everest" } }))).toBe("ARMIGER · EVEREST");
    expect(mechLine(lancer("p", "Guvna", { mech: { name: "Everest", frame: "Everest" } }))).toBe("EVEREST");
    expect(mechLine(lancer("p", "Soil"))).toBe("NO MECH ON FILE");
  });

  test("the GM's entry skeleton is one JSON line carrying the pilot id, valid as a codex entry", () => {
    const line = lancerEntrySkeleton(lancer("p-fh", "Fire Horse", { name: "Amelia Earhart (AE-57)" }));
    expect(JSON.parse(line)).toEqual({ id: "fire-horse", kind: "person", name: "Amelia Earhart (AE-57)", pilot: "p-fh", facts: [] });
  });

  test("a pilot with no name files under the callsign", () => {
    expect(JSON.parse(lancerEntrySkeleton(lancer("p-s", "Soil"))).name).toBe("Soil");
  });
});
