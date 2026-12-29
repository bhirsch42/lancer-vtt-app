/**
 * Guard: pins the rules-copy registry (`frontend/src/rulesCopyRegistry.ts`) against the copy the
 * app actually renders — the permanent replacement for a family of defect this workspace has now
 * corrected by hand **seven times**.
 *
 * Read `rulesCopyRegistry.ts`'s module doc first; it carries the three defect shapes, the
 * `-1 accuracy`-is-correct boundary, and why the corpus is built from rendered strings rather
 * than source text. This file is only the enforcement.
 *
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 * THE THREE PROPERTIES THE BRIEF ASKED FOR, AND HOW EACH IS MET
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 *
 * **1. It actually discriminates.** Two mechanisms, because either alone can go hollow.
 *
 *   - *The rule side.* Every `CopyRule` carries a `witness`: the verbatim historical defective
 *     string. "the rule's pattern matches its own witness" asserts the regex is live — a pattern
 *     narrowed until it catches nothing would fail here rather than passing as a clean sweep.
 *     This is the answer to `CLAUDE.md`'s (c): a pattern that greps for a string nothing produces
 *     is decoration, and it cannot flake red, so it has to be positively witnessed.
 *   - *The corpus side.* Every rule also carries `mustAppear`: the CORRECTED phrasing, which has
 *     to be somewhere in the corpus. That is what establishes the window the absence is asserted
 *     in. Without it, deleting the cover rows or renaming `STATUS_BLURBS` would turn this file
 *     green forever while sweeping nothing — and `mustAppear` is not free of the same pathology
 *     either (`CLAUDE.md`: "a POSITIVE assertion can have the same pathology"), which is why it
 *     is a *specific* corrected phrasing rather than "some string exists".
 *
 *   **Mutation-checked before being trusted**, 2026-08-31, and reported rather than asserted here
 *   (a self-mutating test proves nothing about the un-mutated file). Each of the three rules was
 *   verified red by reverting one real copy string to its historical defective wording:
 *   `LEGEND_COPY.hard.detail` → "−2 to attacks against a target sheltering here" (rule 1 red),
 *   `LEGEND_COPY.dangerous.detail` → "…unless an ENGINEERING check beats 10" (rule 2 red),
 *   `STATUS_BLURBS["Danger Zone"]` → "at or below half of maximum heat capacity…" (rule 3 red).
 *   All three reverted; the suite is green on the real copy.
 *
 * **2. It cannot fire on the legitimate `-1 accuracy` sites.** Structurally, not by regex care.
 * The corpus is built by CALLING copy tables and folds, so it contains only strings the app can
 * put on a screen. `attackerAccuracy: -1`, `coverAcc: -1`, `tg_inaccurate` and Crack Shot are
 * engine values in source files this pin never opens. Widening it into a repo-wide or file-scoped
 * scan would break that guarantee immediately — several doc comments deliberately QUOTE the
 * defective wording so the next reader understands the trap, and a file scan would fire on the
 * most valuable annotations in the repo. Extend by exporting copy as data, never by scanning.
 *
 * **3. It follows the registry-plus-pin idiom** (`scripts/try-allowlist.ts` +
 * `shared/src/tryAllowlist.pin.test.ts`, `scripts/e2e-flows.ts` +
 * `frontend/e2e/flowRegistry.pin.test.ts`, `scripts/proof-scripts.ts` + `cli/src/smokeTier.pin.test.ts`): the data lives in
 * its own importable module, the guard imports the REAL object rather than scraping its source,
 * every entry carries a written reason, and a stale entry FAILS rather than silently exempting
 * nothing. There is no allowlist — a rules claim that the engine contradicts has no legitimate
 * exception, and a rule that would need one is a rule that was written too broadly.
 *
 * It runs in the ordinary `bun test` (`shared+frontend+packages` shard), in milliseconds, with no
 * DOM and no server — deliberately not an e2e, because the point is that it runs on every commit.
 */
import { describe, expect, test } from "bun:test";
import { COPY_RULES, COPY_SOURCES, rulesCopyCorpus } from "./rulesCopyRegistry";

const corpus = rulesCopyCorpus();

