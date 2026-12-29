/**
 * `lvtt overlay` CLI surface — the command-first proof that the overlay toolchain is driveable
 * through the agent surface (no ws, no game). `coverage` renders the gap report;
 * `export`/`validate`/`gaps`/`lint` write, gate, census and lint a sidecar pack.
 * Drives `runOverlay` directly, capturing stdout, asserting shapes + exit codes.
 * The classification + format internals are unit-tested in the rules package (`coverage.test.ts`,
 * `sidecar.test.ts`); this proves the CLI plumbing.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportSidecar, type LintFinding } from "@lancer-vtt/rules";
import { parseArgs } from "./args";
import { runOverlay } from "./overlay-cli";
import { buildCompendium } from "./roster";
import { writeSidecarDir } from "./sidecar";

/** Pack paths resolve from the repo root, so the file passes from any cwd (repo root or `cli/`). */
const REPO_ROOT = join(import.meta.dir, "../..");

/** Run a verb, capturing stdout/stderr; returns the exit code + captured streams. */
async function run(argv: string[], json = false): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const origLog = console.log;
  const origErr = console.error;
  console.log = (...a: unknown[]) => { out += a.join(" ") + "\n"; };
  console.error = (...a: unknown[]) => { err += a.join(" ") + "\n"; };
  try {
    const code = await runOverlay(parseArgs(argv), json, {});
    return { code, out, err };
  } finally {
    console.log = origLog;
    console.error = origErr;
  }
}

const tmps: string[] = [];
async function tmp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "lvtt-sidecar-"));
  tmps.push(dir);
  return dir;
}
afterAll(async () => {
  for (const d of tmps) await rm(d, { recursive: true, force: true });
});

