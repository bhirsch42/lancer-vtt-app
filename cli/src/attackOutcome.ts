/**
 * The CLI's attack-family outcome helpers: the per-target DATA a verb reports on `--json`
 * ({@link attackTargets}), and its one hook into the shared narrator for everything it prints
 * ({@link narrateAttackOutcome} → {@link narrationLines}).
 *
 * **Every printed outcome is the narrator's** (`packages/rules/src/encounter/narrate/narrate.ts`),
 * shared with the browser card, so `lvtt` and COMMS say the same thing. This file used to carry a
 * second renderer, the fallback ledger (`rollLine`, a per-target outcome line and the `<SHAPE> — N
 * targets (…)` tally), for whatever the narrator declined; `narration-ledger-retirement` Phase 3 made
 * the narrator total and Phase 5.2 deleted the ledger.
 *
 * **What stays is data, not prose.** `vAttack`, `barrage`, `release` and the two autoplay traces
 * read {@link attackTargets} for the `--json` `targets[]` contract (`projects/aoe-attack-headline.md`
 * D2: one `{ target, outcome, damage }` per `to_hit` segment, single-target included) and for the
 * one-target `beforeHp`/`afterHp`/`damage`/`hit` fields. Segmentation is the shared
 * `segmentAtToHit` (`@lancer-vtt/rules`); steps before the first `to_hit` carry no per-target
 * outcome and are dropped here, as they always were.
 *
 * **Heat is never "damage" here.** A heat-typed `DamageStep` routes to the heat track, never HP, so
 * a segment's `damage` sums every non-heat `DamageStep.final` in it.
 */
import type { CombatantId, ResolutionAbout, ResolvedStep } from "@lancer-vtt/domain";
import { narrateResolution, segmentAtToHit, type NarratedResolution, type ReceiptRow } from "@lancer-vtt/rules";
import { splitResolutionNotes } from "@lancer-vtt/shared";

/** One target's outcome inside an attack-family resolution — the `--json` `targets[]` shape (D2). `damage` is that segment's HP-typed (non-heat) `DamageStep.final` sum. */
export type AttackTargetOutcome = {
  target: CombatantId;
  outcome: "hit" | "crit" | "miss";
  damage: number;
};

/**
 * One {@link AttackTargetOutcome} per `to_hit` segment, in recorded (fan-out) order. Empty when the
 * resolution carries no `to_hit` (an Invisible target's outright `miss_chance`, a head-less
 * resolution).
 */
export function attackTargets(steps: readonly ResolvedStep[]): AttackTargetOutcome[] {
  return segmentAtToHit(steps).segments.map((seg) => {
    const toHit = seg[0] as Extract<ResolvedStep, { op: "to_hit" }>;
    const damage = seg.reduce((sum, s) => sum + (s.op === "damage" && s.dtype !== "heat" ? s.final : 0), 0);
    return { target: toHit.target, outcome: toHit.result, damage };
  });
}

/**
 * Every CLI verb's hook into the shared narrator (resolution-narration 1.5) — a thin forward to
 * {@link narrateResolution}, which is total since `narration-ledger-retirement` 3.3.
 *
 * **All five CLI sites call this now (2.4).** `barrage` was the last holdout, and its reason had
 * already changed once: through 2.1 a Barrage and an area fan-out were believed indistinguishable
 * by step list, so the verb's abstention was load-bearing. Measured off a real Barrage's
 * `feed.jsonl` (2026-09-06) that premise was wrong — each Barrage shot is its own single-`to_hit`
 * resolution (`decisions/0049`) — and 2.2 put the Barrage facts on the record
 * (`about.barrage`/`about.noBonus`) so the narrator recognizes such a shot itself; 2.4 then wired
 * `barrage`, `release`, and the two autoplay trace lines. **Live state each of those sites also
 * prints — a Barrage's mid-attack lock, a released hold — is NOT narrated**: it is not on the
 * record, so it rides in as a {@link narrationLines} `trailing` row (`CHAIN`, `HOLD`).
 */
export function narrateAttackOutcome(
  steps: readonly ResolvedStep[],
  about: ResolutionAbout | undefined,
  nameOf: (id: CombatantId) => string,
): NarratedResolution {
  return narrateResolution({ steps, kind: "attack", about, names: nameOf });
}

