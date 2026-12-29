/**
 * PIN — every `op:"resource"` predicate key in the SHIPPED sidecar overlay is either
 * self-managed (an atom in the SAME entry can raise the key toward what the predicate
 * checks) or sits in an explicit allowlist naming its owning tracker.
 *
 * **Why this exists** (`projects/turret-drones-deploy-gate.md` D3). `ms_turret_drones`
 * used to gate its deploy clause on a bare `resource ms_turret_drones >= 1` predicate that
 * NOTHING ever wrote — a phantom-key ledger that always read `0`, so the deploy row
 * rendered fireable at the table and did nothing (the engine has its own real Limited-charge
 * ledger for this action; the overlay was reading a second, dead one). The class audit at
 * grill time found two more members of the same phantom-key shape (`ms_custom_paint_job`,
 * `cb_overpower_caliber` — both routed to their own owning trackers, not built here) and two
 * entries that ARE genuinely self-managed (`ms_hunter_lock`, `mw_barbarossa_integrated`; Hunter
 * Lock has since dropped its resource gate for a live-mark predicate, `ll1-features` 9.2).
 * Turret is now fixed (D1 — the `resource` predicate and its `add_resource -1` atom were
 * dropped from the overlay entirely, not patched), and so is `ms_custom_paint_job`
 * (`projects/track-damage-event-family.md` D1, 2026-08-27 — the same shape, the same fix: the
 * predicate and the `add_resource -1` atom dropped, the charge re-authored onto the engine's own
 * frozen affordance `cap` via the `limitedUses` clause facet). Its allowlist row is
 * therefore DELETED, not re-owned; `cb_overpower_caliber` is the last member left. This pin makes sure turret's phantom gate
 * can't regrow, and that the class as a whole can't silently gain a new unowned member —
 * nothing in the corpus caught the original defect (the CLI gates read the sidecar but only
 * check schema validity, not resource-key provenance; the entry test passed via fixture
 * hand-injection of the bare key, see the tracker's `golden-reachability-vs-fixture-hack`
 * writeup).
 *
 * **Self-managed test.** A predicate `{op:"resource", key: K, ...}` is self-managed if the
 * SAME entry also carries a write atom for `K` that can move the resource TOWARD what the
 * predicate needs, starting from a fresh (unset ⇒ `0`) baseline: a positive-delta
 * `add_resource` (it can mint the key from nothing) or any `set_resource` (an absolute set,
 * entirely inside the entry's own control — e.g. `mw_barbarossa_integrated`'s reset-to-4
 * after firing). A same-key `add_resource` whose only occurrence(s) are a NEGATIVE delta (a
 * spend, never a grant) does NOT count — that is exactly the phantom-key shape: the entry can
 * decrement a key that nothing in it ever incremented (historically `ms_custom_paint_job` and
 * `cb_overpower_caliber`; only the latter still carries it). `consumeResourceOnApply` doesn't count as a writer for the raw key
 * either — it writes a namespaced `consume_cap:`-prefixed key
 * (`packages/rules/src/encounter/effects/atoms.ts`), never the literal key a `resource`
 * predicate reads.
 *
 * **Walk depth.** Both predicates and write atoms can nest arbitrarily — and/or/not wrappers,
 * `choose`/`options`/`effect`, `roll`/`on_hit`/`on_miss`, `force_save`/`on_pass`/`on_fail` all
 * carry further `EffectAtom[]`/predicate children. This pin doesn't special-case any one
 * wrapper shape: it deep-walks the ENTIRE parsed JSON tree of each overlay file for every
 * object literal that looks like a resource predicate or a resource-writing atom, so a nested
 * one can't hide behind a wrapper this file doesn't yet know about.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const OVERLAY_DIR = join(import.meta.dir, "../../sidecar/overlay");

/** entryId → gate key → owning tracker, for the one remaining phantom-key member NOT fixed here. */
const ALLOWLIST: ReadonlyArray<{ entryId: string; key: string; owner: string }> = [
  {
    entryId: "cb_overpower_caliber",
    key: "overpower_caliber",
    owner: "projects/turret-drones-deploy-gate.md (core-bonus-action-mint gap, orchestrator routing call)",
  },
];

