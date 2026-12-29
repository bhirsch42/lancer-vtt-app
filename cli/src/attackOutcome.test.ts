/**
 * Unit tests for `attackOutcome.ts`: the per-target DATA a verb reports on `--json`
 * ({@link attackTargets}, `projects/aoe-attack-headline.md` D2), the thin forward to the shared
 * narrator, and the terminal composer every verb prints through. Driven directly over hand-built
 * and captured `ResolvedStep[]`, no server, no CLI.
 *
 * The fallback ledger's text tests (`summarizeAttackOutcome`, `rollLine`, the `<SHAPE> — N targets`
 * tally) went with the ledger (`narration-ledger-retirement` 5.2); the wording they pinned is the
 * narrator's now, pinned by `narrate.golden.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import type { ResolutionAbout, ResolvedStep, ToHitStep } from "@lancer-vtt/domain";
import { attackTargets, narrateAttackOutcome, narrationLines, receiptLine } from "./attackOutcome";
import { GAME_NIGHT_CHAIN_FEED, GAME_NIGHT_CHAIN_LINKED_STEPS } from "../../packages/rules/src/encounter/narrate/chain.fixtures";

const nameOf = (id: string) => id;

describe("attackTargets — the `--json` `targets[]` data, one entry per `to_hit` segment (D2)", () => {
  test("two targets, crit + hit — the howitzer-blast.test.ts proof's numbers", () => {
    const steps: ResolvedStep[] = [
      { op: "to_hit", attacker: "atk", target: "t1", d20: 20, accuracy: 0, bonus: 0, total: 20, vs: "evasion", defense: 10, result: "crit" },
      { op: "damage", dtype: "explosive", dice: [3, 3], bonus: 0, preMitigation: 6, ap: false, armor: 0, resisted: false, final: 6, crit: true },
      { op: "hp_delta", target: "t1", delta: -6 },
      { op: "to_hit", attacker: "atk", target: "t2", d20: 12, accuracy: 0, bonus: 0, total: 12, vs: "evasion", defense: 10, result: "hit" },
      { op: "damage", dtype: "explosive", dice: [2, 2], bonus: 0, preMitigation: 4, ap: false, armor: 0, resisted: false, final: 4, crit: false },
      { op: "hp_delta", target: "t2", delta: -4 },
    ];
    expect(attackTargets(steps)).toEqual([
      { target: "t1", outcome: "crit", damage: 6 },
      { target: "t2", outcome: "hit", damage: 4 },
    ]);
  });

  test("a miss reports zero damage", () => {
    const steps: ResolvedStep[] = [
      { op: "to_hit", attacker: "atk", target: "t1", d20: 15, accuracy: 0, bonus: 0, total: 15, vs: "evasion", defense: 10, result: "hit" },
      { op: "damage", dtype: "kinetic", dice: [5], bonus: 0, preMitigation: 5, ap: false, armor: 0, resisted: false, final: 5, crit: false },
      { op: "hp_delta", target: "t1", delta: -5 },
      { op: "to_hit", attacker: "atk", target: "t2", d20: 3, accuracy: 0, bonus: 0, total: 3, vs: "evasion", defense: 10, result: "miss" },
    ];
    expect(attackTargets(steps)).toEqual([
      { target: "t1", outcome: "hit", damage: 5 },
      { target: "t2", outcome: "miss", damage: 0 },
    ]);
  });

  test("a primary + rider instance sum into one target's damage, never the first instance only (the release fix)", () => {
    const steps: ResolvedStep[] = [
      { op: "to_hit", attacker: "atk", target: "tgt", d20: 15, accuracy: 0, bonus: 2, total: 17, vs: "evasion", defense: 10, result: "hit" },
      { op: "damage", dtype: "energy", dice: [3], bonus: 0, preMitigation: 3, ap: false, armor: 0, resisted: false, final: 3, crit: false },
      { op: "hp_delta", target: "tgt", delta: -3 },
      { op: "damage", dtype: "burn", dice: [2], bonus: 0, preMitigation: 2, ap: false, armor: 0, resisted: false, final: 2, crit: false },
      { op: "burn_set", target: "tgt", burn: 2, prev: 0 },
    ];
    expect(attackTargets(steps)).toEqual([{ target: "tgt", outcome: "hit", damage: 5 }]);
  });

  test("a heat-typed damage instance never folds into the damage total", () => {
    const steps: ResolvedStep[] = [
      { op: "to_hit", attacker: "atk", target: "tgt", d20: 15, accuracy: 0, bonus: 0, total: 15, vs: "evasion", defense: 10, result: "hit" },
      { op: "damage", dtype: "kinetic", dice: [4], bonus: 0, preMitigation: 4, ap: false, armor: 0, resisted: false, final: 4, crit: false },
      { op: "hp_delta", target: "tgt", delta: -4 },
      { op: "damage", dtype: "heat", dice: [3], bonus: 0, preMitigation: 3, ap: false, armor: 0, resisted: false, final: 3, crit: false },
      { op: "heat_delta", target: "tgt", delta: 3 },
    ];
    expect(attackTargets(steps)).toEqual([{ target: "tgt", outcome: "hit", damage: 4 }]);
  });

  test("no `to_hit` at all reports no targets", () => {
    expect(attackTargets([])).toEqual([]);
    expect(attackTargets([{ op: "save", actor: "t1", against: "agility", d20: 4, accuracy: 0, bonus: 0, total: 4, dc: 10, result: "fail" }])).toEqual([]);
  });

  test("steps BEFORE the first `to_hit` are dropped, not folded into the first target's damage", () => {
    const steps: ResolvedStep[] = [
      { op: "damage", dtype: "kinetic", dice: [6], bonus: 0, preMitigation: 6, ap: false, armor: 0, resisted: false, final: 6, crit: false },
      { op: "to_hit", attacker: "atk", target: "tgt", d20: 15, accuracy: 0, bonus: 0, total: 15, vs: "evasion", defense: 10, result: "hit" },
      { op: "damage", dtype: "kinetic", dice: [4], bonus: 0, preMitigation: 4, ap: false, armor: 0, resisted: false, final: 4, crit: false },
      { op: "hp_delta", target: "tgt", delta: -4 },
    ];
    expect(attackTargets(steps)).toEqual([{ target: "tgt", outcome: "hit", damage: 4 }]);
  });
});

describe("narrateAttackOutcome (resolution-narration 1.5) — a thin forward to the total narrator", () => {
  test("a single-target weapon attack narrates: forwards steps/about/nameOf to the shared narrator untouched", () => {
    const toHit: ToHitStep = { op: "to_hit", attacker: "atk", target: "tgt", d20: 14, accuracy: 0, bonus: 0, total: 14, vs: "evasion", defense: 10, result: "hit" };
    const dmg: ResolvedStep = { op: "damage", dtype: "kinetic", dice: [4], sides: 6, bonus: 0, preMitigation: 4, ap: false, armor: 0, resisted: false, final: 4, crit: false, target: "tgt", source: { kind: "weapon", name: "Rifle" } };
    const hp: ResolvedStep = { op: "hp_delta", target: "tgt", delta: -4 };
    const about: ResolutionAbout = { actor: "atk", weapon: { name: "Rifle" } };
    const names: Record<string, string> = { atk: "Attacker", tgt: "Target" };
    const r = narrateAttackOutcome([toHit, dmg, hp], about, (id) => names[id] ?? id);
    expect(r?.story).toBe("Attacker fires the Rifle at Target — HIT, 4 damage.");
  });

  test("a multi-target AREA fan-out NARRATES since 2.1 — one story line naming the shape and every caught target, then one `vs <target>` receipt block each", () => {
    const steps: ResolvedStep[] = [
      { op: "to_hit", attacker: "atk", target: "t1", d20: 20, accuracy: 0, bonus: 0, total: 20, vs: "evasion", defense: 10, result: "crit" },
      { op: "damage", dtype: "explosive", dice: [3, 3], sides: 6, bonus: 0, preMitigation: 6, ap: false, armor: 0, resisted: false, final: 6, crit: true, target: "t1", source: { kind: "weapon", name: "Mortar" } },
      { op: "hp_delta", target: "t1", delta: -6 },
      { op: "to_hit", attacker: "atk", target: "t2", d20: 4, accuracy: 0, bonus: 0, total: 4, vs: "evasion", defense: 10, result: "miss" },
    ];
    const about: ResolutionAbout = { actor: "atk", weapon: { name: "Mortar", area: { kind: "blast", size: 1 } } };
    const names: Record<string, string> = { atk: "Attacker", t1: "Target 1", t2: "Target 2" };
    const r = narrateAttackOutcome(steps, about, (id) => names[id] ?? id);
    expect(r?.story).toBe("Attacker fires the Mortar (Blast 1) — Target 1 CRITICAL HIT 6, Target 2 MISS.");
    expect(r?.receipt.filter((row) => row.divider).map((row) => row.text)).toEqual(["vs Target 1", "vs Target 2"]);
  });

  test("a LOADING area weapon NARRATES since 2.5 — its `resource_set` entered the allowlist with a LOADING renderer, so the CLI no longer falls back to summarizeAttackOutcome's tally", () => {
    const steps: ResolvedStep[] = [
      { op: "to_hit", attacker: "atk", target: "t1", d20: 15, accuracy: 0, bonus: 0, total: 15, vs: "evasion", defense: 10, result: "hit" },
      { op: "to_hit", attacker: "atk", target: "t2", d20: 15, accuracy: 0, bonus: 0, total: 15, vs: "evasion", defense: 10, result: "hit" },
      { op: "resource_set", target: "atk", key: "loaded:manual:0", val: 0, prev: 0, prevAbsent: true },
    ];
    const about: ResolutionAbout = { actor: "atk", weapon: { name: "Howitzer", area: { kind: "blast", size: 2 } } };
    const r = narrateAttackOutcome(steps, about, (id) => id);
    expect(r?.receipt.at(-1)).toEqual({ label: "LOADING", text: "Howitzer is now unloaded — it must be reloaded before it fires again." });
  });

  // INVERTED by `narration-ledger-retirement` 3.4. Moved twice by `resolution-narration` (a `save`,
  // then a `forced_move`) and then kept as the one shape that still declined: a thrown
  // save-forcing item, with no `to_hit`. The narrator is total now, so the same thin forward
  // narrates it, and `summarizeAttackOutcome`'s ledger text is no longer reachable from here.
  test("a step list with NO segment head (a thrown save-forcing item) narrates through the same thin forward", () => {
    const steps: ResolvedStep[] = [
      { op: "save", actor: "t1", against: "agility", d20: 4, accuracy: 0, bonus: 0, total: 4, dc: 10, result: "fail" },
      { op: "damage", dtype: "explosive", dice: [3], sides: 6, bonus: 0, preMitigation: 3, ap: false, armor: 0, resisted: false, final: 3, crit: false },
      { op: "hp_delta", target: "t1", delta: -3 },
    ];
    const r = narrateAttackOutcome(steps, { actor: "atk", action: "pg_frag_grenades:0", item: { name: "Frag Grenades", id: "pg_frag_grenades" } }, (id) => id);
    expect(r?.story).toBe("atk uses the Frag Grenades — t1 FAIL.");
    expect(r?.receipt.map((row) => row.label)).toEqual(["SAVE", "DAMAGE", "RESULT"]);
  });

  // …and the op that used to be the refusal above narrates now, through the SAME thin forward.
  test("a knockback's `forced_move` NARRATES as of 3.4 — a real `mw_concussion_missiles` shot is off the ledger", () => {
    const steps: ResolvedStep[] = [
      { op: "to_hit", attacker: "atk", target: "t1", d20: 15, accuracy: 0, bonus: 0, total: 15, vs: "evasion", defense: 10, result: "hit" },
      { op: "forced_move", target: "t1", from: { grid: "square", x: 1, y: 0 }, to: { grid: "square", x: 3, y: 0 }, distance: 2 },
    ];
    const r = narrateAttackOutcome(steps, undefined, (id) => id);
    expect(r?.receipt.at(-1)).toEqual({ label: "DISPLACED", text: "t1 is moved 2 spaces, (1, 0) → (3, 0)." });
    expect(narrationLines({ narrated: r! }).at(-1)).toBe("  DISPLACED t1 is moved 2 spaces, (1, 0) → (3, 0).");
  });

  // …and the shape that used to be the refusal above now narrates, through the SAME thin forward.
  test("an on-hit `save` NARRATES as of 3.1 — the CLI forwards it like any other attack and prints the SAVE row through the shared composer", () => {
    const steps: ResolvedStep[] = [
      { op: "to_hit", attacker: "atk", target: "t1", d20: 15, accuracy: 0, bonus: 0, total: 15, vs: "evasion", defense: 10, result: "hit" },
      { op: "save", actor: "t1", against: "hull", d20: 8, accuracy: 0, bonus: 0, total: 8, dc: 10, result: "fail" },
    ];
    const r = narrateAttackOutcome(steps, undefined, (id) => id);
    expect(r?.receipt.at(-1)).toEqual({ label: "SAVE", text: "t1 Hull save   d20 8   = 8   short of DC 10 — FAIL", emphasis: "fail" });
    expect(narrationLines({ narrated: r! }).at(-1)).toBe("  SAVE      t1 Hull save   d20 8   = 8   short of DC 10 — FAIL");
  });

  test("a tech attack (vs: edef) NARRATES as of 2.3 — the CLI forwards it like any other attack, and `vs E-Def` is the one word that differs on the TO HIT row", () => {
    const steps: ResolvedStep[] = [
      { op: "to_hit", attacker: "atk", target: "tgt", d20: 15, accuracy: 0, bonus: 0, total: 15, vs: "edef", defense: 8, result: "hit" },
    ];
    const r = narrateAttackOutcome(steps, undefined, (id) => id);
    expect(r?.story).toBe("atk makes a tech attack on tgt — HIT.");
    expect(r?.receipt).toEqual([{ label: "TO HIT", text: "d20 15   = 15   beats E-Def 8", emphasis: "hit" }]);
  });
});

describe("receiptLine (resolution-narration 1.5) — the CLI's terminal rendering of one narrated ReceiptRow", () => {
  test("a divider row (an area attack's `vs <target>` header, 2.1) prints flush AT the label column — a heading, never padded into the text column", () => {
    expect(receiptLine({ label: "", text: "vs Target 1", divider: true })).toBe("  vs Target 1");
  });

  test("a labelled row: two-space indent + the label left-padded to the fixed column, text untouched", () => {
    expect(receiptLine({ label: "TO HIT", text: "d20 14   = 14   beats Evasion 10" })).toBe("  TO HIT    d20 14   = 14   beats Evasion 10");
  });

  test("a sub row (no label): the same fixed column renders as blank indentation, never a ragged left edge", () => {
    expect(receiptLine({ label: "", text: "1 Accuracy net:  Rifle +2", sub: true })).toBe("            1 Accuracy net:  Rifle +2");
  });

  test("a longer label (RESULT, DAMAGE) still pads to the SAME fixed column as a shorter one (ARMOR)", () => {
    const resultLine = receiptLine({ label: "RESULT", text: "Target takes 4" });
    const armorLine = receiptLine({ label: "ARMOR", text: "Target armor 0" });
    // Both rows' TEXT starts at the identical column — the whole point of a fixed-width label.
    expect(resultLine.indexOf("Target takes")).toBe(armorLine.indexOf("Target armor"));
  });

  test("a label PAST the fixed column (2.5's `MISS CHANCE`, 11 chars) still gets one space before its text — a bare padEnd printed them butted together", () => {
    const line = receiptLine({ label: "MISS CHANCE", text: "Goblin-4 — 50% miss chance", emphasis: "miss" });
    expect(line).toBe("  MISS CHANCE Goblin-4 — 50% miss chance");
    expect(line).not.toContain("CHANCEGoblin");
    // Every label that fits keeps its old column exactly — the width is a minimum, not a rewrite.
    expect(receiptLine({ label: "HEAT", text: "Brin heat +1" })).toBe("  HEAT      Brin heat +1");
    expect(receiptLine({ label: "LOADING", text: "Hand Cannon is now unloaded." })).toBe("  LOADING   Hand Cannon is now unloaded.");
  });
});

// ── resolution-narration 2.4 — the `barrage`/`release`/autoplay sites ────────────────────────
//
// **These fixtures are REAL recorded step lists**, copied verbatim out of a live backend's
// `feed.jsonl` (the method 2.1's `REAL_MORTAR_BLAST_STEPS` and 2.2's `REAL_BARRAGE_*` established,
// after this project was bitten three times by goldens shaped like what the renderer needs rather
// than like what the engine emits — see `projects/resolution-narration.md`'s FIXTURE REALISM
// Gotcha). Captured 2026-09-06 by driving `lvtt encounter barrage` over a real ws round trip
// against a real server (`cli/scripts/_world-harness.sh`), one Everest firing a two-weapon Barrage
// at another. Note what a hand-built fixture would have omitted: the `attack_ordinal_this_turn`
// `resource_delta` every committed attack folds on, `statusAccuracy` present-but-all-zero, and (on
// the continuation) `about.action` ABSENT — a Barrage continuation is charge-free, so `actionId`
// is null and the key is dropped.

/** A real Barrage CONTINUATION shot — an EQUIPPED GMS Assault Rifle, mount 1, fired as the second shot of a two-weapon Barrage. Narrates (every op is inside `NARRATED_OPS`). */
const REAL_BARRAGE_SHOT_STEPS: ResolvedStep[] = [
  { op: "to_hit", attacker: "atk", target: "def", d20: 14, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 0, total: 14, vs: "evasion", defense: 8, result: "hit" },
  { op: "damage", dtype: "kinetic", dice: [4], sides: 6, bonus: 0, preMitigation: 4, ap: false, armor: 0, resisted: false, final: 4, crit: false, target: "def", source: { kind: "weapon", name: "Assault Rifle", id: "mw_assault_rifle" } },
  { op: "hp_delta", target: "def", delta: -4 },
  { op: "resource_delta", target: "atk", key: "attack_ordinal_this_turn", delta: 1 },
];
/** The same shot's recorded breadcrumb. `barrage: true` is present; `action` is ABSENT (a continuation is charge-free — the tracker's own Gotcha, confirmed again in this capture). */
const REAL_BARRAGE_SHOT_ABOUT: ResolutionAbout = { actor: "atk", weapon: { name: "Assault Rifle", id: "mw_assault_rifle" }, targets: ["def"], barrage: true };

