/**
 * Entry test — `npcf_prowl_specter` (Specter, System, Quick Action), Core p.318.
 *
 * RAW: "[rules text omitted]
 * ." The move itself is deliberately not authored (the
 * mover already controls their own move); this entry test proves the SHIPPED
 * clause's two `add_status` atoms fire for a REAL spawned Specter through a real `resolveActivate`.
 *
 * **Real carrier, not an injection.** `npcf_prowl_specter` is `type: "System"` in the purchased
 * v3 fixture, so a real `spawnNpc`'d Specter carries it in `base.equippedSystems` — the same
 * capability cluster a mech system lives in.
 *
 * **Run through `verifyEntryCarrier`.**
 * `reachabilityKindOf` (`effects/coverage.ts`) classifies EVERY `npcf_*` id as kind `npc_feature`
 * by ID PREFIX alone, with no look at the underlying compendium item's actual `type` — so a
 * check demanding `base.npcFeatureEffectIds` for this id would report a false "unreachable" even
 * though `npcf_prowl_specter` is genuinely `type: "System"` and correctly
 * rides `equippedSystems` (the double-gather exclusion: a System-typed feature is
 * EXCLUDED from `npcFeatureEffectIds` by construction). `verifyEntryCarrier`'s `npc_feature` arm
 * accepts an id carried by EXACTLY ONE of `npcFeatureEffectIds`/`equippedSystems` and rejects
 * it when carried by BOTH (the double-gather shape) — see `entryReachability.ts`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import type { Combatant, StatusAddStep } from "@lancer-vtt/domain";
import { applyEncounter } from "@lancer-vtt/domain";
import {
  diceInputSource,
  resolveActivate,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type NpcClassBlock,
} from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_prowl_specter";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/** Spawn a REAL Specter (tier 1) off the purchased v3 fixture — never a synthetic stand-in. */
function spawnRealSpecter(combatantId: string): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const specterClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_specter");
  if (!specterClass) throw new Error("npcc_specter not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: specterClass, tier: 1, compendium });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_specter: ${r.error}`);
  return r.value;
}

describe("npcf_prowl_specter — Prowl grants Prowling (until self turn end) + Hidden (until removed)", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as a Quick action granting Prowling + Hidden", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "quick",
          effect: [
            { op: "add_status", status: "Prowling", target: "self", until: { kind: "turn", edge: "end", who: "source" } },
            { op: "add_status", status: "Hidden", target: "self", until: { kind: "until_removed" } },
          ],
        },
      ],
    });
  });

  test("reachability convention: a REAL spawned Specter carries the feature in base.equippedSystems (never npcFeatureEffectIds — the double-gather exclusion), and verifyEntryCarrier ACCEPTS it", () => {
    const specter = spawnRealSpecter("spec");
    expect(specter.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBe(true);
    expect(specter.base.npcFeatureEffectIds ?? []).not.toContain(ENTITY_ID);
    const state = arena(specter);
    const verdict = verifyEntryCarrier({ state, combatantId: "spec", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("negative: a freshly spawned Specter carries neither Prowling nor Hidden before activation", () => {
    const specter = spawnRealSpecter("spec");
    expect(specter.statuses).toEqual([]);
  });

  test("real resolveActivate against a real spawned Specter grants BOTH statuses in one activation", () => {
    const specter = spawnRealSpecter("spec");
    const state = arena(specter);
    const intent: RequestActivate = { type: "request_activate", actor: "spec", action: ENTITY_ID };
    const r = resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } }));

    const adds = r.steps.filter((s): s is StatusAddStep => s.op === "status_add");
    expect(adds.map((s) => s.status).sort()).toEqual(["Hidden", "Prowling"]);
    expect(adds.every((s) => s.target === "spec")).toBe(true);
    const prowling = adds.find((s) => s.status === "Prowling")!;
    const hidden = adds.find((s) => s.status === "Hidden")!;
    expect(prowling.expiry).toEqual({ kind: "turn", edge: "end", who: "source" });
    expect(hidden.expiry).toEqual({ kind: "until_removed" });

    // Apply for real and confirm both land in the combatant's own statuses array.
    const applied = unwrap(applyEncounter(state, r.command));
    const names = applied.state.combatants.spec!.statuses.map((s) => s.name).sort();
    expect(names).toEqual(["Hidden", "Prowling"]);
  });

  test("control: without the entry in the overlay, activating is refused outright — no overlay action exists to interpret (honest degrade, not free-floating engine behavior)", () => {
    const specter = spawnRealSpecter("spec");
    const state = arena(specter);
    const intent: RequestActivate = { type: "request_activate", actor: "spec", action: ENTITY_ID };
    expect(() =>
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: SEED_OVERLAY } }),
    ).toThrow(/has no overlay action/);
  });
});
