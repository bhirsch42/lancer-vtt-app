/**
 * `t_bonded:1` ("I'm Your Huckleberry") REACHES from a real pilot sheet and a browser-settable
 * Bondmate designation. `resolve.p7BondedConfer.test.ts` already proves the DSL mechanism (the
 * self `adjacent_to` clause + the reciprocal `confer: "bound_partner"` clause) correctly — but
 * over HAND-BUILT `Combatant`s with `pilotEffectIds`/`statuses` set directly and a SYNTHETIC
 * overlay entry, exactly the freeze-bypassing shape that cannot count as evidence of reach (real
 * spawnMech/spawnPilot over the real compendium, or it does not count). This file is the missing
 * half: a REAL `spawnMech` (real core compendium, real shipped `packs/core-rulebook/sidecar`,
 * merged the way `WorldRooms.boot` merges it — mirrors `typeIFlightElection.test.ts`/
 * `aceReachability.test.ts`) whose pilot really took `t_bonded:1`, with the "Bondmate" marker
 * planted via the REAL `apply_status` command carrying `partner` — the exact domain shape the
 * status-form partner picker builds — applied through the real `applyEncounter` reducer, never a
 * hand-stamped status. Real map geometry (`squareCell` placement, `combatantRange`), never the
 * `spatial` op's recorded-input seam.
 *
 * Four things proved, in order:
 *   1. **Self positive** — the Bonded carrier's OWN force_save gets +1 while adjacent to its
 *      designated (real, `apply_status`-planted) Bondmate.
 *   2. **Self negative** — the SAME carrier, NOT adjacent to its Bondmate, gets no bonus.
 *   3. **Confer positive** — the Bondmate (who does NOT hold the talent) gets +1 on its OWN
 *      force_save, conferred from the adjacent carrier's designated relationship — RAW's
 *      "either character" holds even when only one pilot took the rank.
 *   4. **Confer negative** — the SAME pair, not adjacent, confers nothing.
 *
 * Both discriminating negatives are red-green witnessed by a targeted, one-at-a-time mutation. Do
 * not re-litigate the DSL atoms' correctness here; that's `t_bonded:1`'s entry test's job
 * (none exists yet — the pack re-author is a separate gated window per
 * `resolve.p7BondedConfer.test.ts`'s header). This file's only job is reachability: a real pilot
 * sheet, a real browser-settable designation, real geometry.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { saveBonusFor } from "@lancer-vtt/domain";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  type ApplyStatusCommand,
  type Combatant,
  type EncounterState,
  type PilotData,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { SEED_OVERLAY } from "./effects";
import type { EffectAtom } from "./effects/atoms";
import { interpretEffect } from "./effects/interpret";
import { mergeOverlays } from "./effects/loader";
import { loadSidecarChain, parseSidecar, requireSidecarContent, type SidecarFiles } from "./effects/sidecar";
import { spawnMech } from "./spawn";

// `npc-features-fielded-roster` Phase 3.5+ folded `npcf_*`-keyed entries into
// `packs/core-rulebook/sidecar`, so the WHOLE-pack `requireSidecarContent` check below needs the
// purchased NPC `.lcp` merged in too, unrelated to this file's own facets — see
// `pilot-gear/stealth-hardsuit.test.ts`'s identical fix for the full reasoning. (No count named on
// purpose: the roster lane keeps landing entries. `requireSidecarContent` is the AUTHORING gate
// and still throws whole-pack — `decisions/0135`'s 2026-09-03 amendment made only the BOOT
// loader per-entry, via `partitionSidecarContent`, so this file's use is unaffected.)
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)))]);
const EVEREST = "mf_standard_pattern_i_everest";
const BONDED_TALENT = "t_bonded";

// ── the real shipped sidecar, merged the way WorldRooms.boot merges it (mirrors
// typeIFlightElection.test.ts / aceReachability.test.ts / pilotGearVectorMove.test.ts) — never a
// hand-built overlay entry ──
const SIDECAR_DIR = join(import.meta.dir, "..", "..", "..", "..", "packs", "core-rulebook", "sidecar");
function readSidecarFiles(dir: string): SidecarFiles {
  const files: SidecarFiles = { "manifest.json": readFileSync(join(dir, "manifest.json"), "utf8") };
  const overlayNames = readdirSync(join(dir, "overlay")).filter((n) => n.endsWith(".json"));
  for (const name of overlayNames) files[`overlay/${name}`] = readFileSync(join(dir, "overlay", name), "utf8");
  return files;
}
const parsed = parseSidecar(readSidecarFiles(SIDECAR_DIR));
requireSidecarContent(parsed.entries, compendium);
const MERGED = mergeOverlays(SEED_OVERLAY, loadSidecarChain([parsed]));

/** A real level-2 GMS Everest pilot, optionally holding `t_bonded:1`. */
function pilot(id: string, opts: { bonded?: boolean } = {}): PilotData {
  const { bonded = false } = opts;
  return {
    id,
    callsign: id,
    name: id,
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: bonded ? { [BONDED_TALENT]: 1 } : {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: "m1", name: "M1", frameId: EVEREST, activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [] }] }],
    owner: "actor-1",
  };
}