describe("Rules-copy registry pin — the surfaces", () => {
  test("the registry is not empty (4 sources when the pin landed)", () => {
    expect(COPY_SOURCES.length).toBeGreaterThanOrEqual(4);
  });

  test("the corpus has something to sweep (a fixture that yields nothing would pass vacuously)", () => {
    // The exact hollow-negative shape the other pins exist to kill: if `describeCell`'s fixture
    // stopped producing descriptions, or a copy table were renamed to `{}`, every absence check
    // below would go green measuring nothing. 300+ strings on the day this landed.
    expect(corpus.length).toBeGreaterThan(200);
  });

  test("every registered source yields at least one non-empty string", () => {
    const silent = COPY_SOURCES.filter((s) => s.strings().filter((t) => t.trim().length > 0).length === 0).map((s) => s.id);
    expect(silent).toEqual([]);
  });

  test("every source names the module its copy lives in, and it is a real path shape", () => {
    const bad = COPY_SOURCES.filter((s) => !/^(frontend|packages|cli|backend|shared)\/.+\.tsx?$/.test(s.module)).map((s) => s.id);
    expect(bad).toEqual([]);
  });

  test("every source's reason stands on its own as a justification, not a label", () => {
    // Same floor as the try-gate's un-classed reasons: a reason is the only thing a reader gets,
    // so it has to be a sentence. This is what keeps "it's copy" from being a valid entry.
    expect(COPY_SOURCES.filter((s) => s.reason.trim().length < 60).map((s) => s.id)).toEqual([]);
  });

  test("source ids are unique (a duplicate would make a failure message ambiguous)", () => {
    expect(new Set(COPY_SOURCES.map((s) => s.id)).size).toBe(COPY_SOURCES.length);
  });
});

describe("Rules-copy registry pin — the rules are live, not decoration", () => {
  test("every rule carries a book-cited reason, not a label", () => {
    expect(COPY_RULES.filter((r) => r.reason.trim().length < 80).map((r) => r.id)).toEqual([]);
  });

  test("every rule cites a page of the book, so a future reader can check it rather than trust it", () => {
    expect(COPY_RULES.filter((r) => !/\bp\.\d+/.test(r.reason)).map((r) => r.id)).toEqual([]);
  });

  test.each(COPY_RULES.map((r) => [r.id, r] as const))(
    "%s — the pattern matches its own witness (a rule that stops catching its historical defect is decoration)",
    (_id, rule) => {
      expect(rule.witness).toMatch(rule.pattern);
    },
  );

  test.each(COPY_RULES.map((r) => [r.id, r] as const))(
    "%s — the corrected phrasing IS in the corpus (this is the window the absence below is asserted in)",
    (_id, rule) => {
      // Without this the rule below is a pure negative: delete the copy it guards and the sweep
      // reads as clean forever. `mustAppear` is the positive event that must precede the absence.
      const found = corpus.filter((c) => rule.mustAppear.test(c.text));
      expect(found.length).toBeGreaterThan(0);
    },
  );

  test("rule ids are unique", () => {
    expect(new Set(COPY_RULES.map((r) => r.id)).size).toBe(COPY_RULES.length);
  });
});

describe("Rules-copy registry pin — the boundary the rules must not cross", () => {
  // The whole difficulty of this pin. RAW's OWN player-facing phrasing is "+1 Accuracy" and
  // "+1 Difficulty" — positive counts of d6 — and four shipped blurbs use it correctly (Lock On,
  // Prone, Bolster, Impaired). A rule broad enough to catch "−2 to attacks" but written one notch
  // wider catches all four, and then it gets an allowlist entry and stops meaning anything.
  //
  // So the corpus deliberately CONTAINS those four, and the sweep below runs over them. This test
  // makes that non-accidental: it fails if the correct phrasings leave the corpus (the rules would
  // then be sweeping a corpus that can't disprove them) AND it fails, via the sweep, if anyone
  // widens a rule until it bites them.
  const RAW_CORRECT = [
    "an attacker may consume this for +1 accuracy against you, then it clears", // Lock On
    "attacks against you get +1 accuracy; you're Slowed and count as moving in difficult terrain", // Prone
    "+2 accuracy to your next save or skill check, then it's spent", // Bolster
    "+1 difficulty on all attacks, saves, and skill checks", // Impaired
  ];

  test.each(RAW_CORRECT)("the corpus carries RAW's own count phrasing: %s", (text) => {
    expect(corpus.map((c) => c.text)).toContain(text);
  });

  test.each(RAW_CORRECT.flatMap((text) => COPY_RULES.map((r) => [r.id, text, r] as const)))(
    "%s does not fire on the correct phrasing: %s",
    (_id, text, rule) => {
      expect(rule.pattern.test(text)).toBe(false);
    },
  );
});

describe("Rules-copy registry pin — the sweep", () => {
  test.each(COPY_RULES.map((r) => [r.id, r] as const))(
    "%s — no rendered rules copy carries the banned phrasing",
    (_id, rule) => {
      const hits = corpus.filter((c) => rule.pattern.test(c.text)).map((c) => `${c.source}: ${c.text}`);
      // The message a future agent reads on a red is the rule's own reason — the book citation and
      // what the engine does — so the fix is stated at the failure rather than looked up.
      expect(hits, `${rule.id}\n${rule.reason}`).toEqual([]);
    },
  );
});
