/**
 * **The `ruled-narrative` marker's mechanism** — proves that the optional
 * `OverlayEntry.ruledNarrative` field survives the schema gate and the sidecar load, that it is
 * the ONLY thing that produces the `ruled-narrative` verdict, and that it cannot hide a live
 * clause from a surface.
 *
 * **Data discipline — deliberately the mirror image of `mechanizationVectors.pin.test.ts`'s.**
 * The compendium is the REAL `loadCoreCompendium()` (an entity's RAW mechanical content comes
 * from `lancer-data` and no amount of pack authoring can move it), but every overlay here is
 * **built by this file**, and the fixture — never the shipped pack — pins the verdicts. That is
 * the standing decoupling rule (`cli/src/roster.test.ts` is the worked example): a test
 * asserting "real entity X is unmechanized" against the shipped overlay is falsified by the
 * ordinary act of authoring X, and **every genuinely unmechanized entry is a candidate for
 * authoring**. This file proves the marker MECHANISM works; it deliberately asserts nothing
 * about what the shipped pack currently says.
 *
 * **Exactly one place in this repo is allowed to break when content is authored, and it is the
 * place designed to: `mechanizationCensus.pin.test.ts`.** Not here.
 *
 * **Non-vacuity is established, not assumed.** Every classifier case first asserts its
 * PRECONDITION at runtime — that the entity really does carry uncovered mechanical content and
 * really is matched by no non-overlay vector — so a "the marker flipped it" result can't be an
 * artifact of the entity having been clearable all along.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium, type Compendium } from "@lancer-vtt/compendium";
import {
  classifyMechanization,
  hasUncoveredMechanicalContent,
  matchesNonOverlayVector,
  mechanizationDetail,
} from "./mechanization";
import { reachabilityKindOf } from "./coverage";
import { parseOverlayEntry } from "./schema";
import { parseSidecar, MANIFEST_FILE, OVERLAY_DIR, SIDECAR_FORMAT_VERSION, type SidecarFiles } from "./sidecar";
import type { LoadedOverlay } from "./loader";
import type { OverlayEntry, RuledNarrative } from "./atoms";

const compendium: Compendium = loadCoreCompendium();

/**
 * The entity every classifier case below is built on. Chosen because its RAW `effect` string
 * lives in `lancer-data` — unmovable by pack authoring — so the preconditions this file asserts
 * cannot be invalidated by another lane authoring an overlay entry for it. Nothing here reads
 * the shipped pack: every overlay below is built inline.
 */
const SUBJECT = "ms_manipulators";

const A_RULING: RuledNarrative = {
  reason: "test fixture ruling — RAW confers no combat mechanic",
  ruling: "test fixture citation — where a human wrote it down",
};

/** A test-local overlay containing exactly the entries given. Nothing else resolves. */
function overlayOf(...entries: OverlayEntry[]): LoadedOverlay {
  return Object.fromEntries(entries.map((e) => [e.id, e])) as LoadedOverlay;
}

// ── the schema gate: the field is additive, and an uncited marker cannot be written ───

describe("the schema gate accepts a cited marker, and rejects every shape that would weaken it", () => {
  test("a fully cited marker is accepted, and BOTH strings survive the gate onto the parsed entry", () => {
    const gate = parseOverlayEntry({ id: SUBJECT, effects: [], ruledNarrative: A_RULING });
    expect(gate.success).toBe(true);
    if (!gate.success) return;
    // The point of the assertion: the gate does not merely tolerate the field, it carries it
    // through. A gate that stripped it would leave every marked entry classifying `unmechanized`.
    expect(gate.data.ruledNarrative).toEqual(A_RULING);
  });

  test("an entry with NO marker still validates unchanged — the additive-field guarantee that keeps the shipped pack loadable", () => {
    const gate = parseOverlayEntry({ id: SUBJECT, effects: [] });
    expect(gate.success).toBe(true);
    if (!gate.success) return;
    expect(gate.data.ruledNarrative).toBeUndefined();
  });

  // A bare boolean marks an entry without recording WHY, which recreates exactly the
  // "deliberately blank vs. not yet authored" ambiguity the marker exists to remove. The schema
  // is what makes that unwritable rather than merely discouraged.
  test("a BARE BOOLEAN marker is rejected — the ambiguity the marker exists to remove cannot be re-introduced through it", () => {
    expect(parseOverlayEntry({ id: SUBJECT, effects: [], ruledNarrative: true }).success).toBe(false);
  });

  test.each([
    ["a missing `ruling` citation", { reason: "a reason with no citation" }],
    ["a missing `reason`", { ruling: "a citation with no reason" }],
    ["an empty `reason`", { reason: "", ruling: "cited" }],
    ["an empty `ruling`", { reason: "reasoned", ruling: "" }],
    ["a whitespace-only `reason`", { reason: "   ", ruling: "cited" }],
    ["a whitespace-only `ruling`", { reason: "reasoned", ruling: "\t\n " }],
    ["an unknown extra key inside the marker", { ...A_RULING, approvedBy: "nobody" }],
  ])("rejects %s", (_label, marker) => {
    expect(parseOverlayEntry({ id: SUBJECT, effects: [], ruledNarrative: marker }).success).toBe(false);
  });
});

