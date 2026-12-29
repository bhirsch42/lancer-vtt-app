/**
 * Golden-text tests for the resolution narrator (`resolution-narration` 1.3). Every case builds a
 * hand-written fixture step list (+ `about`) and asserts the EXACT `story` string and the EXACT
 * `label`/`text`/`sub` of every receipt row, as plain strings — never markup, never a snapshot.
 *
 * Three of these fixtures reproduce the spec's own worked examples verbatim
 * (`projects/resolution-narration/spec.md`): the Anti-Materiel Rifle crit, the miss, and the
 * advantage/AP/resist/immune block. Where this narrator's output cannot match the spec's literal
 * text, the deviation is called out in that test's own comment (a finding for the developer, per
 * the tracker — not a spec quietly amended). Two systematic deviations recur across several
 * fixtures, both stemming from facts the record does not carry:
 *
 *  1. The spec's TO HIT accuracy-provenance line gives the weapon's own accuracy as a generic
 *     "rifle +2" on a MECH attack — a shape that cannot occur: `WeaponProfile.accuracy` is NPC-
 *     weapons-only (see its doc comment in `weapons.ts`), and a mech weapon's Accurate tag folds
 *     through the `tg_accurate` overlay modifier instead, arriving as an ordinary attacker-side
 *     contribution worth +1. So the mech fixtures here render "Accurate +1", not "rifle +2". The
 *     spec also orders sources differently between its own two worked examples (target-
 *     contribution-before-cover in one, cover-before-target-contribution in the other — the two
 *     examples disagree with EACH OTHER); this narrator renders a fixed, deterministic order
 *     instead: the declared `statusAccuracy.intent` bit (2.3), then contributions in recorded
 *     order, then cover.
 *  2. The spec's advantage example names the granting effect ("advantage: Particularize via
 *     Cass") and the immune example names the granting effect ("(Stay of Execution)"). Neither
 *     fact is on the record: `ToHitStep.advantageDrop` carries the dropped die, never who granted
 *     advantage; `DamageStep.immune` is a bare boolean (see its doc comment in `steps.ts`). This
 *     narrator cannot invent a source that was never recorded, so it degrades to the honest,
 *     source-less rendering instead.
 *
 * **How the weapon's own accuracy is recorded, and the one rule every fixture here must honour.**
 * `toHit.ts` writes an NPC weapon's innate Accuracy/Difficulty into TWO places for the same
 * number: the `statusAccuracy.weapon` aggregate AND an `accuracyContributions` entry named by the
 * weapon's raw id. `statusAccuracy` is the NET; `accuracyContributions` is the ITEMIZATION; a
 * fixture that sets one without the other is not a shape the engine can produce. The invariant
 * that follows — **the itemized bits must sum to the announced net** — is checked structurally by
 * {@link expectAccuracyRowBalances} rather than trusted to the exact-text goldens, because a
 * golden that pins a wrong string stays green forever. See the "ACCURACY PROVENANCE, CAPTURED"
 * section below for the two real recorded shapes.
 *
 * **The AREA section (`resolution-narration` 2.1) leads with a REAL fixture** — `REAL_MORTAR_BLAST_
 * STEPS`/`REAL_MORTAR_ABOUT` are copied verbatim out of `feed.jsonl` after firing a real
 * `mw_mortar` Blast at a cell with three characters inside it, through the real CLI against a real
 * backend. Do the same for any new shape: this project's own Gotchas record three separate
 * occasions where a hand-written fixture modelled what the renderer needed instead of what the
 * engine emits, and a fail-closed gate turns that gap from cosmetic into a silent total refusal.
 * The area section also deviates from `spec.md`'s worked example on one point: the spec's story
 * line names an ORIGIN ("at the square east of the ridge") that nothing on the record can supply —
 * the aimed cell is not on `about`, and `about.targets` is absent entirely for a cell-aimed area
 * attack (measured, twice). The shape clause moves next to the weapon name instead.
 *
 * **The BARRAGE section (`resolution-narration` 2.2) leads with a REAL fixture too** —
 * `REAL_BARRAGE_OPENER_*`/`REAL_BARRAGE_RIDER_*`, copied verbatim out of `feed.jsonl` after
 * driving a real three-shot Barrage (opener + continuation + Core p.71 Auxiliary rider) through
 * the real CLI against a real backend. That capture also corrected a documented but wrong premise:
 * a Barrage does NOT bundle its sub-attacks into one resolution — each shot is its own committed
 * resolution with exactly one `to_hit` (`barrage-sequential-resolution`, `decisions/0049`) — so
 * the section's fixtures are single-`to_hit` lists plus the two recorded breadcrumb facts
 * (`about.barrage`, `about.noBonus`) that make them read as a Barrage.
 */
import { describe, expect, test } from "bun:test";
import type { AreaEffect, Combatant, CombatantId, DamageStep, HpDeltaStep, ResolutionAbout, ResolvedStep, ToHitStep } from "@lancer-vtt/domain";
// The SHIPPED redaction walk, run over the captured record rather than hand-writing a redacted
// fixture (`accuracy-contribution-weapon-redaction` 1.1; this file's FIXTURE REALISM rule).
import { redactUndisclosedSteps } from "@lancer-vtt/domain";
// `damageParts` is exported module-local (not re-exported from the package barrel) so the F
// split's CONTENT layer stays independently testable — presentation (column padding) is a
// separate, later pass (`padReceipt`) over this same unpadded content (resolution-narration
// 1.4/1.5 close-out; see `composeDamageBlock`'s doc comment in `narrate.ts` for why).
import { damageParts, narrateResolution, segmentAtToHit } from "./narrate";
// The REAL captured fixtures live in `narrate.fixtures.ts` so `glance.test.ts` reads the same records.
import { HEADLESS_CAPTURES, type HeadlessCapture } from "./headless.fixtures";
import { REAL_BOMBARD_STEPS, REAL_BOMBARD_ABOUT, REAL_ACCURATE_STEPS, REAL_ACCURATE_ABOUT, REAL_MORTAR_BLAST_STEPS, REAL_MORTAR_ABOUT, REAL_BARRAGE_OPENER_STEPS, REAL_BARRAGE_OPENER_ABOUT, REAL_BARRAGE_RIDER_STEPS, REAL_BARRAGE_RIDER_ABOUT, REAL_INVADE_STEPS, REAL_INVADE_ABOUT, REAL_SELF_HEAT_STEPS, REAL_VULTURE_ABOUT, REAL_STRUCTURING_HIT_STEPS, REAL_UNARMED_ABOUT, REAL_DESTRUCTION_STEPS, REAL_SYSTEM_TRAUMA_STEPS, REAL_OVERHEAT_CASCADE_STEPS, REAL_CPJ_SUCCESS_STEPS, REAL_CPJ_FAILED_STEPS, REAL_CPJ_DECLINED_STEPS, REAL_BURN_ATTACK_STEPS, REAL_TALENT_SAVE_PASS_STEPS, REAL_CONCUSSION_STEPS, REAL_CONCUSSION_ABOUT } from "./narrate.fixtures";

const NAMES: Record<string, string> = { brin: "Brin", goblin: "Goblin-3", cass: "Cass" };
const names = (id: CombatantId) => NAMES[id] ?? id;

/** Every string a `NarratedResolution` puts in front of a reader — for the "never `undefined`" sweep. */
function allStrings(r: { story: string; receipt: { label: string; text: string }[] }): string[] {
  return [r.story, ...r.receipt.flatMap((row) => [row.label, row.text])];
}

/**
 * **The accuracy row must not contradict itself: its itemized bits have to SUM to the net it
 * announces.** A structural check, not another golden string — the defect it exists for is
 * exactly the one an exact-text golden cannot see, because a golden asserting a wrong string
 * stays green forever. A real `npcc_bombard` firing its Bombard Cannon printed
 * `1 Difficulty net:  weapon −1 · Bombard Cannon Bombard −1` (net 1, itemization 2): the
 * narrator rendered the weapon's own innate accuracy twice, once off `statusAccuracy.weapon` and
 * once off the `accuracyContributions` entry `toHit.ts` writes for the SAME number.
 *
 * Reads the net from `statusAccuracy` (the aggregate, which is authoritative and untouched) and
 * re-parses the rendered row's bits, so it holds over any fixture without knowing its content.
 * Call it from every test that asserts an accuracy row.
 */
function expectAccuracyRowBalances(step: ToHitStep, receipt: { text: string }[]): void {
  const sa = step.statusAccuracy;
  if (!sa) return;
  const net = sa.intent + sa.attacker + sa.target + (sa.cover ?? 0) + (sa.weapon ?? 0);
  const row = receipt.find((r) => /^\d+ (Accuracy|Difficulty) net(:|$)/.test(r.text));
  if (!row) {
    // No row at all is only legal for the truly empty case (net 0, nothing to name).
    expect({ net, contributions: step.accuracyContributions ?? [], cover: step.cover }).toEqual({ net: 0, contributions: [], cover: undefined });
    return;
  }
  const [head, list] = row.text.split(":  ");
  expect(head).toBe(`${Math.abs(net)} ${net >= 0 ? "Accuracy" : "Difficulty"} net`);
  if (list === undefined) return; // a bare "N Accuracy net" itemizes nothing by construction.
  const bits = list.split(" \u00b7 ");
  const sum = bits.reduce((acc, bit) => {
    const m = /([+\u2212])(\d+)(?: via .+)?$/.exec(bit);
    if (!m) throw new Error(`accuracy bit carries no signed value: ${JSON.stringify(bit)}`);
    return acc + (m[1] === "+" ? 1 : -1) * Number(m[2]);
  }, 0);
  expect({ itemizationSum: sum, bits: bits.length }).toEqual({ itemizationSum: net, bits: bits.length });
}

/**
 * **Every recorded consequence step must produce exactly one receipt row that names its own
 * subject.** A structural check over the RECORD, not another golden string — the developer's own
 * rule for this project is "everything that fired or was attempted logs, success or failure … a
 * player must never wonder 'did X actually fire?'", and that is a claim about COUNTS and
 * ATTRIBUTION, which an exact-text golden cannot make: a golden pins the rows it happens to list,
 * so a step silently dropped in any shape the goldens don't enumerate stays green forever. That is
 * exactly the shape of the 1.6 incident (`save`/`status_add` dropped from a narrated card while
 * the whole suite was green) that `NARRATED_OPS` was built for and `decisions/0177` reopened.
 *
 * `resource_delta` is deliberately excluded: it is admitted-but-unrendered engine bookkeeping (the
 * `attack_ordinal_this_turn` counter), which the old ledger also buries — see `NARRATED_OPS`.
 */
function expectEveryConsequenceLogged(steps: readonly ResolvedStep[], receipt: readonly { label: string; text: string; sub?: boolean }[], names: (id: string) => string): void {
  const CONSEQUENCE_LABELS = new Set([
    "STATUS", "HEAT", "LOADING", "RESOURCE", "MISS CHANCE", "STRUCTURE", "STRESS", "CASCADE", "DESTROYED", "PAINT JOB", "CHARGE", "WAIVED", "HP",
    // resolution-narration 3.4 — the displacement/burn group and the remaining eleven.
    "MOVE", "DISPLACED", "BURN", "CONTEST", "DISCHARGE", "SUSPEND", "MINE", "CONCEALMENT", "DISCLOSURE", "DEPLOYED", "REMOVED", "AREA",
  ]);
  // The interception's charge spend is absorbed INTO its own `PAINT JOB` row ("charge spent, d6
  // rolls 6…") rather than emitting a second `CHARGE` row beside it, so it is not counted as a
  // step of its own here — the row that reports it is the witness's. Everything else in the
  // cascade is one step, one row (3.2 + 3.3b).
  const pairedCharge = new Set<number>();
  steps.forEach((s, i) => {
    if (s.op !== "intercept" || s.roll === undefined) return;
    for (let j = i - 1; j >= 0; j--) {
      const c = steps[j]!;
      if (c.op !== "affordance_use_set" || pairedCharge.has(j)) continue;
      if (c.target !== s.target) continue;
      if (c.key !== s.source.id && !c.key.startsWith(`${s.source.id}:`)) continue;
      pairedCharge.add(j);
      return;
    }
  });
  const subjects = steps.flatMap((s, i) => {
    if (s.op === "status_add" || s.op === "status_remove" || s.op === "heat_delta" || s.op === "resource_set") return [names(s.target)];
    if (s.op === "miss_chance") return [names(s.target)];
    // The cascade (3.2 + 3.3b) — every row names its own subject, which is what lets a
    // `tg_heat_self` overheat on the ATTACKER ride the same trailing block as a caught target's
    // structure loss without either landing under the other's heading.
    if (s.op === "structure_delta" || s.op === "stress_delta" || s.op === "table_check" || s.op === "ai_cascade_check" || s.op === "destroy" || s.op === "destroy_item" || s.op === "intercept") return [names(s.target)];
    if (s.op === "affordance_use_set") return pairedCharge.has(i) ? [] : [names(s.target)];
    if (s.op === "cost_waived") return [names(s.target)];
    // `hp_delta` is counted only in its POSITIVE direction: the negative half is the damage the
    // RESULT row totals, which is a different row with a different job.
    if (s.op === "hp_delta" && s.delta > 0) return [names(s.target)];
    // 3.4 — the displacement/burn group and the remaining eleven. Each is one step and one row,
    // and each row names its own subject, exactly as the cascade's do.
    if (s.op === "move" || s.op === "forced_move" || s.op === "burn_set" || s.op === "discharge_set") return [names(s.target)];
    if (s.op === "status_suspend_set" || s.op === "resource_clear" || s.op === "mine_armed_set" || s.op === "concealed_set" || s.op === "disclosure_set") return [names(s.target)];
    // A `contest` names both parties; its subject for this check is the CHALLENGER, the one the
    // verdict row leads with. Its two per-side sub-rows carry an empty label and so are not
    // counted here, exactly like a save's provenance sub-row.
    if (s.op === "contest") return [names(s.challenger)];
    // A spawn/despawn names the combatant off the step's OWN full record — a freshly minted
    // deployable is not in the broadcast's id→name map, so `names` would hand back a raw uuid.
    if (s.op === "spawn_object" || s.op === "despawn_object") return [s.combatant.name];
    // An area effect has no combatant of its own; the row names the recorded `source`.
    if (s.op === "area_add" || s.op === "area_remove") return [names(s.area.source)];
    return [];
  });
  // **A DAMAGE-block row is excluded by its `sub` flag, not by its label** — found by 3.4's real
  // burn capture, which is the first fixture to carry HEAT-TYPED damage alongside the invariant.
  // A heat-typed `DamageStep` renders with the label `HEAT` inside the damage block (`labelOf`),
  // which is the same label the heat-TRACK consequence row uses, so a label-only filter counted
  // the roll row as if it were the track row and reported one row too many. Every damage-block
  // row carries an explicit `sub` (`false` for the block's first row, `true` for a rider under
  // it); no consequence row sets `sub` at all, and the two sub-rows that do (a save's and a
  // contest's provenance) carry an empty label and are already out.
  const rows = receipt.filter((row) => CONSEQUENCE_LABELS.has(row.label) && row.sub === undefined);
  // One row per step — never fewer (a silent drop) and never more (a duplicated report).
  expect({ rows: rows.length, steps: subjects.length }).toEqual({ rows: subjects.length, steps: subjects.length });
  // …and each row, in order, names the subject its own step named. Two rows are exceptions by
  // design: LOADING names the WEAPON off `about.weapon` (falling back to the possessive form that
  // does contain the wielder's name), and PAINT JOB names the ABILITY off the recorded
  // `source.name` — its subject is already named by the `STRUCTURE` row it sits beside, and the
  // spec's own text for this row is the ability's sentence, not the mech's.
  rows.forEach((row, i) => {
    const subject = subjects[i]!;
    if (row.label === "LOADING" && !row.text.includes(subject)) return; // named by weapon, not by wielder.
    if (row.label === "PAINT JOB") return; // named by ability — see above.
    expect({ i, label: row.label, contains: row.text.includes(subject) }).toEqual({ i, label: row.label, contains: true });
  });
}