/**
 * A real Barrage shot that the narrator DECLINES: a Vulture DMR, which carries `tg_heat_self` 1
 * (checked in `reference/lancer-data`), so every one of its shots records a `heat_delta` on the
 * WIELDER — an op outside the frozen `NARRATED_OPS` allowlist. Measured, not predicted: this list
 * came off `feed.jsonl` the same way the one above did.
 *
 * This is the fixture that pins the whole safety property of 2.4 — a declined resolution must
 * print byte-identically to what the site printed before it was wired to the narrator.
 *
 * (Provenance note, since fixture realism is this project's recurring defect: the Vulture was
 * spliced onto the combatant base with `edit-base --weapon` — `cli/proofs/barrage.test.ts`'s own technique, since
 * the weapon is license-gated behind Death's Head 2 and `roster equip` refuses it. The recorded
 * `to_hit` therefore carries no accuracy contribution; nothing asserted below reads that field.)
 */
const REAL_SELF_HEAT_SHOT_STEPS: ResolvedStep[] = [
  { op: "to_hit", attacker: "atk", target: "def", d20: 14, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 0, total: 14, vs: "evasion", defense: 8, result: "hit" },
  { op: "damage", dtype: "kinetic", dice: [4], sides: 6, bonus: 1, preMitigation: 5, ap: false, armor: 0, resisted: false, final: 5, crit: false, target: "def", source: { kind: "weapon", name: "Vulture DMR", id: "mw_vulture_dmr" } },
  { op: "hp_delta", target: "def", delta: -5 },
  { op: "heat_delta", target: "atk", delta: 1 },
  { op: "resource_delta", target: "atk", key: "attack_ordinal_this_turn", delta: 1 },
];
const REAL_SELF_HEAT_SHOT_ABOUT: ResolutionAbout = { actor: "atk", action: "barrage", weapon: { name: "Vulture DMR", id: "mw_vulture_dmr" }, targets: ["def"], barrage: true };

