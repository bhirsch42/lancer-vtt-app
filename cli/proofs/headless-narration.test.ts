/**
 * HEAD-LESS RESOLUTIONS NARRATE OFF THE DURABLE FEED (`narration-ledger-retirement` Validation).
 *
 * Each test drives one resolution with no attack roll through the real `lvtt` command path against
 * a real backend, reads the entry the room bridged into `<world>/feed.jsonl` (the record COMMS
 * renders, redaction and all), and narrates it with the shared narrator. Re-captured, not inferred:
 * the fixtures in `headless.fixtures.ts` came from these same scenes, and this file is what fails
 * if the record a scene commits stops narrating the way its golden says.
 *
 * The scenes, each a port of an existing proof's setup: a Grapple break (`grapple.test.ts`), a
 * Search (`search.test.ts`), a thrown Smoke Charge (`smoke-charges.test.ts`), a Thermite Charge
 * its deployer detonates (`thermite-mine.test.ts`), a deployed drone (`drones-phase3.test.ts`),
 * a thrown `pg_frag_grenades` over two grunts, and a turn-start `save_ends` re-save
 * (`save-ends.test.ts`), which reaches the feed since the orchestrator's 2026-09-25 ruling.
 */
import { join } from "node:path";
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import type { ResolutionAbout, ResolvedStep } from "@lancer-vtt/domain";
import { narrateResolution } from "@lancer-vtt/rules";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

let world: ProofWorld;

afterEach(async () => {
  await world.down();
});

type FeedResolution = { kind?: string; steps: ResolvedStep[]; about?: ResolutionAbout; names: Record<string, string> };

/** Every resolution bridged into the durable feed, in order. */
async function feedResolutions(): Promise<FeedResolution[]> {
  const lines = (await Bun.file(join(world.dir, "feed.jsonl")).text()).split("\n").filter((l) => l.trim() !== "");
  return lines.map((l) => JSON.parse(l)).flatMap((e) => (e.resolution ? [e.resolution as FeedResolution] : []));
}

/**
 * The story line of the last feed resolution of `kind`. The room's feed append is fire-and-forget
 * after the broadcast the CLI waits on, so the entry is polled for rather than read once.
 */
async function storyOf(kind: string): Promise<string> {
  let r: FeedResolution | undefined;
  for (let i = 0; i < 50 && r === undefined; i++) {
    r = (await feedResolutions()).filter((e) => e.kind === kind).at(-1);
    if (r === undefined) await Bun.sleep(100);
  }
  if (r === undefined) throw new Error(`no ${kind} resolution in the feed`);
  return narrateResolution({ steps: r.steps, kind: r.kind, about: r.about, names: (id) => r.names[id] ?? id }).story;
}

function encounter(gm: Lvtt, name: string) {
  return (...args: string[]) => gm("encounter", ...args, "--encounter", name);
}

async function everest(gm: Lvtt, callsign: string, opts: { hull?: number } = {}): Promise<{ pilotId: string; mechId: string; loadoutId: string }> {
  const pilotId = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", callsign, "--json")).json!.pilotId;
  if (opts.hull !== undefined) expectOk(await gm("roster", "set-skill", "--pilot", pilotId, "--skill", "hull", "--value", String(opts.hull)));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilotId, "--name", `${callsign} mech`, "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  return { pilotId, mechId: mech.mechId, loadoutId: mech.loadoutId };
}

