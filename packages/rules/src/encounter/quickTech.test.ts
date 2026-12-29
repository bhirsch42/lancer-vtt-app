/**
 * Quick Tech menu — Quick Tech modelled as a chooser over the
 * four RAW built-ins {Bolster, Invade, Lock On, Scan}. This file is the pure menu-model layer: it
 * proves the **router** maps each option to the intent its existing resolver already consumes, and
 * the **legality seam** filters to Scan/Lock On against a tech-immune (Biological) target. The
 * actual resolution of each option is proven by its own suite (Invade: `resolve.a6.test.ts`; Lock
 * On: `resolve.a4.test.ts`; Bolster: `bolster.test.ts`) + the CLI proof (`cli/proofs/quick-tech.test.ts`).
 */
import { describe, expect, test } from "bun:test";
import {
  QUICK_TECH_OPTIONS,
  quickTechOption,
  legalQuickTechOptions,
  quickTechIntent,
  techMenuPick,
} from "./quickTech";

describe("the Quick Tech option table", () => {
  test("offers exactly the four RAW built-ins", () => {
    expect(QUICK_TECH_OPTIONS.map((o) => o.id).sort()).toEqual(["bolster", "invade", "lock_on", "scan"]);
  });

  test("each built-in routes to its existing resolver entity id", () => {
    expect(quickTechOption("scan")!.route).toEqual({ kind: "activate", action: "act_scan" });
    expect(quickTechOption("lock_on")!.route).toEqual({ kind: "activate", action: "act_lock_on" });
    expect(quickTechOption("bolster")!.route).toEqual({ kind: "activate", action: "act_bolster" });
    expect(quickTechOption("invade")!.route).toEqual({ kind: "tech_attack", weapon: "act_invade" });
  });

  test("an unknown option id is not in the table", () => {
    expect(quickTechOption("nope")).toBeUndefined();
  });
});

describe("the menu router — each built-in routes to the correct resolver intent", () => {
  test("Invade → a tech request_attack (vs E-DEFENSE) over act_invade", () => {
    const intent = quickTechIntent("invade", { actor: "A", target: "B", accuracy: 1 });
    expect(intent).toEqual({
      type: "request_attack",
      attacker: "A",
      target: { kind: "unit", id: "B" },
      accuracy: 1,
      tech: true,
      weapon: "act_invade",
    });
  });

  test("Invade carries recorded choices (the FRAGMENT SIGNAL menu) through to the attack", () => {
    const intent = quickTechIntent("invade", { actor: "A", target: "B", choices: { invade_option: "fragment_signal" } });
    expect(intent.type).toBe("request_attack");
    expect(intent.type === "request_attack" && intent.choices).toEqual({ invade_option: "fragment_signal" });
    // accuracy defaults to 0 when unspecified
    expect(intent.type === "request_attack" && intent.accuracy).toBe(0);
  });

  test("Lock On → a request_activate over act_lock_on bound to the target", () => {
    expect(quickTechIntent("lock_on", { actor: "A", target: "B" })).toEqual({
      type: "request_activate",
      actor: "A",
      action: "act_lock_on",
      target: "B",
    });
  });

  test("Scan → a request_activate over act_scan (the mechanical stat-block reveal, combatant-information-disclosure Phase 3)", () => {
    expect(quickTechIntent("scan", { actor: "A", target: "B" })).toEqual({
      type: "request_activate",
      actor: "A",
      action: "act_scan",
      target: "B",
    });
  });

  test("Bolster → a request_activate over act_bolster bound to the ally", () => {
    expect(quickTechIntent("bolster", { actor: "A", target: "Ally" })).toEqual({
      type: "request_activate",
      actor: "A",
      action: "act_bolster",
      target: "Ally",
    });
  });

  test("an activate route never leaks the tech-attack-only accuracy field", () => {
    const intent = quickTechIntent("lock_on", { actor: "A", target: "B", accuracy: 3 });
    expect(intent).not.toHaveProperty("accuracy");
    expect(intent).not.toHaveProperty("tech");
  });

  test("an unknown option id throws (a programming error — the caller resolves the id first)", () => {
    expect(() => quickTechIntent("nope", { actor: "A", target: "B" })).toThrow(/unknown Quick Tech option/);
  });
});

describe("the option-legality seam (shared with the NPC tech path)", () => {
  // Two fixture predicates standing in for a caller's `immuneToTechAction`-derived closure
  // (a boolean can't express both shapes in one flag):
  const shutDownBlocked = () => true; // Shut Down: blocks every action id, no exceptions
  const biologicalBlocked = (actionId: string) => !["act_scan", "act_lock_on"].includes(actionId);

  test("v1 (no target-blocked predicate) offers all four options", () => {
    expect(legalQuickTechOptions().map((o) => o.id).sort()).toEqual(["bolster", "invade", "lock_on", "scan"]);
    expect(legalQuickTechOptions({ targetTechBlocked: () => false }).length).toBe(4);
  });

  test("against a Shut Down target (blocks all four, no exceptions), nothing survives", () => {
    expect(legalQuickTechOptions({ targetTechBlocked: shutDownBlocked }).length).toBe(0);
  });

  test("against a Biological target (except Scan/Lock On), only Scan & Lock On survive", () => {
    expect(legalQuickTechOptions({ targetTechBlocked: biologicalBlocked }).map((o) => o.id).sort()).toEqual(["lock_on", "scan"]);
  });

  test("an NPC actor (npc-turn-control Phase 2.2) is narrowed to Invade/Lock On — no Bolster/Scan", () => {
    expect(legalQuickTechOptions({ npcActor: true }).map((o) => o.id).sort()).toEqual(["invade", "lock_on"]);
  });

  test("an NPC actor vs. a Biological target intersects to just Lock On", () => {
    expect(legalQuickTechOptions({ npcActor: true, targetTechBlocked: biologicalBlocked }).map((o) => o.id)).toEqual(["lock_on"]);
  });

  test("the allowedVsTechImmune flag matches RAW: Scan & Lock On bypass the immunity, Invade & Bolster do not", () => {
    expect(quickTechOption("scan")!.allowedVsTechImmune).toBe(true);
    expect(quickTechOption("lock_on")!.allowedVsTechImmune).toBe(true);
    expect(quickTechOption("invade")!.allowedVsTechImmune).toBe(false);
    expect(quickTechOption("bolster")!.allowedVsTechImmune).toBe(false);
  });
});

describe("techMenuPick", () => {
  test("a contributed invade option decodes to Invade with that option pre-answered", () => {
    expect(techMenuPick("t_hacker:2#jam_cockpit")).toEqual({ option: "invade", choices: { invade_option: "t_hacker:2#jam_cockpit" } });
  });

  test("a built-in option and a carried Quick Tech action pass through unchanged", () => {
    expect(techMenuPick("scan")).toEqual({ option: "scan" });
    expect(techMenuPick("npcf_crush_targeting_goliath:0")).toEqual({ option: "npcf_crush_targeting_goliath:0" });
  });
});
