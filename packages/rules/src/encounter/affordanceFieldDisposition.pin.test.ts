/**
 * **Every field of the affordance record has a declared disposition, and this pin is what says the
 * list stays complete.**
 *
 * `decisions/0176` collapsed five parallel string-keyed maps into ONE frozen
 * {@link "@lancer-vtt/domain".Affordance} record per action plus ONE
 * {@link "@lancer-vtt/domain".AffordanceStateEntry} per ledger slot. The whole action economy now
 * hangs on that struct, which means a field added to it without a decision about **what freezes
 * it, what the door does with it, and whether it needs ledger handling** is a live hole that no
 * ordinary test can see — because *a field nothing reads yet cannot be wrong yet*.
 *
 * **This project shipped exactly that defect once, and it is the reason this file exists.**
 * `resolveAffordance`'s arm 3 built the talent rank `t_leader:1` as
 * `{kind:"granted", itemId:"t_leader", index:1}` — a `source` naming a nonexistent `t_leader`
 * entry at clause 1. Its own phase's suite passed legitimately, because at that point every
 * consumer read `key` and nothing read `source`. It went live two phases later, when
 * `gatherActions` started driving a clause gather off the structured address. Nothing was red in
 * between. **This file is the thing that would have been red in between**: a field whose
 * disposition is declared but whose name never appears in the code that disposition names fails,
 * naming the map to fix.
 *
 * It is the affordance-side sibling of {@link resolvedFieldDisposition.pin.test.ts} (same
 * mechanism, same two-direction reconciliation, same "the map is not the whole check" rule) and
 * complements {@link affordanceTable.pin.test.ts}, which pins the *values* a real spawn freezes.
 * That pin asks "did the freezers produce the right records for today's fields"; this one
 * asks "is there a fifth field nobody decided anything about."
 *
 * ## The six dispositions (see {@link DISPOSITIONS})
 *
 * - `the-ledger-key` — `Affordance.key` alone. The one field with a home on **both** sides of the
 *   freeze/play line: written into `base.affordances` at spawn, matched by the door, and used
 *   verbatim as the `current.affordanceState` slot. Asserted below to be exactly one field so the
 *   bucket cannot become a way to skip the negative arms every other bucket carries.
 * - `frozen-and-door-resolved` — frozen at spawn AND read by the door to settle the carrier class.
 * - `frozen-economy-fact` — frozen at spawn, read at gate time, and **deliberately invisible to
 *   the door**: `resolveAffordance` settles the class and hands the whole record on, so a gate
 *   that consulted the economy at the door would be a second, unreviewed place legality is decided.
 * - `door-resolved-address` — a member of the `AffordanceSource` union. Minted by the spawn walk
 *   that already holds it and consumed by the door's class dispatch.
 * - `frozen-economy-facet` — a member of `AffordanceCap` (the rate) or `AffordanceLimited` (the
 *   Limited pool, `decisions/0202`). Minted by the freezers; never at play.
 * - `ledgered-at-play` — written by `applyResolved`'s ledger writers and **by nothing at spawn**.
 *   A spawn freezer that wrote one of these would be freezing play-time state into `base`.
 * - `frozen-display-fact` — frozen at spawn for a reader outside the economy (the narrator's
 *   `about.item`), and invisible to the door and the ledger: no legality decision may hang on it.
 *
 * ## What is checked against real code, and what is only asserted
 *
 * **Checked.** Each disposition names bodies its field's name must (and must not) appear in, and
 * those bodies are read out of the shipped source: the freeze join `buildAffordances`, the whole
 * of the two cap/record freezers, the door `resolveAffordance`, and `applyResolved`'s three
 * `withAffordance*` ledger writers. Declaring a field `frozen-and-door-resolved` and never
 * writing the freeze — the shape of the `t_leader:1` defect — fails here.
 *
 * **Only asserted, and named as such so nobody mistakes it for a check:** the *reader* half of
 * every `why` below ("read at the gate", "read by the commit extractor"). A static grep cannot
 * carry it: `.cap`, `.uses`, `.max`, `.source`, `.index` and `.limited` are all extremely common
 * property names on completely unrelated shapes across `packages/domain` and `packages/rules`
 * (`.uses` alone hits a dozen files that have never heard of an affordance), so a reader-side
 * check would be satisfied by noise and would go green for the wrong reason forever — the
 * hollow-positive pathology the repo's own e2e guidance warns about. The reader claims are
 * documentation for the next author; the writer claims are enforced.
 *
 * **One acknowledged limit.** `freezeOverlayAffordances` is a *second* writer of record literals
 * (the overlay-minted `ms_custom_paint_job:0` charge) and is deliberately not required to mention
 * every frozen field — it legitimately mints no `recharge`. So a new `Affordance` field is checked
 * to reach the join, not to reach every literal. Widening it would false-red on shipped code.
 *
 * ## Scope
 *
 * The field lists are read off `packages/domain/src/encounter/model/affordance.ts`, never
 * hand-maintained here — a hand-kept list is the exact thing this file is supposed to make
 * impossible. Weapon instances share `AffordanceStateEntry` (`decisions/0176` ruling 1) but bring
 * no frozen fields of their own; their frozen half rides `WeaponProfile` and is out of scope.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The four bodies a disposition can name. Each is read out of the shipped source below. */