describe("lvtt overlay coverage", () => {
  test("human output shows the tier tally + both gap columns", async () => {
    const { code, out } = await run(["overlay", "coverage"]);
    expect(code).toBe(0);
    expect(out).toContain("Coverage over 36 entries");
    expect(out).toContain("mechanized:");
    expect(out).toContain("UNMET ATOMS");
    expect(out).toContain("UNMET STEPS");
    expect(out).toContain("(none — every clause folds into the calibrated step set)");
  });

  test("--json emits the typed CoverageReport", async () => {
    const { code, out } = await run(["overlay", "coverage"], true);
    expect(code).toBe(0);
    const parsed = JSON.parse(out.trim());
    expect(parsed.ok).toBe(true);
    // SEED_ENTRIES is INTRINSICS-ONLY (34): CONTENT entries live in packs/core-rulebook's
    // sidecar instead, and fx_turn_start_demo stays (engine test scaffolding, deliberately not
    // migrated). See `seedEntries.ts`'s header doc comment for the full intrinsic-catalog
    // enumeration. Plus the marker-only `Cascading` (35) and `COMP/CON Engaged` (36) intrinsic
    // statuses.
    expect(parsed.report.entries).toBe(36);
  });

  test("human output shows the built-ins ledger, grouped by decisions/0055 classification", async () => {
    const { code, out } = await run(["overlay", "coverage"]);
    expect(code).toBe(0);
    expect(out).toContain("Built-ins ledger");
    expect(out).toContain("FIXED");
    expect(out).toContain("CONTENT-SHAPED");
    expect(out).toContain("REACTION_OFFERS");
    expect(out).toContain("packages/rules/src/encounter/reactionRegistry.ts");
  });

  test("human output shows the INERT bucket, now EMPTY — ll0-dsl-primitives-2 Phase A (decisions/0085) fires turn_start for real, so fx_turn_start_demo drops off the report", async () => {
    const { code, out } = await run(["overlay", "coverage"]);
    expect(code).toBe(0);
    // Leadership Die/Argonaut Shield/Bondmate live in packs/core-rulebook (their
    // inert-by-trigger proof lives with the pack's own entry tests).
    // turn_start/turn_end/round_start/round_end/on_attack_declared all fire through
    // `fireTrigger` for real (`resolve/triggers.ts`'s `resolveLifecycleTrigger` + `resolve/attack.ts`'s `fireAttackDeclared`,
    // fired by the room's turn/round-advance hooks) — so the one deliberate fixture clause the
    // intrinsics-only SEED_ENTRIES carries (`fx_turn_start_demo`) is not inert either (it stays
    // in SEED_ENTRIES as harmless test scaffolding — see its own header comment — because it's
    // never gathered by any real combatant).
    expect(out).toContain("INERT (authored `triggered` effects bound to a never-firing trigger point): (none)");
    expect(out).not.toContain('fx_turn_start_demo#0 trigger="turn_start"');
    // A real on_hit clause (mechanized today) must NOT show up as inert.
    expect(out).not.toContain('act_invade#0 trigger="on_hit"');
  });

  test("--json emits the built-ins ledger + the (now empty) INERT bucket alongside the report", async () => {
    const { code, out } = await run(["overlay", "coverage"], true);
    expect(code).toBe(0);
    const parsed = JSON.parse(out.trim());
    expect(parsed.builtinsLedger.length).toBeGreaterThan(0);
    expect(parsed.inert).toEqual([]);
  });

  test("--pack packs/core-rulebook/sidecar: the 3 live on_damage_taken reaction entries are GONE from INERT (Phase 4.2, effects-gather-generalization) — they were false positives, not dead code", async () => {
    // Argonaut Shield#1 / Bondmate#0 / Leadership Die#0 are real, SHIPPED reactive-defenses
    // content — all `on_damage_taken`, all consumed on every qualifying hit via
    // `gatherReaction`'s interception window (`reactionRegistry.ts`), never via `fireTrigger`.
    // An `inertTriggeredClauses` that checks ONLY `FIRED_TRIGGER_POINTS` misreports all three as
    // "loads, validates, never runs." This is the exact regression guard: if the
    // registry-consumed wiring in `overlay-cli.ts` ever drops, this test goes red.
    const { code, out } = await run(["overlay", "coverage", "--pack", join(REPO_ROOT, "packs/core-rulebook/sidecar")]);
    expect(code).toBe(0);
    expect(out).toContain("INERT (authored `triggered` effects bound to a never-firing trigger point): (none)");
    expect(out).not.toContain("Argonaut Shield#1");
    expect(out).not.toContain("Bondmate#0");
    expect(out).not.toContain("Leadership Die#0");
  });

  test("--pack widens the analysis to SEED_ENTRIES ∪ that sidecar's own entries (the live-boot union)", async () => {
    // `coverage` alone only sees the intrinsic SEED_ENTRIES (36) — a GM-installed pack's content
    // is invisible to it unless `--pack <dir>` is given, mirroring the SAME
    // `SEED_ENTRIES ∪ sidecar` union `WorldRooms.boot` composes for a live world
    // (`backend/src/world/rooms.ts`).
    const dir = await tmp();
    const files = exportSidecar(
      [{ id: "mw_test_widget", effects: [{ kind: "modifier", mod: { attackerAccuracy: 1 } }] }],
      { id: "test-pack", enriches: "core" },
    );
    await writeSidecarDir(dir, files);

    const bare = await run(["overlay", "coverage"], true);
    const withPack = await run(["overlay", "coverage", "--pack", dir], true);
    const bareReport = JSON.parse(bare.out.trim());
    const packReport = JSON.parse(withPack.out.trim());
    expect(bareReport.report.entries).toBe(36);
    expect(packReport.pack).toBe(dir);
    expect(packReport.report.entries).toBe(37); // 36 intrinsic + the 1 pack entry
    const ids = packReport.report.perClause.map((c: { entry: string }) => c.entry);
    expect(ids).toContain("mw_test_widget");
  });

  test("no verb → usage error (exit 2)", async () => {
    const { code, err } = await run(["overlay"], false);
    expect(code).toBe(2);
    expect(err).toContain("overlay needs a verb");
  });

  test("unknown verb → usage error (exit 2)", async () => {
    const { code } = await run(["overlay", "bogus"], false);
    expect(code).toBe(2);
  });
});

