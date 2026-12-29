// The bash smoke tier (`decisions/0182`): the few `cli/scripts/*.sh` scripts that need the real
// `lvtt` binary and a shell-booted server, and nothing else. Every other CLI acceptance test is a
// `cli/proofs/*.test.ts` on `cli/proofs/harness.ts`.
//
// Its own file so `cli/src/smokeTier.pin.test.ts` can import the list without running the
// sweep (`scripts/proofs.ts` spawns processes at import time).

import { readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The directory the smoke scripts live in. */
export const PROOF_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "cli", "scripts");

/**
 * Every smoke script on disk, by bare name: a `*.sh` directly in `cli/scripts/` whose name does
 * not start with `_` (`_world-harness.sh` is sourced, never run alone).
 */
export function proofScriptNames(): string[] {
  return readdirSync(PROOF_DIR)
    .filter((f) => f.endsWith(".sh") && !f.startsWith("_"))
    .map((f) => f.slice(0, -".sh".length))
    .sort();
}

/**
 * The smoke tier, each with the reason it needs a real binary or process. A new entry needs the
 * same kind of reason: a claim `cli/proofs/harness.ts` can't express. "It's a big script" is not
 * one. `cli/src/smokeTier.pin.test.ts` pins this list against the directory in both directions.
 */
export const SMOKE_TIER: Record<string, string> = {
  "world-restart":
    "boots and kills the server the way the operator docs do (a shell `bun run backend/src/index.ts`), then drives the binary against it",
  "encounter-drive":
    "`lvtt encounter drive` as an OS subprocess in an interactive NDJSON session over a fifo, which `world.binary`'s one-shot stdin can't drive",
};