type BodyName = "the frozen join" | "the freezers" | "the door" | "the ledger writers";

type DispositionKind =
  | "the-ledger-key"
  | "frozen-and-door-resolved"
  | "frozen-economy-fact"
  | "door-resolved-address"
  | "frozen-economy-facet"
  | "ledgered-at-play"
  | "frozen-display-fact";

/**
 * What each disposition *claims*, mechanically. `mustAppear` is the half a map alone cannot state
 * — the `t_leader:1` shape is a declared disposition with no code behind it — and `mustNotAppear`
 * is what stops a field drifting across the freeze/play line without anyone noticing.
 */
const RULES: Record<DispositionKind, { mustAppear: BodyName[]; mustNotAppear: BodyName[] }> = {
  "the-ledger-key": { mustAppear: ["the frozen join", "the door", "the ledger writers"], mustNotAppear: [] },
  "frozen-and-door-resolved": { mustAppear: ["the frozen join", "the door"], mustNotAppear: ["the ledger writers"] },
  "frozen-economy-fact": { mustAppear: ["the frozen join"], mustNotAppear: ["the door", "the ledger writers"] },
  "door-resolved-address": { mustAppear: ["the freezers", "the door"], mustNotAppear: ["the ledger writers"] },
  // No `the frozen join` arm either way: the join deals in whole `cap`/`limited` objects and never
  // names a facet, so requiring one would be false and forbidding one would assert nothing.
  "frozen-economy-facet": { mustAppear: ["the freezers"], mustNotAppear: ["the door", "the ledger writers"] },
  "ledgered-at-play": { mustAppear: ["the ledger writers"], mustNotAppear: ["the frozen join", "the freezers"] },
  "frozen-display-fact": { mustAppear: ["the frozen join"], mustNotAppear: ["the door", "the ledger writers"] },
};

type Disposition = { where: DispositionKind; why: string };

/**
 * **The disposition map**, keyed by type name and then field name — one entry per member of the
 * five types `affordance.ts` declares. **If this test sent you here: pick the bucket your new
 * field belongs in, write a real `why`, and then go make the code actually do that** — a
 * disposition with no line behind it in the body it names is precisely the hole this file exists
 * to close.
 */