test("a Grapple break the defender wins", async () => {
  // to-hit 18 binds; the break rolls def 15+2 vs atk 5.
  world = await ProofWorld.up({ dice: [18, 15, 5] });
  const e = encounter(world.gm, "grapple");
  const atk = await everest(world.gm, "Grip");
  const def = await everest(world.gm, "Slip", { hull: 2 });
  expectOk(await e("add", "--pilot", atk.pilotId, "--mech", "0", "--name", "Atk", "--combatant-id", "atk"));
  expectOk(await e("add", "--pilot", def.pilotId, "--mech", "0", "--name", "Def", "--combatant-id", "def"));
  expectOk(await e("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await e("place", "--combatant", "def", "--to", "1,0"));
  expectOk(await e("attack", "atk", "def", "--weapon", "act_grapple"));
  expectOk(await e("activate-unit", "def"));
  expectOk(await e("grapple-break", "def"));
  expect(await storyOf("grapple_break")).toBe("Def breaks free of the grapple — WINS.");
});

test("a Search that finds a Hidden unit", async () => {
  world = await ProofWorld.up({ dice: [15, 5] });
  const e = encounter(world.gm, "search");
  const p = await everest(world.gm, "Ghost");
  expectOk(await e("add", "--pilot", p.pilotId, "--mech", "0", "--name", "Searcher", "--combatant-id", "searcher"));
  expectOk(await e("add", "--pilot", p.pilotId, "--mech", "0", "--name", "Target", "--combatant-id", "target"));
  expectOk(await e("place", "--combatant", "searcher", "--to", "0,0"));
  expectOk(await e("place", "--combatant", "target", "--to", "3,0"));
  expectOk(await e("status", "add", "--combatant", "target", "--status", "Hidden"));
  expectOk(await e("search", "searcher", "target"));
  expect(await storyOf("search")).toBe("Searcher searches for Target — WINS.");
});

test("a thrown Smoke Charge names the item it used", async () => {
  world = await ProofWorld.up({ dice: [], coreRulebookSidecar: true });
  const e = encounter(world.gm, "smoke");
  const p = await everest(world.gm, "Cloud");
  expectOk(await world.gm("roster", "equip-system", "--pilot", p.pilotId, "--mech", p.mechId, "--loadout", p.loadoutId, "--system", "ms_pattern_a_smoke_charges"));
  expectOk(await e("add", "--pilot", p.pilotId, "--mech", "0", "--name", "Thrower", "--combatant-id", "atk"));
  expectOk(await e("place", "--combatant", "atk", "--to", "5,4"));
  expectOk(await e("activate-unit", "atk"));
  expectOk(await e("activate", "atk", "ms_pattern_a_smoke_charges:0", "--site", "5,0"));
  expect(await storyOf("action")).toBe("Thrower uses the Pattern-A Smoke Charges.");
});

test("a Thermite Charge its deployer detonates remotely", async () => {
  // Both caught units fail ENGINEERING (d20 1, d20 1).
  world = await ProofWorld.up({ dice: [1, 1], coreRulebookSidecar: true });
  const e = encounter(world.gm, "thermite");
  const pilotId = expectOk(await world.gm("roster", "create-pilot", "--callsign", "Warbler", "--name", "Warbler", "--json")).json!.pilotId;
  expectOk(await world.gm("roster", "add-gear", "--pilot", pilotId, "--gear", "pg_thermite_charge"));
  expectOk(await e("add", "--pilot", pilotId, "--on-foot", "--name", "Warbler", "--combatant-id", "deployer"));
  expectOk(await e("add", "--npc", "assault", "--tier", "1", "--packs", `${world.dir}/packs`, "--name", "Hostile", "--combatant-id", "enemy"));
  expectOk(await e("place", "--combatant", "deployer", "--to", "0,0"));
  expectOk(await e("place", "--combatant", "enemy", "--to", "5,0"));
  expectOk(await e("activate-unit", "deployer"));
  expectOk(await e("activate", "deployer", "pg_thermite_charge:0", "--site", "1,0"));
  expectOk(await e("end-turn", "deployer"));
  // The enemy moves adjacent (a remote-trigger mine does not go off), then the deployer detonates it.
  expectOk(await e("activate-unit", "enemy"));
  expectOk(await e("move", "--combatant", "enemy", "--to", "2,0"));
  expectOk(await e("end-turn", "enemy"));
  expectOk(await e("end-round"));
  expectOk(await e("activate-unit", "deployer"));
  expectOk(await e("detonate-mine", "deployer", "deployer:thermite_charge"));
  expect(await storyOf("mine_detonation")).toBe("The Thermite Charge detonates — Warbler FAIL, Hostile FAIL.");
});

test("a deployed drone names itself", async () => {
  world = await ProofWorld.up({ dice: [] });
  const e = encounter(world.gm, "drone");
  const p = await everest(world.gm, "Deployer");
  expectOk(await e("add", "--pilot", p.pilotId, "--mech", "0", "--name", "Deployer", "--combatant-id", "deployer"));
  expectOk(await e("place", "--combatant", "deployer", "--to", "6,6"));
  expectOk(await e("deploy-drone", "deployer", "--to", "7,7", "--name", "Scout", "--combatant-id", "scout"));
  expect(await storyOf("deploy_drone")).toBe("Deployer deploys the Scout.");
});

test("a thrown pg_frag_grenades names each caught grunt's save", async () => {
  // Assault 1 fails AGILITY (d20 4), Assault 2 passes (d20 15).
  world = await ProofWorld.up({ dice: [4, 15], coreRulebookSidecar: true });
  const e = encounter(world.gm, "frag");
  const pilotId = expectOk(await world.gm("roster", "create-pilot", "--callsign", "Brin", "--name", "Brin", "--json")).json!.pilotId;
  expectOk(await world.gm("roster", "add-gear", "--pilot", pilotId, "--gear", "pg_frag_grenades"));
  expectOk(await e("add", "--pilot", pilotId, "--on-foot", "--name", "Brin", "--combatant-id", "brin"));
  expectOk(await e("place", "--combatant", "brin", "--to", "0,3"));
  for (const n of [1, 2]) expectOk(await e("add", "--npc", "assault", "--tier", "1", "--name", `Assault ${n}`, "--combatant-id", `a${n}`));
  expectOk(await e("move", "--combatant", "a1", "--to", "0,0"));
  expectOk(await e("move", "--combatant", "a2", "--to", "1,0"));
  expectOk(await e("activate", "brin", "pg_frag_grenades:0", "--site", "0,0"));
  expect(await storyOf("action")).toBe("Brin uses the Frag Grenades — Assault 1 FAIL, Assault 2 PASS.");
});

test("a turn-start save_ends re-save reaches the feed and names the status", async () => {
  world = await ProofWorld.up({ dice: [15] });
  const e = encounter(world.gm, "saveends");
  const p = await everest(world.gm, "Def");
  expectOk(await e("add", "--pilot", p.pilotId, "--mech", "0", "--name", "Defender", "--combatant-id", "def"));
  // No `--stat`: Stunned auto-fails a HULL save (Core p.78), which would roll no die.
  expectOk(await e("status", "add", "--combatant", "def", "--status", "Stunned", "--expiry", "save_ends"));
  expectOk(await e("activate-unit", "def"));
  expect(await storyOf("save_ends")).toBe("Defender tries to shake off Stunned — PASS.");
});
