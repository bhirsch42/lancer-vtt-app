/**
 * `lvtt encounter token-image` — the GM-set board token image (`set_token_image`,
 * `projects/token-art.md` Phase 3.1) over the real command surface.
 *
 *   `lvtt encounter token-image --combatant <ref> (--image <url> | --file <path> | --clear)`
 *
 * Proves: `--image` writes `Combatant.tokenImage`; `--file` uploads through the generic upload
 * route into `<world>/uploads/token-images/` and writes the served URL (whose bytes come back from
 * GET, and a re-upload never overwrites the file an undo restores); `--clear` removes the field;
 * undo/redo walk the history; a player is denied even on a unit it controls; a malformed flag set
 * is a usage error that never reaches the wire.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXIT } from "../src/report";
import { PROOF_TIMEOUT_MS, ProofWorld, expectExit, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "token-image";
const STOCK = "/tokens/mf_everest.png";

/** A valid 1x1 PNG. */
const PNG_1X1 = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="),
  (ch) => ch.charCodeAt(0),
);

let world: ProofWorld;
let gm: Lvtt;
let alice: Lvtt;
let scratch: string;

beforeEach(async () => {
  world = await ProofWorld.up({ playerSlots: ["alice"] });
  gm = world.gm;
  alice = world.as("alice");
  scratch = await mkdtemp(join(tmpdir(), "lvtt-token-image-"));
});

afterEach(async () => {
  await world.down();
  await rm(scratch, { recursive: true, force: true });
});

function enc(who: Lvtt, ...args: string[]) {
  return who("encounter", ...args, "--encounter", ENC);
}

async function imageOf(id: string): Promise<unknown> {
  return expectOk(await enc(gm, "show", "--json")).json!.state.combatants[id].tokenImage;
}

test("token-image: --image sets, --clear clears, undo/redo walk it, a player is denied, bad flags are usage errors", async () => {
  expectOk(await enc(gm, "add", "--object", "Crate", "--size", "1", "--armor", "0", "--combatant-id", "crate"));
  expect(await imageOf("crate")).toBeUndefined();

  const set = expectOk(await enc(gm, "token-image", "--combatant", "crate", "--image", STOCK, "--json"));
  expect(set.json!.state.combatants.crate.tokenImage).toBe(STOCK);

  expectOk(await enc(gm, "token-image", "--combatant", "crate", "--clear"));
  expect(await imageOf("crate")).toBeUndefined();

  // Undo restores the cleared image; redo clears it again; a second undo restores it for good.
  expectOk(await enc(gm, "undo"));
  expect(await imageOf("crate")).toBe(STOCK);
  expectOk(await enc(gm, "redo"));
  expect(await imageOf("crate")).toBeUndefined();
  expectOk(await enc(gm, "undo"));
  expect(await imageOf("crate")).toBe(STOCK);

  // GM-only: alice is denied even after the GM hands her the unit, and nothing changes.
  expectOk(await enc(gm, "set-controller", "--combatant", "crate", "--slot", "alice", "--side", "pc"));
  expect(expectOk(await enc(gm, "show", "--json")).json!.state.combatants.crate.controllerSlotId).toBe("alice");
  expectRejected(await enc(alice, "token-image", "--combatant", "crate", "--image", "/tokens/pilot.png"), "denied");
  expectRejected(await enc(alice, "token-image", "--combatant", "crate", "--clear"), "denied");
  expect(await imageOf("crate")).toBe(STOCK);

  // Exactly one source: none, or two, is a usage error.
  expectExit(await enc(gm, "token-image", "--combatant", "crate"), EXIT.usage);
  expectExit(await enc(gm, "token-image", "--combatant", "crate", "--image", STOCK, "--clear"), EXIT.usage);
  expect(await imageOf("crate")).toBe(STOCK);
});

test("token-image --file: uploads into <world>/uploads/token-images/ and the unit wears the served URL", async () => {
  expectOk(await enc(gm, "add", "--object", "Crate", "--size", "1", "--armor", "0", "--combatant-id", "crate"));
  const png = join(scratch, "crate.png");
  await writeFile(png, PNG_1X1);

  expectOk(await enc(gm, "token-image", "--combatant", "crate", "--file", png));
  const url = await imageOf("crate");
  expect(typeof url).toBe("string");
  expect(url as string).toMatch(/^\/api\/uploads\/token-images\/token-image--crate--v[a-z0-9]+\.png\?v=\d+$/);

  // The file is on disk in the world folder, and the URL the unit wears serves those bytes.
  const fileName = (url as string).split("?")[0]!.split("/").pop()!;
  expect(existsSync(join(world.dir, "uploads", "token-images", fileName))).toBe(true);
  const http = world.server.replace(/^ws/, "http");
  const served = await fetch(`${http}${url as string}`);
  expect(served.status).toBe(200);
  expect(served.headers.get("content-type")).toBe("image/png");
  expect(new Uint8Array(await served.arrayBuffer())).toEqual(PNG_1X1);

  // A second upload for the same unit lands in its own file; undo restores the first URL, and that
  // URL still serves the first file's bytes (a re-upload must not overwrite what an undo points at).
  const second = join(scratch, "crate-2.png");
  const PNG_B = Uint8Array.from([...PNG_1X1, 0]);
  await writeFile(second, PNG_B);
  expectOk(await enc(gm, "token-image", "--combatant", "crate", "--file", second));
  const url2 = await imageOf("crate");
  expect(url2).not.toBe(url);
  expect(new Uint8Array(await (await fetch(`${http}${url2 as string}`)).arrayBuffer())).toEqual(PNG_B);
  expectOk(await enc(gm, "undo"));
  expect(await imageOf("crate")).toBe(url);
  expect(new Uint8Array(await (await fetch(`${http}${url as string}`)).arrayBuffer())).toEqual(PNG_1X1);

  // A missing file fails before anything is written.
  const missing = await enc(gm, "token-image", "--combatant", "crate", "--file", join(scratch, "nope.png"));
  expect(missing.exitCode).toBe(EXIT.failed);
  expect(await imageOf("crate")).toBe(url);
});