const realName = (id: string) => (id === "atk" ? "Attacker" : id === "def" ? "Defender" : id);

describe("narrationLines (2.4) — the ONE composer every narrated CLI attack site prints through", () => {
  test("a real Barrage shot: story line, then the receipt, with the live mid-attack lock as a trailing CHAIN row", () => {
    const narrated = narrateAttackOutcome(REAL_BARRAGE_SHOT_STEPS, REAL_BARRAGE_SHOT_ABOUT, realName)!;
    expect(narrated).toBeDefined();
    expect(narrationLines({ narrated, warnings: [], trailing: [{ label: "CHAIN", text: "mid-attack (1 fired; end-attack to abandon)" }] })).toEqual([
      "Attacker fires the Assault Rifle at Defender — HIT, 4 damage.",
      "  BARRAGE   one shot of the Barrage",
      "  TO HIT    d20 14   = 14   beats Evasion 8",
      "  DAMAGE    Assault Rifle   1d6 kinetic   [4]  = 4",
      "  ARMOR     Defender armor 0",
      "  RESULT    Defender takes 4 damage.",
      "  CHAIN     mid-attack (1 fired; end-attack to abandon)",
    ]);
  });

  test("the `release` site's trailing row: the cleared hold, which is live activation state the narrator by rule cannot read", () => {
    const narrated = narrateAttackOutcome(REAL_BARRAGE_SHOT_STEPS, REAL_BARRAGE_SHOT_ABOUT, realName)!;
    const lines = narrationLines({ narrated, trailing: [{ label: "HOLD", text: "cleared" }] });
    expect(lines[lines.length - 1]).toBe("  HOLD      cleared");
  });

  test("warnings print between the story line and the receipt, one `  ! <w>` each", () => {
    const narrated = narrateAttackOutcome(REAL_BARRAGE_SHOT_STEPS, REAL_BARRAGE_SHOT_ABOUT, realName)!;
    const lines = narrationLines({ narrated, warnings: ["def is IMMUNE to kinetic", "no line of sight"] });
    expect(lines[0]).toBe("Attacker fires the Assault Rifle at Defender — HIT, 4 damage.");
    expect(lines[1]).toBe("  ! def is IMMUNE to kinetic");
    expect(lines[2]).toBe("  ! no line of sight");
    expect(lines[3]).toBe("  BARRAGE   one shot of the Barrage");
  });

  test("no warnings and no trailing rows ⇒ exactly the story line plus one line per receipt row", () => {
    const narrated = narrateAttackOutcome(REAL_BARRAGE_SHOT_STEPS, REAL_BARRAGE_SHOT_ABOUT, realName)!;
    expect(narrationLines({ narrated })).toHaveLength(1 + narrated.receipt.length);
  });

  test("an area fan-out gets a blank line ahead of every `vs <target>` divider EXCEPT the first", () => {
    const areaSteps: ResolvedStep[] = [
      { op: "to_hit", attacker: "atk", target: "t1", d20: 15, accuracy: 0, bonus: 0, total: 15, vs: "evasion", defense: 8, result: "hit" },
      { op: "damage", dtype: "explosive", dice: [4], bonus: 0, preMitigation: 4, ap: false, armor: 0, resisted: false, final: 4, crit: false, target: "t1", source: { kind: "weapon", name: "Mortar", id: "mw_mortar" } },
      { op: "hp_delta", target: "t1", delta: -4 },
      { op: "to_hit", attacker: "atk", target: "t2", d20: 3, accuracy: 0, bonus: 0, total: 3, vs: "evasion", defense: 8, result: "miss" },
    ];
    const narrated = narrateAttackOutcome(areaSteps, { actor: "atk", weapon: { name: "Mortar", id: "mw_mortar", area: { kind: "blast", size: 1 } } }, (id) => id)!;
    const lines = narrationLines({ narrated });
    // The first divider follows the story line directly; the second is preceded by a blank line.
    expect(lines[1]).toBe("  vs t1");
    expect(lines.filter((l) => l === "").length).toBe(1);
    expect(lines[lines.indexOf("  vs t2") - 1]).toBe("");
  });
});