type Json = string | number | boolean | null | Json[] | { [k: string]: Json };
type JsonObject = { [k: string]: Json };

function isJsonObject(node: Json): node is JsonObject {
  return node !== null && typeof node === "object" && !Array.isArray(node);
}

/** Deep-walk `node`, collecting every object literal anywhere in the tree for which `pred` holds. */
function collect(node: Json, pred: (o: JsonObject) => boolean, out: JsonObject[] = []): JsonObject[] {
  if (Array.isArray(node)) {
    for (const child of node) collect(child, pred, out);
  } else if (isJsonObject(node)) {
    if (pred(node)) out.push(node);
    for (const v of Object.values(node)) collect(v, pred, out);
  }
  return out;
}

function isResourcePredicate(o: JsonObject): boolean {
  return o["op"] === "resource" && typeof o["key"] === "string";
}

/** A same-key writer that can raise the resource toward a predicate's threshold from a fresh (0) baseline. */
function isGrantingWriter(o: JsonObject, key: string): boolean {
  if (o["op"] === "add_resource" && o["key"] === key && typeof o["delta"] === "number") return o["delta"] > 0;
  return o["op"] === "set_resource" && o["key"] === key;
}

function readOverlay(entryId: string): Json {
  return JSON.parse(readFileSync(join(OVERLAY_DIR, `${entryId}.json`), "utf8")) as Json;
}

function overlayFiles(): string[] {
  return [...new Bun.Glob("*.json").scanSync({ cwd: OVERLAY_DIR })].sort();
}

describe("sidecar resource-predicate ownership (pin)", () => {
  const files = overlayFiles();

  test("the sidecar overlay is non-empty (a glob matching nothing would pass vacuously)", () => {
    expect(files.length).toBeGreaterThan(100);
  });

  test('ms_turret_drones carries zero op:"resource" predicates (D1 — the phantom ledger was dropped, not patched)', () => {
    const preds = collect(readOverlay("ms_turret_drones"), isResourcePredicate);
    expect(preds).toEqual([]);
  });

  test("the allowlist names exactly the one remaining phantom-key member — nothing else may be silently added", () => {
    const ids = ALLOWLIST.map((a) => a.entryId).sort();
    expect(ids).toEqual(["cb_overpower_caliber"]);
  });

  test('every op:"resource" predicate key across the shipped corpus is self-managed or allowlisted', () => {
    const failures: string[] = [];
    let checked = 0;

    for (const file of files) {
      const entryId = file.replace(/\.json$/, "");
      const raw = readOverlay(entryId);
      const preds = collect(raw, isResourcePredicate);
      const keys = new Set(preds.map((p) => p["key"] as string));

      for (const key of keys) {
        checked++;
        const selfManaged = collect(raw, (o) => isGrantingWriter(o, key)).length > 0;
        const allowed = ALLOWLIST.some((a) => a.entryId === entryId && a.key === key);
        if (!selfManaged && !allowed) {
          failures.push(`${entryId}: resource predicate key "${key}" is neither self-managed nor allowlisted`);
        }
      }
    }

    expect(checked).toBeGreaterThan(0);
    expect(failures).toEqual([]);
  });

  test("mw_barbarossa_integrated passes as self-managed WITHOUT allowlisting", () => {
    for (const entryId of ["mw_barbarossa_integrated"]) {
      const raw = readOverlay(entryId);
      const preds = collect(raw, isResourcePredicate);
      expect(preds.length).toBeGreaterThan(0);
      for (const p of preds) {
        const key = p["key"] as string;
        const selfManaged = collect(raw, (o) => isGrantingWriter(o, key)).length > 0;
        expect(selfManaged).toBe(true);
        expect(ALLOWLIST.some((a) => a.entryId === entryId && a.key === key)).toBe(false);
      }
    }
  });
});