describe("narrateResolution — golden text", () => {
  test("no-modifier hit", () => {
    const toHit: ToHitStep = { op: "to_hit", attacker: "brin", target: "goblin", d20: 14, accuracy: 0, bonus: 0, total: 14, vs: "evasion", defense: 10, result: "hit" };
    const dmg: DamageStep = { op: "damage", dtype: "kinetic", dice: [4], sides: 6, bonus: 0, preMitigation: 4, ap: false, armor: 0, resisted: false, final: 4, crit: false, target: "goblin", source: { kind: "weapon", name: "Rifle" } };
    const hp: HpDeltaStep = { op: "hp_delta", target: "goblin", delta: -4 };
    const about: ResolutionAbout = { actor: "brin", weapon: { name: "Rifle" } };
    const r = narrateResolution({ steps: [toHit, dmg, hp], about, names });
    expect(r?.story).toBe("Brin fires the Rifle at Goblin-3 — HIT, 4 damage.");
    expect(r?.outcome).toBe("hit");
    expect(r?.receipt).toEqual([
      { label: "TO HIT", text: "d20 14   = 14   beats Evasion 10", emphasis: "hit" },
      { label: "DAMAGE", text: "Rifle   1d6 kinetic   [4]  = 4", sub: false },
      { label: "ARMOR", text: "Goblin-3 armor 0" },
      { label: "RESULT", text: "Goblin-3 takes 4 damage." },
    ]);
  });

  // The MECH accuracy shape, engine-exact: the weapon's Accurate tag folds through the
  // `tg_accurate` overlay modifier into `statusAccuracy.attacker` and appears as a contribution
  // named `"tg_accurate"` — `statusAccuracy.weapon` stays ABSENT (it is NPC-weapons-only; see
  // `WeaponProfile.accuracy`'s doc comment in `weapons.ts`). The per-side aggregates equal the
  // sums of their own contributions, which is what the real resolver guarantees and
  // `accuracyContributionsRealSpawn.test.ts` proves against a real spawn. The REAL captured
  // counterpart of this exact shape is `REAL_ACCURATE_STEPS` at the bottom of this file.
  test("hit with mixed accuracy sources — cover, the weapon's own Accurate tag, an attacker/target status pair, and an ally-conferred contribution (t_spotter:1's Particularize)", () => {
    const toHit: ToHitStep = {
      op: "to_hit",
      attacker: "brin",
      target: "goblin",
      d20: 10,
      accuracy: 1,
      // attacker: tg_accurate(+1) + Impaired(−1) + Spotter I(+1) = 1; target: Lock On(+1) = 1.
      statusAccuracy: { intent: 0, attacker: 1, target: 1, cover: -1 },
      accuracyContributions: [
        { name: "tg_accurate", carrier: "brin", side: "attacker", value: 1 },
        { name: "Impaired", carrier: "brin", side: "attacker", value: -1 },
        // Conferred by Cass, an ally, not the attacker or target — credited "via Cass".
        { name: "t_spotter:1", carrier: "cass", side: "attacker", value: 1 },
        { name: "Lock On", carrier: "goblin", side: "target", value: 1 },
      ],
      bonus: 2,
      total: 13,
      vs: "evasion",
      defense: 10,
      cover: "soft",
      result: "hit",
    };
    const about: ResolutionAbout = { actor: "brin", weapon: { name: "Rifle" } };
    const r = narrateResolution({ steps: [toHit], about, names });
    expect(r?.story).toBe("Brin fires the Rifle at Goblin-3 — HIT.");
    expect(r?.receipt).toEqual([
      { label: "TO HIT", text: "d20 10  + 2 attack bonus  + 1 Accuracy die   = 13   beats Evasion 10", emphasis: "hit" },
      { label: "", text: "1 Accuracy net:  Accurate +1 · Impaired −1 · Spotter I +1 via Cass · Lock On +1 · soft cover −1", sub: true },
    ]);
    expectAccuracyRowBalances(toHit, r!.receipt);
  });

  test("miss — reproduces the spec's own worked example verbatim (deviation: source order, see file header)", () => {
    const toHit: ToHitStep = {
      op: "to_hit",
      attacker: "brin",
      target: "goblin",
      d20: 6,
      accuracy: -3,
      statusAccuracy: { intent: 0, attacker: 0, target: 1, cover: -2 },
      accuracyContributions: [{ name: "Lock On", carrier: "goblin", side: "target", value: 1 }],
      bonus: 2,
      total: 5,
      vs: "evasion",
      defense: 10,
      cover: "hard",
      result: "miss",
    };
    const about: ResolutionAbout = { actor: "brin", weapon: { name: "Anti-Materiel Rifle" } };
    const r = narrateResolution({ steps: [toHit], about, names });
    // Spec: "Brin fires the Anti-Materiel Rifle at Goblin-3 — MISS." — matches exactly.
    expect(r?.story).toBe("Brin fires the Anti-Materiel Rifle at Goblin-3 — MISS.");
    expect(r?.outcome).toBe("miss");
    expect(r?.receipt).toEqual([
      // Spec: "d20 6  + 2 attack bonus  − 3 Difficulty die   = 5   short of Evasion 10" — matches exactly.
      { label: "TO HIT", text: "d20 6  + 2 attack bonus  − 3 Difficulty die   = 5   short of Evasion 10", emphasis: "miss" },
      // Spec: "1 Difficulty net:  hard cover −2 · Lock On +1" — this narrator's fixed order
      // (contributions before cover) renders "Lock On +1 · hard cover −2" instead. Deviation.
      { label: "", text: "1 Difficulty net:  Lock On +1 · hard cover −2", sub: true },
    ]);
    expectAccuracyRowBalances(toHit, r!.receipt);
  });

  test("crit — reproduces the spec's own Anti-Materiel Rifle worked example (RESULT stops at 'takes N damage', C3; two documented deviations, see file header)", () => {
    const toHit: ToHitStep = {
      op: "to_hit",
      attacker: "brin",
      target: "goblin",
      d20: 14,
      accuracy: 4,
      // The real Anti-Materiel Rifle is Accurate (`tg_accurate`, verified in
      // `tgAccurateRealSpawn.test.ts`), so its own accuracy reaches this row as an ATTACKER-side
      // contribution — never as `statusAccuracy.weapon`, which no mech weapon ever carries.
      statusAccuracy: { intent: 0, attacker: 1, target: 1, cover: -1 },
      accuracyContributions: [
        { name: "tg_accurate", carrier: "brin", side: "attacker", value: 1 },
        { name: "Lock On", carrier: "goblin", side: "target", value: 1 },
      ],
      bonus: 2,
      total: 20,
      vs: "evasion",
      defense: 10,
      cover: "soft",
      result: "crit",
    };
    const dmgWeapon: DamageStep = {
      op: "damage",
      dtype: "kinetic",
      dice: [6, 5],
      sides: 6,
      bonus: 4,
      preMitigation: 15,
      ap: false,
      armor: 2,
      resisted: false,
      final: 13,
      crit: true,
      target: "goblin",
      source: { kind: "weapon", name: "Anti-Materiel Rifle" },
    };
    const dmgRider: DamageStep = {
      op: "damage",
      dtype: "kinetic",
      dice: [],
      bonus: 3,
      preMitigation: 3,
      ap: false,
      armor: 0,
      resisted: false,
      final: 3,
      crit: false,
      target: "goblin",
      source: { kind: "rider", name: "ms_hunter_lock" },
    };
    const hp: HpDeltaStep = { op: "hp_delta", target: "goblin", delta: -16 };
    const about: ResolutionAbout = { actor: "brin", weapon: { name: "Anti-Materiel Rifle" } };
    const r = narrateResolution({ steps: [toHit, dmgWeapon, dmgRider, hp], about, names });
    // Spec: "Brin fires the Anti-Materiel Rifle at Goblin-3 — CRITICAL HIT, 16 damage." — matches exactly.
    expect(r?.story).toBe("Brin fires the Anti-Materiel Rifle at Goblin-3 — CRITICAL HIT, 16 damage.");
    expect(r?.outcome).toBe("crit");
    expect(r?.receipt).toEqual([
      // Spec: "d20 14  + 2 attack bonus  + 4 Accuracy die   = 20   beats Evasion 10" — matches exactly.
      { label: "TO HIT", text: "d20 14  + 2 attack bonus  + 4 Accuracy die   = 20   beats Evasion 10", emphasis: "crit" },
      // Spec: "1 Accuracy net:  rifle +2 · Lock On +1 · Impaired −1 · soft cover −1" — two
      // deviations (see header): this narrator renders contributions-then-cover, and the weapon's
      // own accuracy is the Accurate tag's +1 rather than the spec's invented "rifle +2" (a mech
      // weapon has no innate accuracy at all, so the spec's shape is unreachable).
      { label: "", text: "1 Accuracy net:  Accurate +1 · Lock On +1 · soft cover −1", sub: true },
      // Spec: "Anti-Materiel Rifle   2d6+4 kinetic, crit   [6] [5] + 4  = 15" — matches exactly.
      { label: "DAMAGE", text: "Anti-Materiel Rifle   2d6+4 kinetic, crit   [6] [5] + 4  = 15", sub: false },
      // Spec: "Hunter Lock           bonus damage                       = 3" — matches exactly
      // (column-aligned against the weapon row above, per C1).
      { label: "", text: "Hunter Lock           bonus damage                       = 3", sub: true },
      // Spec: "Goblin-3 armor 2      rifle 15 → 13  (bonus damage not reduced)" — real weapon name
      // instead of the generic "rifle": deviation.
      { label: "ARMOR", text: "Goblin-3 armor 2      Anti-Materiel Rifle 15 → 13  (bonus damage not reduced)" },
      // Deviation from spec.md's literal text (developer ruling, E): the RESULT row reads
      // "takes N damage." (word + period), chosen over a post-apply-HP form after seeing both
      // rendered — see `resultRow`'s doc comment in narrate.ts.
      { label: "RESULT", text: "Goblin-3 takes 16 damage." },
    ]);
    expectAccuracyRowBalances(toHit, r!.receipt);
  });

  test("AP — armor ignored entirely, no reduction shown", () => {
    const toHit: ToHitStep = { op: "to_hit", attacker: "brin", target: "goblin", d20: 12, bonus: 0, accuracy: 0, total: 12, vs: "evasion", defense: 8, result: "hit" };
    const dmg: DamageStep = { op: "damage", dtype: "kinetic", dice: [3], sides: 6, bonus: 0, preMitigation: 3, ap: true, armor: 0, resisted: false, final: 3, crit: false, target: "goblin", source: { kind: "weapon", name: "AP Rifle" } };
    const hp: HpDeltaStep = { op: "hp_delta", target: "goblin", delta: -3 };
    const about: ResolutionAbout = { actor: "brin", weapon: { name: "AP Rifle" } };
    const r = narrateResolution({ steps: [toHit, dmg, hp], about, names });
    expect(r?.story).toBe("Brin fires the AP Rifle at Goblin-3 — HIT, 3 damage.");
    expect(r?.receipt).toEqual([
      { label: "TO HIT", text: "d20 12   = 12   beats Evasion 8", emphasis: "hit" },
      { label: "DAMAGE", text: "AP Rifle   1d6 kinetic   [3]  = 3", sub: false },
      { label: "ARMOR", text: "ignored (AP)" },
      { label: "RESULT", text: "Goblin-3 takes 3 damage." },
    ]);
  });

  test("resisted — armor reduces it first, then resistance halves what's left (rulebook order)", () => {
    const toHit: ToHitStep = { op: "to_hit", attacker: "brin", target: "goblin", d20: 12, bonus: 0, accuracy: 0, total: 12, vs: "evasion", defense: 8, result: "hit" };
    const dmg: DamageStep = { op: "damage", dtype: "energy", dice: [6], sides: 6, bonus: 0, preMitigation: 6, ap: false, armor: 1, resisted: true, final: 3, crit: false, target: "goblin", source: { kind: "weapon", name: "Beam Rifle" } };
    const hp: HpDeltaStep = { op: "hp_delta", target: "goblin", delta: -3 };
    const about: ResolutionAbout = { actor: "brin", weapon: { name: "Beam Rifle" } };
    const r = narrateResolution({ steps: [toHit, dmg, hp], about, names });
    expect(r?.story).toBe("Brin fires the Beam Rifle at Goblin-3 — HIT, 3 damage.");
    expect(r?.receipt).toEqual([
      { label: "TO HIT", text: "d20 12   = 12   beats Evasion 8", emphasis: "hit" },
      { label: "DAMAGE", text: "Beam Rifle   1d6 energy   [6]  = 6", sub: false },
      { label: "ARMOR", text: "Goblin-3 armor 1      Beam Rifle 6 → 3" },
      { label: "RESIST", text: "Goblin-3 resists energy   5 → 3" },
      { label: "RESULT", text: "Goblin-3 takes 3 damage." },
    ]);
  });

  test("immune — reproduces the spec's own worked example (deviation: the granting source, 'Stay of Execution', is not recorded on DamageStep.immune)", () => {
    const toHit: ToHitStep = { op: "to_hit", attacker: "brin", target: "goblin", d20: 15, bonus: 0, accuracy: 0, total: 15, vs: "evasion", defense: 8, result: "hit" };
    const dmg: DamageStep = { op: "damage", dtype: "kinetic", dice: [5], sides: 6, bonus: 0, preMitigation: 5, ap: false, armor: 0, resisted: false, final: 5, crit: false, target: "goblin", immune: true, source: { kind: "weapon", name: "Assault Rifle" } };
    const about: ResolutionAbout = { actor: "brin", weapon: { name: "Assault Rifle" } };
    const r = narrateResolution({ steps: [toHit, dmg], about, names });
    expect(r?.story).toBe("Brin fires the Assault Rifle at Goblin-3 — HIT.");
    expect(r?.receipt).toEqual([
      { label: "TO HIT", text: "d20 15   = 15   beats Evasion 8", emphasis: "hit" },
      // Spec: "Assault Rifle   1d6 kinetic   [5]  = 5" — matches exactly.
      { label: "DAMAGE", text: "Assault Rifle   1d6 kinetic   [5]  = 5", sub: false },
      // Spec: "Goblin-3 is immune to kinetic (Stay of Execution)   no damage" — the parenthetical
      // is not reproduced; not recorded (see file header).
      { label: "IMMUNE", text: "Goblin-3 is immune to kinetic   no damage" },
    ]);
    // No RESULT row: the immune hit emitted no hp_delta.
    expect(r?.receipt.some((row) => row.label === "RESULT")).toBe(false);
  });

  test("rider bonus damage — a talent/system rider fires alongside the weapon's own hit, and is never armor-reduced", () => {
    const toHit: ToHitStep = { op: "to_hit", attacker: "brin", target: "goblin", d20: 12, bonus: 0, accuracy: 0, total: 12, vs: "evasion", defense: 8, result: "hit" };
    const dmgWeapon: DamageStep = { op: "damage", dtype: "kinetic", dice: [4], sides: 6, bonus: 0, preMitigation: 4, ap: false, armor: 0, resisted: false, final: 4, crit: false, target: "goblin", source: { kind: "weapon", name: "Rifle" } };
    const dmgRider: DamageStep = { op: "damage", dtype: "kinetic", dice: [], bonus: 2, preMitigation: 2, ap: false, armor: 0, resisted: false, final: 2, crit: false, target: "goblin", source: { kind: "rider", name: "t_crack_shot:2" } };
    const hp: HpDeltaStep = { op: "hp_delta", target: "goblin", delta: -6 };
    const about: ResolutionAbout = { actor: "brin", weapon: { name: "Rifle" } };
    const r = narrateResolution({ steps: [toHit, dmgWeapon, dmgRider, hp], about, names });
    expect(r?.story).toBe("Brin fires the Rifle at Goblin-3 — HIT, 6 damage.");
    expect(r?.receipt).toEqual([
      { label: "TO HIT", text: "d20 12   = 12   beats Evasion 8", emphasis: "hit" },
      { label: "DAMAGE", text: "Rifle           1d6 kinetic   [4]  = 4", sub: false },
      // "t_crack_shot:2" titles to "Crack Shot II" — the rank digit renders as a roman numeral (`displaySourceName`).
      { label: "", text: "Crack Shot II   bonus damage       = 2", sub: true },
      { label: "ARMOR", text: "Goblin-3 armor 0  (bonus damage not reduced)" },
      { label: "RESULT", text: "Goblin-3 takes 6 damage." },
    ]);
  });

  test("heat-typed damage — a HEAT row, never DAMAGE; no armor/resist/immune/RESULT treatment (heat is heat, not HP)", () => {
    const toHit: ToHitStep = { op: "to_hit", attacker: "brin", target: "goblin", d20: 15, bonus: 0, accuracy: 0, total: 15, vs: "evasion", defense: 8, result: "hit" };
    const dmg: DamageStep = { op: "damage", dtype: "heat", dice: [3], sides: 6, bonus: 0, preMitigation: 3, ap: false, armor: 0, resisted: false, final: 3, crit: false, target: "goblin", source: { kind: "weapon", name: "Thermal Lance" } };
    const about: ResolutionAbout = { actor: "brin", weapon: { name: "Thermal Lance" } };
    const r = narrateResolution({ steps: [toHit, dmg], about, names });
    expect(r?.story).toBe("Brin fires the Thermal Lance at Goblin-3 — HIT.");
    expect(r?.receipt).toEqual([
      { label: "TO HIT", text: "d20 15   = 15   beats Evasion 8", emphasis: "hit" },
      { label: "HEAT", text: "Thermal Lance   1d6 heat   [3]  = 3", sub: false },
    ]);
    expect(r?.receipt.some((row) => ["ARMOR", "RESIST", "IMMUNE", "RESULT"].includes(row.label))).toBe(false);
  });

  test("advantage roll — rolled twice, dropped the lower face; the granting source is not recorded (ToHitStep carries no such field)", () => {
    const toHit: ToHitStep = { op: "to_hit", attacker: "brin", target: "goblin", d20: 16, advantageDrop: 5, bonus: 0, accuracy: 0, total: 16, vs: "evasion", defense: 10, result: "hit" };
    const about: ResolutionAbout = { actor: "brin", weapon: { name: "Rifle" } };
    const r = narrateResolution({ steps: [toHit], about, names });
    expect(r?.receipt).toEqual([{ label: "TO HIT", text: "d20 16 (rolled twice, dropped 5)   = 16   beats Evasion 10", emphasis: "hit" }]);
  });

  test("advantage + AP + resist — reproduces the spec's own worked example (deviations: no advantage-source sub-row, RESULT stops at C3)", () => {
    const toHit: ToHitStep = { op: "to_hit", attacker: "brin", target: "goblin", d20: 17, advantageDrop: 9, bonus: 1, accuracy: 0, total: 18, vs: "evasion", defense: 8, result: "hit" };
    const dmg: DamageStep = { op: "damage", dtype: "kinetic", dice: [4], sides: 6, bonus: 0, preMitigation: 4, ap: true, armor: 0, resisted: true, final: 2, crit: false, target: "goblin", source: { kind: "weapon", name: "Nexus (Hunter-Killer)" } };
    const hp: HpDeltaStep = { op: "hp_delta", target: "goblin", delta: -2 };
    const about: ResolutionAbout = { actor: "brin", weapon: { name: "Nexus (Hunter-Killer)" } };
    const r = narrateResolution({ steps: [toHit, dmg, hp], about, names });
    expect(r?.receipt).toEqual([
      // Spec: "d20 17 (rolled twice, dropped 9)  + 1 attack bonus   = 18   beats Evasion 8" — matches exactly.
      { label: "TO HIT", text: "d20 17 (rolled twice, dropped 9)  + 1 attack bonus   = 18   beats Evasion 8", emphasis: "hit" },
      // Spec also carries an "advantage: Particularize via Cass" sub-row here — not reproduced;
      // the granting source is not on `ToHitStep` (see file header).
      // Spec: "Nexus (Hunter-Killer)   1d6 kinetic   [4]  = 4" — matches exactly.
      { label: "DAMAGE", text: "Nexus (Hunter-Killer)   1d6 kinetic   [4]  = 4", sub: false },
      // Spec: "ignored (AP)" — matches exactly.
      { label: "ARMOR", text: "ignored (AP)" },
      // Spec: "Goblin-3 resists kinetic   4 → 2" — matches exactly.
      { label: "RESIST", text: "Goblin-3 resists kinetic   4 → 2" },
      // Deviation from spec.md's literal text (developer ruling, E) — see `resultRow`'s doc
      // comment in narrate.ts.
      { label: "RESULT", text: "Goblin-3 takes 2 damage." },
    ]);
  });

  test("Stunned evasion cap — the cap is named on the vs clause (the record carries the cap value, not which modifier applied it)", () => {
    const toHit: ToHitStep = { op: "to_hit", attacker: "brin", target: "goblin", d20: 10, bonus: 0, accuracy: 0, total: 10, vs: "evasion", defense: 5, evasionCap: 5, result: "hit" };
    const about: ResolutionAbout = { actor: "brin", weapon: { name: "Rifle" } };
    const r = narrateResolution({ steps: [toHit], about, names });
    expect(r?.receipt).toEqual([{ label: "TO HIT", text: "d20 10   = 10   beats Evasion 5 (capped at 5 — Stunned)", emphasis: "hit" }]);
  });

  test("old-entry degradation — no `about` at all, and a rider damage step with no `source`: degrades to 'attacks' and 'bonus damage', never `undefined`", () => {
    const toHit: ToHitStep = { op: "to_hit", attacker: "brin", target: "goblin", d20: 15, bonus: 0, accuracy: 0, total: 15, vs: "evasion", defense: 8, result: "hit" };
    const dmg: DamageStep = { op: "damage", dtype: "kinetic", dice: [], bonus: 3, preMitigation: 3, ap: false, armor: 0, resisted: false, final: 3, crit: false, target: "goblin" };
    const hp: HpDeltaStep = { op: "hp_delta", target: "goblin", delta: -3 };
    const r = narrateResolution({ steps: [toHit, dmg, hp], about: undefined, names });
    expect(r?.story).toBe("Brin attacks Goblin-3 — HIT, 3 damage.");
    expect(r?.receipt).toEqual([
      { label: "TO HIT", text: "d20 15   = 15   beats Evasion 8", emphasis: "hit" },
      { label: "DAMAGE", text: "bonus damage  = 3", sub: false },
      { label: "RESULT", text: "Goblin-3 takes 3 damage." },
    ]);
    // The tracker's own rule: never `undefined` in any emitted string, anywhere, not just on the happy path.
    expect(r).toBeDefined();
    for (const s of allStrings(r!)) {
      expect(s).not.toContain("undefined");
    }
  });

  // This case USED to be a refusal ("a tech attack declines to narrate"), which is what
  // `resolution-narration` 2.3 removed — `canNarrate` no longer reads `to_hit.vs` at all for the
  // single-defense case. Kept here, inverted, so the shape stays pinned at the spot a reader looks
  // for it; the prose goldens for a real tech attack live in their own describe block below.
  test("a tech attack (vs: edef) NARRATES as of 2.3 — the shape gate never read `vs` as a scope fact", () => {
    const t1: ToHitStep = { op: "to_hit", attacker: "brin", target: "goblin", d20: 10, bonus: 0, accuracy: 0, total: 10, vs: "edef", defense: 8, result: "hit" };
    const steps: ResolvedStep[] = [t1];
    expect(narrateResolution({ steps, names })?.story).toBe("Brin makes a tech attack on Goblin-3 — HIT.");
  });

  // INVERTED by `narration-ledger-retirement` 3.4: this was "zero to_hit steps declines to
  // narrate". The narrator is total now, so a bare step list with no `about` narrates as its kind
  // (here none) and itemizes what it recorded.
  test("zero to_hit steps and no breadcrumb still narrates — the kind-only story, and the RESULT row", () => {
    const steps: ResolvedStep[] = [{ op: "hp_delta", target: "goblin", delta: -1 }];
    expect(narrateResolution({ steps, names })).toEqual({ story: "Resolution.", receipt: [{ label: "RESULT", text: "Goblin-3 takes 1 damage." }] });
  });

  // ── The fail-closed allowlist (A, resolution-narration 1.4/1.5 close-out) ──────────────────
  //
  // Before this, `canNarrate` gated on shape (one `to_hit` vs Evasion) alone, so a single-target
  // weapon attack whose fired weapon ALSO forces an on-hit `save`/applies a `status_add`
  // (`mw_concussion_missiles`'s Hull save → Impaired is the real, shipped example) passed the
  // gate — and the narrator, which never reads `save`/`status_add` at all, silently dropped them.
  // A player reading that card would have no way to tell the save was rolled or the status
  // landed; the OLD ledger rendered both in its primary lines. `NARRATED_OPS` closes this: any
  // step op the narrator doesn't actually render now refuses the whole resolution.

  const NO_MOD_HIT_STEPS = (extra: ResolvedStep): ResolvedStep[] => [
    { op: "to_hit", attacker: "brin", target: "goblin", d20: 14, accuracy: 0, bonus: 0, total: 14, vs: "evasion", defense: 10, result: "hit" },
    { op: "damage", dtype: "kinetic", dice: [4], sides: 6, bonus: 0, preMitigation: 4, ap: false, armor: 0, resisted: false, final: 4, crit: false, target: "goblin", source: { kind: "weapon", name: "Rifle" } },
    { op: "hp_delta", target: "goblin", delta: -4 },
    extra,
  ];

  // INVERTED IN PLACE by 3.1, not deleted — the shape stays pinned where a reader looks for it.
  // `save` entered `NARRATED_OPS` with `saveRow`/`saveProvenanceRow` beside it, so the half of the
  // 1.6 incident that was still refusing now renders. **This is NOT the whole of a real
  // `mw_concussion_missiles` shot** — that one also carries a `forced_move` from the weapon's
  // `tg_knockback val:2` tag and still declines; see the "saves" describe block's
  // `REAL_CONCUSSION_STEPS` for the measured record and the refusal that pins it.
  test("a single-target hit that ALSO forces an on-hit `save` narrates the SAVE row (3.1) — the other half of the 1.6 silent-drop incident is now rendered, not refused", () => {
    const steps = NO_MOD_HIT_STEPS({ op: "save", actor: "goblin", against: "hull", d20: 8, accuracy: 0, bonus: 0, total: 8, dc: 10, result: "fail" });
    const r = narrateResolution({ steps, about: { actor: "brin", weapon: { name: "Rifle" } }, names });
    expect(r?.receipt.at(-1)).toEqual({ label: "SAVE", text: "Goblin-3 Hull save   d20 8   = 8   short of DC 10 — FAIL", emphasis: "fail" });
  });

  // 2.5 (`decisions/0177`) admitted `status_add` WITH a renderer, so this exact shape — the one
  // that produced the 1.6 incident — now narrates instead of declining. Its paired `save` half
  // followed in 3.1 (above). Both halves are pinned so the two ops' status stays legible.
  test("a single-target hit that ALSO applies a `status_add` narrates the STATUS row (2.5) — the op that caused the 1.6 silent-drop incident is now rendered, not refused", () => {
    const steps = NO_MOD_HIT_STEPS({ op: "status_add", target: "goblin", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" } });
    const about: ResolutionAbout = { actor: "brin", weapon: { name: "Rifle" } };
    const r = narrateResolution({ steps, about, names });
    expect(r?.receipt).toEqual([
      { label: "TO HIT", text: "d20 14   = 14   beats Evasion 10", emphasis: "hit" },
      { label: "DAMAGE", text: "Rifle   1d6 kinetic   [4]  = 4", sub: false },
      { label: "ARMOR", text: "Goblin-3 armor 0" },
      { label: "RESULT", text: "Goblin-3 takes 4 damage." },
      { label: "STATUS", text: "Goblin-3 gains Impaired (until the end of its next turn)" },
    ]);
  });

  // 3.2 + 3.3b (`decisions/0177`) admitted the whole structure/stress cascade WITH renderers, so
  // this shape — the last of the six measured decline families — narrates now instead of
  // declining. INVERTED in place rather than deleted, the same treatment 2.3 and 3.1 gave the
  // refusals they closed, so the shape stays pinned where a reader looks for it.
  test("a single-target hit that ALSO triggers a `table_check`/`structure_delta` (a structuring hit) narrates the cascade rows (3.2) — the last decline family is closed", () => {
    const steps = [
      ...NO_MOD_HIT_STEPS({ op: "structure_delta" as const, target: "goblin", delta: -1 }),
      { op: "table_check" as const, kind: "structure_damage" as const, target: "goblin", dice: [4], lowest: 4, ones: 0, row: "Direct Hit" },
    ];
    const about: ResolutionAbout = { actor: "brin", weapon: { name: "Rifle" } };
    const r = narrateResolution({ steps, about, names });
    expect(r?.story).toBe("Brin fires the Rifle at Goblin-3 — HIT, 4 damage. Goblin-3 loses 1 structure point.");
    expect(r?.receipt).toEqual([
      { label: "TO HIT", text: "d20 14   = 14   beats Evasion 10", emphasis: "hit" },
      { label: "DAMAGE", text: "Rifle   1d6 kinetic   [4]  = 4", sub: false },
      { label: "ARMOR", text: "Goblin-3 armor 0" },
      { label: "RESULT", text: "Goblin-3 takes 4 damage." },
      { label: "STRUCTURE", text: "Goblin-3 takes 1 structure damage." },
      { label: "STRUCTURE", text: "Goblin-3 — Structure Damage   1d6 [4]   → Direct Hit" },
    ]);
  });

  test("a `resource_delta` sibling (the attack-ordinal turn counter EVERY real attack carries) is ALLOWED, not a refusal — the narrator renders normally and simply doesn't surface it (mirrors the old ledger's own collapsed COMBAT AUDIT treatment)", () => {
    const steps = NO_MOD_HIT_STEPS({ op: "resource_delta", target: "brin", key: "attack_ordinal_this_turn", delta: 1 });
    const about: ResolutionAbout = { actor: "brin", weapon: { name: "Rifle" } };
    const r = narrateResolution({ steps, about, names });
    expect(r?.story).toBe("Brin fires the Rifle at Goblin-3 — HIT, 4 damage.");
    // The bookkeeping step contributes no row of its own — same invisibility the OLD ledger gave
    // it (a collapsed, non-primary "COMBAT AUDIT" disclosure), just via non-rendering instead.
    expect(r?.receipt.some((row) => row.text.includes("attack_ordinal"))).toBe(false);
  });

  // ── B: the empty accuracy-provenance row is suppressed (fixture-realism fix, see the Gotcha
  // in projects/resolution-narration.md) ──────────────────────────────────────────────────────

  test("a REAL engine-shaped zero-modifier attack — `statusAccuracy` PRESENT but all-zero (what `toHit.ts` actually emits, never omitted) — suppresses the accuracy row entirely, not '0 Accuracy net'", () => {
    const toHit: ToHitStep = {
      op: "to_hit",
      attacker: "brin",
      target: "goblin",
      d20: 14,
      accuracy: 0,
      statusAccuracy: { intent: 0, attacker: 0, target: 0 },
      bonus: 0,
      total: 14,
      vs: "evasion",
      defense: 10,
      result: "hit",
    };
    const dmg: DamageStep = { op: "damage", dtype: "kinetic", dice: [4], sides: 6, bonus: 0, preMitigation: 4, ap: false, armor: 0, resisted: false, final: 4, crit: false, target: "goblin", source: { kind: "weapon", name: "Rifle" } };
    const hp: HpDeltaStep = { op: "hp_delta", target: "goblin", delta: -4 };
    const about: ResolutionAbout = { actor: "brin", weapon: { name: "Rifle" } };
    const r = narrateResolution({ steps: [toHit, dmg, hp], about, names });
    expect(r?.receipt).toEqual([
      { label: "TO HIT", text: "d20 14   = 14   beats Evasion 10", emphasis: "hit" },
      { label: "DAMAGE", text: "Rifle   1d6 kinetic   [4]  = 4", sub: false },
      { label: "ARMOR", text: "Goblin-3 armor 0" },
      { label: "RESULT", text: "Goblin-3 takes 4 damage." },
    ]);
    // No accuracy-provenance sub-row of any kind — never a bare "0 Accuracy net".
    expect(r?.receipt.some((row) => row.text.includes("Accuracy net"))).toBe(false);
  });

  test("a net-0 roll that DOES have something to name (a +1 and a -1 that cancel) still prints the row — only the truly EMPTY case is suppressed", () => {
    const toHit: ToHitStep = {
      op: "to_hit",
      attacker: "brin",
      target: "goblin",
      d20: 14,
      accuracy: 0,
      statusAccuracy: { intent: 0, attacker: -1, target: 1 },
      accuracyContributions: [
        { name: "Impaired", carrier: "brin", side: "attacker", value: -1 },
        { name: "Lock On", carrier: "goblin", side: "target", value: 1 },
      ],
      bonus: 0,
      total: 14,
      vs: "evasion",
      defense: 10,
      result: "hit",
    };
    const r = narrateResolution({ steps: [toHit], names });
    expect(r?.receipt).toEqual([
      { label: "TO HIT", text: "d20 14   = 14   beats Evasion 10", emphasis: "hit" },
      { label: "", text: "0 Accuracy net:  Impaired −1 · Lock On +1", sub: true },
    ]);
    expectAccuracyRowBalances(toHit, r!.receipt);
  });
});


// ── ACCURACY PROVENANCE, CAPTURED — the two shapes a weapon's own accuracy really takes
// (`resolution-narration`, the `weapon −1 · Bombard Cannon Bombard −1` fix) ───────────────────
//
// **Both fixtures below are REAL recorded step lists**, copied verbatim out of `<world>/feed.jsonl`
// after driving the attack through the real CLI against a real backend (`cli/scripts/_world-
// harness.sh` + the staged `lancer-npc-data-v3.lcp` and `packs/core-rulebook/sidecar/`), with a
// scripted dice stream. They exist because the hand-written fixtures above modelled a shape the
// engine never emits — `statusAccuracy.weapon` set WITHOUT the `accuracyContributions` entry
// `toHit.ts` writes for the same number — and so agreed with themselves while the live narrator
// double-counted. This is the fourth instance of that failure mode in this project; see
// `projects/resolution-narration.md`'s "FIXTURE REALISM" Gotcha for the numbered list.
//
// The two shapes are genuinely different and neither substitutes for the other:
//   NPC innate accuracy — `statusAccuracy.weapon` PRESENT, plus a contribution named by the
//     weapon's raw id (`npcf_bombard_cannon_bombard`). Only NPC weapons can reach it
//     (`WeaponProfile.accuracy`, "NPC weapons only").
//   Mech Accurate tag  — `statusAccuracy.weapon` ABSENT; the +1 folds into
//     `statusAccuracy.attacker` and appears as a contribution named `"tg_accurate"`.

const REAL_BOMBARD_NAMES: Record<string, string> = { bomb: "Bombard", t1: "Target 1" };
const realBombardNames = (id: CombatantId) => REAL_BOMBARD_NAMES[id] ?? id;

const REAL_ACCURATE_NAMES: Record<string, string> = { snip: "Sniper", t1: "Target 1" };
const realAccurateNames = (id: CombatantId) => REAL_ACCURATE_NAMES[id] ?? id;

describe("accuracy provenance — the weapon's own accuracy, both real shapes", () => {
  test("REAL Bombard Cannon: the innate Difficulty is itemized ONCE, off `accuracyContributions` — not a second time off `statusAccuracy.weapon`", () => {
    const r = narrateResolution({ steps: REAL_BOMBARD_STEPS, about: REAL_BOMBARD_ABOUT, names: realBombardNames });
    // The live text this exact record printed BEFORE the fix was
    //   "1 Difficulty net:  weapon −1 · Bombard Cannon Bombard −1"
    // — a net of 1 over an itemization of 2, and a generic "weapon" word because `about.weapon`
    // is redacted away. Both halves of that are gone; the named contribution carries it alone.
    expect(r?.story).toBe("Bombard attacks Target 1 — HIT, 5 damage.");
    expect(r?.receipt).toEqual([
      { label: "TO HIT", text: "d20 14  + 2 attack bonus  − 3 Difficulty die   = 13   beats Evasion 8", emphasis: "hit" },
      // `npc-feature-id-titling` 1.3: the contribution's raw id `npcf_bombard_cannon_bombard`
      // titled to "Bombard Cannon Bombard" until `displaySourceName` learned to drop an NPC
      // feature id's trailing origin segment. The name is the only thing that moved.
      { label: "", text: "1 Difficulty net:  Bombard Cannon −1", sub: true },
      { label: "DAMAGE", text: "Bombard Cannon   5 explosive  = 5", sub: false },
      { label: "ARMOR", text: "Target 1 armor 0" },
      { label: "RESULT", text: "Target 1 takes 5 damage." },
    ]);
    expectAccuracyRowBalances(REAL_BOMBARD_STEPS[0] as ToHitStep, r!.receipt);
    // The row names the weapon exactly once — the regression this whole change exists for.
    expect(r!.receipt.filter((row) => row.text.includes("Bombard Cannon −1")).length).toBe(1);
    // …and never under its old doubled title (`npc-feature-id-titling` 1.2's origin-suffix strip).
    expect(allStrings(r!).some((t) => t.includes("Bombard Cannon Bombard"))).toBe(false);
    expect(allStrings(r!).some((t) => / weapon [+\u2212]/.test(t))).toBe(false);
  });

  test("REAL Variable Sword: a MECH weapon's Accurate tag renders as `Accurate +1` off the same per-source list, with `statusAccuracy.weapon` absent entirely", () => {
    const r = narrateResolution({ steps: REAL_ACCURATE_STEPS, about: REAL_ACCURATE_ABOUT, names: realAccurateNames });
    expect(r?.story).toBe("Sniper fires the Variable Sword at Target 1 — HIT, 3 damage.");
    expect(r?.receipt).toEqual([
      { label: "TO HIT", text: "d20 14  + 3 Accuracy die   = 17   beats Evasion 8", emphasis: "hit" },
      { label: "", text: "1 Accuracy net:  Accurate +1", sub: true },
      { label: "DAMAGE", text: "Variable Sword   3 kinetic  = 3", sub: false },
      { label: "ARMOR", text: "Target 1 armor 0" },
      { label: "RESULT", text: "Target 1 takes 3 damage." },
    ]);
    expectAccuracyRowBalances(REAL_ACCURATE_STEPS[0] as ToHitStep, r!.receipt);
    expect((REAL_ACCURATE_STEPS[0] as ToHitStep).statusAccuracy?.weapon).toBeUndefined();
  });
});


// ── THE DISCLOSURE SENTINELS AT THE NARRATOR SEAM (`accuracy-contribution-weapon-redaction` 1.1)
//
// `decisions/0081` says a player must not learn a class-disclosure NPC's loadout. The room strips
// `about.weapon` for one (which is why `REAL_BOMBARD_ABOUT` above carries no `weapon` key at all)
// — but the STEPS named the same weapon twice more, through `accuracyContributions[].name` and
// `damage.source`, so the receipt printed `DAMAGE   Bombard Cannon` for a combatant whose whole
// loadout the dossier had just locked. `redactUndisclosedSteps` (`@lancer-vtt/domain`) is the fix;
// this block is the NARRATOR-side pin on its output.
//
// **This is a pin, not the red witness.** The narrator does not change at all — the sentinels are
// built to fail `displaySourceName`'s raw-id grammar (both contain a space) so they pass through
// verbatim on every row, and a weapon-kind damage source was printed verbatim already. The witness
// for the fix lives at the room seam (`backend/src/combatFeedBridge.integration.test.ts`), where
// removing the call site is what turns a test red. What this block guards is the TEXT: that the
// sentinel is what a table actually reads, and that no path through the narrator reconstructs the
// name the record no longer carries.
//
// **Fixture realism, per this file's own rule:** the record stays the captured `REAL_BOMBARD_STEPS`
// above; only the SHIPPED walk transforms it. Nothing here hand-writes a redacted step list.
describe("class-tier disclosure — the redacted real Bombard record renders sentinels, not the weapon", () => {
  /** The sets `EncounterRoom.broadcastResolution` derives for a real class-disclosure `npcc_bombard`
   *  — its frozen `base.weapons` entry, by id and by display name (`undisclosedSourceNames`). */
  const BOMBARD_SETS = { weapons: new Set(["npcf_bombard_cannon_bombard", "Bombard Cannon"]), features: new Set<string>() };
  const redactedBombard = () => redactUndisclosedSteps(REAL_BOMBARD_STEPS, () => BOMBARD_SETS, REAL_BOMBARD_ABOUT.actor);

  test("the receipt names `undisclosed weapon` on both the accuracy row and the DAMAGE row, and the weapon nowhere", () => {
    const r = narrateResolution({ steps: redactedBombard(), about: REAL_BOMBARD_ABOUT, names: realBombardNames });
    // The story line is unchanged — it never named the weapon, because `about.weapon` was already
    // stripped upstream. Only the receipt's source columns move.
    expect(r?.story).toBe("Bombard attacks Target 1 — HIT, 5 damage.");
    expect(r?.receipt).toEqual([
      { label: "TO HIT", text: "d20 14  + 2 attack bonus  − 3 Difficulty die   = 13   beats Evasion 8", emphasis: "hit" },
      { label: "", text: "1 Difficulty net:  undisclosed weapon −1", sub: true },
      { label: "DAMAGE", text: "undisclosed weapon   5 explosive  = 5", sub: false },
      { label: "ARMOR", text: "Target 1 armor 0" },
      { label: "RESULT", text: "Target 1 takes 5 damage." },
    ]);
    // The whole point: not one string a reader sees carries the weapon, under any titling.
    expect(allStrings(r!).some((t) => t.includes("Bombard Cannon"))).toBe(false);
    expect(allStrings(r!).some((t) => t.includes("npcf_"))).toBe(false);
    // …and the itemization still balances its announced net, which is why the degrade REPLACES the
    // contribution's name instead of dropping the entry (Settled 3).
    expectAccuracyRowBalances(redactedBombard()[0] as ToHitStep, r!.receipt);
  });

  test("the sentinel survives `displaySourceName` verbatim — it is not titled to `Undisclosed Weapon`", () => {
    const r = narrateResolution({ steps: redactedBombard(), about: REAL_BOMBARD_ABOUT, names: realBombardNames });
    expect(allStrings(r!).some((t) => t.includes("Undisclosed"))).toBe(false);
    // A rider source takes the OTHER branch of `damageParts` (it titles its id), so pin the
    // feature sentinel through that path too rather than assuming the weapon row covers both.
    const withRider: ResolvedStep[] = [
      ...REAL_BOMBARD_STEPS.slice(0, 2),
      { op: "damage", dtype: "explosive", dice: [], bonus: 2, preMitigation: 2, ap: false, armor: 0, resisted: false, final: 2, crit: false, target: "t1", source: { kind: "rider", name: "npcf_cluster_munitions_bombard" } },
      ...REAL_BOMBARD_STEPS.slice(2),
    ];
    const sets = { weapons: BOMBARD_SETS.weapons, features: new Set(["npcf_cluster_munitions_bombard"]) };
    const rr = narrateResolution({ steps: redactUndisclosedSteps(withRider, () => sets, REAL_BOMBARD_ABOUT.actor), about: REAL_BOMBARD_ABOUT, names: realBombardNames });
    expect(rr?.receipt.find((row) => row.text.includes("bonus damage"))?.text).toBe("undisclosed feature   bonus damage  = 2");
    expect(allStrings(rr!).some((t) => t.includes("Cluster Munitions") || t.includes("npcf_"))).toBe(false);
  });

  test("the UNREDACTED record is unchanged — this project transforms the broadcast, never the narrator", () => {
    // The guard against a fix that "works" by teaching the narrator to hide names: the same
    // fixture, un-walked, must still print the real weapon exactly as the block above asserts.
    const r = narrateResolution({ steps: REAL_BOMBARD_STEPS, about: REAL_BOMBARD_ABOUT, names: realBombardNames });
    expect(r?.receipt.some((row) => row.text.includes("Bombard Cannon"))).toBe(true);
    expect(allStrings(r!).some((t) => t.includes("undisclosed"))).toBe(false);
  });
});


// ── 2.1: AREA ATTACKS — one story line naming the shape and every caught target, then one
// `vs <target>` receipt block each ────────────────────────────────────────────────────────────
//
// **The first fixture below is a REAL recorded step list**, not a hand-written one — captured off
// `feed.jsonl` after firing a real `mw_mortar` (Blast 1, NOT Loading) at a cell with three
// characters inside the template, through the real CLI against a real backend with a scripted
// dice stream. That realism is load-bearing and this project has now been bitten by its absence
// three times (see `projects/resolution-narration.md`'s "FIXTURE REALISM" Gotcha): a golden
// shaped like what the RENDERER needs rather than what the ENGINE emits passes green while the
// real thing is broken. Two facts this fixture carries that a hand-written one would likely have
// missed: `about` has NO `targets` key at all (a cell-aimed area attack declared no combatant),
// and the `attack_ordinal_this_turn` `resource_delta` is folded on at the very END, landing
// inside the LAST target's segment.
const REAL_MORTAR_NAMES: Record<string, string> = { atk: "Gunner", t1: "Target 1", t2: "Target 2", t3: "Target 3" };
const realMortarNames = (id: CombatantId) => REAL_MORTAR_NAMES[id] ?? id;



describe("narrateResolution — area attacks (resolution-narration 2.1)", () => {
  test("a REAL 3-target Mortar Blast, captured off feed.jsonl: one story line naming the shape and every caught target, then one `vs <target>` block each", () => {
    const steps = REAL_MORTAR_BLAST_STEPS;
    const r = narrateResolution({ steps, kind: "attack", about: REAL_MORTAR_ABOUT, names: realMortarNames });
    expect(r?.story).toBe("Gunner fires the Mortar (Blast 1) — Target 1 CRITICAL HIT 7, Target 2 HIT 5, Target 3 MISS.");
    // No single accent describes a mixed-outcome sentence — each target's own TO HIT row carries
    // its `emphasis` instead (asserted below).
    expect(r?.outcome).toBeUndefined();
    expect(r?.receipt).toEqual([
      { label: "", text: "vs Target 1", divider: true },
      { label: "TO HIT", text: "d20 20  + 3 attack bonus   = 23   beats Evasion 8", emphasis: "crit" },
      { label: "DAMAGE", text: "Mortar   1d6+1 explosive, crit   [6] + 1  = 7", sub: false },
      { label: "ARMOR", text: "Target 1 armor 0" },
      { label: "RESULT", text: "Target 1 takes 7 damage." },
      { label: "", text: "vs Target 2", divider: true },
      { label: "TO HIT", text: "d20 12  + 3 attack bonus   = 15   beats Evasion 8", emphasis: "hit" },
      { label: "DAMAGE", text: "Mortar   1d6+1 explosive   [4] + 1  = 5", sub: false },
      { label: "ARMOR", text: "Target 2 armor 0" },
      { label: "RESULT", text: "Target 2 takes 5 damage." },
      { label: "", text: "vs Target 3", divider: true },
      { label: "TO HIT", text: "d20 3  + 3 attack bonus   = 6   short of Evasion 8", emphasis: "miss" },
    ]);
    // The all-zero `statusAccuracy` every real `to_hit` carries stays suppressed per target — the
    // fixture-realism fix from Phase 1 has to hold once per segment, not once per resolution.
    expect(r?.receipt.some((row) => row.text.includes("Accuracy net"))).toBe(false);
    // The trailing bookkeeping `resource_delta` (which lands in the LAST segment) renders nothing.
    expect(r?.receipt.some((row) => row.text.includes("attack_ordinal"))).toBe(false);
  });

  test("a 3-target Blast with mitigation and a rider: every row reads its OWN target's steps — no cross-target total anywhere (the aoe-attack-headline invariant)", () => {
    const steps: ResolvedStep[] = [
      // Goblin-2 — a crit, armor 2, plus a Hunter Lock rider that bypasses armor.
      { op: "to_hit", attacker: "brin", target: "g2", d20: 20, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 2, total: 22, vs: "evasion", defense: 8, result: "crit" },
      { op: "damage", dtype: "explosive", dice: [6, 5], sides: 6, bonus: 0, preMitigation: 11, ap: false, armor: 2, resisted: false, final: 9, crit: true, target: "g2", source: { kind: "weapon", name: "Mortar" } },
      { op: "damage", dtype: "explosive", dice: [], bonus: 3, preMitigation: 3, ap: false, armor: 0, resisted: false, final: 3, crit: false, target: "g2", source: { kind: "rider", name: "ms_hunter_lock" } },
      { op: "hp_delta", target: "g2", delta: -12 },
      // Goblin-3 — an ordinary hit, armor 2, no rider.
      { op: "to_hit", attacker: "brin", target: "goblin", d20: 14, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 2, total: 16, vs: "evasion", defense: 8, result: "hit" },
      { op: "damage", dtype: "explosive", dice: [3, 2], sides: 6, bonus: 0, preMitigation: 5, ap: false, armor: 2, resisted: false, final: 3, crit: false, target: "goblin", source: { kind: "weapon", name: "Mortar" } },
      { op: "hp_delta", target: "goblin", delta: -3 },
      // Cass — a miss. No damage, no RESULT row.
      { op: "to_hit", attacker: "brin", target: "cass", d20: 4, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 2, total: 6, vs: "evasion", defense: 8, result: "miss" },
      { op: "resource_delta", target: "brin", key: "attack_ordinal_this_turn", delta: 1 },
    ];
    const about: ResolutionAbout = { actor: "brin", weapon: { name: "Mortar", area: { kind: "blast", size: 1 } } };
    const areaNames = (id: CombatantId) => ({ ...NAMES, g2: "Goblin-2" })[id] ?? id;
    const r = narrateResolution({ steps, kind: "attack", about, names: areaNames });
    // Each target's own damage: 12 (9 weapon + 3 rider), 3, none. 15 appears NOWHERE.
    expect(r?.story).toBe("Brin fires the Mortar (Blast 1) — Goblin-2 CRITICAL HIT 12, Goblin-3 HIT 3, Cass MISS.");
    expect(r?.receipt).toEqual([
      { label: "", text: "vs Goblin-2", divider: true },
      { label: "TO HIT", text: "d20 20  + 2 attack bonus   = 22   beats Evasion 8", emphasis: "crit" },
      // Goblin-2's damage block pads its name column to "Hunter Lock" (11 chars) …
      { label: "DAMAGE", text: "Mortar        2d6 explosive, crit   [6] [5]  = 11", sub: false },
      { label: "", text: "Hunter Lock   bonus damage                   = 3", sub: true },
      { label: "ARMOR", text: "Goblin-2 armor 2      Mortar 11 → 9  (bonus damage not reduced)" },
      { label: "RESULT", text: "Goblin-2 takes 12 damage." },
      { label: "", text: "vs Goblin-3", divider: true },
      { label: "TO HIT", text: "d20 14  + 2 attack bonus   = 16   beats Evasion 8", emphasis: "hit" },
      // … and Goblin-3's does NOT inherit that width — a separate padding group per target.
      { label: "DAMAGE", text: "Mortar   2d6 explosive   [3] [2]  = 5", sub: false },
      { label: "ARMOR", text: "Goblin-3 armor 2      Mortar 5 → 3" },
      { label: "RESULT", text: "Goblin-3 takes 3 damage." },
      { label: "", text: "vs Cass", divider: true },
      { label: "TO HIT", text: "d20 4  + 2 attack bonus   = 6   short of Evasion 8", emphasis: "miss" },
    ]);
    // Belt and braces on the invariant this project inherited: the cross-target sum never appears.
    expect(r?.receipt.every((row) => !row.text.includes("15"))).toBe(true);
  });

  test("no recorded area template (an old feed entry, or a non-area weapon that still fanned out) — the shape clause is omitted, never guessed", () => {
    const steps: ResolvedStep[] = [
      { op: "to_hit", attacker: "brin", target: "goblin", d20: 20, accuracy: 0, bonus: 0, total: 20, vs: "evasion", defense: 8, result: "hit" },
      { op: "to_hit", attacker: "brin", target: "cass", d20: 4, accuracy: 0, bonus: 0, total: 4, vs: "evasion", defense: 8, result: "miss" },
    ];
    const about: ResolutionAbout = { actor: "brin", weapon: { name: "Mortar" } };
    const r = narrateResolution({ steps, kind: "attack", about, names });
    expect(r?.story).toBe("Brin fires the Mortar — Goblin-3 HIT, Cass MISS.");
  });

  test("no `about` at all (a pre-1.1 feed.jsonl entry): degrades to 'attacks' with no weapon and no shape — never `undefined` in any emitted string", () => {
    const steps: ResolvedStep[] = [
      { op: "to_hit", attacker: "brin", target: "goblin", d20: 20, accuracy: 0, bonus: 0, total: 20, vs: "evasion", defense: 8, result: "hit" },
      { op: "damage", dtype: "explosive", dice: [4], sides: 6, bonus: 0, preMitigation: 4, ap: false, armor: 0, resisted: false, final: 4, crit: false },
      { op: "hp_delta", target: "goblin", delta: -4 },
      { op: "to_hit", attacker: "brin", target: "cass", d20: 4, accuracy: 0, bonus: 0, total: 4, vs: "evasion", defense: 8, result: "miss" },
    ];
    const r = narrateResolution({ steps, kind: "attack", names });
    expect(r?.story).toBe("Brin attacks — Goblin-3 HIT 4, Cass MISS.");
    for (const s of allStrings(r!)) {
      expect(s).not.toContain("undefined");
    }
  });

  test("a size-0 area template prints the bare shape word, never `(Blast 0)`", () => {
    const steps: ResolvedStep[] = [
      { op: "to_hit", attacker: "brin", target: "goblin", d20: 20, accuracy: 0, bonus: 0, total: 20, vs: "evasion", defense: 8, result: "hit" },
      { op: "to_hit", attacker: "brin", target: "cass", d20: 4, accuracy: 0, bonus: 0, total: 4, vs: "evasion", defense: 8, result: "miss" },
    ];
    const about: ResolutionAbout = { actor: "brin", weapon: { name: "Nailgun", area: { kind: "burst", size: 0 } } };
    expect(narrateResolution({ steps, kind: "attack", about, names })?.story).toBe("Brin fires the Nailgun (Burst) — Goblin-3 HIT, Cass MISS.");
  });

  test("a SINGLE-target attack fired by an area weapon names the shape too (a Blast that caught one) — and is otherwise byte-identical to Phase 1: no divider row", () => {
    const toHit: ToHitStep = { op: "to_hit", attacker: "brin", target: "goblin", d20: 14, accuracy: 0, bonus: 0, total: 14, vs: "evasion", defense: 10, result: "hit" };
    const dmg: DamageStep = { op: "damage", dtype: "explosive", dice: [4], sides: 6, bonus: 0, preMitigation: 4, ap: false, armor: 0, resisted: false, final: 4, crit: false, target: "goblin", source: { kind: "weapon", name: "Mortar" } };
    const hp: HpDeltaStep = { op: "hp_delta", target: "goblin", delta: -4 };
    const about: ResolutionAbout = { actor: "brin", weapon: { name: "Mortar", area: { kind: "blast", size: 1 } } };
    const r = narrateResolution({ steps: [toHit, dmg, hp], about, names });
    expect(r?.story).toBe("Brin fires the Mortar (Blast 1) at Goblin-3 — HIT, 4 damage.");
    expect(r?.outcome).toBe("hit");
    expect(r?.receipt.some((row) => row.divider)).toBe(false);
    expect(r?.receipt).toEqual([
      { label: "TO HIT", text: "d20 14   = 14   beats Evasion 10", emphasis: "hit" },
      { label: "DAMAGE", text: "Mortar   1d6 explosive   [4]  = 4", sub: false },
      { label: "ARMOR", text: "Goblin-3 armor 0" },
      { label: "RESULT", text: "Goblin-3 takes 4 damage." },
    ]);
  });

  test("REAL — a LOADING area weapon (a real Howitzer Blast, captured off feed.jsonl) narrates its `resource_set` as the LOADING row (2.5); this was the case the 2.1 allowlist refused", () => {
    // Verbatim ops + the `resource_set` step from `lvtt encounter attack atk --cell 5,5 --weapon
    // mw_howitzer`. 4 of the 19 shipped area weapons are Loading (Howitzer, Missile Rack,
    // Rocket-Propelled Grenade, Displacer). Until `decisions/0177` this whole resolution declined
    // on that one step; the 2.1 Gotcha named `cli/proofs/howitzer-blast.test.ts` as the FIRST proof
    // script a widening would move, and it was right.
    const steps: ResolvedStep[] = [
      { op: "to_hit", attacker: "atk", target: "t1", d20: 20, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 3, total: 23, vs: "evasion", defense: 8, result: "crit" },
      { op: "damage", dtype: "explosive", dice: [3, 3], sides: 6, bonus: 0, preMitigation: 6, ap: false, armor: 0, resisted: false, final: 6, crit: true, target: "t1", source: { kind: "weapon", name: "Howitzer", id: "mw_howitzer" } },
      { op: "hp_delta", target: "t1", delta: -6 },
      { op: "resource_set", target: "atk", key: "loaded:manual:0", val: 0, prev: 0, prevAbsent: true },
      { op: "resource_delta", target: "atk", key: "attack_ordinal_this_turn", delta: 1 },
    ];
    const about: ResolutionAbout = { actor: "atk", weapon: { name: "Howitzer", id: "mw_howitzer", area: { kind: "blast", size: 2 } } };
    const r = narrateResolution({ steps, kind: "attack", about, names: (id) => id });
    expect(r?.story).toBe("atk fires the Howitzer (Blast 2) at t1 — CRITICAL HIT, 6 damage.");
    // The LOADING row names the weapon off `about.weapon.name`, NOT off the resource key — the
    // key holds a mount address (`manual:0`), which titles to nonsense.
    expect(r?.receipt.at(-1)).toEqual({ label: "LOADING", text: "Howitzer is now unloaded — it must be reloaded before it fires again." });
  });

  // INVERTED by `narration-ledger-retirement` 3.2: this was a refusal, because a step before the
  // first of several heads belongs to no target's block and narrating would have dropped it. Such
  // steps now open the receipt as a preamble, in recorded order, before the first `vs` divider.
  test("a multi-`to_hit` resolution with a step BEFORE its first `to_hit` narrates it as a preamble ahead of the first `vs` block", () => {
    const steps: ResolvedStep[] = [
      { op: "status_remove", target: "goblin", status: "Lock On" },
      { op: "to_hit", attacker: "brin", target: "goblin", d20: 20, accuracy: 0, bonus: 0, total: 20, vs: "evasion", defense: 8, result: "hit" },
      { op: "to_hit", attacker: "brin", target: "cass", d20: 4, accuracy: 0, bonus: 0, total: 4, vs: "evasion", defense: 8, result: "miss" },
    ];
    const r = narrateResolution({ steps, kind: "attack", names });
    expect(r.story).toBe("Brin attacks — Goblin-3 HIT, Cass MISS.");
    expect(r.receipt.map((row) => [row.label, row.text])).toEqual([
      ["STATUS", "Goblin-3 loses Lock On"],
      ["", "vs Goblin-3"],
      ["TO HIT", "d20 20   = 20   beats Evasion 8"],
      ["", "vs Cass"],
      ["TO HIT", "d20 4   = 4   short of Evasion 8"],
    ]);
  });

  // INVERTED by `narration-ledger-retirement` 3.2: this was a refusal, because the story line's
  // verb was built once off the FIRST head, so a mixed fan-out would have said "fires the
  // <weapon>" over a segment that rolled against E-Def. Each run of targets rolled the same way
  // now gets its own verb clause. No shipped content produces this shape.
  test("a multi-`to_hit` resolution whose heads DISAGREE on `vs` gives each run of targets its own verb", () => {
    const steps: ResolvedStep[] = [
      { op: "to_hit", attacker: "brin", target: "goblin", d20: 20, accuracy: 0, bonus: 0, total: 20, vs: "evasion", defense: 8, result: "hit" },
      { op: "to_hit", attacker: "brin", target: "cass", d20: 4, accuracy: 0, bonus: 0, total: 4, vs: "edef", defense: 8, result: "miss" },
    ];
    expect(narrateResolution({ steps, kind: "attack", names }).story).toBe("Brin attacks — Goblin-3 HIT; makes a tech attack — Cass MISS.");
  });
});

// ── BARRAGE (resolution-narration 2.2) ──────────────────────────────────────────────────────
//
// `REAL_BARRAGE_*` are copied VERBATIM out of `feed.jsonl` after driving a real three-shot
// Barrage through the real CLI against a real backend (a Raleigh's Aux/Aux + Flex loadout —
// Assault Rifle [1:0] opener, Pistol [0:0] continuation, Pistol [0:1] as the Core p.71 Auxiliary
// RIDER), same method and same reason as the area section's `REAL_MORTAR_BLAST_STEPS` above.
//
// **The single most important fact this capture established, and it contradicted the tracker's
// own premise:** a Barrage does NOT bundle its sub-attacks into one resolution. Since
// `barrage-sequential-resolution` (`decisions/0049`) each shot is its own independently-committed
// `apply_resolved` with its own feed entry and exactly ONE `to_hit` — three shots produced three
// separate entries here, never one three-`to_hit` list. The 2.1 close-out had recorded the
// opposite ("a two-shot Barrage's step list is indistinguishable from a two-target area
// fan-out's") and built a caller-side `kind === "barrage"` guard around it. That guard is gone in
// 2.2: the shot is recognized from the RECORD instead (`about.barrage`/`about.noBonus`, stamped
// in `refereeIntent.ts`), which is what these tests pin.
const REAL_BARRAGE_NAMES: Record<string, string> = { atk2: "Atk2", t1: "Tgt One", t2: "Tgt Two", t3: "Tgt Three" };
const realBarrageNames = (id: CombatantId) => REAL_BARRAGE_NAMES[id] ?? id;



describe("narrateResolution — Barrage (resolution-narration 2.2)", () => {
  test("a REAL Barrage OPENER, captured off feed.jsonl: one ordinary single-target story line, opened by a `BARRAGE` receipt row", () => {
    const steps = REAL_BARRAGE_OPENER_STEPS;
    // The shape gate is unchanged and unaware of Barrage — a barrage shot IS a single-target
    // attack. `NARRATED_OPS` was not widened for 2.2 either.
    const r = narrateResolution({ steps, kind: "barrage", about: REAL_BARRAGE_OPENER_ABOUT, names: realBarrageNames });
    // The story line's verb is deliberately UNCHANGED: whether a Barrage/Ram/Grapple should read
    // differently from "fires the X" is an open question with the developer (see the tracker's
    // station question 2), and 2.2 does not pre-empt it. The Barrage fact goes in the receipt.
    expect(r?.story).toBe("Atk2 fires the Assault Rifle at Tgt One — HIT, 4 damage.");
    expect(r?.outcome).toBe("hit");
    expect(r?.receipt).toEqual([
      { label: "BARRAGE", text: "one shot of the Barrage" },
      { label: "TO HIT", text: "d20 15  + 3 attack bonus   = 18   beats Evasion 8", emphasis: "hit" },
      { label: "DAMAGE", text: "Assault Rifle   1d6 kinetic   [5]  = 5", sub: false },
      { label: "ARMOR", text: "Tgt One armor 1      Assault Rifle 5 → 4" },
      { label: "RESULT", text: "Tgt One takes 4 damage." },
    ]);
    // A non-rider shot says nothing about bonus damage — the row is omitted, not printed empty.
    expect(r?.receipt.some((row) => row.label === "AUX RIDER")).toBe(false);
  });

  test("a REAL Barrage AUX RIDER, captured off feed.jsonl: the `noBonus` breadcrumb narrates as `no bonus damage`", () => {
    const steps = REAL_BARRAGE_RIDER_STEPS;
    const r = narrateResolution({ steps, kind: "barrage", about: REAL_BARRAGE_RIDER_ABOUT, names: realBarrageNames });
    expect(r?.story).toBe("Atk2 fires the Pistol at Tgt Three — HIT, 2 damage.");
    expect(r?.receipt).toEqual([
      { label: "BARRAGE", text: "one shot of the Barrage" },
      { label: "AUX RIDER", text: "no bonus damage" },
      { label: "TO HIT", text: "d20 15  + 3 attack bonus   = 18   beats Evasion 8", emphasis: "hit" },
      { label: "DAMAGE", text: "Pistol   1d3 kinetic   [3]  = 3", sub: false },
      { label: "ARMOR", text: "Tgt Three armor 1      Pistol 3 → 2" },
      { label: "RESULT", text: "Tgt Three takes 2 damage." },
    ]);
  });

  test("a SKIRMISH Aux rider (Core p.70) carries `noBonus` WITHOUT `barrage` — the `AUX RIDER` row alone, no `BARRAGE` row", () => {
    // The same `noBonus` marker is stamped for a Skirmish's Aux rider (`refereeIntent.ts` shares
    // one `isRiderShot` block between the two), and that path resolves through
    // `request_attack` — so `kind` is "attack" and only the rider fact is on the breadcrumb. This
    // is also the one Aux-rider case the CLI narrates today, via the already-wired `attack` verb
    // (`cli/proofs/skirmish-aux-rider.test.ts` asserts the row live).
    const about: ResolutionAbout = { actor: "atk2", weapon: { name: "Pistol", id: "mw_pistol" }, targets: ["t3"], noBonus: true };
    const r = narrateResolution({ steps: REAL_BARRAGE_RIDER_STEPS, kind: "attack", about, names: realBarrageNames });
    expect(r?.receipt[0]).toEqual({ label: "AUX RIDER", text: "no bonus damage" });
    expect(r?.receipt.some((row) => row.label === "BARRAGE")).toBe(false);
  });

  test("a Main fired after its mount's Aux (`about.auxRider`) is the primary: its AUX RIDER row names the earlier Aux, never this shot", () => {
    // Core p.70/p.71 name the AUXILIARY as the no-bonus weapon. The pairing is only known once the
    // Main fires, so it rides the Main's breadcrumb (decisions/0049, 2026-09-25 amendment).
    const about: ResolutionAbout = { actor: "atk2", weapon: { name: "Assault Rifle", id: "mw_assault_rifle" }, targets: ["t3"], auxRider: { weapon: { name: "Pistol", id: "mw_pistol" } } };
    const r = narrateResolution({ steps: REAL_BARRAGE_RIDER_STEPS, kind: "attack", about, names: realBarrageNames });
    expect(r?.receipt[0]).toEqual({ label: "AUX RIDER", text: "Pistol, no bonus damage" });
    const masked = narrateResolution({ steps: REAL_BARRAGE_RIDER_STEPS, kind: "attack", about: { actor: "atk2", auxRider: {} }, names: realBarrageNames });
    expect(masked?.receipt[0]).toEqual({ label: "AUX RIDER", text: "the Aux fired earlier, no bonus damage" });
  });

  test("a BARRAGED AREA weapon: the framing rows appear ONCE at the top, never repeated per caught target", () => {
    // The only shape in which a Barrage shot carries more than one `to_hit` — a barraged Blast,
    // whose segments are per-CAUGHT-TARGET (the area fan-out's seam), never per shot. Narrating
    // it as an area fan-out is correct; the Barrage framing simply rides above it. Reuses the
    // real Mortar capture's steps with a Barrage breadcrumb.
    const about: ResolutionAbout = { ...REAL_MORTAR_ABOUT, barrage: true, noBonus: true };
    const r = narrateResolution({ steps: REAL_MORTAR_BLAST_STEPS, kind: "barrage", about, names: realMortarNames });
    expect(r?.story).toBe("Gunner fires the Mortar (Blast 1) — Target 1 CRITICAL HIT 7, Target 2 HIT 5, Target 3 MISS.");
    expect(r?.receipt.slice(0, 3)).toEqual([
      { label: "BARRAGE", text: "one shot of the Barrage" },
      { label: "AUX RIDER", text: "no bonus damage" },
      { label: "", text: "vs Target 1", divider: true },
    ]);
    expect(r?.receipt.filter((row) => row.label === "BARRAGE")).toHaveLength(1);
    expect(r?.receipt.filter((row) => row.label === "AUX RIDER")).toHaveLength(1);
    // The aoe-attack-headline invariant is untouched: every per-target row still reads only its
    // own segment, and the cross-target sum (12) is printed as damage nowhere.
    expect(r?.receipt.some((row) => row.text.includes("takes 12 damage"))).toBe(false);
  });

  test("a Barrage shot with no `about` at all (an old feed.jsonl entry) gets NO framing rows — the fact is not on the record, so it is not said", () => {
    // `kind` is deliberately not a fallback source for the Barrage fact even though it is passed
    // in and says "barrage" here: `kind` does not reach the CLI narrator surface at all
    // (`cli/src/encounter-session.ts`'s `EncounterResult` captures `about`, never `kind`), so
    // reading it would make the two surfaces disagree. Degrade honestly instead.
    const r = narrateResolution({ steps: REAL_BARRAGE_OPENER_STEPS, kind: "barrage", names: realBarrageNames });
    expect(r?.story).toBe("Atk2 attacks Tgt One — HIT, 4 damage.");
    expect(r?.receipt.some((row) => row.label === "BARRAGE" || row.label === "AUX RIDER")).toBe(false);
    for (const s of allStrings(r!)) {
      expect(s).not.toContain("undefined");
    }
  });

  test("an ordinary attack is unchanged by 2.2 — no framing rows when neither fact is recorded", () => {
    const toHit: ToHitStep = { op: "to_hit", attacker: "brin", target: "goblin", d20: 14, accuracy: 0, bonus: 0, total: 14, vs: "evasion", defense: 10, result: "hit" };
    const about: ResolutionAbout = { actor: "brin", weapon: { name: "Rifle" } };
    const r = narrateResolution({ steps: [toHit], about, names });
    expect(r?.receipt).toEqual([{ label: "TO HIT", text: "d20 14   = 14   beats Evasion 10", emphasis: "hit" }]);
  });

  test("a Barrage shot with a Loading weapon narrates its LOADING row under the BARRAGE framing row (2.5) — the allowlist that refused this shape was widened by `decisions/0177`", () => {
    // A Loading weapon barraged: the `resource_set` marking it unloaded used to put the whole
    // resolution outside the fail-closed allowlist. Now it is the receipt's last row, and the
    // 2.2 framing row is untouched by it.
    const steps: ResolvedStep[] = [
      ...REAL_BARRAGE_OPENER_STEPS.slice(0, 3),
      { op: "resource_set", target: "atk2", key: "loaded:1:0", val: 0, prev: 0, prevAbsent: true },
      { op: "resource_delta", target: "atk2", key: "attack_ordinal_this_turn", delta: 1 },
    ];
    const r = narrateResolution({ steps, kind: "barrage", about: REAL_BARRAGE_OPENER_ABOUT });
    expect(r?.receipt[0]).toEqual({ label: "BARRAGE", text: "one shot of the Barrage" });
    expect(r?.receipt.at(-1)).toEqual({ label: "LOADING", text: `${REAL_BARRAGE_OPENER_ABOUT.weapon!.name} is now unloaded — it must be reloaded before it fires again.` });
  });
});

// ── F: content vs. presentation, split — the unpadded content layer is independently testable ──
//
// `damageParts` is the CONTENT layer for a DAMAGE/HEAT row: plain, unpadded `{ name, descriptor,
// total }`. Column alignment across a block (e.g. a weapon's hit plus a rider's bonus damage) is
// `padReceipt`'s job, applied once, last, over ALL of a resolution's rows — reversible by
// deleting that one call, per the developer's stated condition for accepting the baked-padding
// receipt in the first place. These tests pin the content layer directly, so it stays provably
// separate from — and unaffected by — whatever the padding pass does.
describe("damageParts — the unpadded content layer (F, resolution-narration 1.4/1.5 close-out)", () => {
  test("a named (weapon) hit: content has no padding at all — no leading/trailing alignment spaces baked in beyond the descriptor's own literal gaps", () => {
    const dmg: DamageStep = { op: "damage", dtype: "kinetic", dice: [6, 5], sides: 6, bonus: 4, preMitigation: 15, ap: false, armor: 2, resisted: false, final: 13, crit: true, target: "goblin", source: { kind: "weapon", name: "Anti-Materiel Rifle" } };
    expect(damageParts(dmg)).toEqual({
      name: "Anti-Materiel Rifle",
      descriptor: "2d6+4 kinetic, crit   [6] [5] + 4",
      total: "= 15",
    });
  });

  test("an anonymous/rider row: an empty name, never a padded placeholder", () => {
    const dmg: DamageStep = { op: "damage", dtype: "kinetic", dice: [], bonus: 3, preMitigation: 3, ap: false, armor: 0, resisted: false, final: 3, crit: false, target: "goblin", source: { kind: "rider", name: "ms_hunter_lock" } };
    expect(damageParts(dmg)).toEqual({ name: "Hunter Lock", descriptor: "bonus damage", total: "= 3" });
  });

  test("padReceipt (via narrateResolution) computes widths OVER these exact unpadded values — the content this test pins is what the padding pass consumes, not a separate fixture", () => {
    const toHit: ToHitStep = { op: "to_hit", attacker: "brin", target: "goblin", d20: 15, bonus: 2, accuracy: 4, statusAccuracy: { intent: 0, attacker: 1, target: 1, cover: -1 }, accuracyContributions: [{ name: "tg_accurate", carrier: "brin", side: "attacker", value: 1 }, { name: "Lock On", carrier: "goblin", side: "target", value: 1 }], total: 20, vs: "evasion", defense: 10, cover: "soft", result: "crit" };
    const weapon: DamageStep = { op: "damage", dtype: "kinetic", dice: [6, 5], sides: 6, bonus: 4, preMitigation: 15, ap: false, armor: 2, resisted: false, final: 13, crit: true, target: "goblin", source: { kind: "weapon", name: "Anti-Materiel Rifle" } };
    const rider: DamageStep = { op: "damage", dtype: "kinetic", dice: [], bonus: 3, preMitigation: 3, ap: false, armor: 0, resisted: false, final: 3, crit: false, target: "goblin", source: { kind: "rider", name: "ms_hunter_lock" } };
    // The unpadded content, pinned directly (no padding anywhere in these values):
    expect(damageParts(weapon)).toEqual({ name: "Anti-Materiel Rifle", descriptor: "2d6+4 kinetic, crit   [6] [5] + 4", total: "= 15" });
    expect(damageParts(rider)).toEqual({ name: "Hunter Lock", descriptor: "bonus damage", total: "= 3" });
    // The SAME two rows, through the full pipeline (padReceipt pads the "Hunter Lock" name to
    // match "Anti-Materiel Rifle"'s width) — this is the spec's own crit example, reproduced.
    const about: ResolutionAbout = { actor: "brin", weapon: { name: "Anti-Materiel Rifle" } };
    const hp: HpDeltaStep = { op: "hp_delta", target: "goblin", delta: -16 };
    const r = narrateResolution({ steps: [toHit, weapon, rider, hp], about, names });
    expect(r?.receipt).toContainEqual({ label: "DAMAGE", text: "Anti-Materiel Rifle   2d6+4 kinetic, crit   [6] [5] + 4  = 15", sub: false });
    expect(r?.receipt).toContainEqual({ label: "", text: "Hunter Lock           bonus damage                       = 3", sub: true });
  });

  // ── A DIE-LESS DAMAGE STEP NAMES NO DIE (resolution-narration 3.4 follow-up, 2026-09-17) ────
  //
  // The defect 3.4 measured and left: `damageParts` built the header as
  // `` `${step.dice.length}d${step.sides ?? 6}` ``, so every step with `dice: []` printed a `d6`
  // the record does not carry — `Napalm Bomb   0d6+4 burn  = 4`. It is not a rare shape. Three
  // shipped emitters produce it, all with a NAMED weapon source (so none of them takes the
  // `"bonus damage"` degradation path above):
  //   1. every NPC flat-damage weapon — `rollInstanceDice` gets `count: 0`, rolls nothing, and
  //      `damageApply.ts` leaves `sides` unset by construction (`sides: entry.count > 0 ? … :
  //      undefined`);
  //   2. a **Reliable** weapon's miss floor (`damageApply.ts`, the `weapon.reliable` branch);
  //   3. an interception's **protector share** — `dice: []` AND `bonus: 0`, with a nonzero
  //      `preMitigation`, because that share is derived math rather than an independent roll.
  // `decisions/0177`: a row that is merely present is worse than the fallback it replaced; it has
  // to be right. So the descriptor names only what the step recorded.
  test("a flat-damage NPC weapon prints the amount and the type, never a `0d6` header — the REAL Napalm Bomb step", () => {
    // Verbatim off `cli/proofs/burn-readout.test.ts`'s Napalm Bomb cast (the same step the 3.4 block
    // below carries as `REAL_BURN_ATTACK_STEPS[1]`), re-narrated through the real CLI 2026-09-17:
    //   DAMAGE    Napalm Bomb   4 burn  = 4
    const flat: DamageStep = { op: "damage", dtype: "burn", dice: [], bonus: 4, preMitigation: 4, ap: false, armor: 0, resisted: false, final: 4, crit: false, target: "tgt", source: { kind: "weapon", name: "Napalm Bomb", id: "npcf_napalm_bomb_pyro" } };
    expect(damageParts(flat)).toEqual({ name: "Napalm Bomb", descriptor: "4 burn", total: "= 4" });
    expect(damageParts(flat).descriptor).not.toContain("d6");
  });

  test("a Reliable weapon's miss floor is the same shape and reads the same way", () => {
    // `damageApply.ts`'s Reliable branch: `dice: []`, `bonus: weapon.reliable`, the firing
    // weapon's own `source` (its own comment: "Reliable's floor is still the firing weapon's
    // own damage"). Before the fix this printed `0d6+2 kinetic`.
    const floor: DamageStep = { op: "damage", dtype: "kinetic", dice: [], bonus: 2, preMitigation: 2, ap: false, armor: 0, resisted: false, final: 2, crit: false, target: "def", source: { kind: "weapon", name: "Thermal Lance", id: "mw_thermal_lance" } };
    expect(damageParts(floor)).toEqual({ name: "Thermal Lance", descriptor: "2 kinetic", total: "= 2" });
  });

  test("a protector's share carries NO bonus of its own, so the descriptor is the damage type alone — never `0 kinetic`", () => {
    // The interception split (`damageApply.ts`): `bonus: 0` with a nonzero `preMitigation`. A
    // naive `${bonus} ${dtype}` would print "0 kinetic  = 5", which is a different lie from the
    // one being fixed. The step records no per-source number, so the row names none.
    const share: DamageStep = { op: "damage", dtype: "kinetic", dice: [], bonus: 0, preMitigation: 5, ap: false, armor: 0, resisted: false, final: 5, crit: false, target: "guard", source: { kind: "weapon", name: "Assault Rifle", id: "mw_assault_rifle" } };
    expect(damageParts(share)).toEqual({ name: "Assault Rifle", descriptor: "kinetic", total: "= 5" });
  });

  test("the `, crit` suffix survives the die-less form", () => {
    const flatCrit: DamageStep = { op: "damage", dtype: "explosive", dice: [], bonus: 5, preMitigation: 5, ap: false, armor: 0, resisted: false, final: 5, crit: true, target: "t1", source: { kind: "weapon", name: "Bombard Cannon", id: "npcf_bombard_cannon_bombard" } };
    expect(damageParts(flatCrit)).toEqual({ name: "Bombard Cannon", descriptor: "5 explosive, crit", total: "= 5" });
  });

  test("a ROLLED step is untouched by the fix — the `NdM` header is still exactly what a real dice pool prints", () => {
    const rolled: DamageStep = { op: "damage", dtype: "kinetic", dice: [3], sides: 3, bonus: 0, preMitigation: 3, ap: false, armor: 0, resisted: false, final: 3, crit: false, target: "def", source: { kind: "weapon", name: "Nexus (Hunter-Killer)", id: "mw_nexus_hunter_killer" } };
    expect(damageParts(rolled)).toEqual({ name: "Nexus (Hunter-Killer)", descriptor: "1d3 kinetic   [3]", total: "= 3" });
  });
});

// ── 2.5: THE CONSEQUENCE ROWS (`decisions/0177`) ──────────────────────────────────────────────
//
// `status_add`, `status_remove`, `heat_delta`, `resource_set` and `miss_chance` each entered
// `NARRATED_OPS` alongside a renderer, closing five of the six decline families the ruling
// measured. **Every one of the five leads with a fixture CAPTURED off a real `feed.jsonl`**, per
// this file's own FIXTURE-REALISM rule — the shapes below were produced by driving the real CLI
// against a real backend (`lvtt encounter attack` / `force attack` on a throwaway world) and
// pasting `resolution.steps` / `resolution.about` in verbatim. They are the reason a hand-built
// fixture is never the only witness for a new op: three separate times in this project a golden
// modelled what the renderer wanted instead of what the engine emits, and a gate change turned
// that gap from cosmetic into a silent total refusal.
//
// Two facts these captures pinned that a constructed fixture would have got wrong:
//  - a Loading weapon's `resource_set` is recorded BEFORE the `damage` step, not after it, so the
//    receipt's trailing CONSEQUENCES block is a deliberate re-ordering rather than recorded order
//    happening to look tidy;
//  - a `miss_chance` resolution carries NO `to_hit` at all (`[miss_chance, resource_delta]`),
//    which is why admitting the op also required relaxing the "at least one `to_hit`" shape gate.

/** REAL: `lvtt encounter attack atk def --weapon manual:0 --choice "consume:Lock On=consume"` — a Lock On spent (`status_remove`) by a Loading Hand Cannon (`resource_set`). */
const REAL_LOCK_ON_LOADING_STEPS: ResolvedStep[] = [
  { op: "to_hit", attacker: "atk", target: "def", d20: 14, accuracy: 4, statusAccuracy: { intent: 0, attacker: 0, target: 1 }, accuracyContributions: [{ name: "Lock On", carrier: "def", side: "target", value: 1 }], bonus: 0, total: 18, vs: "evasion", defense: 8, result: "hit" },
  { op: "resource_set", target: "atk", key: "loaded:manual:0", val: 0, prev: 0, prevAbsent: true },
  { op: "damage", dtype: "kinetic", dice: [4], sides: 6, bonus: 0, preMitigation: 4, ap: false, armor: 0, resisted: false, final: 4, crit: false, target: "def", source: { kind: "weapon", name: "Hand Cannon", id: "mw_hand_cannon" } },
  { op: "hp_delta", target: "def", delta: -4 },
  { op: "status_remove", target: "def", status: "Lock On" },
  { op: "resource_delta", target: "atk", key: "attack_ordinal_this_turn", delta: 1 },
];
const REAL_LOCK_ON_LOADING_ABOUT: ResolutionAbout = { actor: "atk", action: "skirmish", weapon: { name: "Hand Cannon", id: "mw_hand_cannon" }, targets: ["def"] };


/** REAL: the SAME Vulture DMR, next shot — its damage die came up 1, so Overkill's reroll heat rides along and the wielder takes 2 instead of 1. */
const REAL_OVERKILL_HEAT_STEPS: ResolvedStep[] = [
  { op: "to_hit", attacker: "atk", target: "def2", d20: 14, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 0, total: 14, vs: "evasion", defense: 8, result: "hit" },
  { op: "damage", dtype: "kinetic", dice: [5], sides: 6, bonus: 1, preMitigation: 6, ap: false, armor: 0, resisted: false, final: 6, crit: false, target: "def2", source: { kind: "weapon", name: "Vulture DMR", id: "mw_vulture_dmr" } },
  { op: "hp_delta", target: "def2", delta: -6 },
  { op: "heat_delta", target: "atk", delta: 2 },
  { op: "resource_delta", target: "atk", key: "attack_ordinal_this_turn", delta: 1 },
];

/** REAL: `lvtt encounter attack atk def --weapon act_grapple` — four `status_add` steps, no damage at all. */
const REAL_GRAPPLE_STEPS: ResolvedStep[] = [
  { op: "to_hit", attacker: "atk", target: "def", d20: 14, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 0, total: 14, vs: "evasion", defense: 8, result: "hit" },
  { op: "status_add", target: "def", status: "Grappled", expiry: { kind: "until_removed" }, source: "atk", partner: "atk" },
  { op: "status_add", target: "atk", status: "Grappled", expiry: { kind: "until_removed" }, source: "atk", partner: "def" },
  { op: "status_add", target: "def", status: "Engaged", expiry: { kind: "until_removed" }, source: "atk" },
  { op: "status_add", target: "atk", status: "Engaged", expiry: { kind: "until_removed" }, source: "atk" },
  { op: "resource_delta", target: "atk", key: "attack_ordinal_this_turn", delta: 1 },
];
const REAL_GRAPPLE_ABOUT: ResolutionAbout = { actor: "atk", action: "grapple", weapon: { name: "Grapple", id: "act_grapple" }, targets: ["def"] };

/** REAL: shooting an Invisible target whose pre-roll coin came up the miss face — the WHOLE step list, with no `to_hit` anywhere in it. */
const REAL_INVISIBLE_MISS_STEPS: ResolvedStep[] = [
  { op: "miss_chance", attacker: "atk", target: "def2", coin: 1, chance: 0.5 },
  { op: "resource_delta", target: "atk", key: "attack_ordinal_this_turn", delta: 1 },
];
const REAL_INVISIBLE_ABOUT: ResolutionAbout = { actor: "atk", action: "skirmish", weapon: { name: "Assault Rifle", id: "mw_assault_rifle" }, targets: ["def2"] };

/** REAL: a Mortar Blast catching two targets, one of them Invisible — TWO targets, ONE `to_hit`. */
const REAL_AREA_INVISIBLE_STEPS: ResolvedStep[] = [
  { op: "to_hit", attacker: "atk", target: "t1", d20: 1, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 0, total: 1, vs: "evasion", defense: 8, result: "miss" },
  { op: "miss_chance", attacker: "atk", target: "t2", coin: 1, chance: 0.5 },
  { op: "resource_delta", target: "atk", key: "attack_ordinal_this_turn", delta: 1 },
];
const REAL_AREA_INVISIBLE_ABOUT: ResolutionAbout = { actor: "atk", action: "skirmish", weapon: { name: "Mortar", id: "mw_mortar", area: { kind: "blast", size: 1 } } };

describe("narrateResolution — the consequence rows (resolution-narration 2.5)", () => {
  const id = (x: CombatantId) => x;

  test("REAL — a Lock On spent and a Loading weapon unloaded, off one captured resolution: both land in the trailing CONSEQUENCES block, in recorded order", () => {
    const r = narrateResolution({ steps: REAL_LOCK_ON_LOADING_STEPS, kind: "attack", about: REAL_LOCK_ON_LOADING_ABOUT, names: id });
    expect(r?.story).toBe("atk fires the Hand Cannon at def — HIT, 4 damage.");
    expect(r?.receipt).toEqual([
      { label: "TO HIT", text: "d20 14  + 4 Accuracy die   = 18   beats Evasion 8", emphasis: "hit" },
      { label: "", text: "1 Accuracy net:  Lock On +1", sub: true },
      { label: "DAMAGE", text: "Hand Cannon   1d6 kinetic   [4]  = 4", sub: false },
      { label: "ARMOR", text: "def armor 0" },
      { label: "RESULT", text: "def takes 4 damage." },
      { label: "LOADING", text: "Hand Cannon is now unloaded — it must be reloaded before it fires again." },
      { label: "STATUS", text: "def loses Lock On" },
    ]);
    expectAccuracyRowBalances(REAL_LOCK_ON_LOADING_STEPS[0] as ToHitStep, r!.receipt);
    expectEveryConsequenceLogged(REAL_LOCK_ON_LOADING_STEPS, r!.receipt, id);
    // The captured `resource_set` sits BEFORE the `damage` step in the record; the receipt
    // deliberately moves it to the trailing block rather than interleaving it with the roll.
    expect(REAL_LOCK_ON_LOADING_STEPS.findIndex((s) => s.op === "resource_set")).toBeLessThan(REAL_LOCK_ON_LOADING_STEPS.findIndex((s) => s.op === "damage"));
  });

  test("REAL — a `tg_heat_self` shot puts heat on the WIELDER, and the Overkill shot beside it differs only in the number (the probabilistic decline `decisions/0177` was written about)", () => {
    const plain = narrateResolution({ steps: REAL_SELF_HEAT_STEPS, kind: "attack", about: REAL_VULTURE_ABOUT, names: id });
    const overkill = narrateResolution({ steps: REAL_OVERKILL_HEAT_STEPS, kind: "attack", about: REAL_VULTURE_ABOUT, names: id });
    expect(plain?.receipt.at(-1)).toEqual({ label: "HEAT", text: "atk heat +1" });
    expect(overkill?.receipt.at(-1)).toEqual({ label: "HEAT", text: "atk heat +2" });
    // Overkill's own rerolled face is what the record keeps (`dice: [5]`, never the discarded 1),
    // so the row states the total and never splits it into "1 self-heat + 1 Overkill" — that
    // provenance is not recorded and must not be invented.
    expect(overkill?.receipt.some((row) => /Overkill|Heat Self/i.test(row.text))).toBe(false);
    // The two shots' receipts are otherwise the same SHAPE — the point being that neither one
    // falls back any more, so the same weapon can no longer narrate one shot and decline the next.
    expect(plain?.receipt.map((row) => row.label)).toEqual(overkill!.receipt.map((row) => row.label));
    expectEveryConsequenceLogged(REAL_SELF_HEAT_STEPS, plain!.receipt, id);
    expectEveryConsequenceLogged(REAL_OVERKILL_HEAT_STEPS, overkill!.receipt, id);
  });

  test("REAL — a Grapple's four `status_add` steps each get their own STATUS row, in recorded order, on an attack that deals no damage at all", () => {
    const r = narrateResolution({ steps: REAL_GRAPPLE_STEPS, kind: "attack", about: REAL_GRAPPLE_ABOUT, names: id });
    // The action names itself, not its synthetic weapon profile (developer-approved 2026-09-25, `narration-ledger-retirement` ^p8jg).
    expect(r?.story).toBe("atk grapples def — HIT.");
    expect(r?.receipt).toEqual([
      { label: "TO HIT", text: "d20 14   = 14   beats Evasion 8", emphasis: "hit" },
      { label: "STATUS", text: "def gains Grappled" },
      { label: "STATUS", text: "atk gains Grappled" },
      { label: "STATUS", text: "def gains Engaged" },
      { label: "STATUS", text: "atk gains Engaged" },
    ]);
    expectEveryConsequenceLogged(REAL_GRAPPLE_STEPS, r!.receipt, id);
  });

  test("REAL — an Invisible target's pre-roll coin: a resolution with NO `to_hit` at all narrates as an outright miss instead of declining", () => {
    expect(REAL_INVISIBLE_MISS_STEPS.some((s) => s.op === "to_hit")).toBe(false);
    const r = narrateResolution({ steps: REAL_INVISIBLE_MISS_STEPS, kind: "attack", about: REAL_INVISIBLE_ABOUT, names: id });
    expect(r?.story).toBe("atk fires the Assault Rifle at def2 — MISS.");
    expect(r?.outcome).toBe("miss");
    expect(r?.receipt).toEqual([
      { label: "MISS CHANCE", text: "def2 — 50% miss chance: the coin came up a miss, so the shot goes wide before the d20.", emphasis: "miss" },
    ]);
    // The granting status is NOT named: `MissChanceStep` records only attacker/target/coin/chance,
    // and Invisible is a compendium fact this module may not reach for at render time.
    expect(r?.receipt.some((row) => /Invisible/i.test(row.text))).toBe(false);
    expectEveryConsequenceLogged(REAL_INVISIBLE_MISS_STEPS, r!.receipt, id);
  });

  test("REAL — a Blast catching two targets where one is Invisible: the coin is attributed to ITS OWN target, not folded into the previous target's block", () => {
    const r = narrateResolution({ steps: REAL_AREA_INVISIBLE_STEPS, kind: "attack", about: REAL_AREA_INVISIBLE_ABOUT, names: id });
    expect(r?.story).toBe("atk fires the Mortar (Blast 1) — t1 MISS, t2 MISS.");
    expect(r?.receipt).toEqual([
      { label: "", text: "vs t1", divider: true },
      { label: "TO HIT", text: "d20 1   = 1   short of Evasion 8", emphasis: "miss" },
      { label: "", text: "vs t2", divider: true },
      { label: "MISS CHANCE", text: "t2 — 50% miss chance: the coin came up a miss, so the shot goes wide before the d20.", emphasis: "miss" },
    ]);
    // The shared `segmentAtToHit` export still puts the coin in t1's segment — the narrator's own
    // seam is what splits on it, and this is the case that proves the two differ.
    expect(segmentAtToHit(REAL_AREA_INVISIBLE_STEPS).segments).toHaveLength(1);
    expectEveryConsequenceLogged(REAL_AREA_INVISIBLE_STEPS, r!.receipt, id);
  });

  test("a status with no recorded expiry, and one that expires on the APPLIER's turn, each render their own clause — `until_removed` says nothing at all", () => {
    const toHit: ToHitStep = { op: "to_hit", attacker: "brin", target: "goblin", d20: 14, accuracy: 0, bonus: 0, total: 14, vs: "evasion", defense: 10, result: "hit" };
    const rows = (extra: ResolvedStep[]) => narrateResolution({ steps: [toHit, ...extra], names })!.receipt.slice(1);
    expect(rows([{ op: "status_add", target: "goblin", status: "Slowed" }])).toEqual([{ label: "STATUS", text: "Goblin-3 gains Slowed" }]);
    expect(rows([{ op: "status_add", target: "goblin", status: "Slowed", expiry: { kind: "until_removed" } }])).toEqual([{ label: "STATUS", text: "Goblin-3 gains Slowed" }]);
    // `StatusExpiry.who` is a ROLE, not an id — the step's own `target`/`source` supply the names.
    expect(rows([{ op: "status_add", target: "goblin", status: "Shielded", expiry: { kind: "turn", edge: "start", who: "source" }, source: "cass" }])).toEqual([
      { label: "STATUS", text: "Goblin-3 gains Shielded (until the start of Cass's next turn)" },
    ]);
    // …and with no recorded source there is nobody to name, so the clause degrades rather than
    // printing the literal word "source".
    expect(rows([{ op: "status_add", target: "goblin", status: "Shielded", expiry: { kind: "turn", edge: "start", who: "source" } }])).toEqual([
      { label: "STATUS", text: "Goblin-3 gains Shielded (until the start of the applier's next turn)" },
    ]);
    expect(rows([{ op: "status_add", target: "goblin", status: "Jammed", expiry: { kind: "end_of_round" } }])).toEqual([{ label: "STATUS", text: "Goblin-3 gains Jammed (until the end of the round)" }]);
    expect(rows([{ op: "status_add", target: "goblin", status: "Jammed", expiry: { kind: "scene" } }])).toEqual([{ label: "STATUS", text: "Goblin-3 gains Jammed (for the rest of the scene)" }]);
    expect(rows([{ op: "status_add", target: "goblin", status: "Jammed", expiry: { kind: "save_ends" } }])).toEqual([{ label: "STATUS", text: "Goblin-3 gains Jammed (save ends)" }]);
  });

  test("a `resource_set` whose key this module does not recognise degrades to the RECORDED key and value — the old ledger's own line — instead of a confident wrong sentence", () => {
    const toHit: ToHitStep = { op: "to_hit", attacker: "brin", target: "goblin", d20: 14, accuracy: 0, bonus: 0, total: 14, vs: "evasion", defense: 10, result: "hit" };
    const r = narrateResolution({ steps: [toHit, { op: "resource_set", target: "goblin", key: "overshield", val: 5, prev: 0 }], names });
    expect(r?.receipt.at(-1)).toEqual({ label: "RESOURCE", text: "Goblin-3 overshield → 5" });
  });

  test("a hostile NPC's Loading weapon: `about.weapon` is stripped by the weapon redaction, so the LOADING row says whose weapon it was rather than titling the resource key into nonsense", () => {
    const toHit: ToHitStep = { op: "to_hit", attacker: "goblin", target: "brin", d20: 14, accuracy: 0, bonus: 0, total: 14, vs: "evasion", defense: 10, result: "hit" };
    const about: ResolutionAbout = { actor: "goblin", action: "skirmish", targets: ["brin"] };
    const r = narrateResolution({ steps: [toHit, { op: "resource_set", target: "goblin", key: "loaded:npc:1", val: 0, prev: 0, prevAbsent: true }], about, names });
    expect(r?.receipt.at(-1)).toEqual({ label: "LOADING", text: "Goblin-3's weapon is now unloaded — it must be reloaded before it fires again." });
  });

  test("a Stabilize-style reload (`val: 1`) reads as loaded, not as a second 'now unloaded'", () => {
    const toHit: ToHitStep = { op: "to_hit", attacker: "brin", target: "goblin", d20: 14, accuracy: 0, bonus: 0, total: 14, vs: "evasion", defense: 10, result: "hit" };
    const about: ResolutionAbout = { actor: "brin", weapon: { name: "Hand Cannon" } };
    const r = narrateResolution({ steps: [toHit, { op: "resource_set", target: "brin", key: "loaded:manual:0", val: 1, prev: 0 }], about, names });
    expect(r?.receipt.at(-1)).toEqual({ label: "LOADING", text: "Hand Cannon is loaded." });
  });

  // Inverted in place four times rather than deleted: `save` left the excluded list in 3.1, the
  // cascade in 3.2/3.3b, the displacement/burn group and eleven more in 3.4, and in
  // `narration-ledger-retirement` 3.4 the SHAPE gate itself went. `NARRATED_OPS` is now a
  // compile-time exhaustive table, and a head-less `contest` (a Grapple break) narrates.
  test("the exclusion pin, INVERTED by narration-ledger-retirement 3.4 — nothing declines; a head-less contest narrates as a story line", () => {
    const steps: ResolvedStep[] = [
      { op: "contest", challenger: "brin", defender: "goblin", challengerAxis: "hull", defenderAxis: "hull", challengerRoll: { d20: 10, accuracy: 0, bonus: 0, total: 10 }, defenderRoll: { d20: 8, accuracy: 0, bonus: 0, total: 8 }, winner: "challenger", tie: false },
      { op: "status_remove", target: "goblin", status: "Grappled" },
    ];
    const r = narrateResolution({ steps, about: { actor: "brin", action: "grapple_break" }, names });
    expect(r.story).toBe("Brin breaks free of the grapple — WINS.");
    expect(r.receipt.map((row) => row.label)).toEqual(["CONTEST", "", "", "STATUS"]);
  });

  test("no consequence row ever emits the literal string `undefined`, on any of the five captured shapes", () => {
    const cases: [ResolvedStep[], ResolutionAbout | undefined][] = [
      [REAL_LOCK_ON_LOADING_STEPS, REAL_LOCK_ON_LOADING_ABOUT],
      [REAL_SELF_HEAT_STEPS, REAL_VULTURE_ABOUT],
      [REAL_OVERKILL_HEAT_STEPS, REAL_VULTURE_ABOUT],
      [REAL_GRAPPLE_STEPS, REAL_GRAPPLE_ABOUT],
      [REAL_INVISIBLE_MISS_STEPS, REAL_INVISIBLE_ABOUT],
      [REAL_AREA_INVISIBLE_STEPS, REAL_AREA_INVISIBLE_ABOUT],
      // …and every one of them again with the breadcrumb missing entirely (an old feed entry).
      [REAL_LOCK_ON_LOADING_STEPS, undefined],
      [REAL_INVISIBLE_MISS_STEPS, undefined],
    ];
    for (const [steps, about] of cases) {
      const r = narrateResolution({ steps, kind: "attack", about, names: id });
      expect(r).toBeDefined();
      for (const s of allStrings(r!)) expect(s).not.toContain("undefined");
      expectEveryConsequenceLogged(steps, r!.receipt, id);
    }
  });
});

// ── 2.3: TECH ATTACKS (`decisions/0177`) ─────────────────────────────────────────────────────
//
// A tech attack (INVADE and every system-granted tech attack) rolls d20 + Tech Attack vs the
// target's **E-DEFENSE** and deals no weapon damage; its consequences ride the `heat_delta` /
// `status_add` renderers 2.5 already shipped. **2.3 admitted no new op** — what kept every tech
// attack out was `canNarrate`'s own `vs: "evasion"` gate, which is now gone (see `canNarrate`'s
// doc comment). Two things had to change besides the gate, and both were found by CAPTURING a
// real INVADE rather than constructing one:
//
//  1. **The record carried a WRONG weapon.** `aboutWeaponFor` (`refereeIntent.ts`) ran a tech
//     attack's `intent.weapon` — an ACTION id (`act_invade`) — through `selectWeapon`, which
//     cannot find it in `base.weapons` and fell through to `FALLBACK_WEAPON`. The captured
//     `about` read `{ name: "Unarmed strike", id: "__fallback__" }`, so the story line would have
//     said "Attacker fires the Unarmed strike at Defender" for an attack that fired no weapon.
//     Fixed on the RECORD side (a tech attack now records no `weapon` key at all), per this
//     project's founding rule; the fixtures below are the post-fix capture.
//  2. **The story line needed a verb.** There is no recorded fact naming WHICH tech option fired,
//     so the sentence says what the record supports: `makes a tech attack on <target>`. See
//     `attackClause`'s doc comment for the alternatives and why they were not taken.
//
// Captured off `<world>/feed.jsonl` after driving `lvtt encounter attack atk def --tech --weapon
// act_invade --choice invade_option=fragment_signal` against a real backend (the same fixture
// `cli/proofs/tech-invade.test.ts` proves), pasted verbatim.


/** REAL: the SAME INVADE re-run with `--accuracy 1` — the GM's declared bonus, which lands in `statusAccuracy.intent` and in NO `accuracyContributions` entry. */
const REAL_INVADE_DECLARED_STEPS: ResolvedStep[] = [
  { op: "to_hit", attacker: "atk", target: "def", d20: 10, accuracy: 10, statusAccuracy: { intent: 1, attacker: 0, target: 0 }, bonus: 2, total: 22, vs: "edef", defense: 8, result: "crit" },
  { op: "heat_delta", target: "def", delta: 2 },
  { op: "status_add", target: "def", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "atk", cause: "tech" },
  { op: "status_add", target: "def", status: "Slowed", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "atk", cause: "tech" },
  { op: "resource_delta", target: "atk", key: "attack_ordinal_this_turn", delta: 1 },
];


/** REAL: a plain WEAPON attack fired with `--accuracy 2` — the same `declared` row on the non-tech path, captured in the same run. */
const REAL_DECLARED_WEAPON_STEPS: ResolvedStep[] = [
  { op: "to_hit", attacker: "atk", target: "def", d20: 10, accuracy: 10, statusAccuracy: { intent: 2, attacker: 0, target: 0 }, bonus: 2, total: 22, vs: "evasion", defense: 8, result: "crit" },
  { op: "damage", dtype: "kinetic", dice: [5], sides: 6, bonus: 0, preMitigation: 5, ap: false, armor: 0, resisted: false, final: 5, crit: true, target: "def", source: { kind: "weapon", name: "Unarmed strike", id: "__fallback__" } },
  { op: "hp_delta", target: "def", delta: -5 },
  { op: "resource_delta", target: "atk", key: "attack_ordinal_this_turn", delta: 1 },
];
const REAL_DECLARED_WEAPON_ABOUT: ResolutionAbout = { actor: "atk", action: "skirmish", weapon: { name: "Unarmed strike", id: "__fallback__" }, targets: ["def"] };

const TECH_NAMES: Record<string, string> = { atk: "Attacker", def: "Defender" };
const techNames = (cid: CombatantId) => TECH_NAMES[cid] ?? cid;

describe("narrateResolution — tech attacks (resolution-narration 2.3)", () => {
  test("a REAL INVADE, captured off feed.jsonl: the tech story line, `vs E-Def` on the TO HIT row, and 2.5's HEAT/STATUS renderers carrying the consequences", () => {
    const r = narrateResolution({ steps: REAL_INVADE_STEPS, kind: "attack", about: REAL_INVADE_ABOUT, names: techNames });
    expect(r?.story).toBe("Attacker makes a tech attack on Defender — HIT.");
    expect(r?.outcome).toBe("hit");
    expect(r?.receipt).toEqual([
      { label: "TO HIT", text: "d20 10  + 2 attack bonus   = 12   beats E-Def 8", emphasis: "hit" },
      { label: "HEAT", text: "Defender heat +2" },
      { label: "STATUS", text: "Defender gains Impaired (until the end of its next turn)" },
      { label: "STATUS", text: "Defender gains Slowed (until the end of its next turn)" },
    ]);
    expectAccuracyRowBalances(REAL_INVADE_STEPS[0] as ToHitStep, r!.receipt);
    expectEveryConsequenceLogged(REAL_INVADE_STEPS, r!.receipt, techNames);
    for (const s of allStrings(r!)) expect(s).not.toContain("undefined");
    // No weapon is named ANYWHERE — not in the story line, not in a DAMAGE row (a tech attack
    // rolls no weapon damage), and not off a stale `about.weapon` the record no longer carries.
    expect(r!.receipt.some((row) => row.label === "DAMAGE")).toBe(false);
    expect(r!.story).not.toContain("fires");
  });

  test("a REAL INVADE fired with `--accuracy 1`: the declared bonus is ITEMIZED by name, not summed into a source-less net", () => {
    const r = narrateResolution({ steps: REAL_INVADE_DECLARED_STEPS, kind: "attack", about: REAL_INVADE_ABOUT, names: techNames });
    expect(r?.story).toBe("Attacker makes a tech attack on Defender — CRITICAL HIT.");
    expect(r?.receipt.slice(0, 2)).toEqual([
      { label: "TO HIT", text: "d20 10  + 2 attack bonus  + 10 Accuracy die   = 22   beats E-Def 8", emphasis: "crit" },
      { label: "", text: "1 Accuracy net:  declared +1", sub: true },
    ]);
    expectAccuracyRowBalances(REAL_INVADE_DECLARED_STEPS[0] as ToHitStep, r!.receipt);
    expectEveryConsequenceLogged(REAL_INVADE_DECLARED_STEPS, r!.receipt, techNames);
    // The defect this closes: before 2.3 the row read a bare `1 Accuracy net` — a number with no
    // source, the exact thing `spec.md`'s "every number has a name" rule forbids. There is no
    // `accuracyContributions` entry for it, so the fix had to read `statusAccuracy.intent`.
    expect(REAL_INVADE_DECLARED_STEPS[0] as ToHitStep).not.toHaveProperty("accuracyContributions");
  });

  test("a REAL WEAPON attack fired with `--accuracy 2`: the same `declared` row on the non-tech path", () => {
    const r = narrateResolution({ steps: REAL_DECLARED_WEAPON_STEPS, kind: "attack", about: REAL_DECLARED_WEAPON_ABOUT, names: techNames });
    expect(r?.story).toBe("Attacker fires the Unarmed strike at Defender — CRITICAL HIT, 5 damage.");
    expect(r?.receipt.slice(0, 2)).toEqual([
      { label: "TO HIT", text: "d20 10  + 2 attack bonus  + 10 Accuracy die   = 22   beats Evasion 8", emphasis: "crit" },
      { label: "", text: "2 Accuracy net:  declared +2", sub: true },
    ]);
    expectAccuracyRowBalances(REAL_DECLARED_WEAPON_STEPS[0] as ToHitStep, r!.receipt);
  });

  test("the declared bonus LEADS the itemization, ahead of the modifier contributions and cover", () => {
    // ORDER only. Every field below is a shape this file already pins against a real capture
    // (`statusAccuracy.intent` from the two captures above; `accuracyContributions` + `cover` from
    // `REAL_BOMBARD_STEPS`/`REAL_ACCURATE_STEPS`) — no shape is invented here, they are combined,
    // because no fielded encounter stages a declared bonus, a status and terrain cover at once.
    const toHit: ToHitStep = {
      op: "to_hit", attacker: "atk", target: "def", d20: 11, accuracy: 1, bonus: 0, total: 12, vs: "evasion", defense: 8, result: "hit",
      statusAccuracy: { intent: 2, attacker: -1, target: 1, cover: -1 },
      accuracyContributions: [
        { name: "Impaired", carrier: "atk", side: "attacker", value: -1 },
        { name: "Lock On", carrier: "def", side: "target", value: 1 },
      ],
      cover: "soft",
    };
    const r = narrateResolution({ steps: [toHit], names: techNames });
    expect(r?.receipt[1]).toEqual({ label: "", text: "1 Accuracy net:  declared +2 · Impaired −1 · Lock On +1 · soft cover −1", sub: true });
    expectAccuracyRowBalances(toHit, r!.receipt);
  });

  test("a declared bonus of 0 (the common case — no `--accuracy` flag) names nothing, and a plain tech attack still suppresses the empty row entirely", () => {
    const r = narrateResolution({ steps: REAL_INVADE_STEPS, kind: "attack", about: REAL_INVADE_ABOUT, names: techNames });
    expect(r?.receipt.some((row) => row.text.includes("declared"))).toBe(false);
    expect(r?.receipt.some((row) => /Accuracy net/.test(row.text))).toBe(false);
  });

  test("a tech attack that MISSES: the story line and the TO HIT row, and nothing else (no on-hit clause fired, so nothing else was recorded)", () => {
    const steps: ResolvedStep[] = [
      { op: "to_hit", attacker: "atk", target: "def", d20: 3, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 2, total: 5, vs: "edef", defense: 8, result: "miss" },
      { op: "resource_delta", target: "atk", key: "attack_ordinal_this_turn", delta: 1 },
    ];
    const r = narrateResolution({ steps, kind: "attack", about: REAL_INVADE_ABOUT, names: techNames });
    expect(r?.story).toBe("Attacker makes a tech attack on Defender — MISS.");
    expect(r?.outcome).toBe("miss");
    expect(r?.receipt).toEqual([{ label: "TO HIT", text: "d20 3  + 2 attack bonus   = 5   short of E-Def 8", emphasis: "miss" }]);
  });

  test("an OLD feed entry whose tech attack still carries the pre-2.3 bogus `about.weapon` reads as a tech attack anyway — the verb is keyed on the recorded `vs`, not on the breadcrumb", () => {
    const stale: ResolutionAbout = { actor: "atk", action: "quick_tech", weapon: { name: "Unarmed strike", id: "__fallback__" }, targets: ["def"] };
    const r = narrateResolution({ steps: REAL_INVADE_STEPS, kind: "attack", about: stale, names: techNames });
    expect(r?.story).toBe("Attacker makes a tech attack on Defender — HIT.");
    expect(r?.story).not.toContain("Unarmed strike");
  });

  test("INVERTED by 3.4 — `t_hacker:1`'s on-hit push branch narrates: the tech attack's own rows, then the DISPLACED row for its `forced_move`", () => {
    const steps: ResolvedStep[] = [
      ...REAL_INVADE_STEPS.slice(0, 2),
      { op: "forced_move", target: "def", from: { grid: "square", x: 5, y: 0 }, to: { grid: "square", x: 8, y: 0 }, distance: 3 },
    ];
    const r = narrateResolution({ steps, about: REAL_INVADE_ABOUT, names: techNames });
    expect(r?.story).toBe("Attacker makes a tech attack on Defender — HIT.");
    expect(r?.receipt.at(-1)).toEqual({ label: "DISPLACED", text: "Defender is moved 3 spaces, (5, 0) → (8, 0)." });
    expectEveryConsequenceLogged(steps, r!.receipt, techNames);
  });
});

// ── SAVES (resolution-narration 3.1) ────────────────────────────────────────────────────────
//
// **Every fixture in this block is CAPTURED, copied verbatim out of `<world>/feed.jsonl` after
// driving the attack through the real CLI against a real backend** — the discipline this
// project's FIXTURE REALISM Gotcha exists to enforce, and it paid here twice before a line of
// renderer was written:
//
//  1. **A real `mw_concussion_missiles` shot does NOT narrate after 3.1, and the tracker
//     expected it to.** The weapon's compendium `tg_knockback val:2` tag rides `TAG_KNOCKBACK`
//     (`effects/seedEntries.ts`), whose on-hit clause emits a `forced_move` — an op in the
//     unscoped displacement group, not in `save`'s. `REAL_CONCUSSION_STEPS` (`narrate.fixtures.ts`) is that
//     capture, and it is pinned as a REFUSAL so the day displacement is admitted this test says
//     so out loud. The narrating fixtures here come from `cli/proofs/pilot-combat-effects.test.ts`'s
//     cast instead: a talent's on-hit Hull save on a mech with no weapon equipped, so no weapon
//     tag rides along.
//  2. **A save-only resolution's record was measured rather than assumed.** The tracker recorded
//     that the non-attack rider builders omit `about` entirely; a real HEX Charges activation
//     (`REAL_HEX_SAVE_ONLY_STEPS`, the same `resolveActivate` `for_each` + `force_save` path
//     `pg_frag_grenades` uses) carries `about.actor` AND `about.action` — but `action` is the raw
//     composite affordance id, there is no `about.weapon`, and the damage steps carry no `source`
//     at all. So it keeps declining, pinned below, and `NARRATED_OPS`' doc comment names the
//     additive record change that would open it.
//
// All four recorded save branches are here, each off its own capture: a rolled FAIL, a rolled
// PASS carrying a real `accuracyContributions` entry (Impaired's `saveCheckBonus: -1`), a
// CONCEDED save (`--choice concede_save:def=concede`), and an AUTO-FAILED one (a Stunned target
// on a HULL save). The developer's "a player must never wonder whether X fired" rule is what
// makes the PASS face load-bearing: it lands nothing, so without the row the receipt would show
// no trace a save was forced at all.

/** `cli/proofs/pilot-combat-effects.test.ts`'s breadcrumb — a real unarmed strike, so `__fallback__` here is the honest record, not 2.3's bogus tech-attack weapon. */
const REAL_TALENT_SAVE_ABOUT: ResolutionAbout = { actor: "atk", action: "skirmish", weapon: { name: "Unarmed strike", id: "__fallback__" }, targets: ["def"] };

/** A1 — the talent's on-hit Hull save FAILS and its `on_fail` branch lands Impaired. */
const REAL_TALENT_SAVE_FAIL_STEPS: ResolvedStep[] = [
  { op: "to_hit", attacker: "atk", target: "def", d20: 10, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 6, total: 16, vs: "evasion", defense: 8, result: "hit" },
  { op: "damage", dtype: "kinetic", dice: [3], sides: 6, bonus: 0, preMitigation: 3, ap: false, armor: 0, resisted: false, final: 3, crit: false, target: "def", source: { kind: "weapon", name: "Unarmed strike", id: "__fallback__" } },
  { op: "hp_delta", target: "def", delta: -3 },
  { op: "save", actor: "def", against: "hull", d20: 1, accuracy: 0, bonus: 0, total: 1, dc: 16, result: "fail" },
  { op: "status_add", target: "def", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "atk" },
  { op: "resource_delta", target: "atk", key: "attack_ordinal_this_turn", delta: 1 },
];

/** The same cast, the defender pre-declaring `--choice concede_save:def=concede` (RAW Core p.13). `d20: 0`/`total: 0` are placeholders for a draw that never happened. */
const REAL_CONCEDED_SAVE_STEPS: ResolvedStep[] = [
  ...REAL_TALENT_SAVE_FAIL_STEPS.slice(0, 3),
  { op: "save", actor: "def", against: "hull", d20: 0, accuracy: 0, bonus: 0, total: 0, dc: 16, result: "fail", conceded: true },
  ...REAL_TALENT_SAVE_FAIL_STEPS.slice(4),
];

/** The same cast with the defender Stunned — a HULL save it auto-fails (RAW Core p.78). Note the `evasionCap` Stunned also puts on the to-hit, captured in the same run. */
const REAL_AUTOFAIL_SAVE_STEPS: ResolvedStep[] = [
  { op: "to_hit", attacker: "atk", target: "def", d20: 10, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 6, total: 16, vs: "evasion", defense: 5, evasionCap: 5, result: "hit" },
  ...REAL_TALENT_SAVE_FAIL_STEPS.slice(1, 3),
  { op: "save", actor: "def", against: "hull", d20: 0, accuracy: 0, bonus: 0, total: 0, dc: 16, result: "fail", autoFailed: true },
  { op: "resource_delta", target: "atk", key: "attack_ordinal_this_turn", delta: 1 },
];

/** A REAL save-only activation (`cli/proofs/hex-charges.test.ts`) — two caught grunts, two saves, no `to_hit` anywhere. */
const REAL_HEX_ABOUT: ResolutionAbout = { actor: "atk", action: "ms_pattern_b_hex_charges:0" };
const REAL_HEX_SAVE_ONLY_STEPS: ResolvedStep[] = [
  { op: "save", actor: "e1", against: "agility", d20: 1, accuracy: 0, bonus: 1, total: 2, dc: 13, result: "fail" },
  { op: "damage", dtype: "explosive", dice: [6], bonus: 0, preMitigation: 6, ap: false, armor: 0, resisted: false, final: 6, target: "e1", crit: false },
  { op: "hp_delta", target: "e1", delta: -6 },
  { op: "save", actor: "e2", against: "agility", d20: 1, accuracy: 0, bonus: 1, total: 2, dc: 13, result: "fail" },
  { op: "damage", dtype: "explosive", dice: [6], bonus: 0, preMitigation: 6, ap: false, armor: 0, resisted: false, final: 6, target: "e2", crit: false },
  { op: "hp_delta", target: "e2", delta: -6 },
];

const saveNames = (id: CombatantId) => ({ atk: "Attacker", def: "Defender", e1: "Grunt 1", e2: "Grunt 2" })[id] ?? id;

/**
 * **The SAVE row must not contradict itself: its itemized bits have to SUM to the net it
 * announces, and that net has to be the sum of the step's own recorded contributions.** The save
 * analogue of {@link expectAccuracyRowBalances}, and it is a genuinely different claim rather than
 * a copy: the to-hit arm reads its net from a recorded `statusAccuracy` aggregate, while a save
 * records NO aggregate at all — `SaveStep`'s doc comment states that a save's net count *is* the
 * fold's `saveCheckBonus`, so the sum of `accuracyContributions` is the only net there is, and an
 * exact-text golden pinning a wrong number would stay green forever.
 *
 * It also asserts the row does NOT restate {@link SaveStep.accuracy} as the net — that field is
 * the rolled d6 MAGNITUDE, a different number in the same row, and conflating the two is the
 * exact "counts and dice are different words" confusion this project exists to end.
 */
function expectSaveRowBalances(steps: readonly ResolvedStep[], receipt: readonly { label: string; text: string; sub?: boolean }[]): void {
  const saves = steps.filter((s): s is Extract<ResolvedStep, { op: "save" }> => s.op === "save");
  const saveRows = receipt.filter((r) => r.label === "SAVE");
  expect({ rows: saveRows.length, steps: saves.length }).toEqual({ rows: saves.length, steps: saves.length });
  for (const step of saves) {
    const i = receipt.findIndex((r) => r.label === "SAVE" && r.text.startsWith(`${saveNames(step.actor)} `));
    expect({ actor: step.actor, found: i >= 0 }).toEqual({ actor: step.actor, found: true });
    const sub = receipt[i + 1];
    const contributions = step.accuracyContributions ?? [];
    if (contributions.length === 0) {
      // No contributions ⇒ no provenance sub-row at all (there is no "0 net" noise to suppress).
      expect(sub === undefined || sub.sub !== true || !/net(:|$)/.test(sub.text)).toBe(true);
      continue;
    }
    const net = contributions.reduce((acc, c) => acc + c.value, 0);
    const [head, list] = sub!.text.split(":  ");
    expect(head).toBe(`${Math.abs(net)} ${net >= 0 ? "Accuracy" : "Difficulty"} net`);
    const bits = list!.split(" · ");
    const sum = bits.reduce((acc, bit) => {
      const m = /([+−])(\d+)(?: via .+)?$/.exec(bit);
      if (!m) throw new Error(`save bit carries no signed value: ${JSON.stringify(bit)}`);
      return acc + (m[1] === "+" ? 1 : -1) * Number(m[2]);
    }, 0);
    expect({ itemizationSum: sum, bits: bits.length }).toEqual({ itemizationSum: net, bits: bits.length });
    // The COUNT net and the rolled MAGNITUDE are different numbers that must not be conflated.
    if (step.accuracy !== net) expect(head).not.toBe(`${Math.abs(step.accuracy)} ${step.accuracy >= 0 ? "Accuracy" : "Difficulty"} net`);
  }
}

describe("saves (resolution-narration 3.1)", () => {
  test("a failed on-hit save: the SAVE row says it was rolled and lost, and the STATUS row it landed follows it in recorded order", () => {
    const r = narrateResolution({ steps: REAL_TALENT_SAVE_FAIL_STEPS, kind: "attack", about: REAL_TALENT_SAVE_ABOUT, names: saveNames });
    expect(r?.story).toBe("Attacker fires the Unarmed strike at Defender — HIT, 3 damage.");
    expect(r?.receipt).toEqual([
      { label: "TO HIT", text: "d20 10  + 6 attack bonus   = 16   beats Evasion 8", emphasis: "hit" },
      { label: "DAMAGE", text: "Unarmed strike   1d6 kinetic   [3]  = 3", sub: false },
      { label: "ARMOR", text: "Defender armor 0" },
      { label: "RESULT", text: "Defender takes 3 damage." },
      { label: "SAVE", text: "Defender Hull save   d20 1   = 1   short of DC 16 — FAIL", emphasis: "fail" },
      { label: "STATUS", text: "Defender gains Impaired (until the end of its next turn)" },
    ]);
    expectSaveRowBalances(REAL_TALENT_SAVE_FAIL_STEPS, r!.receipt);
    expectEveryConsequenceLogged(REAL_TALENT_SAVE_FAIL_STEPS, r!.receipt, saveNames);
  });

  // THE FACE THE DEVELOPER'S RULE IS ABOUT: a passed save lands nothing at all, so the SAVE row
  // is the only thing standing between the player and "did that save even happen?".
  test("a PASSED on-hit save still reports — the row says it was rolled and won, and nothing follows it because nothing landed", () => {
    const r = narrateResolution({ steps: REAL_TALENT_SAVE_PASS_STEPS, kind: "attack", about: REAL_TALENT_SAVE_ABOUT, names: saveNames });
    expect(r?.receipt).toEqual([
      { label: "TO HIT", text: "d20 1  + 6 attack bonus  + 2 Accuracy die   = 9   beats Evasion 8", emphasis: "hit" },
      { label: "", text: "1 Accuracy net:  Predators Instinct +1", sub: true },
      { label: "DAMAGE", text: "Unarmed strike   1d6 kinetic   [4]  = 4", sub: false },
      { label: "ARMOR", text: "Defender armor 0" },
      { label: "RESULT", text: "Defender takes 4 damage." },
      { label: "SAVE", text: "Defender Hull save   d20 20  − 1 Difficulty die   = 19   beats DC 16 — PASS", emphasis: "pass" },
      { label: "", text: "1 Difficulty net:  Impaired −1", sub: true },
    ]);
    expectSaveRowBalances(REAL_TALENT_SAVE_PASS_STEPS, r!.receipt);
    expectAccuracyRowBalances(REAL_TALENT_SAVE_PASS_STEPS[0] as ToHitStep, r!.receipt);
  });

  // The two axes in that capture carry DIFFERENT provenance and must not be read off each other:
  // the attack rolled at +1 from a core bonus, the save at −1 from Impaired.
  test("the save's provenance is its OWN axis — the attack's accuracy row and the save's never share a source", () => {
    const r = narrateResolution({ steps: REAL_TALENT_SAVE_PASS_STEPS, kind: "attack", about: REAL_TALENT_SAVE_ABOUT, names: saveNames });
    const subs = r!.receipt.filter((row) => row.sub === true && /net:/.test(row.text)).map((row) => row.text);
    expect(subs).toEqual(["1 Accuracy net:  Predators Instinct +1", "1 Difficulty net:  Impaired −1"]);
  });

  // The COUNT (−1) and the rolled MAGNITUDE (−1 here, but a d6 face in general) are separate
  // numbers in the same row — the spec's "counts and dice are different words" rule.
  test("the rolled Difficulty die and the Difficulty COUNT are printed as two different clauses", () => {
    const steps: ResolvedStep[] = [
      ...REAL_TALENT_SAVE_PASS_STEPS.slice(0, 3),
      { op: "save", actor: "def", against: "hull", d20: 10, accuracy: -4, accuracyContributions: [{ name: "Impaired", carrier: "def", value: -1 }], bonus: 10, total: 16, dc: 13, result: "pass" },
    ];
    const r = narrateResolution({ steps, kind: "attack", about: REAL_TALENT_SAVE_ABOUT, names: saveNames });
    expect(r?.receipt.at(-2)).toEqual({ label: "SAVE", text: "Defender Hull save   d20 10  + 10 bonus  − 4 Difficulty die   = 16   beats DC 13 — PASS", emphasis: "pass" });
    expect(r?.receipt.at(-1)).toEqual({ label: "", text: "1 Difficulty net:  Impaired −1", sub: true });
    expectSaveRowBalances(steps, r!.receipt);
  });

  test("a CONCEDED save says why there is no die rather than printing the recorded `d20 0` placeholder", () => {
    const r = narrateResolution({ steps: REAL_CONCEDED_SAVE_STEPS, kind: "attack", about: REAL_TALENT_SAVE_ABOUT, names: saveNames });
    expect(r?.receipt.at(-2)).toEqual({ label: "SAVE", text: "Defender Hull save   conceded, no roll   DC 16 — FAIL", emphasis: "fail" });
    expect(r?.receipt.some((row) => row.text.includes("d20 0"))).toBe(false);
    // The conceded save's `on_fail` branch still runs, so its status row still follows it.
    expect(r?.receipt.at(-1)?.label).toBe("STATUS");
    expectSaveRowBalances(REAL_CONCEDED_SAVE_STEPS, r!.receipt);
  });

  test("an AUTO-FAILED save reads as a skip-roll, and its cause is NOT named (the record carries the skip, never the Stunned status behind it)", () => {
    const r = narrateResolution({ steps: REAL_AUTOFAIL_SAVE_STEPS, kind: "attack", about: REAL_TALENT_SAVE_ABOUT, names: saveNames });
    expect(r?.receipt.at(-1)).toEqual({ label: "SAVE", text: "Defender Hull save   auto-failed, no roll   DC 16 — FAIL", emphasis: "fail" });
    expect(r?.receipt.some((row) => row.text.includes("d20 0"))).toBe(false);
    // Stunned IS named on the TO HIT row — but off `evasionCap`, a recorded field, not inferred.
    expect(r?.receipt[0]?.text).toBe("d20 10  + 6 attack bonus   = 16   beats Evasion 5 (capped at 5 — Stunned)");
    expect(r?.receipt.at(-1)?.text).not.toContain("Stunned");
  });

  test("INVERTED by 3.4, measured — a real `mw_concussion_missiles` shot NARRATES: its `tg_knockback` `forced_move` is the DISPLACED row", () => {
    // 3.1 pinned this same capture as a REFUSAL, because `tg_knockback`'s on-hit clause emits a
    // `forced_move` in the then-unscoped displacement group. 3.4 admitted that group with
    // `forcedMoveRow`, so the refusal is inverted in place rather than deleted — the shape stays
    // pinned where a reader of this project's history looks for it. Re-captured off a real
    // backend on 2026-09-17 (`cli/proofs/concussion-missiles.test.ts`'s cast) before the inversion:
    // the recorded step list is byte-for-byte the one below.
    expect(REAL_CONCUSSION_STEPS.some((s) => s.op === "forced_move")).toBe(true);
    const r = narrateResolution({ steps: REAL_CONCUSSION_STEPS, about: REAL_CONCUSSION_ABOUT, names: saveNames });
    expect(r?.story).toBe("Attacker fires the Concussion Missiles at Defender — HIT, 2 damage.");
    expect(r?.receipt).toEqual([
      { label: "TO HIT", text: "d20 10  + 6 attack bonus   = 16   beats Evasion 8", emphasis: "hit" },
      { label: "DAMAGE", text: "Concussion Missiles   1d3 explosive   [2]  = 2", sub: false },
      { label: "ARMOR", text: "Defender armor 0" },
      { label: "RESULT", text: "Defender takes 2 damage." },
      { label: "SAVE", text: "Defender Hull save   d20 1   = 1   short of DC 16 — FAIL", emphasis: "fail" },
      { label: "STATUS", text: "Defender gains Impaired (until the end of its next turn)" },
      { label: "DISPLACED", text: "Defender is moved 2 spaces, (3, 0) → (5, 0)." },
    ]);
    expectSaveRowBalances(REAL_CONCUSSION_STEPS, r!.receipt);
    expectEveryConsequenceLogged(REAL_CONCUSSION_STEPS, r!.receipt, saveNames);
    // The displacement is a RECEIPT row, not a story clause: `cascadeClause`'s rule (3.2) puts a
    // second clause on the sentence only for a change in the target's STANDING in the fight
    // (destroyed / structure / stress / a shrugged-off structure loss). Being pushed two spaces
    // is not one, so the sentence is unchanged from what it would say with no knockback at all.
    expect(r?.story).not.toContain("moved");
  });

  // INVERTED by `narration-ledger-retirement` 3.4: this was "a SAVE-ONLY resolution declines on
  // the SHAPE gate". This capture predates Phase 2, so its breadcrumb names the item only as a raw
  // affordance id and its damage carries no source; it narrates anyway, without inventing a name.
  // The Phase 2 record of the same throw (`headless.fixtures.ts` `hex_charges_throw`) names both.
  test("a SAVE-ONLY resolution recorded before about.item existed narrates without titling its raw affordance id", () => {
    const r = narrateResolution({ steps: REAL_HEX_SAVE_ONLY_STEPS, about: REAL_HEX_ABOUT, names: saveNames });
    expect(REAL_HEX_ABOUT.item).toBeUndefined();
    expect(r.story).not.toContain("Hex");
    expect(r.story).toMatch(/ uses an ability — .* FAIL/);
    expect(r.receipt.filter((row) => row.label === "SAVE")).toHaveLength(2);
    expect(r.receipt.filter((row) => row.label === "RESULT")).toHaveLength(2);
  });

  // INVERTED by `narration-ledger-retirement` 3.4: this shape declined. It narrates now, though no
  // `save_ends` re-save reaches the feed today (the turn-edge tick carries no broadcast rider; see
  // `headless.fixtures.ts`), so this synthetic list, with no breadcrumb, is its only pin.
  test("a `save_ends`-shaped save-only list narrates: the verdict in the story, the SAVE and STATUS rows in the receipt", () => {
    const steps: ResolvedStep[] = [
      { op: "save", actor: "def", against: "hull", d20: 14, accuracy: 0, bonus: 0, total: 14, dc: 10, result: "pass" },
      { op: "status_remove", target: "def", status: "Jammed" },
    ];
    const narrated = narrateResolution({ steps, kind: "save_ends", names: saveNames });
    expect(narrated.story).toBe("Save ends — PASS.");
    expect(narrated.receipt.map((row) => row.label)).toEqual(["SAVE", "STATUS"]);
    // …while the `save ends` EXPIRY word on a status the narrator DOES render is unaffected —
    // it reads off `expiryClause`, a different renderer, and has since 2.5.
    const landed: ResolvedStep[] = [
      { op: "to_hit", attacker: "atk", target: "def", d20: 14, accuracy: 0, bonus: 0, total: 14, vs: "evasion", defense: 10, result: "hit" },
      { op: "status_add", target: "def", status: "Jammed", expiry: { kind: "save_ends" } },
    ];
    const r = narrateResolution({ steps: landed, about: REAL_TALENT_SAVE_ABOUT, names: saveNames });
    expect(r?.receipt.at(-1)).toEqual({ label: "STATUS", text: "Defender gains Jammed (save ends)" });
  });

  test("no save row ever emits the literal string `undefined`, on any of the four captured branches, with and without a breadcrumb", () => {
    const cases: ResolvedStep[][] = [REAL_TALENT_SAVE_FAIL_STEPS, REAL_TALENT_SAVE_PASS_STEPS, REAL_CONCEDED_SAVE_STEPS, REAL_AUTOFAIL_SAVE_STEPS];
    for (const steps of cases) {
      for (const about of [REAL_TALENT_SAVE_ABOUT, undefined]) {
        const r = narrateResolution({ steps, kind: "attack", about, names: saveNames });
        expect(r).toBeDefined();
        for (const s of allStrings(r!)) expect(s).not.toContain("undefined");
      }
    }
  });
});

// ── 3.2 + 3.3b: THE STRUCTURE / STRESS CASCADE (`decisions/0177`) ────────────────────────────
//
// The last of the six decline families the DECLINE TABLE measured, and the widest: eight ops
// admitted at once — `structure_delta`, `stress_delta`, `table_check`, `ai_cascade_check`,
// `destroy`, `destroy_item`, `affordance_use_set`, `intercept` — plus a row for the POSITIVE
// `hp_delta` half that had never had one. They go in together because "Goblin-3 loses a
// structure; on the structure table it rolls…" and the `PAINT JOB` row are the same paragraph.
//
// **EVERY fixture this section reads is a REAL capture** (they live in `narrate.fixtures.ts`, shared with the map's beat compiler), per this file's own standing rule and the tracker's
// FIXTURE REALISM Gotcha. The first four were copied verbatim out of `<world>/feed.jsonl` after
// driving the attacks through the real CLI against a real backend (an Everest at 1 HP taking a
// structuring hit; the same hit again escalating System Trauma to a Direct Hit that killed it; a
// System Trauma that destroyed a real frozen system on a mech carrying a `tg_ai` NHP; and a
// Vulture DMR fired at the heat cap, whose `tg_heat_self` 1 pushes its own WIELDER over the cap
// into the Overheating table). The three Custom Paint Job branches were copied off the BROADCAST
// a narrator actually reads, out of `backend/src/customPaintJobInterceptRoundtrip.integration.
// test.ts`'s own three scenarios, captured when the CLI could not yet reach the interception
// window (`encounter add` spawned without an overlay, so the frozen cap the window gates on was
// absent). Since `cli-spawn-overlay-threading` it can: `cli/proofs/custom-paint-job.test.ts`
// drives the window and asserts the `intercept` step at the CLI tier.
//
// **Two things a constructed fixture would have got wrong and these did not.** (1) A surviving
// structure check emits a POSITIVE `hp_delta` — the RAW "your HP resets to full" step — between
// the table row and the excess damage, which rendered nothing at all before 3.2. (2) The
// interception's charge spend is an `affordance_use_set` on the per-affordance ledger
// (`decisions/0176`), NOT the `resource_set` an older reading of the sequence assumed.

const cNames: Record<string, string> = { atk: "Attacker", def: "Defender", A: "Attacker", B: "Fire Horse" };
const cName = (id: CombatantId) => cNames[id] ?? id;

const REAL_VULTURE_CASCADE_ABOUT: ResolutionAbout = { actor: "atk", action: "skirmish", weapon: { name: "Vulture DMR", id: "mw_vulture_dmr" }, targets: ["def"] };

const CPJ_ABOUT: ResolutionAbout = { actor: "A", action: "skirmish", weapon: { name: "Unarmed strike", id: "__fallback__" }, targets: ["B"] };

describe("narrateResolution — the structure/stress cascade (resolution-narration 3.2 + 3.3b)", () => {
  test("REAL capture: a structuring hit — the point taken, the Structure Damage table, the row's status, and the RAW full-HP reset", () => {
    const r = narrateResolution({ steps: REAL_STRUCTURING_HIT_STEPS, about: REAL_UNARMED_ABOUT, names: cName });
    expect(r?.story).toBe("Attacker fires the Unarmed strike at Defender — HIT, 4 damage. Defender loses 1 structure point.");
    expect(r?.receipt).toEqual([
      { label: "TO HIT", text: "d20 15  + 1 attack bonus   = 16   beats Evasion 8", emphasis: "hit" },
      { label: "DAMAGE", text: "Unarmed strike   1d6 kinetic   [4]  = 4", sub: false },
      { label: "ARMOR", text: "Defender armor 0" },
      { label: "RESULT", text: "Defender takes 4 damage." },
      { label: "STRUCTURE", text: "Defender takes 1 structure damage." },
      { label: "STRUCTURE", text: "Defender — Structure Damage   1d6 [6]   3 structure left   → Glancing Blow" },
      { label: "STATUS", text: "Defender gains Impaired (until the end of its next turn)" },
      { label: "HP", text: "Defender regains 11 HP." },
    ]);
    expectEveryConsequenceLogged(REAL_STRUCTURING_HIT_STEPS, r!.receipt, cName);
  });

  test("REAL capture: System Trauma with nothing valid to destroy escalates to a Direct Hit, the HULL check fails, and the mech dies — the story line says so", () => {
    const r = narrateResolution({ steps: REAL_DESTRUCTION_STEPS, about: REAL_UNARMED_ABOUT, names: cName });
    expect(r?.story).toBe("Attacker fires the Unarmed strike at Defender — HIT, 4 damage. Defender is destroyed.");
    expect(r?.receipt).toEqual([
      { label: "TO HIT", text: "d20 15  + 1 attack bonus   = 16   beats Evasion 8", emphasis: "hit" },
      { label: "DAMAGE", text: "Unarmed strike   1d6 kinetic   [4]  = 4", sub: false },
      { label: "ARMOR", text: "Defender armor 0" },
      // The mech had 1 HP left, so only 1 point of the 4 rolled ever landed on the HP track. The
      // story line reports the DAMAGE (what the weapon dealt); this row reports the HP taken.
      { label: "RESULT", text: "Defender takes 1 damage." },
      { label: "STRUCTURE", text: "Defender takes 1 structure damage." },
      { label: "STRUCTURE", text: "Defender — Structure Damage   2d6 [3] [5]   lowest 3, 2 structure left   → System Trauma" },
      { label: "SAVE", text: "Defender Hull save   d20 4   = 4   short of DC 11 — FAIL", emphasis: "fail" },
      { label: "DESTROYED", text: "Defender is destroyed." },
    ]);
    expectEveryConsequenceLogged(REAL_DESTRUCTION_STEPS, r!.receipt, cName);
  });

  test("REAL capture: System Trauma destroys a frozen system, and the AI-tag cascade check rides the same structure check", () => {
    const r = narrateResolution({ steps: REAL_SYSTEM_TRAUMA_STEPS, about: REAL_UNARMED_ABOUT, names: cName });
    expect(r?.story).toBe("Attacker fires the Unarmed strike at Defender — HIT, 4 damage. Defender loses 1 structure point.");
    expect(r?.receipt).toEqual([
      { label: "TO HIT", text: "d20 15  + 1 attack bonus   = 16   beats Evasion 8", emphasis: "hit" },
      { label: "DAMAGE", text: "Unarmed strike   1d6 kinetic   [4]  = 4", sub: false },
      { label: "ARMOR", text: "Defender armor 0" },
      { label: "RESULT", text: "Defender takes 4 damage." },
      { label: "STRUCTURE", text: "Defender takes 1 structure damage." },
      { label: "STRUCTURE", text: "Defender — Structure Damage   1d6 [3]   3 structure left   → System Trauma" },
      // The destroyed item is named by its KIND and its recorded key — there is no display name on
      // the record. The engine's own advisory warning (`System Trauma: system "…" destroyed.`)
      // carries the name and prints beside the receipt on both surfaces.
      { label: "DESTROYED", text: "Defender loses a system (system:0)." },
      { label: "CASCADE", text: "Defender AI cascade check   d20 1   — the NHP cascades." },
      { label: "STATUS", text: "Defender gains Cascading" },
      { label: "HP", text: "Defender regains 11 HP." },
    ]);
    expectEveryConsequenceLogged(REAL_SYSTEM_TRAUMA_STEPS, r!.receipt, cName);
  });

  test("REAL capture: a `tg_heat_self` weapon fired at the heat cap overheats its OWN WIELDER — the cascade rows name the attacker, and no clause lands on the story line", () => {
    const r = narrateResolution({ steps: REAL_OVERHEAT_CASCADE_STEPS, about: REAL_VULTURE_CASCADE_ABOUT, names: cName });
    // The story line's subject is the attack's TARGET, and nothing happened to the Defender's
    // standing — so the sentence ends at the outcome even though the receipt has a whole stress
    // cascade in it. Scoping the clause to the story's own target is what keeps this right.
    expect(r?.story).toBe("Attacker fires the Vulture DMR at Defender — HIT, 5 damage.");
    expect(r?.receipt).toEqual([
      { label: "TO HIT", text: "d20 15  + 1 attack bonus  + 3 Accuracy die   = 19   beats Evasion 8", emphasis: "hit" },
      { label: "", text: "1 Accuracy net:  Accurate +1", sub: true },
      { label: "DAMAGE", text: "Vulture DMR   1d6+1 kinetic   [4] + 1  = 5", sub: false },
      { label: "ARMOR", text: "Defender armor 0" },
      { label: "RESULT", text: "Defender takes 5 damage." },
      { label: "STRESS", text: "Attacker takes 1 stress damage." },
      { label: "STRESS", text: "Attacker — Overheating   1d6 [6]   3 stress left   → Emergency Shunt" },
      { label: "STATUS", text: "Attacker gains Impaired (until the end of its next turn)" },
      { label: "HEAT", text: "Attacker heat −6" },
      { label: "HEAT", text: "Attacker heat +1" },
    ]);
    expectAccuracyRowBalances(REAL_OVERHEAT_CASCADE_STEPS[0] as ToHitStep, r!.receipt);
    expectEveryConsequenceLogged(REAL_OVERHEAT_CASCADE_STEPS, r!.receipt, cName);
  });

  // ── the developer's completion bar: Custom Paint Job, all three branches ───────────────────

  test("REAL broadcast capture — CUSTOM PAINT JOB, SUCCESS: the charge, the d6, the verdict, and both things the interception gave back", () => {
    const r = narrateResolution({ steps: REAL_CPJ_SUCCESS_STEPS, about: CPJ_ABOUT, names: cName });
    expect(r?.story).toBe("Attacker fires the Unarmed strike at Fire Horse — HIT, 4 damage. Custom Paint Job shrugs off the structure loss.");
    expect(r?.receipt).toEqual([
      { label: "TO HIT", text: "d20 8   = 8   beats Evasion 1", emphasis: "hit" },
      { label: "DAMAGE", text: "Unarmed strike   1d6 kinetic   [4]  = 4", sub: false },
      { label: "ARMOR", text: "Fire Horse armor 0" },
      { label: "RESULT", text: "Fire Horse takes 3 damage." },
      { label: "STRUCTURE", text: "Fire Horse takes 1 structure damage." },
      { label: "PAINT JOB", text: "Custom Paint Job   charge spent, d6 rolls 6 (needs 6)   → hit ignored", emphasis: "pass" },
      { label: "HP", text: "Fire Horse regains 1 HP." },
      { label: "STRUCTURE", text: "Fire Horse gets 1 structure back." },
    ]);
    // The charge spend is INSIDE the PAINT JOB row, not a second `CHARGE` row beside it.
    expect(r!.receipt.some((row) => row.label === "CHARGE")).toBe(false);
    expectEveryConsequenceLogged(REAL_CPJ_SUCCESS_STEPS, r!.receipt, cName);
  });

  test("REAL broadcast capture — CUSTOM PAINT JOB, FAILED ROLL: the charge burns anyway and the cascade runs on into the table", () => {
    const r = narrateResolution({ steps: REAL_CPJ_FAILED_STEPS, about: CPJ_ABOUT, names: cName });
    expect(r?.story).toBe("Attacker fires the Unarmed strike at Fire Horse — HIT, 4 damage. Fire Horse loses 1 structure point.");
    expect(r?.receipt).toEqual([
      { label: "TO HIT", text: "d20 8   = 8   beats Evasion 1", emphasis: "hit" },
      { label: "DAMAGE", text: "Unarmed strike   1d6 kinetic   [4]  = 4", sub: false },
      { label: "ARMOR", text: "Fire Horse armor 0" },
      { label: "RESULT", text: "Fire Horse takes 4 damage." },
      { label: "STRUCTURE", text: "Fire Horse takes 1 structure damage." },
      { label: "PAINT JOB", text: "Custom Paint Job   charge spent, d6 rolls 3 (needs 6)   → no effect, structure damage stands", emphasis: "fail" },
      { label: "STRUCTURE", text: "Fire Horse — Structure Damage   1d6 [5]   2 structure left   → Glancing Blow" },
      { label: "STATUS", text: "Fire Horse gains Impaired (until the end of its next turn)" },
      { label: "HP", text: "Fire Horse regains 3 HP." },
    ]);
    expectEveryConsequenceLogged(REAL_CPJ_FAILED_STEPS, r!.receipt, cName);
  });

  test("REAL broadcast capture — CUSTOM PAINT JOB, DECLINED: `offered, declined`, no die, no charge", () => {
    const r = narrateResolution({ steps: REAL_CPJ_DECLINED_STEPS, about: CPJ_ABOUT, names: cName });
    expect(r?.story).toBe("Attacker fires the Unarmed strike at Fire Horse — HIT, 4 damage. Fire Horse loses 1 structure point.");
    expect(r?.receipt).toEqual([
      { label: "TO HIT", text: "d20 8   = 8   beats Evasion 1", emphasis: "hit" },
      { label: "DAMAGE", text: "Unarmed strike   1d6 kinetic   [4]  = 4", sub: false },
      { label: "ARMOR", text: "Fire Horse armor 0" },
      { label: "RESULT", text: "Fire Horse takes 4 damage." },
      { label: "STRUCTURE", text: "Fire Horse takes 1 structure damage." },
      { label: "PAINT JOB", text: "Custom Paint Job   offered, declined" },
      { label: "STRUCTURE", text: "Fire Horse — Structure Damage   1d6 [3]   2 structure left   → System Trauma" },
      { label: "DESTROYED", text: "Fire Horse loses a system (system:1)." },
      { label: "HP", text: "Fire Horse regains 3 HP." },
    ]);
    expectEveryConsequenceLogged(REAL_CPJ_DECLINED_STEPS, r!.receipt, cName);
  });

  test("the three Custom Paint Job branches differ ONLY where the record differs — same rows either side of the PAINT JOB row's own clause", () => {
    const rowsOf = (steps: ResolvedStep[]) => narrateResolution({ steps, about: CPJ_ABOUT, names: cName })!.receipt;
    const paint = (steps: ResolvedStep[]) => rowsOf(steps).find((r) => r.label === "PAINT JOB")!.text;
    expect(paint(REAL_CPJ_SUCCESS_STEPS)).toContain("charge spent");
    expect(paint(REAL_CPJ_FAILED_STEPS)).toContain("charge spent");
    // A decline costs nothing, so it must NOT claim a spend — the record carries no charge step.
    expect(paint(REAL_CPJ_DECLINED_STEPS)).not.toContain("charge");
    // Every branch logs as loudly as the others: exactly one PAINT JOB row each, never zero.
    for (const steps of [REAL_CPJ_SUCCESS_STEPS, REAL_CPJ_FAILED_STEPS, REAL_CPJ_DECLINED_STEPS]) {
      expect(rowsOf(steps).filter((r) => r.label === "PAINT JOB")).toHaveLength(1);
    }
  });

  test("an UNPAIRED `affordance_use_set` (a Limited weapon's consume-on-fire) gets its own CHARGE row — only an interception's own charge is absorbed", () => {
    const steps: ResolvedStep[] = [
      { op: "to_hit", attacker: "atk", target: "def", d20: 14, accuracy: 0, bonus: 0, total: 14, vs: "evasion", defense: 10, result: "hit" },
      { op: "affordance_use_set", target: "atk", key: "manual:0", uses: 1 },
    ];
    const r = narrateResolution({ steps, names: cName });
    expect(r?.receipt.at(-1)).toEqual({ label: "CHARGE", text: "Attacker manual:0 → 1 used" });
    expectEveryConsequenceLogged(steps, r!.receipt, cName);
  });

  test("a `cost_waived` record gets a WAIVED row naming the clause that waived it (resolution-events 2.6)", () => {
    const steps: ResolvedStep[] = [
      { op: "to_hit", attacker: "atk", target: "def", d20: 20, accuracy: 0, bonus: 0, total: 20, vs: "evasion", defense: 10, result: "crit" },
      { op: "cost_waived", target: "atk", key: "ms_walking_armory_3", amount: 2, by: { carrier: "atk", id: "ms_walking_armory_3", name: "Efficiency" } },
    ];
    const r = narrateResolution({ steps, names: cName });
    expect(r?.receipt.at(-1)).toEqual({ label: "WAIVED", text: "Attacker ms_walking_armory_3: 2 charges not expended (Efficiency)." });
    expectEveryConsequenceLogged(steps, r!.receipt, cName);
  });

  test("a vaporized destroy says so — the RAW-distinct kill (Core p.81) is a recorded field, not an inference", () => {
    const steps: ResolvedStep[] = [
      { op: "to_hit", attacker: "atk", target: "def", d20: 14, accuracy: 0, bonus: 0, total: 14, vs: "evasion", defense: 10, result: "hit" },
      { op: "destroy", target: "def", destroyed: true, vaporized: true },
    ];
    const r = narrateResolution({ steps, names: cName });
    expect(r?.receipt.at(-1)).toEqual({ label: "DESTROYED", text: "Defender is destroyed — vaporized, no wreck." });
  });

  test("a catastrophic multiple-1s row names the count of 1s; an ordinary check does not mention ones at all", () => {
    const rowFor = (dice: number[], ones: number, row: string) => {
      const steps: ResolvedStep[] = [
        { op: "to_hit", attacker: "atk", target: "def", d20: 14, accuracy: 0, bonus: 0, total: 14, vs: "evasion", defense: 10, result: "hit" },
        { op: "table_check", kind: "structure_damage", target: "def", dice, lowest: Math.min(...dice), ones, track: 0, row },
      ];
      return narrateResolution({ steps, names: cName })!.receipt.at(-1)!.text;
    };
    expect(rowFor([1, 1], 2, "Crushing Hit")).toBe("Defender — Structure Damage   2d6 [1] [1]   lowest 1, 2 ones, 0 structure left   → Crushing Hit");
    expect(rowFor([1, 4], 1, "Direct Hit")).toBe("Defender — Structure Damage   2d6 [1] [4]   lowest 1, 0 structure left   → Direct Hit");
  });

  test("REAL capture: a SUBSTITUTED structure point (Sniper's Mark) narrates with no damage clause at all — the shape that emits `structure_delta` and NO `damage` step", () => {
    // Copied verbatim off the broadcast in `backend/src/npcFeatureSnipersMarkStructure.
    // integration.test.ts` (a real Sniper firing a real Anti-Materiel Rifle at a real marked
    // target, through a real `EncounterRoom`). `damageApply.ts`'s `substituteStructureDamage` arm
    // calls `resolveDamageCascade({ substituteStructurePoint: true })`, which marks ONE structure
    // point with the HP track untouched — so the record carries no `damage` step and no
    // `hp_delta` at all. This is the case the tracker's own reconcile section flagged as reading
    // "as nothing useful on either surface" until 3.2 (the OLD ledger drops `structure_delta`
    // too), and the second clause of the story line is now the whole of what happened.
    //
    // Two shapes worth knowing, both from the capture rather than assumed: the attacker is a
    // hostile NPC, so `about` carries NO `weapon` (the weapon redaction, `decisions/0081`) and
    // the verb degrades honestly to "attacks"; and the AMR is a Loading weapon, so its
    // `resource_set` rides along and the LOADING row names the wielder possessively rather than
    // titling the resource key.
    const snipeNames = (id: CombatantId) => ({ "sniper-sub": "Sniper", "marked-a": "Marked-A" })[id] ?? id;
    const steps: ResolvedStep[] = [
      { op: "to_hit", attacker: "sniper-sub", target: "marked-a", d20: 10, accuracy: 5, statusAccuracy: { intent: 0, attacker: 0, target: 0, weapon: 2 }, accuracyContributions: [{ name: "npcf_anti_materiel_rifle_sniper", carrier: "sniper-sub", side: "attacker", value: 2 }], bonus: 2, total: 17, vs: "evasion", defense: 0, result: "hit" },
      { op: "resource_set", target: "sniper-sub", key: "loaded:npc:0", val: 0, prev: 0, prevAbsent: true },
      { op: "structure_delta", target: "marked-a", delta: -1 },
      { op: "table_check", kind: "structure_damage", target: "marked-a", dice: [5], lowest: 5, ones: 0, track: 3, row: "Glancing Blow" },
      { op: "status_add", target: "marked-a", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 1 },
      { op: "resource_delta", target: "sniper-sub", key: "attack_ordinal_this_turn", delta: 1 },
    ];
    const about: ResolutionAbout = { actor: "sniper-sub", action: "skirmish", targets: ["marked-a"] };
    const r = narrateResolution({ steps, about, names: snipeNames });
    expect(r?.story).toBe("Sniper attacks Marked-A — HIT. Marked-A loses 1 structure point.");
    expect(r?.receipt).toEqual([
      { label: "TO HIT", text: "d20 10  + 2 attack bonus  + 5 Accuracy die   = 17   beats Evasion 0", emphasis: "hit" },
      // `npc-feature-id-titling` 1.3, the third doubled assertion (the tracker named only the two
      // Bombard ones): `npcf_anti_materiel_rifle_sniper` read "Anti Materiel Rifle Sniper" before
      // the origin-suffix strip. The hyphen is still absent — the id cannot carry one, and that
      // residue is the project's stated non-goal.
      { label: "", text: "2 Accuracy net:  Anti Materiel Rifle +2", sub: true },
      // No DAMAGE, no ARMOR, no RESULT row — none of those steps exist on this record. The
      // LOADING row leads the trailing block because the AMR's `resource_set` is recorded BEFORE
      // the structure point (measured, and the same ordering 2.5 already documented for a Loading
      // weapon's consume), and the trailing walk is in RECORDED order.
      { label: "LOADING", text: "Sniper's weapon is now unloaded — it must be reloaded before it fires again." },
      { label: "STRUCTURE", text: "Marked-A takes 1 structure damage." },
      { label: "STRUCTURE", text: "Marked-A — Structure Damage   1d6 [5]   3 structure left   → Glancing Blow" },
      { label: "STATUS", text: "Marked-A gains Impaired (until the end of its next turn)" },
    ]);
    expectAccuracyRowBalances(steps[0] as ToHitStep, r!.receipt);
    expectEveryConsequenceLogged(steps, r!.receipt, snipeNames);
  });

  test("no cascade row ever emits the literal string `undefined`, on any of the seven captured shapes, with and without a breadcrumb", () => {
    const cases: [ResolvedStep[], ResolutionAbout][] = [
      [REAL_STRUCTURING_HIT_STEPS, REAL_UNARMED_ABOUT],
      [REAL_DESTRUCTION_STEPS, REAL_UNARMED_ABOUT],
      [REAL_SYSTEM_TRAUMA_STEPS, REAL_UNARMED_ABOUT],
      [REAL_OVERHEAT_CASCADE_STEPS, REAL_VULTURE_CASCADE_ABOUT],
      [REAL_CPJ_SUCCESS_STEPS, CPJ_ABOUT],
      [REAL_CPJ_FAILED_STEPS, CPJ_ABOUT],
      [REAL_CPJ_DECLINED_STEPS, CPJ_ABOUT],
    ];
    for (const [steps, about] of cases) {
      for (const crumb of [about, undefined]) {
        const r = narrateResolution({ steps, kind: "attack", about: crumb, names: cName });
        expect(r).toBeDefined();
        for (const str of allStrings(r!)) expect(str).not.toContain("undefined");
        expectEveryConsequenceLogged(steps, r!.receipt, cName);
      }
    }
  });
});

// ── THE REST OF THE DROPPED OPS (resolution-narration 3.4, `decisions/0177`) ────────────────
//
// 3.4 admits the DISPLACEMENT/BURN group (`move`, `forced_move`, `burn_set`) and the eleven its
// own roadmap line names, which takes `NARRATED_OPS` to all 32 ops. Two things this block is
// careful about, both learned the hard way in earlier phases:
//
//  1. **The fixtures that CAN be real captures are real captures.** A burn attack and a Recharge
//     weapon's attack were driven through the real CLI against a real backend and their
//     `resolution.steps` pasted in verbatim (`cli/proofs/burn-readout.test.ts`'s Napalm Bomb cast and
//     `cli/proofs/npc-recharge.test.ts`'s Recharge Cannon cast, 2026-09-17). The knockback capture
//     lives in `narrate.fixtures.ts` as `REAL_CONCUSSION_STEPS`.
//  2. **The fixtures that CANNOT are marked as built, and say what was measured instead.** For
//     several of these ops no shipped path puts the step inside a resolution that has a segment
//     head, so there is no narrated capture to take — a Grapple break's `contest`, a thrown Smoke
//     Charge's `area_add`, a mine's `concealed_set` and `mine_armed_set` were each measured
//     head-less (see the declining-shape tests at the end of this block), and `cli/proofs/drones-phase3.test.ts`'s
//     `deploy_drone` resolution records an EMPTY step list, so not even a head-less `spawn_object`
//     reaches a broadcast today. Those rows are pinned on fixtures written from `steps.ts`'s real
//     field shapes, read before the literal was typed (3.2's second commit exists because two
//     fixtures were written from memory instead).

/** A hostile NPC's `about` carries NO `weapon` key — the weapon redaction at `EncounterRoom.broadcastResolution` (`decisions/0081`) strips it. Captured, not constructed. */
const REAL_BURN_ATTACK_ABOUT: ResolutionAbout = { actor: "pyro", action: "skirmish", targets: ["tgt"] };

/** REAL, captured 2026-09-17 off `cli/proofs/npc-recharge.test.ts`: a Recharge weapon marking itself discharged ON the shot that fired it — the one op of 3.4's eleven a shipped weapon puts on an ordinary attack. */
const REAL_RECHARGE_ATTACK_STEPS: ResolvedStep[] = [
  { op: "to_hit", attacker: "npc-atk", target: "target", d20: 10, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 0, total: 10, vs: "evasion", defense: 8, result: "hit" },
  { op: "discharge_set", target: "npc-atk", key: "npc:0", discharged: true },
  { op: "damage", dtype: "kinetic", dice: [], bonus: 3, preMitigation: 3, ap: false, armor: 0, resisted: false, final: 3, crit: false, target: "target", source: { kind: "weapon", name: "Recharge Cannon", id: "npcf_recharge_cannon" } },
  { op: "hp_delta", target: "target", delta: -3 },
  { op: "resource_delta", target: "npc-atk", key: "attack_ordinal_this_turn", delta: 1 },
];
const REAL_RECHARGE_ATTACK_ABOUT: ResolutionAbout = { actor: "npc-atk", action: "skirmish", targets: ["target"] };

describe("narrateResolution — the rest of the dropped ops (resolution-narration 3.4)", () => {
  const rName = (id: CombatantId) => ({ atk: "Attacker", def: "Defender", pyro: "Pyro", tgt: "Target", "npc-atk": "Recharge Hulk", target: "Target", mine: "Hex Mine" }[id] ?? id);
  const hit: ToHitStep = { op: "to_hit", attacker: "atk", target: "def", d20: 14, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 0, total: 14, vs: "evasion", defense: 8, result: "hit" };
  const lastRow = (steps: ResolvedStep[]) => narrateResolution({ steps: [hit, ...steps], kind: "attack", names: rName })?.receipt.at(-1);

  test("REAL — a burn-typed attack: the MARK is its own row, and it does not restate the damage", () => {
    const r = narrateResolution({ steps: REAL_BURN_ATTACK_STEPS, kind: "attack", about: REAL_BURN_ATTACK_ABOUT, names: rName });
    expect(r?.story).toBe("Pyro attacks Target — HIT, 4 damage.");
    expect(r?.receipt.find((row) => row.label === "BURN")).toEqual({ label: "BURN", text: "Target is marked for 4 burn — marked burn 0 → 4." });
    // **The DAMAGE row of a FLAT-damage weapon names no die** (the 3.4 follow-up fix,
    // 2026-09-17). Both of this shot's instances record `dice: []` and no `sides`, and both used
    // to print a `0d6` header — `Napalm Bomb   0d6+4 burn  = 4` — a d6 the record does not carry
    // and nothing was ever rolled against. Pasted from a real narrated run of the same shot
    // (`lvtt encounter attack pyro tgt --weapon npc:4`, the CLI's own narrated output).
    expect(r?.receipt.find((row) => row.label === "DAMAGE")).toEqual({ label: "DAMAGE", text: "Napalm Bomb   4 burn  = 4", sub: false });
    expect(r?.receipt.find((row) => row.label === "HEAT" && row.sub !== undefined)).toEqual({ label: "HEAT", text: "Napalm Bomb   4 heat  = 4", sub: false });
    expect(r!.receipt.some((row) => /\dd\d/.test(row.text))).toBe(false);
    // Three recorded facts about one hit, three rows, none of them a restatement of another: the
    // DAMAGE row is the roll, the RESULT row is the HP it cost, the BURN row is the mark left on
    // the target. `burn_set` is an absolute set with its own `prev`, so both numbers are recorded.
    expect(r?.receipt.find((row) => row.label === "RESULT")).toEqual({ label: "RESULT", text: "Target takes 4 damage." });
    expectEveryConsequenceLogged(REAL_BURN_ATTACK_STEPS, r!.receipt, rName);
  });

  test("REAL — a Recharge weapon's attack: the discharge is a row, terse off the recorded identity key", () => {
    const r = narrateResolution({ steps: REAL_RECHARGE_ATTACK_STEPS, kind: "attack", about: REAL_RECHARGE_ATTACK_ABOUT, names: rName });
    expect(r?.story).toBe("Recharge Hulk attacks Target — HIT, 3 damage.");
    expect(r?.receipt.at(-1)).toEqual({ label: "DISCHARGE", text: "Recharge Hulk npc:0 → discharged" });
    // The key is a weapon INSTANCE key, not a name — titling it would print "Npc 0", the
    // render-time re-derivation of an id shape `decisions/0177` forbids. Same posture as CHARGE.
    expect(r?.receipt.at(-1)?.text).not.toContain("Npc");
    expectEveryConsequenceLogged(REAL_RECHARGE_ATTACK_STEPS, r!.receipt, rName);
  });

  test("the burn mark's CLEARING direction prints too — a tick or a Stabilize is as loud as the application", () => {
    expect(lastRow([{ op: "burn_set", target: "def", burn: 0, prev: 3 }])).toEqual({ label: "BURN", text: "Defender clears 3 marked burn — marked burn 3 → 0." });
  });

  test("a voluntary `move` names both recorded endpoints, and says so honestly when either is absent", () => {
    expect(lastRow([{ op: "move", target: "def", from: { grid: "square", x: 1, y: 0 }, to: { grid: "square", x: 3, y: 2 } }])).toEqual({ label: "MOVE", text: "Defender moves (1, 0) → (3, 2)." });
    // `to: null` is the field's own documented "unplaced" — `wreckConversion.ts` emits exactly
    // this when a destroyed combatant leaves the map. No coordinate is invented for it.
    expect(lastRow([{ op: "move", target: "def", from: { grid: "square", x: 1, y: 0 }, to: null }])).toEqual({ label: "MOVE", text: "Defender is removed from the map." });
    expect(lastRow([{ op: "move", target: "def", from: null, to: { grid: "hex", q: 2, r: -1, s: -1 } }])).toEqual({ label: "MOVE", text: "Defender is placed at (2, -1)." });
  });

  test("a `forced_move` says the distance and the cells, and NEVER a direction the record does not carry", () => {
    expect(lastRow([{ op: "forced_move", target: "def", from: { grid: "square", x: 3, y: 0 }, to: { grid: "square", x: 4, y: 0 }, distance: 1 }])).toEqual({ label: "DISPLACED", text: "Defender is moved 1 space, (3, 0) → (4, 0)." });
    // The old ledger says "knocked back N", which is wrong for a PULL and wrong for
    // `interpretMoveSelfTowardTarget`'s voluntary self-reposition (Hunter's Lunge) — both of
    // which emit this same op with no recorded marker telling them apart.
    expect(lastRow([{ op: "forced_move", target: "def", from: { grid: "square", x: 3, y: 0 }, to: { grid: "square", x: 1, y: 0 }, distance: 2 }])?.text).not.toContain("knocked back");
    // `to: null` is the answerer failing to place the push (off-map, blocked, no map at all). The
    // intended distance still prints, because that is what the step recorded.
    expect(lastRow([{ op: "forced_move", target: "def", from: { grid: "square", x: 3, y: 0 }, to: null, distance: 2 }])).toEqual({ label: "DISPLACED", text: "Defender is moved 2 spaces — no destination recorded." });
  });

  test("a `contest` reads in the SAVE row's grammar: a verdict row naming both axes and the winner, then one sub-row per side's own draw, naming it", () => {
    const steps: ResolvedStep[] = [{
      op: "contest", challenger: "atk", defender: "def", challengerAxis: "hull", defenderAxis: "agility",
      challengerRoll: { d20: 12, accuracy: 0, bonus: 2, total: 14 }, defenderRoll: { d20: 9, accuracy: -3, bonus: 1, total: 7 },
      winner: "challenger", tie: false,
    }];
    const r = narrateResolution({ steps: [hit, ...steps], kind: "attack", names: rName });
    expect(r?.receipt.slice(-3)).toEqual([
      { label: "CONTEST", text: "Hull vs Agility — Attacker wins" },
      { label: "", text: "Attacker   d20 12  + 2 bonus   = 14", sub: true },
      { label: "", text: "Defender   d20 9  + 1 bonus  − 3 Difficulty die   = 7", sub: true },
    ]);
    expectEveryConsequenceLogged([hit, ...steps], r!.receipt, rName);
  });

  test("a TIED contest says the tie AND its consequence — the recorded RAW outcome is that the initiator wins", () => {
    const steps: ResolvedStep[] = [{
      op: "contest", challenger: "atk", defender: "def", challengerAxis: "hull", defenderAxis: "hull",
      challengerRoll: { d20: 10, accuracy: 0, bonus: 0, total: 10 }, defenderRoll: { d20: 10, accuracy: 0, bonus: 0, total: 10 },
      winner: "challenger", tie: true,
    }];
    expect(narrateResolution({ steps: [hit, ...steps], kind: "attack", names: rName })?.receipt.at(-3)).toEqual({ label: "CONTEST", text: "Hull vs Hull — Attacker wins, tied — the initiator wins" });
  });

  test("an AUTO-FAILED contest side prints the skip, never a `d20 0` — the same treatment `saveRow` gives a Stunned save", () => {
    const steps: ResolvedStep[] = [{
      op: "contest", challenger: "atk", defender: "def", challengerAxis: "hull", defenderAxis: "hull",
      challengerRoll: { d20: 15, accuracy: 0, bonus: 0, total: 15 }, defenderRoll: { d20: 0, accuracy: 0, bonus: 1, total: 1 },
      winner: "challenger", tie: false, defenderAutoFailed: true,
    }];
    const r = narrateResolution({ steps: [hit, ...steps], kind: "attack", names: rName });
    expect(r?.receipt.at(-1)).toEqual({ label: "", text: "Defender   auto-failed, no roll", sub: true });
    expect(r?.receipt.some((row) => row.text.includes("d20 0"))).toBe(false);
    // The cause is deliberately unnamed: the step records the skip, not the Stunned status.
    expect(r?.receipt.at(-1)?.text).not.toContain("Stunned");
  });

  test("the remaining eight ops each get one row, read off the record's own fields", () => {
    expect(lastRow([{ op: "status_suspend_set", target: "def", status: "Jammed", suspended: true, prev: false }])).toEqual({ label: "SUSPEND", text: "Defender Jammed → expiry suspended" });
    expect(lastRow([{ op: "status_suspend_set", target: "def", status: "Jammed", suspended: false, prev: true }])).toEqual({ label: "SUSPEND", text: "Defender Jammed → expiry resumed" });
    // A `loaded:` key cleared IS the reload direction — absence means loaded (`loadingRow`'s own
    // contract) — so it reads as the LOADING row rather than as raw key bookkeeping.
    expect(narrateResolution({ steps: [hit, { op: "resource_clear", target: "atk", key: "loaded:manual:0", restoreVal: 0 }], about: { actor: "atk", weapon: { name: "Hand Cannon" } }, names: rName })?.receipt.at(-1)).toEqual({ label: "LOADING", text: "Hand Cannon is loaded." });
    expect(lastRow([{ op: "resource_clear", target: "def", key: "apocalypse_die", restoreVal: 3 }])).toEqual({ label: "RESOURCE", text: "Defender apocalypse_die cleared" });
    expect(lastRow([{ op: "mine_armed_set", target: "mine", armed: true, prev: false }])).toEqual({ label: "MINE", text: "Hex Mine is armed." });
    expect(lastRow([{ op: "concealed_set", target: "mine", concealed: false, prev: true }])).toEqual({ label: "CONCEALMENT", text: "Hex Mine is revealed." });
    expect(lastRow([{ op: "disclosure_set", target: "def", disclosure: "loadout", prev: "class" }])).toEqual({ label: "DISCLOSURE", text: "Defender — disclosure class → loadout" });
    // `undefined` on either side is the genuine "never scanned" state the field distinguishes
    // from a named level, and it is said rather than printed as the literal word `undefined`.
    expect(lastRow([{ op: "disclosure_set", target: "def", disclosure: "class", prev: undefined }])).toEqual({ label: "DISCLOSURE", text: "Defender — disclosure unset → class" });
  });

  test("a deploy/despawn names the combatant off the STEP's own record, never through the id→name map", () => {
    const deployed: Combatant = {
      id: "atk:jericho:0", kind: "object", name: "Deployable Cover",
      base: { maxHp: 5, maxHeat: 0, armor: 0, evasion: 5, edef: 5, speed: 0, size: 1, attackBonus: 0, allegiance: "pc" },
      current: { hp: 5, heat: 0 }, statuses: [], pos: { grid: "square", x: 2, y: 1 },
    };
    // A freshly minted deployable is NOT in the broadcast's `names` map — `rName` hands back the
    // raw id for it — so reading `step.combatant.name` is the only way the row can name it.
    expect(rName("atk:jericho:0")).toBe("atk:jericho:0");
    expect(lastRow([{ op: "spawn_object", combatant: deployed }])).toEqual({ label: "DEPLOYED", text: "Deployable Cover is deployed at (2, 1)." });
    expect(lastRow([{ op: "spawn_object", combatant: { ...deployed, pos: null } }])).toEqual({ label: "DEPLOYED", text: "Deployable Cover is deployed." });
    expect(lastRow([{ op: "despawn_object", combatant: deployed }])).toEqual({ label: "REMOVED", text: "Deployable Cover is removed from the field." });
  });

  test("an area effect's row names every field the record carries, including the source it is keyed to", () => {
    const cloud: AreaEffect = { id: "cloud-1", origin: { grid: "square", x: 4, y: 4 }, shape: "disk", size: 2, grants: "soft_cover", source: "atk", expiry: { kind: "turn", edge: "end", who: "source" }, appliedTurn: 3 };
    expect(lastRow([{ op: "area_add", area: cloud }])).toEqual({ label: "AREA", text: "soft cover (disk 2) at (4, 4), from Attacker — appears." });
    expect(lastRow([{ op: "area_remove", area: cloud }])).toEqual({ label: "AREA", text: "soft cover (disk 2) at (4, 4), from Attacker — disperses." });
  });


  test("no 3.4 row ever emits the literal string `undefined`, and every one of them names its own subject", () => {
    const cases: ResolvedStep[][] = [
      REAL_BURN_ATTACK_STEPS,
      REAL_RECHARGE_ATTACK_STEPS,
      REAL_CONCUSSION_STEPS,
      [hit, { op: "move", target: "def", from: null, to: null }],
      [hit, { op: "forced_move", target: "def", from: null, to: null, distance: 0 }],
      [hit, { op: "burn_set", target: "def", burn: 2, prev: 2 }],
      [hit, { op: "disclosure_set", target: "def", disclosure: undefined, prev: undefined }],
    ];
    for (const steps of cases) {
      const r = narrateResolution({ steps, kind: "attack", names: rName });
      expect(r).toBeDefined();
      for (const str of allStrings(r!)) expect(str).not.toContain("undefined");
      expectEveryConsequenceLogged(steps, r!.receipt, rName);
    }
  });
});

// ── comms-attack-reaction-cards 2.3: the MELEE verb ─────────────────────────────────────────────
//
// `attackClause` said `fires the <weapon>` for every weapon — a sword, a Ram and an unarmed strike
// included. Since 1.2 the record carries `about.weapon.melee` (the resolver's own
// `isRangedWeaponAttack` read), and a melee attack reads `attacks <target> with the <weapon>`.
// The captured fixtures predate the field, so each case below is the SAME capture with `melee`
// added — exactly what a post-1.2 record of that attack carries. The un-amended captures above
// (`REAL_ACCURATE_ABOUT`'s Variable Sword, `REAL_UNARMED_ABOUT`) still read "fires": an old
// `feed.jsonl` entry keeps the wording it was recorded under, and those goldens pin that.

describe("narrateResolution — the melee verb (comms-attack-reaction-cards 2.3)", () => {
  const melee = (about: ResolutionAbout): ResolutionAbout => ({ ...about, weapon: { ...about.weapon!, melee: true } });

  test("REAL Variable Sword, recorded melee: `attacks <target> with the <weapon>`, receipt unchanged", () => {
    const old = narrateResolution({ steps: REAL_ACCURATE_STEPS, about: REAL_ACCURATE_ABOUT, names: realAccurateNames });
    const r = narrateResolution({ steps: REAL_ACCURATE_STEPS, about: melee(REAL_ACCURATE_ABOUT), names: realAccurateNames });
    expect(r?.story).toBe("Sniper attacks Target 1 with the Variable Sword — HIT, 3 damage.");
    expect(r?.receipt).toEqual(old!.receipt);
  });

  test("REAL structuring unarmed strike, recorded melee: the verb changes, the cascade sentence does not", () => {
    const r = narrateResolution({ steps: REAL_STRUCTURING_HIT_STEPS, about: melee(REAL_UNARMED_ABOUT), names: cName });
    expect(r?.story).toBe("Attacker attacks Defender with the Unarmed strike — HIT, 4 damage. Defender loses 1 structure point.");
  });

  test("an area melee weapon (a Burst) names no target clause, and keeps the shape on the weapon", () => {
    const about: ResolutionAbout = { actor: "atk", action: "skirmish", weapon: { name: "Flail", id: "w_flail", area: { kind: "burst", size: 1 }, melee: true } };
    const r = narrateResolution({ steps: REAL_MORTAR_BLAST_STEPS, about, names: realMortarNames });
    expect(r?.story).toBe("Gunner attacks with the Flail (Burst 1) — Target 1 CRITICAL HIT 7, Target 2 HIT 5, Target 3 MISS.");
  });

  test("a ranged weapon's wording is unchanged", () => {
    const r = narrateResolution({ steps: REAL_BARRAGE_OPENER_STEPS, about: REAL_BARRAGE_OPENER_ABOUT, names: realBarrageNames });
    expect(r?.story).toBe("Atk2 fires the Assault Rifle at Tgt One — HIT, 4 damage.");
  });
});

// ── HEAD-LESS resolutions (narration-ledger-retirement 3.1/3.4) ─────────────────────────────
//
// One golden per captured record in `headless.fixtures.ts`: every kind that reaches the feed with
// no attack roll. The story lines follow Decision 1's recommended option A (one sentence shape,
// one phrase table in `narrate.ts`); the developer reviews this block as the phrase table's diff.
// Each row reads `LABEL | text`, with a sub-row's label shown as two spaces.

const HEADLESS_GOLDENS: Record<keyof typeof HEADLESS_CAPTURES, { story: string; rows: string[] }> = {
  hide: {
    story: "Hider hides.",
    rows: [
      "STATUS | Hider gains Hidden",
    ],
  },
  shutdown: {
    story: "Defender shuts down.",
    rows: [
      "HEAT | Defender heat −4",
      "STATUS | Defender gains Shut Down",
    ],
  },
  boot_up: {
    story: "Defender boots up.",
    rows: [
      "STATUS | Defender loses Shut Down",
    ],
  },
  self_destruct: {
    story: "Melter starts a self-destruct countdown.",
    rows: [
      "RESOURCE | Melter meltdown_countdown → 2",
    ],
  },
  disengage: {
    story: "Mover disengages.",
    rows: [
      "STATUS | Mover gains Disengaged (until the end of its next turn)",
    ],
  },
  engage_compcon: {
    story: "CompCon engages its COMP/CON.",
    rows: [
      "STATUS | CompCon gains COMP/CON Engaged",
    ],
  },
  reload: {
    story: "Reloader (foot) reloads.",
    rows: [
      "LOADING | Reloader (foot)'s weapon is loaded.",
    ],
  },
  eject: {
    story: "Brute (mech) ejects.",
    rows: [
      "STATUS | Brute (mech) gains Unpiloted",
      "STATUS | Brute (mech) gains Impaired",
      "RESOURCE | Brute (mech) eject_lockout → 1",
    ],
  },
  dismount: {
    story: "Rook (mech) dismounts.",
    rows: [
      "STATUS | Rook (mech) gains Unpiloted",
    ],
  },
  mount: {
    story: "Rook mounts Rook (mech).",
    rows: [
      "STATUS | Rook (mech) loses Unpiloted",
    ],
  },
  ride: {
    story: "Rider (foot) climbs onto Ally (mech).",
    rows: [
      "STATUS | Rider (foot) gains Riding",
      "STATUS | Ally (mech) gains Ridden",
      "MOVE | Rider (foot) moves (0, 0) → (1, 0).",
    ],
  },
  ride_dismount: {
    story: "Rider (foot) climbs off Ally (mech).",
    rows: [
      "STATUS | Rider (foot) loses Riding",
      "STATUS | Ally (mech) loses Ridden",
      "MOVE | Rider (foot) moves (1, 0) → (2, 0).",
    ],
  },
  jockey: {
    story: "Rider (foot) jockeys Foe — WINS.",
    rows: [
      "CONTEST | Grit vs Hull — Rider (foot) wins",
      "   | Rider (foot)   d20 20  + 1 bonus   = 21",
      "   | Foe   d20 1  + 1 bonus   = 2",
      "STATUS | Rider (foot) gains Jockeying",
      "STATUS | Foe gains Jockeyed",
      "MOVE | Rider (foot) moves (0, 0) → (1, 0).",
    ],
  },
  jockey_distract: {
    story: "Rider (foot) distracts Foe.",
    rows: [
      "STATUS | Foe gains Impaired (until the end of its next turn)",
      "STATUS | Foe gains Slowed (until the end of its next turn)",
    ],
  },
  jockey_shake_off: {
    story: "Foe shakes off Rider (foot) — WINS.",
    rows: [
      "CONTEST | Hull vs Grit — Foe wins",
      "   | Foe   d20 20  + 1 bonus  − 1 Difficulty die   = 20",
      "   | Rider (foot)   d20 1  + 1 bonus   = 2",
      "STATUS | Rider (foot) loses Jockeying",
      "STATUS | Foe loses Jockeyed",
    ],
  },
  search_miss: {
    story: "Scout (mech) searches for Ghost2 (foot) — LOSES.",
    rows: [
      "CONTEST | Systems vs Agility — Ghost2 (foot) wins",
      "   | Scout (mech)   d20 1   = 1",
      "   | Ghost2 (foot)   d20 20   = 20",
    ],
  },
  search_found: {
    story: "Scout (mech) searches for Ghost2 (foot) — WINS.",
    rows: [
      "CONTEST | Systems vs Agility — Scout (mech) wins",
      "   | Scout (mech)   d20 15   = 15",
      "   | Ghost2 (foot)   d20 5   = 5",
      "STATUS | Ghost2 (foot) loses Hidden",
    ],
  },
  grapple_contest: {
    story: "Def contests the grapple with Atk — WINS.",
    rows: [
      "CONTEST | Hull vs Hull — Def wins",
      "   | Def   d20 15   = 15",
      "   | Atk   d20 5   = 5",
      "STATUS | Def gains Grapple Dominance",
      "STATUS | Atk gains Immobilized",
    ],
  },
  grapple_break_loss: {
    story: "Def breaks free of the grapple — LOSES.",
    rows: [
      "CONTEST | Hull vs Hull — Atk wins",
      "   | Def   d20 3  + 2 bonus   = 5",
      "   | Atk   d20 15   = 15",
    ],
  },
  grapple_break_win: {
    story: "Def breaks free of the grapple — WINS.",
    rows: [
      "CONTEST | Hull vs Hull — Def wins",
      "   | Def   d20 15  + 2 bonus   = 17",
      "   | Atk   d20 5   = 5",
      "STATUS | Atk loses Grappled",
      "STATUS | Def loses Grappled",
    ],
  },
  grapple_release: {
    story: "Atk releases the grapple.",
    rows: [
      "STATUS | Atk loses Grappled",
      "STATUS | Def loses Grappled",
    ],
  },
  grapple_drag: {
    story: "Big drags Assault.",
    rows: [
      "DISPLACED | Assault is moved 1 space, (6, 4) → (7, 4).",
    ],
  },
  grapple_end: {
    story: "Berserker breaks adjacency, ending the grapple with Little Red Bus.",
    rows: [
      "STATUS | Berserker loses Grappled",
      "STATUS | Little Red Bus loses Grappled",
    ],
  },
  deploy_drone: {
    story: "Deployer deploys the Scout.",
    rows: [

    ],
  },
  deploy_mine: {
    story: "Deployer lays the Claymore.",
    rows: [

    ],
  },
  detect_mine_miss: {
    story: "Searcher sweeps for mines — FAIL.",
    rows: [
      "SAVE | Searcher Systems save   d20 3   = 3   short of DC 10 — FAIL",
      "MINES | Detects nothing.",
    ],
  },
  detect_mine_found: {
    story: "Searcher sweeps for mines — PASS.",
    rows: [
      "SAVE | Searcher Systems save   d20 15   = 15   beats DC 10 — PASS",
      "CONCEALMENT | Claymore is revealed.",
      "CONCEALMENT | Existing is revealed.",
      "MINES | Revealed 2 hidden mines.",
    ],
  },
  disarm_mine_pass: {
    story: "Disarmer1 disarms the Claymore — PASS.",
    rows: [
      "SAVE | Disarmer1 Systems save   d20 15   = 15   beats DC 10 — PASS",
      "MINE | The mine is disarmed and removed.",
    ],
  },
  disarm_mine_detonates: {
    story: "Disarmer2 disarms the Booby Trap — FAIL.",
    rows: [
      "SAVE | Disarmer2 Systems save   d20 3   = 3   short of DC 10 — FAIL",
      "CONCEALMENT | Booby Trap is revealed.",
      "RESULT | Disarmer2 takes 6 damage.",
      "MINE | The mine detonates.",
    ],
  },
  mine_detonation_thermite: {
    story: "The Thermite Charge detonates — Warbler FAIL, Hostile FAIL.",
    rows: [
      "CONCEALMENT | Thermite Charge is revealed.",
      "SAVE | Warbler Engineering save   d20 1   = 1   short of DC 10 — FAIL",
      "RESULT | Warbler takes 3 damage.",
      "SAVE | Hostile Engineering save   d20 1  + 1 bonus   = 2   short of DC 10 — FAIL",
      "RESULT | Hostile takes 3 damage.",
    ],
  },
  mine_detonation_hex: {
    story: "The Explosive Mine detonates — Sapper PASS, Mover PASS.",
    rows: [
      "CONCEALMENT | Explosive Mine is revealed.",
      "DAMAGE | 2d6 explosive   [3] [4]  = 7",
      "SAVE | Sapper Agility save   d20 15   = 15   beats DC 10 — PASS",
      "RESULT | Sapper takes 4 damage.",
      "SAVE | Mover Agility save   d20 15   = 15   beats DC 10 — PASS",
      "RESULT | Mover takes 4 damage.",
    ],
  },
  mine_detonation_smoke: {
    story: "The Smoke Mine detonates.",
    rows: [
      "CONCEALMENT | Smoke Mine is revealed.",
      "AREA | soft cover (disk 3) at (1, 0), from Comrade — appears.",
    ],
  },
  hex_mine_deploy_action: {
    story: "Sapper uses the Pattern-B HEX Charges.",
    rows: [
      "RESULT | No effect.",
    ],
  },
  hex_charges_throw: {
    story: "Thrower uses the Pattern-B HEX Charges — Grunt 1 FAIL, Grunt 2 FAIL.",
    rows: [
      "SAVE | Grunt 1 Agility save   d20 1  + 1 bonus   = 2   short of DC 13 — FAIL",
      "DAMAGE | Pattern-B HEX Charges   1d6 explosive   [6]  = 6",
      "RESULT | Grunt 1 takes 6 damage.",
      "SAVE | Grunt 2 Agility save   d20 1  + 1 bonus   = 2   short of DC 13 — FAIL",
      "DAMAGE | Pattern-B HEX Charges   1d6 explosive   [6]  = 6",
      "RESULT | Grunt 2 takes 6 damage.",
    ],
  },
  frag_grenades_throw: {
    story: "Brin uses the Frag Grenades — Assault 1 FAIL, Assault 2 PASS.",
    rows: [
      "SAVE | Assault 1 Agility save   d20 4  + 1 bonus   = 5   short of DC 10 — FAIL",
      "DAMAGE | Frag Grenades   2 explosive  = 2",
      "RESULT | Assault 1 takes 2 damage.",
      "SAVE | Assault 2 Agility save   d20 15  + 1 bonus   = 16   beats DC 10 — PASS",
    ],
  },
  smoke_charges_throw: {
    story: "Thrower uses the Pattern-A Smoke Charges.",
    rows: [
      "AREA | soft cover (disk 2) at (5, 0), from Thrower — appears.",
    ],
  },
  quick_tech_scan: {
    story: "Caster takes a Quick Tech action on Foe.",
    rows: [
      "DISCLOSURE | Foe — disclosure unset → full",
    ],
  },
  quick_tech_status: {
    story: "Caster takes a Quick Tech action on Foe.",
    rows: [
      "STATUS | Foe gains Lock On",
    ],
  },
  stealth_hardsuit: {
    story: "Wisp uses the Stealth Hardsuit.",
    rows: [
      "STATUS | Wisp gains Invisible",
    ],
  },
  npc_charge: {
    story: "Prince uses the undisclosed feature.",
    rows: [
      "DISPLACED | Prince is moved 8 spaces, (0, 0) → (8, 0).",
      "DISCHARGE | Prince undisclosed feature → discharged",
    ],
  },
  npc_impale: {
    story: "Prince uses the undisclosed feature on Grunt — FAIL.",
    rows: [
      "DISPLACED | Prince is moved 8 spaces, (0, 0) → (8, 0).",
      "SAVE | Grunt Hull save   d20 5  − 6 Difficulty die   = -1   short of DC 12 — FAIL",
      "STATUS | Grunt gains Grappled",
      "STATUS | Prince gains Grappled",
      "DISPLACED | Grunt is moved 3 spaces, (4, 0) → (7, 0).",
      "DISCHARGE | Prince undisclosed feature → discharged",
    ],
  },
  npc_snipers_mark: {
    story: "Sniper uses the undisclosed feature on Mark Alpha.",
    rows: [
      "STATUS | Mark Alpha gains Sniper's Mark",
    ],
  },
  stabilize_cool: {
    story: "Workhorse stabilizes.",
    rows: [
      "HEAT | Workhorse heat −5",
      "STATUS | Workhorse loses Exposed",
    ],
  },
  stabilize_repair: {
    story: "Workhorse stabilizes.",
    rows: [
      "HP | Workhorse regains 7 HP.",
    ],
  },
  stabilize_reload: {
    story: "Attacker stabilizes.",
    rows: [
      "HEAT | Attacker heat +0",
      "LOADING | Attacker's weapon is loaded.",
    ],
  },
  overcharge: {
    story: "Reactor overcharges.",
    rows: [
      "HEAT | Reactor heat +1",
    ],
  },
  overcharge_stress: {
    story: "Reactor overcharges.",
    rows: [
      "STRESS | Reactor takes 1 stress damage.",
      "STRESS | Reactor — Overheating   1d6 [5]   3 stress left   → Emergency Shunt",
      "STATUS | Reactor gains Impaired (until the end of its next turn)",
      "HEAT | Reactor heat −6",
      "HEAT | Reactor heat +6",
      "STRESS | Reactor takes 1 stress damage.",
      "STRESS | Reactor — Overheating   2d6 [2] [6]   lowest 2, 2 stress left   → Destabilized Power Plant",
      "STATUS | Reactor gains Exposed",
      "HEAT | Reactor heat −6",
      "HEAT | Reactor heat +2",
    ],
  },
  full_tech_bolster: {
    story: "Caster takes a Full Tech action on Ally One.",
    rows: [
      "STATUS | Ally One gains Bolster (until the end of its next turn)",
    ],
  },
  gm_damage_hp: {
    story: "GM deals 5 kinetic to Grunt.",
    rows: [
      "DAMAGE | GM   5 kinetic  = 5",
      "ARMOR | Grunt armor 1      GM 5 → 4",
      "RESULT | Grunt takes 4 damage.",
    ],
  },
  gm_damage_heat: {
    story: "GM deals 4 heat to Grunt.",
    rows: [
      "HEAT | GM   4 heat  = 4",
      "HEAT | Grunt heat +4",
    ],
  },
  gm_damage_burn: {
    story: "GM deals 3 burn to Grunt.",
    rows: [
      "DAMAGE | GM   3 burn  = 3",
      "ARMOR | Grunt armor 0",
      "RESULT | Grunt takes 3 damage.",
      "BURN | Grunt is marked for 3 burn — marked burn 0 → 3.",
    ],
  },
  gm_damage_structure: {
    story: "GM deals 10 kinetic (AP) to Bulwark. Bulwark loses 1 structure point.",
    rows: [
      "DAMAGE | GM   10 kinetic  = 10",
      "ARMOR | ignored (AP)",
      "RESULT | Bulwark takes 10 damage.",
      "STRUCTURE | Bulwark takes 1 structure damage.",
      "STRUCTURE | Bulwark — Structure Damage   1d6 [3]   3 structure left   → System Trauma",
      "DESTROYED | Bulwark loses a weapon (2:0).",
      "HP | Bulwark regains 10 HP.",
    ],
  },
  gm_damage_overshield: {
    story: "GM deals 4 kinetic (AP) to Grunt.",
    rows: [
      "DAMAGE | GM   4 kinetic  = 4",
      "ARMOR | ignored (AP)",
    ],
  },
  gm_damage_destroy: {
    story: "GM deals 99 explosive to Grunt. Grunt is destroyed.",
    rows: [
      "DAMAGE | GM   99 explosive  = 99",
      "ARMOR | Grunt armor 1      GM 99 → 98",
      "RESULT | Grunt takes 3 damage.",
      "STRUCTURE | Grunt takes 1 structure damage.",
      "DESTROYED | Grunt is destroyed.",
    ],
  },
  bulldoze_sweep: {
    story: "Terraforming Rig bulldozes through.",
    rows: [
      "DAMAGE | 2d6 kinetic   [4] [5]  = 9",
      "RESULT | Barrel takes 9 damage.",
      "DISPLACED | Barrel is moved 2 spaces, (7, 2) → (9, 4).",
      "RESULT | Victim takes 9 damage.",
      "DISPLACED | Victim is moved 2 spaces — no destination recorded.",
      "DISPLACED | Victim is moved 1 space, (5, 0) → (4, 0).",
    ],
  },
  save_ends_pass: {
    story: "Defender tries to shake off Stunned — PASS.",
    rows: [
      "SAVE | Defender save   d20 15   = 15   beats DC 10 — PASS",
      "STATUS | Defender loses Stunned",
    ],
  },
  save_ends_two: {
    story: "Stun tries to shake off Stunned and Tagged — Stunned FAIL, Tagged PASS.",
    rows: [
      "SAVE | Stun Hull save   auto-failed, no roll   DC 10 — FAIL",
      "SAVE | Stun Systems save   d20 15   = 15   beats DC 10 — PASS",
      "STATUS | Stun loses Tagged",
    ],
  },
  burn_tick_fail: {
    story: "Wisp tries to put out the burn — FAIL.",
    rows: [
      "SAVE | Wisp Engineering save   d20 1   = 1   short of DC 10 — FAIL",
      "RESULT | Wisp takes 4 damage.",
    ],
  },
  burn_tick_pass: {
    story: "Target tries to put out the burn — PASS.",
    rows: [
      "SAVE | Target Engineering save   d20 19   = 19   beats DC 10 — PASS",
      "BURN | Target clears 4 marked burn — marked burn 4 → 0.",
    ],
  },
  meltdown_blast_alone: {
    story: "Melter melts down.",
    rows: [
      "RESOURCE | Melter meltdown_countdown → 0",
      "DESTROYED | Melter is destroyed — vaporized, no wreck.",
    ],
  },
  meltdown_blast_caught: {
    story: "Melter melts down — Drone PASS.",
    rows: [
      "RESOURCE | Melter meltdown_countdown → 0",
      "DESTROYED | Melter is destroyed — vaporized, no wreck.",
      "SAVE | Drone Agility save   d20 20   = 20   beats DC 10 — PASS",
      "RESULT | Drone takes 6 damage.",
    ],
  },
  lifecycle_trigger_regenerator: {
    story: "Old Growth triggers an effect.",
    rows: [
      "HP | Old Growth regains 4 HP.",
    ],
  },
};

describe("head-less resolutions narrate off the record alone (narration-ledger-retirement 3.1)", () => {
  const captures: Record<string, HeadlessCapture> = HEADLESS_CAPTURES;
  for (const [key, capture] of Object.entries(captures)) {
    test(key, () => {
      const r = narrateResolution({ steps: capture.steps, kind: capture.kind, about: capture.about, names: (id) => capture.names[id] ?? id });
      expect({ story: r.story, rows: r.receipt.map((row) => `${row.sub ? "  " : row.label} | ${row.text}`) }).toEqual(HEADLESS_GOLDENS[key as keyof typeof HEADLESS_CAPTURES]);
      for (const text of allStrings(r)) expect(text).not.toContain("undefined");
    });
  }
});

describe("an attack action names itself, not its synthetic weapon (developer-approved 2026-09-25, narration-ledger-retirement ^p8jg)", () => {
  const hit: ResolvedStep[] = [{ op: "to_hit", attacker: "brin", target: "goblin", d20: 14, accuracy: 0, bonus: 0, total: 14, vs: "evasion", defense: 8, result: "hit" }];
  test("Ram, Grapple and Improvised Attack read their action's verb; a Skirmish still reads its weapon", () => {
    const story = (about: ResolutionAbout) => narrateResolution({ steps: hit, about, names }).story;
    expect(story({ actor: "brin", action: "ram", weapon: { name: "Ram", id: "act_ram", melee: true } })).toBe("Brin rams Goblin-3 — HIT.");
    expect(story({ actor: "brin", action: "grapple", weapon: { name: "Grapple", id: "act_grapple", melee: true } })).toBe("Brin grapples Goblin-3 — HIT.");
    expect(story({ actor: "brin", action: "improvised_attack", weapon: { name: "Improvised Attack", id: "act_improvised_attack", melee: true } })).toBe("Brin makes an improvised attack on Goblin-3 — HIT.");
    expect(story({ actor: "brin", action: "skirmish", weapon: { name: "Chain Axe", id: "mw_chain_axe", melee: true } })).toBe("Brin attacks Goblin-3 with the Chain Axe — HIT.");
  });
});
