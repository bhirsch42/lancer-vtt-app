# CLI acceptance tests (`cli/proofs/`)

Each file here drives the real `lvtt` command path against a real backend process on a throwaway world and asserts on authoritative state (`decisions/0182`). Most began as ports of bash proof scripts, and their headers say `Ported from cli/scripts/<name>.sh`; the two scripts that stayed bash are the smoke tier (`SMOKE_TIER` in `scripts/proof-scripts.ts`).

The harness is `harness.ts`; read its header first. `flight-terrain.test.ts` is the worked example, and `brace.test.ts`, `quick-tech.test.ts`, `player-credential.test.ts` and `saved-rulings.test.ts` cover dice, a needs-decision halt, player slots and a restart. Local overlay verbs that need no server use `localLvtt` (`sidecar-roundtrip.test.ts`).

Run one: `bun test cli/proofs/<name>.test.ts`. The full suite runs these in the `proofs-N` shards of `bun run test`.

## How to write one

1. **Start from the file skeleton:**
   ```ts
   import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
   import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

   setDefaultTimeout(PROOF_TIMEOUT_MS);

   let world: ProofWorld;
   let gm: Lvtt;
   beforeEach(async () => { world = await ProofWorld.up({ dice: [15, 6] }); gm = world.gm; });
   afterEach(async () => { await world.down(); });
   ```
   The `setDefaultTimeout` line is required in every file, and `harness.test.ts` fails without it (see `PROOF_TIMEOUT_MS` for why). Give the file a short header saying what behaviour it proves.
2. **Set the world up with `ProofWorld.up`:** `dice` (the server's scripted stream, `LVTT_DICE`), `playerSlots`, `worldName`, `coreRulebookSidecar: true` (stages the sidecar with the NPC pack its entries need), `packs: [NPC_PACK_FIXTURE]` (`.lcp` files into `<world>/packs`), `seed: async (dir) => { … }` (anything else, written before the first boot), `cliEnv`, `serverEnv`. `world.restart({ dice })` reboots on the same folder; `world.dir` is the folder on disk. The CLI sees `LVTT_WORLD`, so `--packs` defaults to `<world>/packs`. Pass absolute paths for file arguments (`CLI_DIR`, `REPO_ROOT`): the cwd is not `cli/`.
3. **Pick the actor explicitly:** `world.gm(…)` (host key), `world.as("alice")(…)` (`LVTT_AS`), `world.cli({ … })(…)` for credential-resolution claims, `world.binary({ … })(args, { stdin })` for stdin verbs such as `encounter drive`. Raw REST or ws clients open `fetch`/`WebSocket` against `world.server`.
4. **Assert on typed data, not text.** Add `--json` and assert on the record (`r.json!.state.combatants.x.current.hp`) or on `encounter show --json` state. Grep the human render only when the render itself is the claim.
5. **Assert rejections fully.** `expectRejected(result, "<reason substring>")` checks exit exactly 1 plus the reason; also assert the state did not change. A needs-decision halt is `expectNeedsDecision` (exactly 4); other codes use `expectExit(result, EXIT.usage)`.
6. **Witness it red.** Change the engine behaviour the test covers (reducer or rules code, never the test), run the test, see it fail on the assertion you expected, and revert with `git checkout -- <file>`. Check `git status` shows no engine change left over. Pick a mutation that removes the behaviour, not one that crashes the server, and name it in the commit message.
7. **Review it** against the M1–M7 checklist in the workspace's `agents/memories/test-evidence-discipline.md`.

A long scenario (over ~150 `lvtt` calls) should be several `test`s, one per section, each with its own world, unless a claim spans sections (one dice stream across scenes); then use a `describe` whose tests share one world.

## Pitfalls already hit

- **Exit 3, "connection … closed before completing", mid-test.** That's the test timeout, not the server. Bun's default 5s fired, teardown killed the server under the in-flight call. The `setDefaultTimeout(PROOF_TIMEOUT_MS)` line fixes it, and it has to be in each file.
- **Rejection reasons are often generic.** A blocked move says `cannot reach 2,0 from 0,0 within move budget 4`, not "solid" or "wall". Run the call once and read the real reason before writing `expectRejected`. Then add a state assertion (the position didn't change) so the test can't pass on a different gate that happens to share the wording.
- **`encounter show --json` puts state under `json.state`.** Statuses are objects with a `name`, `activation.reactionSlot[id]` is the reaction ledger, and `game ls --json` returns `slots` as an array.
- **Every `lvtt` call is its own connection**, and the activity feed logs a link/drop pair for each one. Never assert feed silence by comparing its length. Count the specific lines instead.
- **Output is captured by swapping `console`.** Don't `console.log` from inside a test and then assert on `stdout`; the capture is only live during a call.
- **One live world at a time.** `ProofWorld.up` throws `a world is still live` if an earlier world was never `down()`ed. A second `up` in the same test overwrote the `world` handle, and the first backend and its `lvtt-proof-*` folder outlived the run (`range-enforcement-p2` did this in every test). `down()` the first world before booting another; to reboot the same folder, use `world.restart()`.
- **`world.binary` spawns a process per call (~200ms).** Use it only for stdin verbs or claims about the binary itself.
- **The GM bypass.** `gm(...)` is the host key, which acts on nobody's turn. When the claim is about a player's turn, act as that player with `world.as(slot)`; the ports kept `gm` wherever their bash original used it (M4 in the checklist).
- **Scripted dice must be rollable.** `scriptedDiceSource` throws on a face its die can't roll (a 15 on a d6). Area attacks roll their damage pools (base plus crit extension) before the to-hit d20; difficulty/accuracy d6s come after it. Write down which die takes each draw.
