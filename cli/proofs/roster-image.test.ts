/**
 * `lvtt roster mech-image` / `roster pilot-image` — set or clear a portrait from the CLI:
 *
 *   lvtt roster mech-image --pilot <ref> --mech <id> (--file <path> | --image <url> | --clear)
 *   lvtt roster pilot-image --pilot <ref> (--file <path> | --image <url> | --clear)
 *
 * Proves: `--file` uploads into `<world>/uploads/<category>/` and the served URL lands on the mech /
 * pilot; `roster show` prints it (text and `--json`); a second upload gets its own file, so undo
 * restores a URL that still serves the first bytes; `--clear` unsets; flag misuse is a usage error.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXIT } from "../src/report";
import { PROOF_TIMEOUT_MS, ProofWorld, expectExit, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

/** A valid 1x1 PNG. */
const PNG_1X1 = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="),
  (ch) => ch.charCodeAt(0),
);

let world: ProofWorld;
let gm: Lvtt;
let scratch: string;

beforeEach(async () => {
  world = await ProofWorld.up();
  gm = world.gm;
  scratch = await mkdtemp(join(tmpdir(), "lvtt-roster-image-"));
});

afterEach(async () => {
  await world.down();
  await rm(scratch, { recursive: true, force: true });
});

async function served(url: string): Promise<Uint8Array> {
  const res = await fetch(`${world.server.replace(/^ws/, "http")}${url}`);
  expect(res.status).toBe(200);
  return new Uint8Array(await res.arrayBuffer());
}

test("mech-image --file uploads, show prints it, a re-upload is undoable to the first file, --clear unsets", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Fire Horse", "--json")).json!.pilotId as string;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Little Red Bus", "--json")).json!.mechId as string;
  const mechImage = async () => expectOk(await gm("roster", "show", "--pilot", pilot, "--json")).json!.pilot.mechs[0].image;
  expect(await mechImage()).toBeNull();

  const first = join(scratch, "bus.png");
  await writeFile(first, PNG_1X1);
  expectOk(await gm("roster", "mech-image", "--pilot", pilot, "--mech", mech, "--file", first));
  const url = (await mechImage()) as string;
  expect(url).toMatch(new RegExp(`^/api/uploads/mech-portraits/${mech}--v[a-z0-9]+\\.png\\?v=\\d+$`));
  expect(existsSync(join(world.dir, "uploads", "mech-portraits", url.split("?")[0]!.split("/").pop()!))).toBe(true);
  expect(await served(url)).toEqual(PNG_1X1);
  expect(expectOk(await gm("roster", "show", "--pilot", pilot)).stdout).toContain(`portrait: ${url}`);

  const second = join(scratch, "bus-2.png");
  const PNG_B = Uint8Array.from([...PNG_1X1, 0]);
  await writeFile(second, PNG_B);
  const replaced = expectOk(await gm("roster", "mech-image", "--pilot", pilot, "--mech", mech, "--file", second, "--json")).json!;
  expect(replaced.previous).toBe(url);
  expect(await served(replaced.image as string)).toEqual(PNG_B);

  // `set_mech_image` files under the pilot's undo scope, like `set_mech_notes`.
  expectOk(await gm("roster", "undo", "--pilot", pilot));
  expect(await mechImage()).toBe(url);
  expect(await served(url)).toEqual(PNG_1X1);

  expectOk(await gm("roster", "mech-image", "--pilot", pilot, "--mech", mech, "--clear"));
  expect(await mechImage()).toBeNull();
  expect(expectOk(await gm("roster", "show", "--pilot", pilot)).stdout).toContain("portrait: (none — chassis art)");
});

test("pilot-image --image sets, --file uploads under pilot-portraits, --clear unsets", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Soil", "--json")).json!.pilotId as string;
  const pilotImage = async () => expectOk(await gm("roster", "show", "--pilot", pilot, "--json")).json!.pilot.image;

  expectOk(await gm("roster", "pilot-image", "--pilot", "Soil", "--image", "/tokens/pilot.png"));
  expect(await pilotImage()).toBe("/tokens/pilot.png");

  const png = join(scratch, "soil.png");
  await writeFile(png, PNG_1X1);
  expectOk(await gm("roster", "pilot-image", "--pilot", pilot, "--file", png));
  const url = (await pilotImage()) as string;
  expect(url).toMatch(new RegExp(`^/api/uploads/pilot-portraits/${pilot}--v[a-z0-9]+\\.png\\?v=\\d+$`));
  expect(await served(url)).toEqual(PNG_1X1);

  expectOk(await gm("roster", "pilot-image", "--pilot", pilot, "--clear"));
  expect(await pilotImage()).toBeNull();
});

test("image verbs: flag misuse is a usage error, a missing file fails", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Wrench", "--json")).json!.pilotId as string;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Patchwork", "--json")).json!.mechId as string;
  expectExit(await gm("roster", "mech-image", "--pilot", pilot, "--mech", mech), EXIT.usage);
  expectExit(await gm("roster", "pilot-image", "--pilot", pilot, "--image", "/a.png", "--clear"), EXIT.usage);
  expectExit(await gm("roster", "mech-image", "--pilot", pilot, "--mech", mech, "--file", join(scratch, "nope.png")), EXIT.failed);
});