describe("lvtt overlay export (H1 — deterministic sidecar pack)", () => {
  test("export writes manifest.json + one overlay/<slug>.json per entity", async () => {
    const dir = await tmp();
    const { code } = await run(["overlay", "export", "--out", dir, "--id", "seed", "--enriches", "core"]);
    expect(code).toBe(0);
    const root = await readdir(dir);
    expect(root).toContain("manifest.json");
    expect(root).toContain("overlay");
    const overlay = await readdir(join(dir, "overlay"));
    // 34 intrinsics + the `Cascading` (35) and `COMP/CON Engaged` (36) marker statuses — see
    // `coverage`'s "--json emits the typed CoverageReport" test above.
    expect(overlay.length).toBe(36);
    expect(overlay).toContain("tg_ap.json");
    const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
    expect(manifest.enriches).toBe("core");
    expect(manifest.entries.length).toBe(36);
  });

  test("re-export is byte-identical (the determinism invariant)", async () => {
    const a = await tmp();
    const b = await tmp();
    await run(["overlay", "export", "--out", a]);
    await run(["overlay", "export", "--out", b]);
    const aManifest = await readFile(join(a, "manifest.json"), "utf8");
    const bManifest = await readFile(join(b, "manifest.json"), "utf8");
    expect(bManifest).toBe(aManifest);
    const aEntry = await readFile(join(a, "overlay", "tg_ap.json"), "utf8");
    const bEntry = await readFile(join(b, "overlay", "tg_ap.json"), "utf8");
    expect(bEntry).toBe(aEntry);
  });

  test("export needs --out (usage error)", async () => {
    const { code, err } = await run(["overlay", "export"]);
    expect(code).toBe(2);
    expect(err).toContain("--out");
  });
});