const DISPOSITIONS: Record<string, Record<string, Disposition>> = {
  Affordance: {
    key: {
      where: "the-ledger-key",
      why: "The ONE serialized id. Spelled only by `affordanceKey()` (never hand-built), matched by the door's exact arm, and used verbatim as the `current.affordanceState` slot — the only field of any of these types living on BOTH sides of the freeze/play line, which is why it gets a bucket of its own instead of sharing a `frozen-*` one.",
    },
    source: {
      where: "frozen-and-door-resolved",
      why: "The structured, class-aware address. Minted by the spawn walk that already holds the item id and the affordance-space index — never recovered by parsing `key` — and read by the door's granted arm, which matches a bare wire id against `source.itemId` on the carrier's own records. Play never writes it.",
    },
    cap: {
      where: "frozen-economy-fact",
      why: "The RAW frequency rate, joined in from the sibling freezers. ASSERTED, not checked here: it is read at the legality gate and by the bar, and spent on its grain's ledger at `key`. The door must not touch it — `resolveAffordance` settles the CLASS and hands the whole record on.",
    },
    limited: {
      where: "frozen-economy-fact",
      why: "The `Limited {N}` charge pool (`decisions/0202`), joined in beside the rate: an action can carry both (Drop Bomb's 1/round and Limited 3). ASSERTED, not checked here: the gate and the bar read it, the referee spends it at `pool ?? key`, and the commit extractor reads it alone to persist a spent charge until Full Repair. The door must not touch it.",
    },
    recharge: {
      where: "frozen-economy-fact",
      why: "The `tg_recharge` target N. Separate from `cap` on purpose (`decisions/0176`): Recharge is a stochastic 'fired, awaiting a d6 >= N' gate and a cap is a counted allowance; they meet only at the read-time usability predicate. Its play-time half is `AffordanceStateEntry.discharged`, not a write back onto the record.",
    },
    name: {
      where: "frozen-display-fact",
      why: "The carrying item's display name, joined in from the mint walks that already read the compendium record (`narration-ledger-retirement` 2.2). ASSERTED, not checked here: the referee reads it into `about.item` so the narrator can name a thrown grenade with no compendium in reach. Nothing in the economy may read it.",
    },
  },
  AffordanceSource: {
    kind: {
      where: "door-resolved-address",
      why: "The class discriminant. The door branches on it BEFORE any colon is parsed, which is what stops a talent rank's `<talentId>:<rank>` being read as a granted action index — the `t_leader:1` defect in this file's header.",
    },
    itemId: {
      where: "door-resolved-address",
      why: "The granted class's entry id. The door's bare arm matches a wire id against this across the carrier's actual records, never by constructing `${wireId}:0` — right for every bare-fired entry in today's corpus and wrong the first time a deployable-bearing one (`ms_pattern_a_smoke_charges`, `:0` grenade + `:1` mine) is fired bare.",
    },
    index: {
      where: "door-resolved-address",
      why: "The position in `decisions/0123`'s unified affordance space (`actions[]` first, then `deployables[]`, one flat index). Frozen from the mint; the door reads it to order an ambiguous multi-match's rejection so the message names the candidates in a stable order.",
    },
    entityId: {
      where: "door-resolved-address",
      why: "The effect class's whole and correct address — no index, deliberately, because that class's cap is frozen entry-level and an entry-level fire is the only thing that could consume it correctly. The door's last arm synthesizes a capless record of this shape for any id the carrier froze nothing for.",
    },
  },
  AffordanceCap: {
    grain: {
      where: "frozen-economy-facet",
      why: "turn / round / scene — the window the rate is counted in. Minted by `parseActionFrequency` from a RAW `frequency` string. ASSERTED, not checked here: the budget handler branches on it to pick the reset cadence, and the gate picks the round or per-affordance ledger off it.",
    },
    max: {
      where: "frozen-economy-facet",
      why: "The rate's allowance per grain, from the same `frequency` mint. ASSERTED, not checked here: the gate compares the round or per-affordance ledger's count at `key` against it.",
    },
  },
  AffordanceLimited: {
    max: {
      where: "frozen-economy-facet",
      why: "The charge count, from a `tg_limited` tag (item or action level) or the overlay arm's authored `limitedUses.max`. ASSERTED, not checked here: the gate compares the per-affordance ledger's `uses` at `pool ?? key` against it, and the commit extractor persists that count so it clears on Full Repair instead of free every encounter.",
    },
    pool: {
      where: "frozen-economy-facet",
      why: "An optional shared counter key, set by the item-level `tg_limited` arm (`pool: itemId`) so a thrown grenade and its deployable mine drain one RAW charge pool. Because it names the item, it also keeps the pool off a scene-grain rate's `key` slot when one action carries both facts (AGNI's 1/scene and Limited 1).",
    },
  },
  AffordanceStateEntry: {
    uses: {
      where: "ledgered-at-play",
      why: "The consumed count against a scene-grain `cap` rate (at `key`) or a `limited` pool (at `pool ?? key`). Written only through `applyResolved`'s `withAffordance*` helpers, which honour the sparse-absent convention (a zeroed entry is DELETED, not left as residue) so a spend-then-undo restores genuine absence rather than an equivalent-looking object.",
    },
    discharged: {
      where: "ledgered-at-play",
      why: "Recharge's binary 'fired, awaiting the roll' flag, mirrored onto the ledger from the `discharge_set` step. Ledger-only for the same reason as `uses`: a spawn freezer that wrote it would be freezing play-time state into a base that is supposed to be a spawn snapshot.",
    },
  },
};

/** Strip block and line comments — the field docs quote sibling field names constantly. */
function stripComments(raw: string): string {
  return raw.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
}

