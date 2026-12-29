/**
 * Guard: `cli/scripts/` holds exactly the smoke tier (`SMOKE_TIER` in `scripts/proof-scripts.ts`).
 * A new `.sh` fails here: write a `cli/proofs/*.test.ts` instead (`cli/proofs/README.md`). A
 * listed name whose script is gone fails too, so the list can't rot.
 */
import { expect, test } from "bun:test";
import { SMOKE_TIER, proofScriptNames } from "../../scripts/proof-scripts";

const onDisk = proofScriptNames();
const listed = Object.keys(SMOKE_TIER).sort();

test("the smoke tier is not empty (a broken PROOF_DIR would pass the checks below on nothing)", () => {
  expect(listed.length).toBeGreaterThan(0);
  expect(onDisk.length).toBeGreaterThan(0);
});

test("cli/scripts holds exactly the smoke tier (write a cli/proofs/*.test.ts instead of a new .sh)", () => {
  expect(onDisk).toEqual(listed);
});

test("every smoke script says why it needs the real binary or process", () => {
  expect(Object.entries(SMOKE_TIER).filter(([, reason]) => reason.trim().length === 0)).toEqual([]);
});