/** A real spawnMech'd carrier ("x", holds t_bonded:1) and its would-be Bondmate ("y", does not),
 * placed at the given positions in a fresh 2D-square arena — never a hand-built Combatant. */
function arena(xPos: NonNullable<Combatant["pos"]>, yPos: NonNullable<Combatant["pos"]>): EncounterState {
  const x = spawnMech({ combatantId: "x", pilotData: pilot("pX", { bonded: true }), mechIdx: 0, compendium });
  if (!x.ok) throw new Error(`spawn x failed: ${JSON.stringify(x)}`);
  const y = spawnMech({ combatantId: "y", pilotData: pilot("pY"), mechIdx: 0, compendium });
  if (!y.ok) throw new Error(`spawn y failed: ${JSON.stringify(y)}`);
  let s = unwrap(applyEncounter(emptyEncounter("enc", "Arena", "2d-square"), { type: "add_combatant", actorId: "gm", combatant: { ...x.value, pos: xPos } })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: { ...y.value, pos: yPos } })).state;
  return s;
}

/** Designate "y" as "x"'s Bondmate via the REAL `apply_status` command carrying `partner` — the
 * exact domain shape Phase 5.1's status-form partner picker builds — applied through the real
 * `applyEncounter` reducer. Never a hand-stamped `StatusInstance`. */
function designateBondmate(state: EncounterState): EncounterState {
  const cmd: ApplyStatusCommand = { type: "apply_status", actorId: "gm", combatantId: "x", status: "Bondmate", partner: "y" };
  return unwrap(applyEncounter(state, cmd)).state;
}