describe("lvtt overlay validate (H1/DH1 — missing-content gate)", () => {
  test("the seed sidecar (intrinsics-only, sidecar-runtime-loading Phase 2.3) flags only the acknowledged fx_turn_start_demo fixture", async () => {
    // SEED_ENTRIES is intrinsics-only: every id EXCEPT `fx_turn_start_demo` is either a real
    // core-compendium item (the tg_* tags), an
    // intrinsic status, or an intrinsic act_* action, so it resolves against the gate. The one
    // exception is deliberate: `fx_turn_start_demo` is engine test scaffolding (never routed
    // through a REAL sidecar load in production — it lives only in SEED_ENTRIES), so it correctly
    // fails this CLI proof exercise, which exports SEED_ENTRIES as a standalone sidecar and
    // validates it exactly like a real one. The synthetic fixtures that USED to also trip this
    // gate (mw_sledgehammer, mw_thresher_maul, cb_predators_instinct) migrated to
    // packs/core-rulebook.
    const dir = await tmp();
    await run(["overlay", "export", "--out", dir]);
    const { code, err } = await run(["overlay", "validate", dir], true);
    expect(code).toBe(1);
    const res = JSON.parse(err.trim());
    expect(res.ok).toBe(false);
    const missingIds: string[] = res.missing.map((m: { id: string }) => m.id);
    expect(missingIds).toEqual(["fx_turn_start_demo"]);
  });

  test("flags a synthetic entry the core compendium does not provide (the loud gate, still live)", async () => {
    // Hand-append one entry no compendium/intrinsic namespace can resolve, proving the gate
    // itself still fires loudly — independent of the seed's own single acknowledged gap above.
    const dir = await tmp();
    await run(["overlay", "export", "--out", dir]);
    const manifestPath = join(dir, "manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    manifest.entries = [...manifest.entries, "mw_totally_synthetic_fixture"].sort();
    await writeFile(manifestPath, JSON.stringify(manifest));
    await writeFile(
      join(dir, "overlay", "mw_totally_synthetic_fixture.json"),
      JSON.stringify({ id: "mw_totally_synthetic_fixture", effects: [] }),
    );
    const { code, err } = await run(["overlay", "validate", dir], true);
    expect(code).toBe(1);
    const res = JSON.parse(err.trim());
    expect(res.ok).toBe(false);
    const missingIds: string[] = res.missing.map((m: { id: string }) => m.id);
    expect(missingIds).toEqual(["fx_turn_start_demo", "mw_totally_synthetic_fixture"]);
    expect(missingIds).not.toContain("Impaired"); // intrinsic status → still resolved
    expect(missingIds).not.toContain("act_invade"); // intrinsic action → still resolved
  });

  test("a schema-rejected entry (world-sidecar-auto-sync Phase 1, decisions/0135) ALSO fails validate, named + reasoned, distinct from the missing-content list", async () => {
    const dir = await tmp();
    await run(["overlay", "export", "--out", dir]);
    await corruptWithOneBadSchemaEntry(dir);
    const { code, err } = await run(["overlay", "validate", dir], true);
    expect(code).toBe(1);
    const res = JSON.parse(err.trim());
    expect(res.ok).toBe(false);
    const rejectedIds: string[] = res.rejected.map((rj: { id: string }) => rj.id);
    expect(rejectedIds).toEqual(["mw_bad_one"]);
    expect(res.rejected[0].reason).toContain("until");
    // The missing-content list is untouched — the two findings are reported side by side, not conflated.
    expect(res.missing.map((m: { id: string }) => m.id)).toEqual(["fx_turn_start_demo"]);
  });
});

/**
 * Hand-corrupt an on-disk sidecar dir with one schema-invalid entry (a flat-string `until`, the
 * exact drift seen in the wild), declared in the manifest so `parseSidecar`'s integrity
 * cross-check sees it. Mirrors `sidecar.test.ts`'s `filesWithOneBadEntry`, but writes to a REAL
 * directory since these CLI tests drive disk-reading verbs, not `parseSidecar` in-memory.
 */
async function corruptWithOneBadSchemaEntry(dir: string): Promise<void> {
  const manifestPath = join(dir, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.entries = [...manifest.entries, "mw_bad_one"].sort();
  await writeFile(manifestPath, JSON.stringify(manifest));
  await writeFile(
    join(dir, "overlay", "mw_bad_one.json"),
    JSON.stringify({
      id: "mw_bad_one",
      effects: [{ kind: "action", activation: "quick", effect: [{ op: "add_status", status: "Impaired", until: "scene" }] }],
    }),
  );
}

describe("lvtt overlay lint (pack-content-validation-lint Phase 1, D3/D6 — the one-entry front)", () => {
  /** Matches the honesty line's shape and independently verifies it NAMES the skipped global class — a future builder can't quietly drop either half without this failing. */
  function expectHonestyLine(out: string): void {
    const m = /(\d+) local rules run · (\d+) global rules? SKIPPED \(need the full corpus — they run in `lvtt pack build`\): (.+)/.exec(out);
    expect(m).not.toBeNull();
    const [, localCount, globalCount, named] = m!;
    expect(Number(localCount)).toBeGreaterThan(0);
    expect(Number(globalCount)).toBeGreaterThan(0);
    // The skipped global class must be NAMED, not just counted.
    expect(named).toContain("dead-status-read");
  }

  test("a clean shipped sidecar entry → 0 findings, exit 0, honesty line present", async () => {
    const { code, out } = await run(["overlay", "lint", join(REPO_ROOT, "packs/core-rulebook/sidecar/overlay/cb_auto_stabilizing_hardpoints.json")]);
    expect(code).toBe(0);
    expect(out).toContain('"cb_auto_stabilizing_hardpoints"');
    expect(out).toContain("no findings");
    expect(out).toContain("0 errors, 0 warnings");
    expectHonestyLine(out);
  });

  test("a second shipped entry (a status, not an item id) → lints clean", async () => {
    const { code, out } = await run(["overlay", "lint", join(REPO_ROOT, "packs/core-rulebook/sidecar/overlay/bondmate.json")]);
    expect(code).toBe(0);
    expect(out).toContain('"Bondmate"');
    expect(out).toContain("0 errors, 0 warnings");
    expectHonestyLine(out);
  });

  test("--json emits the typed findings + the honesty-line fields", async () => {
    const { code, out } = await run(["overlay", "lint", join(REPO_ROOT, "packs/core-rulebook/sidecar/overlay/cb_auto_stabilizing_hardpoints.json")], true);
    expect(code).toBe(0);
    const res = JSON.parse(out.trim());
    expect(res.ok).toBe(true);
    expect(res.entry).toBe("cb_auto_stabilizing_hardpoints");
    expect(res.findings).toEqual([]);
    expect(res.errors).toBe(0);
    expect(res.localRulesRun).toBeGreaterThan(0);
    expect(res.globalRulesSkipped.some((s: string) => s.includes("dead-status-read"))).toBe(true);
  });

  test("a deliberately-broken entry — attacker-unbound (turn family) error, target-aliased warning → exit 1, both findings printed, honesty line still present", async () => {
    const work = await tmp();
    const entryPath = join(work, "entry.json");
    await writeFile(
      entryPath,
      JSON.stringify({
        id: "t_fixture_broken",
        effects: [
          {
            kind: "triggered",
            on: "start_turn",
            condition: { op: "has_status", who: "attacker", status: "Prone" },
            effect: [
              { op: "add_status", status: "Impaired", target: "target" },
              { op: "remove_status_from_source", status: "Impaired" },
            ],
          },
        ],
      }),
    );
    const { code, out } = await run(["overlay", "lint", entryPath]);
    expect(code).toBe(1);
    expect(out).toContain("[ERROR] attacker-unbound");
    expect(out).toContain("[WARN] target-aliased");
    // `remove_status_from_source` immediately followed by `add_status` of the SAME status is NOT
    // a finding: `add_status` is step-aware, so this pairing is a correct, intended refresh
    // shape, not a bug (the old `destroy-instead-of-refresh` rule was retired for it). This
    // fixture deliberately keeps the pairing — unrelated to what it's actually proving here (the
    // attacker-unbound/target-aliased findings) — to show it no longer fires.
    expect(out).not.toContain("destroy-instead-of-refresh");
    expect(out).toContain("1 error, 1 warning");
    expectHonestyLine(out);
  });

  test("--json on a broken entry: ok:false, exit 1, findings carry entry/clause/rule/severity/locator/message", async () => {
    const work = await tmp();
    const entryPath = join(work, "entry.json");
    await writeFile(
      entryPath,
      JSON.stringify({
        id: "t_fixture_broken_json",
        effects: [{ kind: "triggered", on: "start_turn", effect: [{ op: "add_status", status: "X", partner: "partner" }] }],
      }),
    );
    const { code, out } = await run(["overlay", "lint", entryPath], true);
    expect(code).toBe(1);
    const res = JSON.parse(out.trim());
    expect(res.ok).toBe(false);
    expect(res.errors).toBeGreaterThan(0);
    const f = res.findings.find((x: LintFinding) => x.rule === "partner-unbound");
    expect(f).toBeTruthy();
    expect(f.entry).toBe("t_fixture_broken_json");
    expect(f.clause).toBe(0);
    expect(f.severity).toBe("error");
    expect(typeof f.locator).toBe("string");
    expect(typeof f.message).toBe("string");
  });

  test("a schema-gate rejection (malformed entry, e.g. an unknown atom `kind`) is reported distinctly from a lint finding — exit 1", async () => {
    const work = await tmp();
    const entryPath = join(work, "entry.json");
    await writeFile(
      entryPath,
      JSON.stringify({ id: "t_fixture_malformed", effects: [{ kind: "bogus_kind" }] }),
    );
    const { code, err } = await run(["overlay", "lint", entryPath]);
    expect(code).toBe(1);
    expect(err).toContain("failed the schema gate");
  });

  test("lint needs an <entry-file> (usage error)", async () => {
    const { code, err } = await run(["overlay", "lint"]);
    expect(code).toBe(2);
    expect(err).toContain("needs an <entry-file>");
  });
});

/**
 * **These tests assert that the `gaps` VERB works — never what the census currently SAYS.**
 *
 * Freezing the corpus reading as literals (`entries: 482`, `counts: { mechanized: 158, … }`,
 * `unmechanized.length === 241`, `unmechanized` containing some named entity) is the trap. Every
 * one of those is falsified by the ordinary, expected act of authoring a pack entry — and since
 * *every* entry the census reports is by definition a candidate for authoring, no assertion
 * naming a specific unmechanized entity is ever safe here. It has fired for real: an entity
 * authored in one lane mid-flight reddened fixtures four files away.
 *
 * So the assertions below are the ones a CLI-verb test actually earns:
 *   - the four bucket counts **sum exhaustively** to `entries` (a real invariant — a dropped or
 *     double-counted entity breaks it, and no authoring can);
 *   - the JSON/human **shape** holds (the four verdict keys, the array, the numbers, the lines);
 *   - **`--pack` is load-bearing** — proven as a strict SUPERSET relation between the
 *     intrinsics-only and with-pack gap lists, not a count comparison against a literal;
 *   - the gap list is **neither empty nor the whole corpus**;
 *   - `unclassifiedKind` equals `compendium.list("mod").length` computed **at runtime**;
 *   - the absence controls name only entities whose mechanization CANNOT depend on pack
 *     authoring — fielded weapons (frozen `WeaponProfile` vector) and weapon tags (empty
 *     `MECHANICAL_CONTENT_FIELDS.tag`), so they are absent from the gap list under every
 *     possible future pack.
 *
 * The one place in this repo deliberately allowed to redden when content is authored is
 * `packages/rules/src/encounter/effects/mechanizationCensus.pin.test.ts` — the intentional
 * canary, whose job is to force an entry-by-entry re-derivation. This file is a verb test and
 * must stay decoupled from corpus churn.
 */
describe("lvtt overlay gaps (unmechanized-content-diagnostic Phase 1 item 3 — the compendium → overlay mirror of `validate`)", () => {
  const shippedSidecar = join(import.meta.dir, "../../packs/core-rulebook/sidecar");

  /** The four verdict keys `counts` must carry — exactly, no more, no fewer. */
  const VERDICTS = ["mechanized", "nothing-to-mechanize", "ruled-narrative", "unmechanized"] as const;

  // The SAME compendium `vGaps` builds for these runs: `run()` passes `env = {}`, so
  // `resolvePacksDir(undefined, {})` → undefined → `loadWorldPacks(undefined)` → [] → core +
  // Long Rim only. Used for the runtime cross-checks below instead of frozen literals.
  const compendium = buildCompendium();

  // Real, hand-verified fielded weapon ids (`mechanizationCensus.pin.test.ts`'s
  // `FIELDED_INVENTORY`) — never invented here, and their resolution against the compendium is
  // asserted below, so a made-up id that never resolves couldn't make an absence assertion pass
  // vacuously. **These are the authoring-proof control**: every one is cleared without ever
  // consulting the overlay — zero narrative-field content, then the frozen `WeaponProfile`
  // vector — so no pack authoring in any lane can move them into or out of the gap list.
  //
  // What the absence assertion actually discriminates (measured, not assumed): widening
  // `MECHANICAL_CONTENT_FIELDS.weapon` with a profile-borne field (`"tags"`) reddens it, and so
  // does any change that makes the classifier report the whole corpus. Deleting the
  // `kind === "weapon"` vector arm does NOT redden it — those weapons then fall through to
  // `nothing-to-mechanize`, still absent from the gap list; that arm's red witness lives at the
  // census-pin tier (`mechanizationVectors.pin.test.ts`'s header, witness 2), which is the
  // correct tier for it.
  const FIELDED_WEAPONS = [
    "mw_shotgun", "mw_charged_blade", "mw_anti_materiel_rifle", "mw_thermal_rifle",
    "mw_thermal_pistol", "mw_nexus_hunter_killer", "mw_nexus_light", "mw_howitzer",
    "mw_pistol", "mw_tactical_melee_weapon", "mw_mortar", "mw_heavy_machine_gun",
    "mw_missile_rack", "mw_assault_rifle",
  ];

  /** Parse `  <label>: <n>` off the human census block (anchored at line start so `mechanized:` can't match inside `nothing-to-mechanize:`). */
  function humanCount(out: string, label: string): number {
    const m = new RegExp(`^ {2}${label}: +(\\d+)`, "m").exec(out);
    if (!m) throw new Error(`census line "${label}" absent from output:\n${out}`);
    return Number(m[1]);
  }

  test("against the shipped sidecar: the human census names all four verdicts + the unclassified-kind line, and its printed bucket counts sum to its printed corpus total", async () => {
    const { code, out } = await run(["overlay", "gaps", "--pack", shippedSidecar]);
    expect(code).toBe(0);
    const totalMatch = /gaps census over (\d+) compendium entities/.exec(out);
    expect(totalMatch).not.toBeNull();
    const total = Number(totalMatch![1]);
    expect(total).toBeGreaterThan(0);
    expect(out).toContain("unclassified-kind");
    expect(out).toContain("<- the reported gap");
    const printed = {
      mechanized: humanCount(out, "mechanized"),
      "nothing-to-mechanize": humanCount(out, "nothing-to-mechanize"),
      "ruled-narrative": humanCount(out, "ruled-narrative"),
      unmechanized: humanCount(out, "unmechanized"),
    };
    // The real invariant: the census accounts for EVERY entity exactly once.
    expect(printed.mechanized + printed["nothing-to-mechanize"] + printed["ruled-narrative"] + printed.unmechanized).toBe(total);
    // The gap list's own header restates its length — the human block is internally consistent.
    expect(out).toContain(`  unmechanized (${printed.unmechanized}):`);
  });

  test("--json: the report SHAPE holds and the four buckets account for every entity exactly once (the exhaustive-sum invariant)", async () => {
    const { code, out } = await run(["overlay", "gaps", "--pack", shippedSidecar], true);
    expect(code).toBe(0);
    const res = JSON.parse(out.trim());
    expect(res.ok).toBe(true);
    expect(res.pack).toBe(shippedSidecar);
    expect(typeof res.entries).toBe("number");
    expect(res.entries).toBeGreaterThan(0);
    expect(Object.keys(res.counts).sort()).toEqual([...VERDICTS].sort());
    expect(VERDICTS.reduce((sum, v) => sum + res.counts[v], 0)).toBe(res.entries);
    expect(Array.isArray(res.unmechanized)).toBe(true);
    expect(res.unmechanized.length).toBe(res.counts.unmechanized); // the list IS the bucket
    expect(typeof res.unclassifiedKind).toBe("number");
  });

  test("--json: the absence controls — every fielded weapon and every weapon tag is absent from the gap list, and each control id genuinely resolves (never a vacuous absence)", async () => {
    const { out } = await run(["overlay", "gaps", "--pack", shippedSidecar], true);
    const res = JSON.parse(out.trim());
    // Non-vacuity first: an absence assertion over an id that doesn't exist proves nothing.
    for (const w of FIELDED_WEAPONS) expect(compendium.getById("weapon", w)).toBeDefined();
    for (const w of FIELDED_WEAPONS) expect(res.unmechanized).not.toContain(w);
    // Tags carry an EMPTY `MECHANICAL_CONTENT_FIELDS.tag` row, so no tag can ever be a gap —
    // corpus-wide, and independent of every pack.
    expect(compendium.list("tag").length).toBeGreaterThan(0);
    expect(res.unmechanized.filter((id: string) => id.startsWith("tg_"))).toEqual([]);
    // `pg_extra_rations` carries no mechanical content at all → `nothing-to-mechanize`.
    expect(compendium.getById("pilot_gear", "pg_extra_rations")).toBeDefined();
    expect(res.unmechanized).not.toContain("pg_extra_rations");
  });

  test("the gap list is neither empty nor the whole corpus — a diagnostic that reports nothing, or everything, is measuring nothing", async () => {
    const { out } = await run(["overlay", "gaps", "--pack", shippedSidecar], true);
    const res = JSON.parse(out.trim());
    expect(res.unmechanized.length).toBeGreaterThan(0);
    expect(res.unmechanized.length).toBeLessThan(res.entries);
    expect(res.counts.mechanized).toBeGreaterThan(0); // the pack + the vectors clear real ground
  });

  test('`unclassifiedKind` matches the real wm_* mod count exactly (compendium.list("mod").length, computed at RUNTIME) — proving the bucket is measured, not decorative', async () => {
    const { out } = await run(["overlay", "gaps", "--pack", shippedSidecar], true);
    const res = JSON.parse(out.trim());
    // Every wm_* mod id is outside reachabilityKindOf's naming-convention scope, so ALL of them
    // land the conservative-default "nothing-to-mechanize" verdict for the "unclassified" reason.
    // Read off the compendium rather than frozen as a literal: a new mod pack should move BOTH
    // sides together, and a bucket that silently stopped counting should still redden.
    const mods = compendium.list("mod").length;
    expect(mods).toBeGreaterThan(0); // non-vacuous — a zero-length list would make this tautological
    expect(res.unclassifiedKind).toBe(mods);
  });

  test("no --pack: intrinsics-only SEED_OVERLAY is honestly labeled, and its gap list is a strict SUPERSET of the with-pack one — proves --pack is load-bearing, not decorative", async () => {
    const { code, out: humanOut } = await run(["overlay", "gaps"]);
    expect(code).toBe(0);
    expect(humanOut).toContain("SEED_OVERLAY alone — intrinsics only; pass --pack <sidecar> for a real reading");

    const { out: bare } = await run(["overlay", "gaps"], true);
    const without = JSON.parse(bare.trim());
    const { out: packed } = await run(["overlay", "gaps", "--pack", shippedSidecar], true);
    const withPack = JSON.parse(packed.trim());

    expect(without.pack).toBeNull();
    // Same corpus both ways — the compendium is a `--packs` concern, not a `--pack` one.
    expect(without.entries).toBe(withPack.entries);
    expect(VERDICTS.reduce((sum, v) => sum + without.counts[v], 0)).toBe(without.entries);
    // The overlay can only ever CLEAR entities, never create gaps: so every gap the real pack
    // still reports must also be a gap intrinsics-only, and the intrinsics-only list must be
    // strictly larger. That relation is the load-bearing proof, and no authoring can break it —
    // authoring shrinks BOTH sides while preserving the containment.
    const bareSet = new Set<string>(without.unmechanized);
    for (const id of withPack.unmechanized) expect(bareSet.has(id)).toBe(true);
    expect(without.unmechanized.length).toBeGreaterThan(withPack.unmechanized.length);
    expect(without.counts.mechanized).toBeLessThan(withPack.counts.mechanized);
    // `unclassifiedKind` is a compendium property, so it is identical either way.
    expect(without.unclassifiedKind).toBe(withPack.unclassifiedKind);
  });

  test("a schema-rejected entry in --pack is a visible WARNING, not fatal (`gaps` is a read-only report like `coverage`, not the `validate` gate)", async () => {
    const work = await tmp();
    const outDir = join(work, "sidecar");
    await run(["overlay", "export", "--out", outDir]);
    await corruptWithOneBadSchemaEntry(outDir);
    const { code, err } = await run(["overlay", "gaps", "--pack", outDir], true);
    expect(code).toBe(0); // degrade-and-report, never fatal — the loud gate is `validate`
    expect(err).toContain("WARNING");
    expect(err).toContain("mw_bad_one");
  });
});