/**
 * Pull one top-level declaration out of a stripped source. The `\n\}$` is line-anchored (`m`) on
 * purpose: a bare `\n\}` would stop at the `}): Affordance[] {` line that closes an args-object
 * type annotation, silently handing back a signature instead of a body.
 */
function declaration(src: string, re: RegExp): string {
  return re.exec(src)?.[0] ?? "";
}

const RULES_DIR = import.meta.dir;
const PACKAGES = join(RULES_DIR, "..", "..", "..");
const read = (...parts: string[]): string => stripComments(readFileSync(join(PACKAGES, ...parts), "utf8"));

const modelSrc = read("domain", "src", "encounter", "model", "affordance.ts");
const actionFreezeSrc = read("rules", "src", "encounter", "spawn", "actionFreeze.ts");
const effectFreezeSrc = read("rules", "src", "encounter", "spawn", "effectFreeze.ts");
const carriedSrc = read("rules", "src", "encounter", "economy", "carriedActions.ts");
const applyResolvedSrc = read("domain", "src", "encounter", "applyResolved.ts");

const BODIES: Record<BodyName, string> = {
  // `buildAffordances` — the ONE join every spawn adapter (mech, pilot, NPC, on-foot pilot block)
  // runs to turn "which affordances exist" + "which carry an economy fact" into records.
  "the frozen join": declaration(actionFreezeSrc, /export function buildAffordances\([\s\S]*?\n\}$/m),
  // Both freeze files whole: economy facets are computed across several small helpers
  // (`parseActionFrequency`, `actionLimited`, `freezeActionCaps`, the overlay arm, and the
  // effect-class twins), so the file is the honest unit here rather than any one function.
  "the freezers": `${actionFreezeSrc}\n${effectFreezeSrc}`,
  // `resolveAffordance` — the one door parser, and the only surviving class-aware read of a wire id.
  "the door": declaration(carriedSrc, /export function resolveAffordance\([\s\S]*?\n\}$/m),
  // `applyResolved`'s three `withAffordance*` helpers, the only writers of `current.affordanceState`.
  // `Math.<method>` is stripped: `withAffordanceUses` clamps with `Math.max`, which would otherwise
  // make `AffordanceCap.max` look like it is written at play time.
  "the ledger writers": declaration(
    applyResolvedSrc,
    /function withAffordanceEntry\([\s\S]*?\nfunction withAffordanceUses\([\s\S]*?\n\}$/m,
  ).replace(/\bMath\.\w+/g, ""),
};

/** Whole-identifier match, so `limitedUses` never counts as a hit for `uses`. */
function mentions(body: string, field: string): boolean {
  return new RegExp(`(?<![A-Za-z0-9_$])${field}(?![A-Za-z0-9_$])`).test(body);
}

/**
 * The field lists, read off the TYPE. The three object types are line-anchored so a nested inline
 * member could never be mistaken for a top-level field; `AffordanceSource` is a union of two
 * one-line object literals, so its members are collected across the whole declaration and deduped
 * (`kind` appears in both arms).
 */
function fieldsOf(typeName: string): string[] {
  if (typeName === "AffordanceSource") {
    const body = /export type AffordanceSource =([\s\S]*?);\n/.exec(modelSrc)?.[1] ?? "";
    return [...new Set([...body.matchAll(/(\w+):/g)].map((m) => m[1]!))];
  }
  const body = new RegExp(`export type ${typeName} = \\{([\\s\\S]*?)\\n\\}`).exec(modelSrc)?.[1] ?? "";
  return [...body.matchAll(/^\s*(\w+)\??:/gm)].map((m) => m[1]!);
}

const TYPE_NAMES = ["Affordance", "AffordanceSource", "AffordanceCap", "AffordanceLimited", "AffordanceStateEntry"];

describe("every affordance-record field has a declared disposition", () => {
  test("the types are found and their fields are readable (the regexes still work)", () => {
    // Without this, a rename or a reformat that broke a regex would empty a field list and every
    // reconciliation below would pass vacuously — green, and guarding nothing.
    expect(fieldsOf("Affordance")).toContain("source");
    expect(fieldsOf("AffordanceSource")).toContain("itemId");
    expect(fieldsOf("AffordanceCap")).toContain("grain");
    expect(fieldsOf("AffordanceLimited")).toContain("pool");
    expect(fieldsOf("AffordanceStateEntry")).toContain("discharged");
    expect(TYPE_NAMES.every((t) => fieldsOf(t).length >= 2)).toBe(true);
  });

  test("all four checked bodies are found (the extraction regexes still work)", () => {
    // Same vacuity guard, one level down: an empty body would make every `mustNotAppear` arm pass
    // and turn every `mustAppear` arm into a blanket failure, which is at least loud — but an
    // almost-empty one (a signature instead of a body) is the silent case, so assert a landmark.
    expect(BODIES["the frozen join"]).toContain("affordanceKey(source)");
    expect(BODIES["the freezers"]).toContain("tg_limited");
    expect(BODIES["the door"]).toContain("granted.filter");
    expect(BODIES["the ledger writers"]).toContain("delete nextTable[key]");
  });

  test("the map declares exactly the five types affordance.ts exports", () => {
    // Both directions on the TYPE list too — a fifth exported type here would otherwise be
    // covered by nothing at all, and the per-field reconciliation below would never notice.
    expect(Object.keys(DISPOSITIONS).sort()).toEqual([...TYPE_NAMES].sort());
  });

  test("`the-ledger-key` is exactly one field — the bucket that skips the negative arms cannot widen", () => {
    const keyed = Object.entries(DISPOSITIONS).flatMap(([t, fields]) =>
      Object.entries(fields)
        .filter(([, d]) => d.where === "the-ledger-key")
        .map(([f]) => `${t}.${f}`),
    );
    expect(keyed).toEqual(["Affordance.key"]);
  });

  test("no field is missing a disposition (add it to DISPOSITIONS in this file)", () => {
    const undeclared = TYPE_NAMES.flatMap((t) =>
      fieldsOf(t)
        .filter((f) => DISPOSITIONS[t]?.[f] === undefined)
        .map(
          (f) =>
            `${t}.${f} has NO DISPOSITION. Add "${f}" to DISPOSITIONS.${t} in ` +
            `packages/rules/src/encounter/affordanceFieldDisposition.pin.test.ts, with a real ` +
            `\`why\`, and then go make the code do what you declared — a disposition with no line ` +
            `behind it in the body it names is the exact defect this file exists to catch.`,
        ),
    );
    expect(undeclared).toEqual([]);
  });

  test("no disposition names a field that no longer exists (delete the stale entry)", () => {
    const stale = Object.entries(DISPOSITIONS).flatMap(([t, fields]) =>
      Object.keys(fields)
        .filter((f) => !fieldsOf(t).includes(f))
        .map((f) => `DISPOSITIONS.${t} declares "${f}", which is no longer a field of ${t} — remove it.`),
    );
    expect(stale).toEqual([]);
  });

  test("every `why` is a real written reason, not a restatement of the bucket", () => {
    // The reason is what the next author actually reads; a one-word placeholder would leave the
    // map technically complete and practically useless.
    const thin = Object.entries(DISPOSITIONS).flatMap(([t, fields]) =>
      Object.entries(fields)
        .filter(([, d]) => d.why.trim().length < 80)
        .map(([f]) => `${t}.${f}'s \`why\` is too short to be a reason — say what freezes it, what reads it, and why.`),
    );
    expect(thin).toEqual([]);
  });

  // ── the dispositions are checked against the shipped bodies ──────────────────────────

  test("every field's name appears in each body its disposition claims writes or reads it", () => {
    const missing = Object.entries(DISPOSITIONS).flatMap(([t, fields]) =>
      Object.entries(fields).flatMap(([f, d]) =>
        RULES[d.where].mustAppear
          .filter((b) => !mentions(BODIES[b], f))
          .map(
            (b) =>
              `${t}.${f} is declared "${d.where}", which claims ${b} handle it — but its name ` +
              `never appears there. Either write the handling or change the disposition.`,
          ),
      ),
    );
    expect(missing).toEqual([]);
  });

  test("no field's name appears in a body its disposition says must not touch it", () => {
    const trespassing = Object.entries(DISPOSITIONS).flatMap(([t, fields]) =>
      Object.entries(fields).flatMap(([f, d]) =>
        RULES[d.where].mustNotAppear
          .filter((b) => mentions(BODIES[b], f))
          .map(
            (b) =>
              `${t}.${f} is declared "${d.where}", which says ${b} must NOT touch it — but its ` +
              `name appears there. One of the two is wrong; a frozen fact written at play (or a ` +
              `ledger fact frozen at spawn) is a real defect, not a naming coincidence.`,
          ),
      ),
    );
    expect(trespassing).toEqual([]);
  });
});