describe("Phase 5.2 — the self half: the Bonded carrier's own save gets +1 while adjacent to its designated Bondmate", () => {
  test("Self positive: adjacent to the real, apply_status-planted Bondmate, x's save gets +1", () => {
    const s = designateBondmate(arena(squareCell(1, 0), squareCell(0, 0)));
    expect(s.combatants.x?.statuses.some((st) => st.name === "Bondmate" && st.partner === "y")).toBe(true);

    // The save ROLL bonus is resolved per HASE axis now (`decisions/0163`), so the expected
    // bonus is read the same way the engine reads it — never off the deleted flat `save`.
    const bonus = saveBonusFor(s.combatants.x!, "hull");
    const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 15, actor: "target", on_fail: [] };
    const r = interpretEffect([atom], { state: s, actors: { self: "x", target: "x", attacker: "x" }, dice: scriptedDiceSource([4, 1]), overlay: MERGED });
    const total = 4 + bonus + 1;
    // The SELF half's +1 is the carrier's own talent, so its contribution's `carrier` is x
    // itself — contrast the reciprocal half below, where the identical +1 carries the OTHER
    // combatant's id.
    expect(r.steps).toEqual([
      {
        op: "save",
        actor: "x",
        against: "hull",
        d20: 4,
        accuracy: 1,
        accuracyContributions: [{ name: "t_bonded:1", carrier: "x", value: 1 }],
        bonus,
        total,
        dc: 15,
        result: total >= 15 ? "pass" : "fail",
      },
    ]);
  });

  test("Self negative: the SAME carrier, NOT adjacent to its Bondmate, gets no bonus", () => {
    const s = designateBondmate(arena(squareCell(0, 0), squareCell(9, 9)));
    expect(s.combatants.x?.statuses.some((st) => st.name === "Bondmate" && st.partner === "y")).toBe(true);

    // The save ROLL bonus is resolved per HASE axis now (`decisions/0163`), so the expected
    // bonus is read the same way the engine reads it — never off the deleted flat `save`.
    const bonus = saveBonusFor(s.combatants.x!, "hull");
    const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 15, actor: "target", on_fail: [] };
    const r = interpretEffect([atom], { state: s, actors: { self: "x", target: "x", attacker: "x" }, dice: scriptedDiceSource([4]), overlay: MERGED });
    const total = 4 + bonus;
    expect(r.steps).toEqual([{ op: "save", actor: "x", against: "hull", d20: 4, accuracy: 0, bonus, total, dc: 15, result: total >= 15 ? "pass" : "fail" }]);
  });
});

describe("Phase 5.2 — the reciprocal half: the Bondmate's OWN save gets +1, conferred, even though it holds no talent", () => {
  test("Confer positive: adjacent to x (bonded via apply_status), y's own save gets +1 conferred", () => {
    const s = designateBondmate(arena(squareCell(1, 0), squareCell(0, 0)));

    // The save ROLL bonus is resolved per HASE axis now (`decisions/0163`), so the expected
    // bonus is read the same way the engine reads it — never off the deleted flat `save`.
    const bonus = saveBonusFor(s.combatants.y!, "hull");
    const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 15, actor: "target", on_fail: [] };
    const r = interpretEffect([atom], { state: s, actors: { self: "y", target: "y", attacker: "y" }, dice: scriptedDiceSource([4, 1]), overlay: MERGED });
    const total = 4 + bonus + 1;
    // THE conferred-credit case: y rolls the save and holds no talent at all, so the
    // contribution's `carrier` is **x** — the conferring Bondmate, not the roller. That
    // divergence (`carrier !== actor`) is exactly what lets the result card credit the boon
    // `via <ally>` rather than presenting it as y's own.
    expect(r.steps).toEqual([
      {
        op: "save",
        actor: "y",
        against: "hull",
        d20: 4,
        accuracy: 1,
        accuracyContributions: [{ name: "t_bonded:1", carrier: "x", value: 1 }],
        bonus,
        total,
        dc: 15,
        result: total >= 15 ? "pass" : "fail",
      },
    ]);
  });

  test("Confer negative: the SAME pair, not adjacent, confers nothing onto y", () => {
    const s = designateBondmate(arena(squareCell(0, 0), squareCell(9, 9)));

    // The save ROLL bonus is resolved per HASE axis now (`decisions/0163`), so the expected
    // bonus is read the same way the engine reads it — never off the deleted flat `save`.
    const bonus = saveBonusFor(s.combatants.y!, "hull");
    const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 15, actor: "target", on_fail: [] };
    const r = interpretEffect([atom], { state: s, actors: { self: "y", target: "y", attacker: "y" }, dice: scriptedDiceSource([4]), overlay: MERGED });
    const total = 4 + bonus;
    expect(r.steps).toEqual([{ op: "save", actor: "y", against: "hull", d20: 4, accuracy: 0, bonus, total, dc: 15, result: total >= 15 ? "pass" : "fail" }]);
  });
});