describe("the self-heat shot (a captured Vulture DMR) through the thin forward", () => {
  test("the wielder's heat is a HEAT row, never folded into the target's damage clause", () => {
    const r = narrateAttackOutcome(REAL_SELF_HEAT_SHOT_STEPS, REAL_SELF_HEAT_SHOT_ABOUT, realName);
    expect(r.receipt.at(-1)).toEqual({ label: "HEAT", text: "Attacker heat +1" });
    expect(r.story).toBe("Attacker fires the Vulture DMR at Defender — HIT, 5 damage.");
    expect(attackTargets(REAL_SELF_HEAT_SHOT_STEPS)).toEqual([{ target: "def", outcome: "hit", damage: 5 }]);
  });
});

describe("narrationLines on a chained resolution (`chained-resolution-sequence` 1.2) — the CLI tells the chain COMMS tells", () => {
  test("the game-night chain: one story naming each link's actor, a blank line and a heading ahead of the Berserker's block", () => {
    const names = (id: string) => GAME_NIGHT_CHAIN_FEED.names[id] ?? id;
    const narrated = narrateAttackOutcome(GAME_NIGHT_CHAIN_LINKED_STEPS, GAME_NIGHT_CHAIN_FEED.about, names)!;
    expect(narrationLines({ narrated, warnings: [] })).toEqual([
      "Little Red Bus fires the Shotgun at Berserker — HIT, 1 damage. Aggression (random target, d3 = 1): Berserker attacks Elite Cataphract with the Chain Axe — HIT, 7 damage. Elite Cataphract is destroyed.",
      "  BARRAGE   one shot of the Barrage",
      "  TO HIT    d20 19  − 3 Difficulty die   = 16   beats Evasion 8",
      "            2 Difficulty net:  Engaged −1 · Impaired −1",
      "  DAMAGE    Shotgun   1d6 kinetic   [2]  = 2",
      "  ARMOR     Berserker armor 1      Shotgun 2 → 1",
      "  RESIST    Berserker resists kinetic   1 → 1",
      "  RESULT    Berserker takes 1 damage.",
      "",
      "  Aggression · Berserker",
      "  RANDOM    d3 = 1 → Elite Cataphract (of Elite Cataphract, Little Red Bus, Assault)",
      "  TO HIT    d20 15  + 1 attack bonus   = 16   beats Evasion 10",
      "  DAMAGE    Chain Axe   7 kinetic  = 7",
      "  ARMOR     Elite Cataphract armor 0",
      "  RESULT    Elite Cataphract takes 1 damage.",
      "  STRUCTURE Elite Cataphract takes 1 structure damage.",
      "  STRUCTURE Elite Cataphract — Structure Damage   1d6 [1]   1 structure left   → Direct Hit",
      "  DESTROYED Elite Cataphract is destroyed.",
    ]);
  });
});