// ── the classifier: the marker is the only route to the verdict, both directions ──────

describe("the marker is the ONLY thing that produces `ruled-narrative`", () => {
  // The preconditions, asserted at runtime rather than assumed — without these the pair below
  // could pass on an entity that was never going to be reported in the first place.
  test("PRECONDITION: the subject genuinely carries uncovered mechanical content and matches no non-overlay vector", () => {
    const kind = reachabilityKindOf(SUBJECT);
    expect(kind).toBeDefined();
    expect(hasUncoveredMechanicalContent(SUBJECT, kind!, compendium)).toBe(true);
    expect(matchesNonOverlayVector(SUBJECT, kind!, compendium)).toBe(false);
  });

  test("WITHOUT the marker it is `unmechanized` — an unruled entry is REPORTED, never quietly exempted", () => {
    const overlay = overlayOf({ id: SUBJECT, effects: [] });
    expect(mechanizationDetail({ entryId: SUBJECT, compendium, overlay })).toEqual({
      verdict: "unmechanized",
      basis: "uncovered-content",
    });
  });

  test("WITH the marker it is `ruled-narrative` — the converse half, so the pair discriminates rather than half-asserting", () => {
    const overlay = overlayOf({ id: SUBJECT, effects: [], ruledNarrative: A_RULING });
    expect(mechanizationDetail({ entryId: SUBJECT, compendium, overlay })).toEqual({
      verdict: "ruled-narrative",
      basis: "ruled-narrative-marker",
    });
  });

  test("an entity absent from the overlay entirely is never `ruled-narrative` — the verdict is not inferred from anything", () => {
    expect(classifyMechanization({ entryId: SUBJECT, compendium, overlay: overlayOf() })).not.toBe("ruled-narrative");
  });
});

describe("a marker cannot hide a live clause from a surface", () => {
  // The ordering rule in `mechanizationDetail`: the non-empty-effects check runs BEFORE the
  // marker check, so a self-contradictory entry resolves to the safer reading. If this inverted,
  // a stray marker on an authored entry would make a working item render as fiction-only.
  test("an entry carrying BOTH real clauses and a marker classifies `mechanized`, not `ruled-narrative`", () => {
    const overlay = overlayOf({
      id: SUBJECT,
      effects: [{ kind: "modifier", mod: { attackerAccuracy: 1 } }],
      ruledNarrative: A_RULING,
    });
    expect(mechanizationDetail({ entryId: SUBJECT, compendium, overlay })).toEqual({
      verdict: "mechanized",
      basis: "overlay-entry",
    });
  });
});

// ── the sidecar load: the marker survives the production pack path ────────────────────

/** Build a complete in-memory sidecar around the given entries — the same `SidecarFiles` shape `parseSidecar` reads off disk. */
function sidecarOf(...raw: readonly unknown[]): SidecarFiles {
  const ids = raw.map((e) => (e as OverlayEntry).id);
  const files: SidecarFiles = {
    [MANIFEST_FILE]: JSON.stringify({
      id: "test-pack",
      formatVersion: SIDECAR_FORMAT_VERSION,
      schemaVersion: 1,
      atomVocabVersion: 1,
      dependsOn: [],
      enriches: [],
      entries: ids,
    }),
  };
  raw.forEach((e, i) => (files[`${OVERLAY_DIR}/e${i}.json`] = JSON.stringify(e)));
  return files;
}

describe("the marker survives `parseSidecar` — the production load path, not just the single-entry gate", () => {
  test("a marked entry loads, keeps both citation strings, and is rejected by nothing", () => {
    const parsed = parseSidecar(sidecarOf({ id: SUBJECT, effects: [], ruledNarrative: A_RULING }));
    expect(parsed.rejected).toEqual([]);
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.entries[0]!.ruledNarrative).toEqual(A_RULING);
  });

  // The per-entry rejection boundary, exercised on this field specifically: a malformed marker
  // must cost exactly its own entry, never the whole pack. `parseSidecar` still drops the ENTIRE
  // sidecar on a pack-level STRUCTURAL failure (a missing manifest, a stray file, a manifest/
  // overlay id mismatch — unchanged by `decisions/0135`'s 2026-09-03 amendment, which made only
  // the two per-ENTRY buckets tolerant), so "the bad entry throws" would take every sibling with
  // it.
  test("a malformed marker rejects ONLY its own entry — the sibling entry still loads", () => {
    const parsed = parseSidecar(
      sidecarOf({ id: SUBJECT, effects: [], ruledNarrative: { reason: "uncited" } }, { id: "ms_bulwark_mods", effects: [] }),
    );
    expect(parsed.rejected.map((r) => r.id)).toEqual([SUBJECT]);
    expect(parsed.entries.map((e) => e.id)).toEqual(["ms_bulwark_mods"]);
  });
});