/** Fixed label-column width for a narrated receipt row (`TO HIT`/`DAMAGE`/`ARMOR`/`RESULT`/…) —
 * left-aligned in this column, matching `projects/resolution-narration/spec.md`'s own worked
 * examples verbatim (the longest label, `TO HIT`/`DAMAGE`, is 6 chars + 4 trailing spaces).
 *
 * **It is a MINIMUM, not a cap** — see {@link receiptLine}. `resolution-narration` 2.5 added a
 * `MISS CHANCE` label (11 chars) that overflows it; a bare `padEnd` leaves such a label butted
 * straight against its text with no gap at all (`MISS CHANCEGoblin-4 — 50% …`, measured live
 * before the fix). */
const RECEIPT_LABEL_WIDTH = 10;

/**
 * Render one narrated {@link ReceiptRow} as a printable terminal line, two-space indented. The
 * label column (fixed-width, left-aligned) is THIS function's job; a `sub` row (no label) gets
 * the same indent with no label text — `row.text`'s own internal column alignment is already
 * baked in by the narrator (C1) and is never touched here (must print in a monospace terminal,
 * same rendering contract `ResultCard.tsx`'s receipt honors in the browser).
 *
 * A `divider` row — an area attack's `vs <target>` header (resolution-narration 2.1) — prints
 * flush AT the label column with no padding of its own, matching
 * `projects/resolution-narration/spec.md`'s own area worked example. It is a heading, not a
 * labelled row: padding it into the text column would make it read as another value.
 */
export function receiptLine(row: ReceiptRow): string {
  if (row.divider) return `  ${row.text}`;
  // A label at or past the column width still gets ONE space before its text — `padEnd` alone
  // never truncates and never adds a separator, so an 11-char label would print flush against
  // its own value. Every label shorter than the width pads exactly as it always did.
  const width = Math.max(RECEIPT_LABEL_WIDTH, row.label.length + 1);
  const label = row.label ? row.label.padEnd(width) : " ".repeat(RECEIPT_LABEL_WIDTH);
  return `  ${label}${row.text}`;
}

/**
 * Render one narrated resolution as the exact lines a CLI verb prints — the ONE composer for
 * every narrated attack-family site (resolution-narration 2.4). Before 2.4 the story/warnings/
 * receipt printing loop lived inline in the `attack`/`force attack` handler and nowhere else;
 * `barrage` and `release` would each have grown their own copy, which is the drift this whole
 * project exists to end. Returns lines rather than printing them so the composition is unit-
 * testable without capturing stdout.
 *
 * The order is fixed and byte-identical to what `attack`/`force attack` printed before 2.4:
 *   1. `narrated.story` — the story line, unprefixed (it already names actor, weapon, target(s)
 *      and outcome(s), so no `<verb> <attacker> → <target>:` echo).
 *   2. `  ! <warning>` per advisory resolver warning (IMMUNE/no-effect, Invisible miss-chance,
 *      area-LoS exclusion) — printed so a player learns *why* a target took no effect.
 *   3. the receipt, one {@link receiptLine} per row, with a blank line ahead of every `vs
 *      <target>` divider except the first (pure terminal presentation; the narrator emits no
 *      blank rows and the browser gets the same separation from CSS margin).
 *   4. `trailing` — caller-owned rows appended after the receipt.
 *
 * **`trailing` is where LIVE state goes, and only live state.** The narrator reads the recorded
 * step list and `about` breadcrumb alone; a Barrage's mid-attack lock (`activeAttack`) and a
 * prepared action's cleared hold are neither, so they can never come off the record
 * (`projects/resolution-narration.md`'s Gotcha: everything about the chain as a whole is LIVE
 * LOCK state, which the CLI verb prints and the narrator by rule cannot read). Nothing that IS
 * on the record belongs here — record it on `about` and let the narrator write it, the way 2.2
 * did for `about.barrage`/`about.noBonus`.
 */
export function narrationLines(args: { narrated: NarratedResolution; warnings?: readonly string[]; trailing?: readonly ReceiptRow[] }): string[] {
  const { narrated, warnings = [], trailing = [] } = args;
  const lines: string[] = [narrated.story];
  const split = splitResolutionNotes(warnings);
  for (const n of split.notes) lines.push(`  ${n}`);
  for (const w of split.warnings) lines.push(`  ! ${w}`);
  narrated.receipt.forEach((row, i) => {
    if (row.divider && i > 0) lines.push("");
    lines.push(receiptLine(row));
  });
  for (const row of trailing) lines.push(receiptLine(row));
  return lines;
}
