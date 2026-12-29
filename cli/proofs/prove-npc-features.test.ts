/**
 * The folded NPC features in `packs/core-rulebook/sidecar/`, loaded through the REAL production
 * path (the shipped sidecar plus the purchased NPC `.lcp` staged into the world), FIRE on real
 * spawned NPCs driven through the `lvtt` command surface. Nothing here is a mock. Ported from
 * `cli/scripts/prove-npc-features.sh`.
 *
 * "It validated" is worth very little here: an overlay entry can resolve and parse and still never
 * run. So the state claims read `<world>/encounters/<id>.json`, the server's own durable
 * through-write, and the `--json` records; `lvtt` exiting 0 alone does not mean a command applied.
 *
 * One test per section of the script, each on its own world (`projects/proofs-to-bun-tests`
 * "Special handling"). Where sections shared one scripted `LVTT_DICE` stream in the script they
 * share one test and one world here, so the stream is consumed in the same order:
 *  - §1-4 and §5-6 run on the server's random dice, as the script's did.
 *  - §7-9 share `15,5,15,5`: §8 and §9 draw nothing and ran on what §7 left (an exhausted stream,
 *    so any unbudgeted draw there throws).
 *  - §11's Hunker Down and Rebound halves share one stream, as do §13a-c and all of §14.
 *  - §17 keeps the script's mid-section `world_restart` (17g's all-20s stream) as `world.restart`.
 *
 * Three observation seams the script established, kept:
 *  (a) the room bridges every resolution's warnings into `<world>/feed.jsonl`, a durable witness;
 *  (b) an attack on a MECH always offers Brace, so mech-targeting NPC attacks pre-record
 *      `--choice brace:<target>=decline` (no reaction spent, nothing mitigated);
 *  (c) the feed also carries each resolution's full step list (`lastResolution`), which §14 and
 *      §16 read for the steps combatant state alone cannot show.
 *
 * Everything runs as the GM (host key), acting on nobody's turn where the script did.
 */
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import {
  PROOF_TIMEOUT_MS,
  ProofWorld,
  REPO_ROOT,
  expectNeedsDecision,
  expectOk,
  expectRejected,
  type JsonRecord,
  type Lvtt,
  type LvttResult,
  type WorldOptions,
} from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);
// One test here drives a full NPC turn cycle and runs ~60 s under load, at the shared budget, so it
// failed whenever the box was busy. It alone gets twice the shared budget.
const slowTest = (name: string, fn: () => Promise<void>) => test(name, fn, PROOF_TIMEOUT_MS * 2);

let world: ProofWorld | undefined;
let gm: Lvtt;

afterEach(async () => {
  await world?.down();
  world = undefined;
});

/** Boot a world with the core-rulebook sidecar and the NPC `.lcp` staged. */
async function up(opts: WorldOptions = {}): Promise<ProofWorld> {
  world = await ProofWorld.up({ coreRulebookSidecar: true, ...opts });
  gm = world.gm;
  return world;
}

function w(): ProofWorld {
  if (world === undefined) throw new Error("no world up");
  return world;
}

/** `lvtt encounter <args> --encounter <id>` as the GM. */
function enc(id: string): Lvtt {
  return (...args) => gm("encounter", ...args, "--encounter", id);
}

type Status = { name: string; source?: string; partner?: string; expiry?: unknown };

/** The encounter's authoritative state, read off the durable `<world>/encounters/<id>.json`. */
async function stateOf(id: string): Promise<JsonRecord> {
  return JSON.parse(await Bun.file(join(w().dir, "encounters", `${id}.json`)).text()).state;
}

function statusNames(c: JsonRecord): string[] {
  return ((c.statuses ?? []) as Status[]).map((s) => s.name);
}

async function feedLines(): Promise<string[]> {
  return (await Bun.file(join(w().dir, "feed.jsonl")).text()).split("\n").filter((l) => l.trim() !== "");
}

/** `grep -c <needle> <world>/feed.jsonl`: how many feed lines carry the text. */
async function feedCount(needle: string | RegExp): Promise<number> {
  return (await feedLines()).filter((l) => (typeof needle === "string" ? l.includes(needle) : needle.test(l))).length;
}

/** Every resolution warning bridged into the durable feed, in order. */
async function feedWarnings(): Promise<string[]> {
  const out: string[] = [];
  for (const line of await feedLines()) {
    const warnings = JSON.parse(line).resolution?.warnings;
    if (Array.isArray(warnings)) out.push(...warnings);
  }
  return out;
}

/** Every chain `link` step bridged into the durable feed, in order (`decisions/0210`). */
async function feedLinks(): Promise<JsonRecord[]> {
  const out: JsonRecord[] = [];
  for (const line of await feedLines()) {
    const steps = JSON.parse(line).resolution?.steps;
    if (Array.isArray(steps)) out.push(...steps.filter((s: JsonRecord) => s.op === "link"));
  }
  return out;
}

/** The last `resolution` entry in the feed: `{ steps, kind, names, id, warnings? }`. */
async function lastResolution(): Promise<JsonRecord> {
  const resolutions = (await feedLines()).map((l) => JSON.parse(l)).filter((e) => e.resolution);
  expect(resolutions.length, "feed.jsonl carries no resolution entry at all").toBeGreaterThan(0);
  return resolutions[resolutions.length - 1].resolution;
}

/** A pilot at `level` (and optional Hull), returning its id. */
async function createPilot(callsign: string, name: string, opts: { level?: number; hull?: number } = {}): Promise<string> {
  const pilotId = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", name, "--json")).json!.pilotId;
  if (opts.level !== undefined) expectOk(await gm("roster", "set-level", "--pilot", pilotId, "--level", String(opts.level)));
  if (opts.hull !== undefined) expectOk(await gm("roster", "set-skill", "--pilot", pilotId, "--skill", "hull", "--value", String(opts.hull)));
  return pilotId;
}

/** An Everest mech on `pilotId`, returning its create-mech record (`mechId`, `loadoutId`). */
async function createEverest(pilotId: string, name: string): Promise<JsonRecord> {
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilotId, "--name", name, "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  return mech;
}

/**
 * The script's `mk_everests`: level-2 Everests on one pilot, added to `id` under the combatant ids
 * given. Armor 0 (a printed damage number IS the HP delta), no weapons, no features of their own.
 */
async function mkEverests(id: string, callsign: string, ...combatantIds: string[]): Promise<void> {
  const pilotId = await createPilot(callsign, callsign, { level: 2 });
  for (let i = 0; i < combatantIds.length; i++) await createEverest(pilotId, `M${i}`);
  for (let i = 0; i < combatantIds.length; i++) {
    expectOk(await enc(id)("add", "--pilot", pilotId, "--mech", String(i), "--name", combatantIds[i]!, "--combatant-id", combatantIds[i]!));
  }
}

function hasStatus(c: JsonRecord, name: string): boolean {
  return statusNames(c).includes(name);
}

// ── §1-6 turn choreography ──────────────────────────────────────────────────────────────────
//
// `activate_unit` is hard-rejected while anyone is mid-turn, and the sides alternate, so these
// sections drive whole rounds in the fixed roster order. `openTurn` takes an optional SETUP run in
// the window after the preceding turns end and before <who>'s begins: ending a turn runs the
// turn-end rules (the Hidden re-check strips Hidden from a coverless carrier), so a status
// granted before that drain would be silently undone.
const ORDER = ["shot", "spec", "bast"];
const ENC = "npc-features";

async function actingNow(): Promise<string> {
  const turn = (await stateOf(ENC)).activation?.turn;
  return turn?.phase === "acting" ? turn.actor : "";
}

async function endCurrentTurn(): Promise<void> {
  const cur = await actingNow();
  if (cur !== "") await enc(ENC)("end-turn", cur);
}

async function finishRound(): Promise<void> {
  await endCurrentTurn();
  for (const cand of ORDER) {
    if ((await enc(ENC)("activate-unit", cand)).exitCode === 0) await enc(ENC)("end-turn", cand);
  }
  await enc(ENC)("end-round");
}

async function openTurn(who: string, setup?: () => Promise<void>): Promise<void> {
  await finishRound();
  for (const cand of ORDER) {
    if (cand === who) break;
    if ((await enc(ENC)("activate-unit", cand)).exitCode === 0) await enc(ENC)("end-turn", cand);
  }
  await endCurrentTurn();
  await setup?.();
  const started = await enc(ENC)("activate-unit", who);
  expect(started.exitCode, `could not start ${who}'s turn (acting=${await actingNow()})\n${started.stderr}`).toBe(0);
}

/** §1: a Specter, a Bastion and a PC-side Shooter, spawned from `<world>/packs/` (no --packs flag). */
async function spawnSection1(): Promise<void> {
  const e = enc(ENC);
  expectOk(await e("add", "--npc", "npcc_specter", "--name", "Specter", "--combatant-id", "spec", "--feature", "Weakness Analyzer"));
  expectOk(await e("add", "--npc", "npcc_bastion", "--name", "Bastion", "--combatant-id", "bast", "--feature", "Engine"));
  expectOk(await e("add", "--npc", "npcc_assault", "--name", "Shooter", "--combatant-id", "shot"));
  expectOk(await e("place", "--combatant", "spec", "--to", "0,0"));
  expectOk(await e("place", "--combatant", "bast", "--to", "5,5"));
  expectOk(await e("place", "--combatant", "shot", "--to", "9,5"));
  // PC-side: a real two-sided turn order, and step 5's attack is a player shooting the Bastion.
  expectOk(await e("set-controller", "shot", "--gm", "--side", "pc"));
}

test("§1-4: the folded features freeze into equippedSystems; Prowl grants Prowling + Hidden; Weakness Analyzer primes only on a turn STARTED Hidden", async () => {
  await up();
  await spawnSection1();

  // §2. THE REACHABILITY VECTOR: our entries' ids must be in base.equippedSystems.
  const s2 = await stateOf(ENC);
  const equipped = (id: string) => ((s2.combatants[id]?.base?.equippedSystems ?? []) as { id: string }[]).map((x) => x.id);
  expect(equipped("spec")).toContain("npcf_prowl_specter");
  expect(equipped("spec")).toContain("npcf_weakness_analyzer_specter");
  expect(equipped("bast")).toContain("npcf_pause_engine_bastion");

  // §3. Prowl (action clause): Prowling + Hidden.
  await openTurn("spec");
  expectOk(await enc(ENC)("activate", "spec", "npcf_prowl_specter"));
  const s3 = await stateOf(ENC);
  expect(statusNames(s3.combatants.spec)).toContain("Prowling");
  expect(statusNames(s3.combatants.spec)).toContain("Hidden");

  // §4a. CONTROL: a turn started NOT Hidden must not prime. (Step 3's Hidden is gone by now, and
  // correctly: the bare map gives no cover, so the Specter is revealed at its own turn end.)
  await openTurn("spec");
  const s4a = await stateOf(ENC);
  expect(statusNames(s4a.combatants.spec), "setup error: the Specter is still Hidden, so this is not a control").not.toContain("Hidden");
  expect(statusNames(s4a.combatants.spec)).not.toContain("Weakness Analyzer Primed");

  // §4b. The positive leg: Hidden granted in the pre-turn window, the turn starts Hidden, it primes.
  await openTurn("spec", async () => {
    expectOk(await enc(ENC)("status", "add", "--combatant", "spec", "--status", "Hidden"));
  });
  expect(statusNames((await stateOf(ENC)).combatants.spec)).toContain("Weakness Analyzer Primed");
});

test('§5-6: "Pause" Engine grants its shield; the shield zeroes 6 resolved attacks; the same swing unshielded draws blood', async () => {
  await up();
  await spawnSection1();

  // §5a. The action clause grants the shield status.
  await openTurn("bast");
  expectOk(await enc(ENC)("activate", "bast", "npcf_pause_engine_bastion"));
  expect(statusNames((await stateOf(ENC)).combatants.bast)).toContain("Pause Engine Shield");

  // `swing`: one real attack per fresh Shooter turn (the action budget; eight in one turn are seven
  // budget rejections, which reads as "immunity worked"). The shield's expiry is RAW's "until the
  // start of the Bastion's next turn", so it is re-armed (or stripped) in each pre-turn window.
  const swing = async (rounds: number, mode: "shield" | "bare") => {
    for (let i = 0; i < rounds; i++) {
      await openTurn("shot", async () => {
        await enc(ENC)("status", mode === "shield" ? "add" : "remove", "--combatant", "bast", "--status", "Pause Engine Shield");
      });
      await enc(ENC)("attack", "shot", "bast", "--weapon", "npc:0", "--accuracy", "4");
    }
  };

  // §5b. 6 resolved attacks on the shielded Bastion land at ZERO.
  const hpBefore = (await stateOf(ENC)).combatants.bast.current.hp;
  await swing(6, "shield");
  expect((await stateOf(ENC)).combatants.bast.current.hp, "the shielded Bastion LOST HP: the status-borne immunity did not fold").toBe(hpBefore);

  // §6. CONTROL: the identical swing with the shield stripped must hurt, or 5b proves nothing.
  await swing(6, "bare");
  expect((await stateOf(ENC)).combatants.bast.current.hp, "CONTROL DID NOT DISCRIMINATE: the unshielded Bastion took no damage").toBeLessThan(hpBefore);
});

test("§7-9: the load report accepts every entry; Point-Defense Shield resists only the closest hostile; Trample sweeps once per turn; Charge's two-leg round trip", async () => {
  // d20=15 hits evasion 10 (+1), 1d6=5 is odd so halving (-> 3) shows against armor 0. Two
  // attacks, [d20, 1d6] each; §8 and §9 draw nothing and run on what §7 leaves (nothing).
  await up({ dice: [15, 5, 15, 5] });

  // §7a-pre. The ACCEPTED count off the load report, never the manifest: everything declared
  // loaded, nothing unresolvable, nothing schema-rejected.
  const report = expectOk(await gm("world", "sidecars", "--json")).json!;
  const pack = (report.sidecars ?? []).find((s: JsonRecord) => s.name === "core-rulebook");
  expect(pack, `no core-rulebook sidecar in ${JSON.stringify(report.sidecars)}`).toBeDefined();
  expect(pack.unresolvable).toEqual([]);
  expect(pack.rejected).toEqual([]);
  expect(pack.accepted).toBe(pack.accepted + pack.rejected.length + pack.unresolvable.length);
  expect(pack.accepted).toBeGreaterThan(0);

  // §7a-b. Two unarmed roster Everests (no innate Accuracy: a clean dice budget), a Cataphract,
  // and the two hostiles at distinct ranges.
  const E2 = "npc-resist";
  const e2 = enc(E2);
  const pilot = await createPilot("Scout", "Resist Tester", { level: 2, hull: 2 });
  await createEverest(pilot, "Close Attacker");
  await createEverest(pilot, "Far Attacker");
  expectOk(await e2("add", "--npc", "npcc_cataphract", "--name", "Prince", "--combatant-id", "prince"));
  expectOk(await e2("add", "--pilot", pilot, "--mech", "0", "--name", "Close Attacker", "--combatant-id", "near"));
  expectOk(await e2("add", "--pilot", pilot, "--mech", "1", "--name", "Far Attacker", "--combatant-id", "far"));
  expectOk(await e2("place", "--combatant", "prince", "--to", "0,0"));
  expectOk(await e2("place", "--combatant", "near", "--to", "1,0")); // distance 1: the closest hostile
  expectOk(await e2("place", "--combatant", "far", "--to", "3,0")); // distance 3: NOT the closest

  // §7c. The closest hostile's hit is resisted: ceil((5 - armor 0) / 2) = 3.
  const hp0 = (await stateOf(E2)).combatants.prince.current.hp;
  const attack1 = expectOk(await e2("attack", "near", "prince", "--json")).json!;
  expect(attack1.damage).toBe(3);
  expect(hp0 - (await stateOf(E2)).combatants.prince.current.hp).toBe(3);

  // §7d. The farther hostile's hit, the closer one still on the field, is NOT resisted.
  const hp1 = (await stateOf(E2)).combatants.prince.current.hp;
  const attack2 = expectOk(await e2("attack", "far", "prince", "--json")).json!;
  expect(attack2.damage).toBe(5);
  expect(hp1 - (await stateOf(E2)).combatants.prince.current.hp).toBe(5);

  // §8. TRAMPLE: tier 1 -> 2 kinetic, the bystander's armor 1 mitigates to 1. Driven through the
  // ordinary gameplay `move` verb (never `place`, which skips the turn/budget machinery).
  const E3 = "npc-trample";
  const e3 = enc(E3);
  expectOk(await e3("add", "--npc", "npcc_cataphract", "--name", "Prince", "--combatant-id", "prince"));
  const bpilot = await createPilot("Bystander", "Trample Bystander", { level: 2, hull: 2 });
  await createEverest(bpilot, "Bystander Mech");
  expectOk(await e3("add", "--pilot", bpilot, "--mech", "0", "--name", "Bystander", "--combatant-id", "victim"));
  expectOk(await e3("edit-base", "--combatant", "victim", "--max-hp", "20", "--armor", "1"));
  expectOk(await e3("set-hp", "--combatant", "victim", "--hp", "20"));
  expectOk(await e3("place", "--combatant", "prince", "--to", "0,0"));
  expectOk(await e3("place", "--combatant", "victim", "--to", "2,0"));

  // §8b. The real turn start grants Trampling.
  expectOk(await e3("set-activation", "--side", "npc"));
  expectOk(await e3("activate-unit", "prince"));
  expect(statusNames((await stateOf(E3)).combatants.prince)).toContain("Trampling");

  // §8c. (0,0) -> (4,0) through the victim's cell. A Trampler's own route crosses nobody, so the
  // crossing is chosen with --via.
  expectOk(await e3("move", "--combatant", "prince", "--to", "4,0", "--via", "2,0"));
  const s8c = await stateOf(E3);
  expect(s8c.combatants.prince.pos).toMatchObject({ x: 4, y: 0 });
  expect(s8c.combatants.victim.current.hp).toBe(19);
  expect(s8c.combatants.victim.pos, "the victim was knocked back").toMatchObject({ x: 2, y: 0 });

  // §8d. A second pass the SAME turn deals nothing (the 1/turn cap).
  expectOk(await e3("move", "--combatant", "prince", "--to", "0,0", "--via", "2,0"));
  expect((await stateOf(E3)).combatants.victim.current.hp).toBe(19);

  // §9. CHARGE, the Prince's OPTIONAL feature (fielded only when named). Its clause draws no dice.
  const E4 = "npc-charge";
  const e4 = enc(E4);
  expectOk(await e4("add", "--npc", "npcc_cataphract", "--feature", "npcf_charge_cataphract", "--name", "Prince", "--combatant-id", "prince"));
  expectOk(await e4("place", "--combatant", "prince", "--to", "0,0"));
  const affordances = ((await stateOf(E4)).combatants.prince.base.affordances ?? []) as { key: string }[];
  expect(affordances.map((a) => a.key)).toContain("npcf_charge_cataphract:0");

  // §9b. The real turn start.
  expectOk(await e4("set-activation", "--side", "npc"));
  expectOk(await e4("activate-unit", "prince"));

  // §9c. Leg 1 (no --toward) surfaces the unanswered direction prompt; nothing applied.
  const leg1 = expectNeedsDecision(await e4("activate", "prince", "npcf_charge_cataphract:0", "--json")).json!;
  expect(leg1.ok).toBe(false);
  expect(leg1.needsDecision?.promptId).toBe("move_toward:prince");
  expect((await stateOf(E4)).combatants.prince.pos, "the Prince moved before the direction was answered").toMatchObject({ x: 0, y: 0 });

  // §9d. Leg 2 (--toward 20,0): the full Speed 8 walk with no Disengaged left behind (RAW scopes the
  // exemption to the charge move), a free Skirmish earmarked, discharged.
  expectOk(await e4("activate", "prince", "npcf_charge_cataphract:0", "--toward", "20,0"));
  const prince9 = (await stateOf(E4)).combatants.prince;
  expect(prince9.pos).toMatchObject({ x: 8, y: 0 });
  expect(statusNames(prince9), "RAW scopes the exemption to the charge move").not.toContain("Disengaged");
  expect(prince9.current.resources?.["free_action_use:skirmish"]).toBe(1);
  expect(prince9.current.affordanceState?.["npcf_charge_cataphract:0"]?.discharged).toBeTruthy();

  // §9e. A second activation the SAME turn is REJECTED, and changes nothing.
  const leg3 = expectRejected(await e4("activate", "prince", "npcf_charge_cataphract:0", "--toward", "0,0", "--json"), "already used this action this turn").json!;
  expect(leg3.ok).toBe(false);
  expect((await stateOf(E4)).combatants.prince.pos, "the rejected second Charge moved the Prince").toMatchObject({ x: 8, y: 0 });
});

test("§10: Impale moves, picks a passed-through or ended-adjacent character, force-saves, and on a fail Grapples both sides and pulls the victim adjacent", async () => {
  // The Hull save draws [d20, one difficulty d6]: 5 - 6 fails the tier-1 save target 12. A
  // needs_decision halt re-runs the whole clause, so leg 3 (halting on the placement tie) and
  // leg 4 each draw that pair: four values.
  await up({ dice: [5, 6, 5, 6] });
  const E5 = "npc-impale";
  const e5 = enc(E5);
  expectOk(await e5("add", "--npc", "npcc_cataphract", "--name", "Prince", "--combatant-id", "prince"));
  const ipilot = await createPilot("Target", "Impale Target", { level: 2, hull: 0 });
  await createEverest(ipilot, "Target Mech");
  expectOk(await e5("add", "--pilot", ipilot, "--mech", "0", "--name", "Target", "--combatant-id", "target"));
  const gpilot = await createPilot("Grunt", "Impale Grunt", { level: 2, hull: 0 });
  await createEverest(gpilot, "Grunt Mech");
  expectOk(await e5("add", "--pilot", gpilot, "--mech", "0", "--name", "Grunt", "--combatant-id", "grunt"));
  expectOk(await e5("place", "--combatant", "prince", "--to", "0,0"));
  expectOk(await e5("place", "--combatant", "target", "--to", "9,0")); // adjacent to the (8,0) endpoint
  expectOk(await e5("place", "--combatant", "grunt", "--to", "4,0")); // ON the path: passed-through

  // §10b. The real turn start.
  expectOk(await e5("set-activation", "--side", "npc"));
  expectOk(await e5("activate-unit", "prince"));

  // §10c. Leg 1 halts on the direction prompt.
  const leg1 = expectNeedsDecision(await e5("activate", "prince", "npcf_impale_cataphract:0", "--json")).json!;
  expect(leg1.ok).toBe(false);
  expect(leg1.needsDecision?.answerKind).toBe("direction");

  // §10d. Leg 2 halts on the "impale_target" combatant pick; both Grunt and Target are candidates.
  const leg2 = expectNeedsDecision(await e5("activate", "prince", "npcf_impale_cataphract:0", "--toward", "8,0", "--json")).json!;
  expect(leg2.ok).toBe(false);
  expect(leg2.needsDecision?.promptId).toBe("impale_target");
  expect(leg2.needsDecision?.answerKind).toBe("combatant");
  expect(((leg2.needsDecision?.options ?? []) as { id: string }[]).map((o) => o.id).sort()).toEqual(["grunt", "target"]);

  // §10e. Leg 3 answers the pick, the scripted save fails, and it halts on the placement TIE:
  // (7,0) and (7,1) are equidistant from Grunt's (4,0).
  const leg3 = expectNeedsDecision(
    await e5("activate", "prince", "npcf_impale_cataphract:0", "--toward", "8,0", "--choice", "impale_target=grunt", "--json"),
  ).json!;
  expect(leg3.ok).toBe(false);
  expect(leg3.needsDecision?.promptId).toBe("place_adjacent:grunt");
  expect(((leg3.needsDecision?.options ?? []) as { id: string }[]).map((o) => o.id).sort()).toEqual(["7,0", "7,1"]);

  // §10f. Leg 4 resolves fully.
  const leg4 = expectOk(
    await e5(
      "activate", "prince", "npcf_impale_cataphract:0", "--toward", "8,0",
      "--choice", "impale_target=grunt", "--choice", "place_adjacent:grunt=7,0", "--json",
    ),
  ).json!;
  expect(leg4.ok).toBe(true);
  expect(((leg4.warnings ?? []) as string[]).some((x) => x.startsWith("pick: Grunt")), `warnings ${JSON.stringify(leg4.warnings)}`).toBe(true);
  const s10 = await stateOf(E5);
  const { prince, target, grunt } = s10.combatants;
  expect(prince.pos).toMatchObject({ x: 8, y: 0 });
  expect((grunt.statuses as Status[]).some((st) => st.name === "Grappled" && st.partner === "prince")).toBe(true);
  expect((prince.statuses as Status[]).some((st) => st.name === "Grappled" && st.partner === "grunt"), "the MUTUAL Grapple").toBe(true);
  expect(grunt.pos, "the pull to the chosen tie cell").toMatchObject({ x: 7, y: 0 });
  expect(statusNames(target), "Target was never picked").not.toContain("Grappled");
  expect(target.pos).toMatchObject({ x: 9, y: 0 });
  expect(prince.current.affordanceState?.["npcf_impale_cataphract:0"]?.discharged).toBeTruthy();
});

test("§11: Hunker Down halts on the to-hit offer and resists once between the Assault's turns; Rebound is never offered on melee, and on ranged resists and fires a REAL reflected attack", async () => {
  // Hunker leg 1: d20 only (the offer halts before damage). Leg 2: d20 + d6. Second hit: d20 + d6.
  // Rebound melee: d20 + d6. Rebound ranged: d20 + d6 + Rebound's 1d6 (4, resists), then the
  // reflection's own d20 + d6.
  await up({ dice: [15, 15, 5, 15, 6, 15, 6, 15, 5, 4, 15, 6] });

  // §11a. HUNKER DOWN: the Assault (base feature) and two unarmed roster attackers.
  const E6 = "npc-hunker";
  const e6 = enc(E6);
  expectOk(await e6("add", "--npc", "npcc_assault", "--name", "Assault", "--combatant-id", "assault"));
  const hpilot = await createPilot("Hunker", "Hunker Tester", { level: 2, hull: 2 });
  await createEverest(hpilot, "First Striker");
  await createEverest(hpilot, "Second Striker");
  expectOk(await e6("add", "--pilot", hpilot, "--mech", "0", "--name", "First Striker", "--combatant-id", "atk1"));
  expectOk(await e6("add", "--pilot", hpilot, "--mech", "1", "--name", "Second Striker", "--combatant-id", "atk2"));
  expectOk(await e6("place", "--combatant", "assault", "--to", "0,0"));
  expectOk(await e6("place", "--combatant", "atk1", "--to", "1,0"));
  expectOk(await e6("place", "--combatant", "atk2", "--to", "0,1"));
  expect((await stateOf(E6)).combatants.assault.base.npcFeatureEffectIds ?? []).toContain("npcf_hunker_down_assault");

  // The Assault takes its turn first: its own next turn would refresh Hunker Down (Core p.73),
  // so both hits land after it, before round 2.
  expectOk(await e6("set-activation", "--side", "npc"));
  expectOk(await e6("activate-unit", "assault"));
  expectOk(await e6("end-turn", "assault"));

  // §11b. Leg 1 halts on the Hunker Down offer BEFORE any damage.
  expectOk(await e6("activate-unit", "atk1"));
  const leg1 = expectNeedsDecision(await e6("attack", "atk1", "assault", "--json")).json!;
  expect(leg1.ok).toBe(false);
  const promptId: string = leg1.needsDecision?.promptId ?? "";
  expect(promptId).not.toBe("");
  expect((await stateOf(E6)).combatants.assault.current.hp, "the halt applied damage").toBe(15);

  // §11c. Leg 2 (--choice <prompt>=use): halved after Armor 1, ceil((5 - 1) / 2) = 2; reaction spent.
  const leg2 = expectOk(await e6("attack", "atk1", "assault", "--choice", `${promptId}=use`, "--json")).json!;
  expect(leg2.ok).toBe(true);
  expect(leg2.damage).toBe(2);
  const s11c = await stateOf(E6);
  expect(s11c.combatants.assault.current.hp).toBe(13);
  expect(s11c.activation.reactionSlot?.assault).toBe(0);
  expect(s11c.activation.reactionUses?.assault?.npcf_hunker_down_assault).toBe(1);

  // §11d. A SECOND hit before the Assault's next turn is not offered: full damage in one shot.
  expectOk(await e6("end-turn", "atk1"));
  expectOk(await e6("activate-unit", "atk2"));
  const leg3 = await e6("attack", "atk2", "assault", "--json");
  expect(leg3.json?.ok, "the second hit halted: Hunker Down was offered again before the Assault's next turn").toBe(true);
  expectOk(leg3);
  expect(leg3.json!.damage).toBe(5);
  const s11d = await stateOf(E6);
  expect(s11d.combatants.assault.current.hp).toBe(8);
  expect(s11d.activation.reactionUses?.assault?.npcf_hunker_down_assault).toBe(1);

  // §11e. REBOUND: the Ronin (base feature), a melee (unarmed) and a ranged (rifle) attacker.
  const E7 = "npc-rebound";
  const e7 = enc(E7);
  expectOk(await e7("add", "--npc", "npcc_ronin", "--name", "Ronin", "--combatant-id", "ronin"));
  const rpilot = await createPilot("Rebound", "Rebound Tester", { level: 2, hull: 2 });
  await createEverest(rpilot, "Melee Striker");
  const ratk = await createEverest(rpilot, "Ranged Striker");
  expectOk(
    await gm(
      "roster", "equip", "--pilot", rpilot, "--mech", ratk.mechId, "--loadout", ratk.loadoutId,
      "--mount", "0", "--slot", "0", "--weapon", "mw_assault_rifle",
    ),
  );
  expectOk(await e7("add", "--pilot", rpilot, "--mech", "0", "--name", "Melee Striker", "--combatant-id", "matk"));
  expectOk(await e7("add", "--pilot", rpilot, "--mech", "1", "--name", "Ranged Striker", "--combatant-id", "ratk"));
  expectOk(await e7("place", "--combatant", "ronin", "--to", "0,0"));
  expectOk(await e7("place", "--combatant", "matk", "--to", "1,0"));
  // ratk stays out of melee range: Engaged would add a Difficulty die the budget doesn't script.
  expectOk(await e7("place", "--combatant", "ratk", "--to", "5,0"));
  expect((await stateOf(E7)).combatants.ronin.base.npcFeatureEffectIds ?? []).toContain("npcf_rebound_ronin");

  // §11f. A MELEE hit, tested first while the reaction is fresh, is never offered.
  expectOk(await e7("activate-unit", "matk"));
  const legM = await e7("attack", "matk", "ronin", "--json");
  expect(legM.json?.ok, "Rebound was offered on a melee hit").toBe(true);
  expectOk(legM);
  expect(legM.json!.damage).toBe(6);
  const s11f = await stateOf(E7);
  expect(s11f.combatants.ronin.current.hp).toBe(12);
  expect(s11f.activation.reactionUses?.ronin?.npcf_rebound_ronin).toBeUndefined();

  // §11g. A RANGED hit with the offer pre-recorded: the scripted 4 resists AND ratk repeats its
  // own shot against itself, folded into the same resolution (so `targets[]`, not `damage`).
  expectOk(await e7("end-turn", "matk"));
  expectOk(await e7("activate-unit", "ronin"));
  expectOk(await e7("end-turn", "ronin"));
  expectOk(await e7("activate-unit", "ratk"));
  const legR = await e7("attack", "ratk", "ronin", "--weapon", "mw_assault_rifle", "--choice", "ronin#0:ronin=use", "--json");
  expect(legR.json?.ok, "the pre-recorded ranged attack did not resolve in one shot").toBe(true);
  expectOk(legR);
  const targets = legR.json!.targets as { target: string; damage: number }[];
  expect(targets.length).toBe(2);
  expect(targets[0]!.target).toBe("ronin");
  expect(targets[0]!.damage).toBe(3);
  expect(targets[1]!.target).toBe("ratk");
  expect(targets[1]!.damage, "the reflection's OWN fresh roll, not a replay of the original's 5").toBe(6);
  const reflected = (await feedLinks()).filter((l) => l.repeat === true);
  expect(reflected.length, "the reflection rides one repeat link on the feed").toBe(1);
  expect(reflected[0]).toMatchObject({ cause: "forced_attack", actor: "ratk", target: "ratk", weapon: { name: "Assault Rifle" } });
  const s11g = await stateOf(E7);
  expect(s11g.combatants.ronin.current.hp).toBe(9);
  expect(s11g.activation.reactionSlot?.ronin).toBe(0);
  expect(s11g.activation.reactionUses?.ronin?.npcf_rebound_ronin).toBe(1);
  expect(s11g.combatants.ratk.current.hp).toBe(s11g.combatants.ratk.base.maxHp - 6);
});

test("§12w: the deploy names an NPC weapon whose rider the engine does not carry out (the Harpoon Cannon's pull), and not one whose rider is authored (the Chain Axe's crit)", async () => {
  await up();
  const add = expectOk(await enc("npc-weapon-markers")("add", "--npc", "npcc_berserker", "--name", "Berserker", "--combatant-id", "zerk", "--feature", "npcf_harpoon_cannon_berserker", "--json")).json!;
  const gmRuled = (add.warnings as string[]).filter((x) => x.includes("not automated — GM rules this"));
  expect(gmRuled).toContain("Harpoon Cannon (Weapon): not automated — GM rules this");
  expect(gmRuled.some((x) => x.startsWith("Chain Axe"))).toBe(false);
});

test("§12: Sniper's Mark plants on one target, the AMR then deals 1 STRUCTURE instead of HP, and a second mark TRANSFERS it", async () => {
  // AMR to-hit 15 (+2 vs evasion 8), its innate accuracy 2 draws two d6 (1,1), then the Structure
  // Damage table d6 (6, Glancing Blow). The AMR's damage is flat and replaced anyway.
  await up({ dice: [15, 1, 1, 6] });
  const E8 = "npc-snipers-mark";
  const e8 = enc(E8);
  const MARK = "Sniper's Mark";
  // The deploy names the one fielded feature the engine does not carry out — Climber (no climbing
  // or elevation model) — as the GM's to rule, and only that one: Sniper's Mark is authored.
  const sniperAdd = expectOk(await e8("add", "--npc", "npcc_sniper", "--name", "Sniper", "--combatant-id", "sniper", "--json")).json!;
  const gmRuled = (sniperAdd.warnings as string[]).filter((w) => w.includes("not automated — GM rules this"));
  expect(gmRuled).toEqual(["Climber (Trait): not automated — GM rules this"]);
  const spilot = await createPilot("Marked", "Mark Tester", { level: 2 });
  await createEverest(spilot, "Mark Alpha");
  await createEverest(spilot, "Mark Bravo");
  expectOk(await e8("add", "--pilot", spilot, "--mech", "0", "--name", "Mark Alpha", "--combatant-id", "marka"));
  expectOk(await e8("add", "--pilot", spilot, "--mech", "1", "--name", "Mark Bravo", "--combatant-id", "markb"));
  expectOk(await e8("place", "--combatant", "sniper", "--to", "0,0"));
  expectOk(await e8("place", "--combatant", "marka", "--to", "5,0"));
  expectOk(await e8("place", "--combatant", "markb", "--to", "0,5"));

  // §12a. Sniper's Mark is a System: it rides equippedSystems (not npcFeatureEffectIds), with a
  // granted affordance row, next to the real Anti-Materiel Rifle.
  const b = (await stateOf(E8)).combatants.sniper.base;
  expect((b.equippedSystems ?? []).map((x: { id: string }) => x.id)).toContain("npcf_snipers_mark_sniper");
  expect(b.npcFeatureEffectIds ?? [], "double-gathered into both carrier fields").not.toContain("npcf_snipers_mark_sniper");
  expect((b.affordances ?? []).map((a: { key: string }) => a.key)).toContain("npcf_snipers_mark_sniper:0");
  expect((b.weapons ?? []).map((x: { id: string }) => x.id)).toContain("npcf_anti_materiel_rifle_sniper");

  // §12b. Turn 1: the Full action plants the mark on marka, sourced to the Sniper. Both the mark
  // and the AMR shot are Full actions, so each gets a fresh `set-activation --side npc` turn.
  expectOk(await e8("set-activation", "--side", "npc"));
  expectOk(await e8("activate-unit", "sniper"));
  expectOk(await e8("activate", "sniper", "npcf_snipers_mark_sniper", "--target", "marka"));
  const s12b = await stateOf(E8);
  const inst = (s12b.combatants.marka.statuses as Status[]).find((x) => x.name === MARK);
  expect(inst, `marka.statuses ${JSON.stringify(s12b.combatants.marka.statuses)}`).toBeDefined();
  expect(inst!.source).toBe("sniper");
  expect(s12b.combatants.sniper.statuses ?? [], "the mark landed on the Sniper too").toEqual([]);

  // §12c. Turn 2: a real AMR shot takes ONE STRUCTURE, not HP. A Barrage: the AMR is a
  // Superheavy Rifle, which `attack` (a Skirmish) refuses (Core p.70).
  expectOk(await e8("set-activation", "--side", "npc"));
  expectOk(await e8("activate-unit", "sniper"));
  const atk = expectOk(await e8("barrage", "sniper", "--weapon", "npc:0", "--mounts", "npc:0", "--target", "marka", "--json")).json!;
  expect(atk.ok).toBe(true);
  const marka = (await stateOf(E8)).combatants.marka;
  expect(marka.current.hp, "the substitution replaces the whole damage application").toBe(marka.base.maxHp);
  expect(marka.current.structure).toBe(marka.base.maxStructure - 1);

  // §12d. Turn 3: marking markb TRANSFERS the mark.
  expectOk(await e8("set-activation", "--side", "npc"));
  expectOk(await e8("activate-unit", "sniper"));
  expectOk(await e8("activate", "sniper", "npcf_snipers_mark_sniper", "--target", "markb"));
  const s12d = await stateOf(E8);
  expect(statusNames(s12d.combatants.marka).filter((n) => n === MARK)).toEqual([]);
  expect(statusNames(s12d.combatants.markb).filter((n) => n === MARK)).toEqual([MARK]);
});

slowTest("§13a-c: the Chain Axe and Carbon Fiber Sword crit riders fire only on a crit-capable crit; Avalanche Charge lands a REAL random forced Chain Axe attack", async () => {
  // 13a-i 20 (Veteran crit); 13a-ii 20 (plain Berserker, the p.281 control); 13b-i 20,4,2 (d20,
  // the sword's innate accuracy d6, the rider's d6); 13b-ii 10,4 (a plain hit: a rider firing here
  // would exhaust the stream); 13c-ii 1 (choose_random d2 -> the ally), 15 (the forced d20).
  await up({ dice: [20, 20, 20, 4, 2, 10, 4, 1, 15] });

  // §13a. CHAIN AXE.
  const E9 = "npc-chain-axe";
  const e9 = enc(E9);
  expectOk(await e9("add", "--npc", "npcc_berserker", "--template", "npct_veteran", "--name", "Veteran Berserker", "--combatant-id", "zerk"));
  expectOk(await e9("add", "--npc", "npcc_berserker", "--name", "Plain Berserker", "--combatant-id", "plain"));
  const cpilot = await createPilot("Chop", "Chain Axe Target", { level: 2 });
  await createEverest(cpilot, "Chop Alpha");
  await createEverest(cpilot, "Chop Bravo");
  expectOk(await e9("add", "--pilot", cpilot, "--mech", "0", "--name", "Chop Alpha", "--combatant-id", "chopa"));
  expectOk(await e9("add", "--pilot", cpilot, "--mech", "1", "--name", "Chop Bravo", "--combatant-id", "chopb"));
  expectOk(await e9("place", "--combatant", "zerk", "--to", "0,0"));
  expectOk(await e9("place", "--combatant", "chopa", "--to", "1,0"));
  expectOk(await e9("place", "--combatant", "plain", "--to", "0,4"));
  expectOk(await e9("place", "--combatant", "chopb", "--to", "1,4"));
  const s13a = await stateOf(E9);
  const zb = s13a.combatants.zerk.base;
  expect((zb.weapons ?? []).map((x: { id: string }) => x.id)).toContain("npcf_chain_axe_berserker");
  expect(zb.npcFeatureEffectIds ?? []).not.toContain("npcf_chain_axe_berserker");
  expect((zb.equippedSystems ?? []).map((x: { id: string }) => x.id)).not.toContain("npcf_chain_axe_berserker");
  expect(zb.noCrits, "the Veteran spawn still carries noCrits").toBeFalsy();
  expect(s13a.combatants.plain.base.noCrits, "the templateless Berserker must carry noCrits or 13a-ii is vacuous").toBe(true);

  // §13a-i. The Veteran's natural 20: the flat 7 AND Shredded until the end of the TARGET's next turn.
  expectOk(await e9("set-activation", "--side", "npc"));
  expectOk(await e9("activate-unit", "zerk"));
  const critA = expectOk(await e9("attack", "zerk", "chopa", "--choice", "brace:chopa=decline", "--json")).json!;
  expect(critA.ok).toBe(true);
  expect(critA.damage, "the flat tier-1 Chain Axe: an NPC crit does not double").toBe(7);
  const chopa = (await stateOf(E9)).combatants.chopa;
  expect(chopa.current.hp).toBe(chopa.base.maxHp - 7);
  const shredded = (chopa.statuses as Status[]).find((x) => x.name === "Shredded");
  expect(shredded, `chopa.statuses ${JSON.stringify(chopa.statuses)}`).toBeDefined();
  expect(shredded!.source).toBe("zerk");
  expect(shredded!.expiry).toEqual({ kind: "turn", edge: "end", who: "target" });

  // §13a-ii. CONTROL (p.281): the plain Berserker's identical natural 20 hits and Shreds nothing.
  expectOk(await e9("set-activation", "--side", "npc"));
  expectOk(await e9("activate-unit", "plain"));
  const hitA = expectOk(await e9("attack", "plain", "chopb", "--choice", "brace:chopb=decline", "--json")).json!;
  expect(hitA.ok).toBe(true);
  expect(hitA.damage).toBe(7);
  const chopb = (await stateOf(E9)).combatants.chopb;
  expect(chopb.current.hp, "the control swing must actually hit").toBe(chopb.base.maxHp - 7);
  expect(statusNames(chopb), "the rider fired on a NON-crit").not.toContain("Shredded");

  // §13b. CARBON FIBER SWORD: a crit adds +1d6 kinetic as its own damage source.
  const E10 = "npc-carbon-sword";
  const e10 = enc(E10);
  expectOk(await e10("add", "--npc", "npcc_ronin", "--template", "npct_veteran", "--name", "Veteran Ronin", "--combatant-id", "ronin"));
  const swpilot = await createPilot("Sword", "Sword Target", { level: 2 });
  await createEverest(swpilot, "Sword Alpha");
  await createEverest(swpilot, "Sword Bravo");
  expectOk(await e10("add", "--pilot", swpilot, "--mech", "0", "--name", "Sword Alpha", "--combatant-id", "swa"));
  expectOk(await e10("add", "--pilot", swpilot, "--mech", "1", "--name", "Sword Bravo", "--combatant-id", "swb"));
  expectOk(await e10("place", "--combatant", "ronin", "--to", "0,0"));
  expectOk(await e10("place", "--combatant", "swa", "--to", "1,0"));
  expectOk(await e10("place", "--combatant", "swb", "--to", "2,0"));
  const rb = (await stateOf(E10)).combatants.ronin.base;
  const sword = (rb.weapons ?? []).find((x: { id: string }) => x.id === "npcf_carbon_fiber_sword_ronin");
  expect(sword, `base.weapons ${JSON.stringify((rb.weapons ?? []).map((x: { id: string }) => x.id))}`).toBeDefined();
  expect(sword.damage).toMatchObject({ count: 0, bonus: 6, type: "kinetic" });
  expect(sword.accuracy, "one accuracy d6 per swing: the dice budget depends on it").toBe(1);
  expect(rb.npcFeatureEffectIds ?? []).not.toContain("npcf_carbon_fiber_sword_ronin");
  expect(rb.noCrits).toBeFalsy();

  // §13b-i. The crit: base 6 plus the rider's single scripted 2 = 8 (never doubled, decisions/0172).
  expectOk(await e10("set-activation", "--side", "npc"));
  expectOk(await e10("activate-unit", "ronin"));
  const critS = expectOk(await e10("attack", "ronin", "swa", "--choice", "brace:swa=decline", "--json")).json!;
  expect(critS.ok).toBe(true);
  expect(critS.damage).toBe(8);
  const swa = (await stateOf(E10)).combatants.swa;
  expect(swa.current.hp).toBe(swa.base.maxHp - 8);

  // §13b-ii. CONTROL: a plain hit deals the base 6 alone.
  expectOk(await e10("set-activation", "--side", "npc"));
  expectOk(await e10("activate-unit", "ronin"));
  const hitS = expectOk(await e10("attack", "ronin", "swb", "--choice", "brace:swb=decline", "--json")).json!;
  expect(hitS.ok).toBe(true);
  expect(hitS.damage).toBe(6);
  const swb = (await stateOf(E10)).combatants.swb;
  expect(swb.current.hp).toBe(swb.base.maxHp - 6);

  // §13c. AVALANCHE CHARGE: a full-Speed walk (no Disengaged), and a REAL random forced Chain Axe
  // attack at the LANDING cell. An ally and a hostile both adjacent to (5,0); id-ascending
  // [ally, foe], so the d2 face 1 draws the ally (a plain NPC: no Brace offer).
  const E11 = "npc-avalanche";
  const e11 = enc(E11);
  expectOk(await e11("add", "--npc", "npcc_berserker", "--name", "Berserker", "--combatant-id", "av"));
  expectOk(await e11("add", "--npc", "npcc_assault", "--name", "Buddy", "--combatant-id", "ally"));
  const avpilot = await createPilot("Ava", "Avalanche Bystander", { level: 2 });
  await createEverest(avpilot, "Ava Alpha");
  expectOk(await e11("add", "--pilot", avpilot, "--mech", "0", "--name", "Ava Alpha", "--combatant-id", "foe"));
  expectOk(await e11("place", "--combatant", "av", "--to", "0,0"));
  expectOk(await e11("place", "--combatant", "ally", "--to", "5,1"));
  expectOk(await e11("place", "--combatant", "foe", "--to", "6,0"));
  const avb = (await stateOf(E11)).combatants.av.base;
  const avRec = (avb.affordances ?? []).find((a: { key: string }) => a.key === "npcf_avalanche_charge_berserker:0");
  expect(avb.npcFeatureEffectIds ?? [], "a Trait rides npcFeatureEffectIds").toContain("npcf_avalanche_charge_berserker");
  expect((avb.equippedSystems ?? []).map((x: { id: string }) => x.id)).not.toContain("npcf_avalanche_charge_berserker");
  expect(avRec, `base.affordances ${JSON.stringify(avb.affordances)}`).toBeDefined();
  expect(avRec.recharge).toBe(5);
  expect(avb.speed).toBe(5);
  expect((avb.weapons ?? []).map((x: { id: string }) => x.id), "the Chain Axe is the only weapon the forced attack can swing").toEqual([
    "npcf_chain_axe_berserker",
  ]);

  // §13c-i. Leg 1 halts on the DIRECTION prompt; nothing applied, nothing discharged.
  expectOk(await e11("set-activation", "--side", "npc"));
  expectOk(await e11("activate-unit", "av"));
  const leg1A = expectNeedsDecision(await e11("activate", "av", "npcf_avalanche_charge_berserker:0", "--json")).json!;
  expect(leg1A.ok).toBe(false);
  expect(leg1A.needsDecision?.promptId).toBe("move_toward:av");
  expect(leg1A.needsDecision?.answerKind).toBe("direction");
  const av0 = (await stateOf(E11)).combatants.av;
  expect(av0.pos).toMatchObject({ x: 0, y: 0 });
  expect(av0.current.affordanceState?.["npcf_avalanche_charge_berserker:0"], "the unanswered leg discharged the affordance").toBeFalsy();

  // §13c-ii. Leg 2: the Speed 5 walk with no Disengaged left behind, discharged, and the
  // forced Chain Axe lands on the drawn ally (flat 7 - Armor 1 = 6); the un-drawn foe is untouched.
  expectOk(await e11("activate", "av", "npcf_avalanche_charge_berserker:0", "--toward", "20,0", "--choice", "ally#0:ally=decline"));
  const s13c = await stateOf(E11);
  const { av, ally, foe } = s13c.combatants;
  expect(av.pos).toMatchObject({ x: 5, y: 0 });
  expect(statusNames(av), "RAW scopes the exemption to the charge move").not.toContain("Disengaged");
  expect(av.current.affordanceState?.["npcf_avalanche_charge_berserker:0"]?.discharged).toBeTruthy();
  expect(ally.current.hp).toBe(ally.base.maxHp - 6);
  expect(foe.current.hp, "the foe was not the character the die drew").toBe(foe.base.maxHp);
  expect(ally.pos).toMatchObject({ x: 5, y: 1 });
  expect(foe.pos).toMatchObject({ x: 6, y: 0 });

  // §13c-iii. The random pick AND the forced attack, read off the durable feed: one chain link
  // (`decisions/0210`) carries both, and no prose warning repeats them.
  const links = await feedLinks();
  expect(links.length, "the GM is never told who the die drew").toBe(1);
  expect(links[0]).toMatchObject({ cause: "forced_attack", actor: "av", target: "ally", weapon: { name: "Chain Axe" }, pick: { from: ["ally", "foe"], roll: 1 } });
  const warnings = await feedWarnings();
  expect(warnings.filter((x) => x.startsWith("random pick:") || x.startsWith("forced attack:"))).toEqual([]);
});

test("§13d: Aggression fires on the first damage each round (with a REAL forced Chain Axe retaliation) and never on the second", async () => {
  // [15, 5] the incoming hit; [1, 20] Aggression's pick (-> ga) and forced d20 (a natural 20 on a
  // noCrits Berserker: a plain hit); [15, 5] the capped second hit. The Berserker's Stampede
  // Defense resists both hits: ceil((5 - armor 1) / 2) = 2.
  await up({ dice: [15, 5, 1, 20, 15, 5] });
  const E12 = "npc-aggression";
  const e12 = enc(E12);
  expectOk(await e12("add", "--npc", "npcc_berserker", "--name", "Berserker", "--combatant-id", "agg"));
  const agpilot = await createPilot("Aggro", "Aggression Tester", { level: 2 });
  await createEverest(agpilot, "Aggro Alpha");
  await createEverest(agpilot, "Aggro Bravo");
  expectOk(await e12("add", "--pilot", agpilot, "--mech", "0", "--name", "Aggro Alpha", "--combatant-id", "ga"));
  expectOk(await e12("add", "--pilot", agpilot, "--mech", "1", "--name", "Aggro Bravo", "--combatant-id", "gb"));
  expectOk(await e12("place", "--combatant", "agg", "--to", "0,0"));
  expectOk(await e12("place", "--combatant", "ga", "--to", "1,0"));
  expectOk(await e12("place", "--combatant", "gb", "--to", "0,1"));
  const agg0 = (await stateOf(E12)).combatants.agg;
  expect(agg0.base.npcFeatureEffectIds ?? []).toContain("npcf_aggression_berserker");
  expect((agg0.base.equippedSystems ?? []).map((x: { id: string }) => x.id)).not.toContain("npcf_aggression_berserker");
  expect(agg0.current.resources?.["consume_cap:aggression"] ?? 0, "the round cap is spent before any damage: the section would be vacuous").toBe(0);

  // §13d-i. The first damage spends Aggression's round cap and lands the forced retaliation on the drawn ga.
  expectOk(await e12("activate-unit", "ga"));
  const hit1 = await e12("attack", "ga", "agg", "--choice", "brace:ga=decline", "--json");
  expect(hit1.json?.ok, "Aggression is non-optional and must never mint a prompt").toBe(true);
  expectOk(hit1);
  const t1 = hit1.json!.targets as { target: string; damage: number }[];
  expect(t1[0]!.target).toBe("agg");
  expect(t1[0]!.damage).toBe(2);
  expect(t1[1]!.target).toBe("ga");
  expect(t1[1]!.damage).toBe(7);
  const s13d = await stateOf(E12);
  const { agg, ga, gb } = s13d.combatants;
  expect(agg.current.hp).toBe(agg.base.maxHp - 2);
  expect(agg.current.resources?.["consume_cap:aggression"], "one use of the round cap, no marker status").toBe(1);
  expect(statusNames(agg)).not.toContain("Aggression Spent");
  expect(ga.current.hp).toBe(ga.base.maxHp - 7);
  expect(statusNames(ga), "a PLAIN Berserker's forced attack must not crit").not.toContain("Shredded");
  expect(gb.current.hp, "gb was not the character the die drew").toBe(gb.base.maxHp);

  // §13d-ii. A second damage the same round lands but does not re-fire.
  expectOk(await e12("end-turn", "ga"));
  expectOk(await e12("activate-unit", "agg"));
  expectOk(await e12("end-turn", "agg"));
  expectOk(await e12("activate-unit", "gb"));
  const hit2 = expectOk(await e12("attack", "gb", "agg", "--json")).json!;
  expect(hit2.ok).toBe(true);
  expect(hit2.damage, "only Aggression is capped, never the damage").toBe(2);
  const s13d2 = await stateOf(E12);
  expect(s13d2.activation?.round, "a round rollover would have reset the cap").toBe(1);
  expect(s13d2.combatants.agg.current.hp).toBe(s13d2.combatants.agg.base.maxHp - 4);
  expect(s13d2.combatants.agg.current.resources?.["consume_cap:aggression"]).toBe(1);

  // §13d-iii. The pick and the forced attack reach the feed exactly once: the first hit's only.
  const links = await feedLinks();
  expect(links.length).toBe(1);
  expect(links[0]).toMatchObject({ actor: "agg", target: "ga", feature: { name: "npcf_aggression_berserker" }, pick: { from: ["ga", "gb"], roll: 1 } });
});

test("§14: Cluster Munitions scales with caught targets; Earthshaker Shells loads, sweeps Burst 3 of the targeted space, deploys hard cover, and its Recharge 6+ gate bites; a cell-aimed shell centres on the impact", async () => {
  // The Bombard Cannon is flat 5 with innate accuracy -1: every to-hit is [d20, difficulty d6].
  //   14a   18,1 x6         three shots over 3 + 2 + 1 caught targets
  //   14b   1,2,1,2         the UNLOADED control, missing on purpose
  //         1,20,1          the three Burst-3 HULL saves (qadj, qrim, qtgt): fail, pass, fail
  //         17,3,17,3       the Blast-2 fan-out's two to-hits
  //         2               turn 3's Recharge d6, below 6
  //   14c   1,20,1,17,3,17,3
  //   tail  1,1,1,1         slack: drift shows as a wrong number, not an exhausted-stream crash
  await up({
    dice: [18, 1, 18, 1, 18, 1, 18, 1, 18, 1, 18, 1, 1, 2, 1, 2, 1, 20, 1, 17, 3, 17, 3, 2, 1, 20, 1, 17, 3, 17, 3, 1, 1, 1, 1],
  });

  type Step = JsonRecord & { op: string };
  const stepsOf = (r: JsonRecord) => r.steps as Step[];
  /** Damage steps grouped under the enclosing to_hit's target (an area damage step has no target). */
  const damageByTarget = (r: JsonRecord) => {
    const per: Record<string, Step[]> = {};
    let cur: string | null = null;
    for (const s of stepsOf(r)) {
      if (s.op === "to_hit") {
        cur = s.target;
        per[s.target] = [];
      }
      if (s.op === "damage" && cur !== null) per[cur]!.push(s);
    }
    return per;
  };

  // §14a. CLUSTER MUNITIONS.
  const E13 = "npc-cluster";
  const e13 = enc(E13);
  expectOk(await e13("add", "--npc", "npcc_bombard", "--name", "Bombard", "--combatant-id", "bom"));
  // `loadout` disclosure keeps the true source ids on the record (the class-tier redaction would
  // mask them and make the one-target negative vacuous).
  expectOk(await e13("disclosure", "--combatant", "bom", "--level", "loadout"));
  await mkEverests(E13, "Clus", "a1", "a2", "a3", "b1", "b2", "c1");
  // Three disjoint firing groups: three caught by a Blast 2 at a1, two at b1, one at c1.
  for (const [id, at] of [["bom", "0,0"], ["a1", "8,0"], ["a2", "9,0"], ["a3", "8,1"], ["b1", "0,8"], ["b2", "0,9"], ["c1", "16,16"]] as const) {
    expectOk(await e13("place", "--combatant", id, "--to", at));
  }
  const bom = (await stateOf(E13)).combatants.bom;
  const cannon = (bom.base.weapons ?? []).find((x: { id: string }) => x.id === "npcf_bombard_cannon_bombard");
  expect(bom.base.npcFeatureEffectIds ?? [], "a Trait rides npcFeatureEffectIds").toContain("npcf_cluster_munitions_bombard");
  expect((bom.base.equippedSystems ?? []).map((x: { id: string }) => x.id)).not.toContain("npcf_cluster_munitions_bombard");
  expect(bom.tier).toBe(1);
  expect(cannon, "the Bombard Cannon").toBeDefined();
  expect(cannon.damage).toMatchObject({ count: 0, bonus: 5, type: "explosive" });
  expect(cannon.accuracy).toBe(-1);
  expect((cannon.range ?? []).some((r: JsonRecord) => r.kind === "blast" && r.val === 2)).toBe(true);

  // §14a-i. THREE caught targets: a separate +4 explosive rider on every one. Each caught mech is
  // offered Brace in sequence, so a decline is pre-recorded per target.
  expectOk(await e13("set-activation", "--side", "npc"));
  expectOk(await e13("activate-unit", "bom"));
  // The Bombard Cannon is a Superheavy Cannon: every shot below is a Barrage (Core p.70).
  const blast3 = await e13("barrage", "bom", "--weapon", "npc:0", "--mounts", "npc:0", "--target", "a1", "--choice", "brace:a1=decline", "--choice", "brace:a2=decline", "--choice", "brace:a3=decline", "--json");
  expect(blast3.json?.ok).toBe(true);
  expectOk(blast3);
  const r3 = await lastResolution();
  expect(stepsOf(r3).filter((s) => s.op === "to_hit").map((s) => [s.target, s.result])).toEqual([["a1", "hit"], ["a2", "hit"], ["a3", "hit"]]);
  const per3 = damageByTarget(r3);
  for (const v of ["a1", "a2", "a3"]) {
    const d = per3[v] ?? [];
    expect(d.length, `${v}: the cannon instance plus the rider`).toBe(2);
    expect(d[0]!.final).toBe(5);
    expect(d[0]!.source?.id).toBe("npcf_bombard_cannon_bombard");
    const rider = d[1]!;
    expect(rider.final, `${v}: two targets beyond the first times the T1 bracket of 2`).toBe(4);
    expect(rider.dtype).toBe("explosive");
    expect(rider.dice ?? []).toEqual([]);
    expect(rider.source).toMatchObject({ kind: "rider", name: "npcf_cluster_munitions_bombard" });
    // A measured, disclosed gap pinned rather than papered over: extra_damage ignores Armor and
    // Resistance. The day it learns mitigation this goes red and names the entry.
    expect({ armor: rider.armor, resisted: rider.resisted }).toEqual({ armor: 0, resisted: false });
  }
  const s14a = await stateOf(E13);
  for (const v of ["a1", "a2", "a3"]) expect(s14a.combatants[v].current.hp).toBe(s14a.combatants[v].base.maxHp - 9);
  for (const v of ["b1", "b2", "c1"]) expect(s14a.combatants[v].current.hp, `${v} is outside the template`).toBe(s14a.combatants[v].base.maxHp);

  // §14a-ii. The same clause and tier, TWO caught targets: +2.
  expectOk(await e13("set-activation", "--side", "npc"));
  expectOk(await e13("activate-unit", "bom"));
  const blast2 = await e13("barrage", "bom", "--weapon", "npc:0", "--mounts", "npc:0", "--target", "b1", "--choice", "brace:b1=decline", "--choice", "brace:b2=decline", "--json");
  expect(blast2.json?.ok).toBe(true);
  expectOk(blast2);
  const r2 = await lastResolution();
  expect(stepsOf(r2).filter((s) => s.op === "to_hit").length).toBe(2);
  const per2 = damageByTarget(r2);
  for (const v of ["b1", "b2"]) {
    expect((per2[v] ?? []).length).toBe(2);
    expect(per2[v]![1]!.final).toBe(2);
  }
  const s14a2 = await stateOf(E13);
  for (const v of ["b1", "b2"]) expect(s14a2.combatants[v].current.hp).toBe(s14a2.combatants[v].base.maxHp - 7);

  // §14a-iii. RAW's floor: exactly ONE caught target fires no rider step and no target-count advisory.
  expectOk(await e13("set-activation", "--side", "npc"));
  expectOk(await e13("activate-unit", "bom"));
  const blast1 = await e13("barrage", "bom", "--weapon", "npc:0", "--mounts", "npc:0", "--target", "c1", "--choice", "brace:c1=decline", "--json");
  expect(blast1.json?.ok).toBe(true);
  expectOk(blast1);
  expect(blast1.json!.damage).toBe(5);
  const r1 = await lastResolution();
  expect(stepsOf(r1).filter((s) => s.op === "to_hit").length, "the caught set must be a singleton").toBe(1);
  const dmg1 = stepsOf(r1).filter((s) => s.op === "damage");
  expect(dmg1.length).toBe(1);
  expect(dmg1[0]!.final).toBe(5);
  expect(dmg1[0]!.source?.kind).toBe("weapon");
  expect(stepsOf(r1).some((s) => s.op === "damage" && s.source?.name === "npcf_cluster_munitions_bombard")).toBe(false);
  expect(((r1.warnings ?? []) as string[]).filter((x) => x.toLowerCase().includes("target count"))).toEqual([]);
  const c1 = (await stateOf(E13)).combatants.c1;
  expect(c1.current.hp).toBe(c1.base.maxHp - 5);

  // §14b. EARTHSHAKER SHELLS. The Burst-3 boundary, measured from the aimed space (8,0):
  // qadj range 1 (Burst 3 and Blast 2), qrim range 3 (Burst 3 only), qout range 4 (neither),
  // and the firer at range 8.
  const E14 = "npc-quake";
  const e14 = enc(E14);
  expectOk(await e14("add", "--npc", "npcc_bombard", "--name", "Bombard", "--combatant-id", "quake"));
  await mkEverests(E14, "Qake", "qtgt", "qadj", "qrim", "qout");
  for (const [id, at] of [["quake", "0,0"], ["qtgt", "8,0"], ["qadj", "9,0"], ["qrim", "11,0"], ["qout", "12,0"]] as const) {
    expectOk(await e14("place", "--combatant", id, "--to", at));
  }
  const quake = (await stateOf(E14)).combatants.quake;
  const qRec = (quake.base.affordances ?? []).find((a: { key: string }) => a.key === "npcf_earthshaker_shells_bombard:0");
  expect((quake.base.equippedSystems ?? []).map((x: { id: string }) => x.id), "a System NPC feature rides equippedSystems").toContain(
    "npcf_earthshaker_shells_bombard",
  );
  expect(quake.base.npcFeatureEffectIds ?? []).not.toContain("npcf_earthshaker_shells_bombard");
  expect(qRec, `base.affordances ${JSON.stringify(quake.base.affordances)}`).toBeDefined();
  expect(qRec.recharge).toBe(6);
  expect(qRec.source).toEqual({ kind: "granted", itemId: "npcf_earthshaker_shells_bombard", index: 0 });
  expect(quake.base.saveTarget).toBe(11);
  expect(quake.statuses ?? [], "it must start UNLOADED or 14b-i is vacuous").toEqual([]);

  // §14b-i. UNLOADED control: two real to-hits, and no save, status or deploy.
  expectOk(await e14("set-activation", "--side", "npc"));
  expectOk(await e14("activate-unit", "quake"));
  const unloaded = await e14("barrage", "quake", "--weapon", "npc:0", "--mounts", "npc:0", "--target", "qtgt", "--choice", "brace:qtgt=decline", "--choice", "brace:qadj=decline", "--json");
  expect(unloaded.json?.ok).toBe(true);
  expectOk(unloaded);
  const rU = await lastResolution();
  expect(stepsOf(rU).filter((s) => s.op === "to_hit").length, "the control must really fire").toBe(2);
  expect(stepsOf(rU).filter((s) => s.op === "save")).toEqual([]);
  expect(stepsOf(rU).filter((s) => s.op === "status_add")).toEqual([]);
  expect(stepsOf(rU).filter((s) => s.op === "spawn_object")).toEqual([]);

  // §14b-ii. The FREE action plants the loaded latch and discharges the affordance record: exactly
  // those two steps.
  expectOk(await e14("set-activation", "--side", "npc"));
  expectOk(await e14("activate-unit", "quake"));
  const load = expectOk(await e14("activate", "quake", "npcf_earthshaker_shells_bombard:0", "--json")).json!;
  expect(load.ok).toBe(true);
  expect(stepsOf(await lastResolution())).toEqual([
    { op: "status_add", target: "quake", status: "Earthshaker Loaded", expiry: { kind: "turn", edge: "end", who: "source" }, appliedTurn: 2, source: "quake" },
    // Activating the feature reveals it (`decisions/0207`) before the record is redacted, so the
    // durable feed carries the real affordance key rather than the class-tier sentinel.
    { op: "discharge_set", target: "quake", key: "npcf_earthshaker_shells_bombard:0", discharged: true },
  ]);
  const loaded = (await stateOf(E14)).combatants.quake;
  expect(statusNames(loaded)).toEqual(["Earthshaker Loaded"]);
  expect(loaded.current.affordanceState?.["npcf_earthshaker_shells_bombard:0"]?.discharged).toBeTruthy();

  // §14b-iii. The LOADED shot: Burst 3 of the targeted space force-saves, failures go Prone, the
  // latch is spent, and TWO hard-cover segments deploy at the answered sites.
  const shell = await e14(
    "barrage", "quake", "--weapon", "npc:0", "--mounts", "npc:0", "--target", "qtgt", "--choice", "brace:qtgt=decline", "--choice", "brace:qadj=decline",
    "--site", "6,1", "--site", "6,2", "--json",
  );
  expect(shell.json?.ok).toBe(true);
  expectOk(shell);
  // The deploy shape is compared against the overlay entry the SERVER loaded, never retyped here.
  const overlay = JSON.parse(await Bun.file(join(w().dir, "sidecars/core-rulebook/overlay/npcf_earthshaker_shells_bombard.json")).text());
  const deploy = overlay.effects[1].effect[1];
  expect(deploy.op).toBe("deploy_object");
  const rL = await lastResolution();
  const saves = stepsOf(rL).filter((s) => s.op === "save");
  expect(saves.map((s) => [s.actor, s.against, s.result])).toEqual([["qadj", "hull", "fail"], ["qrim", "hull", "pass"], ["qtgt", "hull", "fail"]]);
  expect(saves.some((s) => s.actor === "qout" || s.actor === "quake"), "the sweep reached range 4, or the firer").toBe(false);
  expect(saves.map((s) => s.dc)).toEqual([11, 11, 11]);
  const prone = stepsOf(rL).filter((s) => s.op === "status_add" && s.status === "Prone");
  expect(prone.map((s) => [s.target, s.expiry?.kind, s.source])).toEqual([["qadj", "until_removed", "quake"], ["qtgt", "until_removed", "quake"]]);
  expect(stepsOf(rL).filter((s) => s.op === "to_hit").length, "one shell, one sweep over the Blast-2 fan-out").toBe(2);
  expect(stepsOf(rL).filter((s) => s.op === "status_remove").map((s) => [s.target, s.status])).toEqual([["quake", "Earthshaker Loaded"]]);
  const spawned = stepsOf(rL).filter((s) => s.op === "spawn_object");
  expect(spawned.map((s) => s.combatant.pos)).toEqual([{ grid: "square", x: 6, y: 1 }, { grid: "square", x: 6, y: 2 }]);
  for (const s of spawned) {
    expect(s.combatant.kind).toBe("object");
    expect(s.combatant.base?.size).toBe(1);
    expect(s.combatant.base?.objectProfile).toEqual(deploy.objectProfile);
  }
  expect(((rL.warnings ?? []) as string[]).some((x) => x.includes("recorded as a no-op"))).toBe(false);
  expect(shell.json!.warnings ?? [], "a clean two-site placement leaves no warning noise").toEqual([]);
  const s14b = await stateOf(E14);
  const names14 = (id: string) => statusNames(s14b.combatants[id]);
  expect(names14("qadj")).toContain("Prone");
  expect(names14("qtgt")).toContain("Prone");
  expect(names14("qrim"), "qrim passed its save").toEqual([]);
  expect(names14("qout"), "qout is outside the sweep").toEqual([]);
  expect(names14("quake"), "the marker must be spent").toEqual([]);
  // "In addition to any damage": the cannon 5 plus Cluster Munitions +2 at two caught targets.
  for (const v of ["qtgt", "qadj"]) expect(s14b.combatants[v].current.hp).toBe(s14b.combatants[v].base.maxHp - 7);
  expect(s14b.combatants.qrim.current.hp, "qrim is outside Blast 2").toBe(s14b.combatants.qrim.base.maxHp);
  const d0 = s14b.combatants["quake:earthshaker_debris:0:0"];
  const d1 = s14b.combatants["quake:earthshaker_debris:0:1"];
  expect(d0, `debris: ${JSON.stringify(Object.keys(s14b.combatants))}`).toBeDefined();
  expect(d1).toBeDefined();
  expect(d0.pos).toEqual({ grid: "square", x: 6, y: 1 });
  expect(d1.pos).toEqual({ grid: "square", x: 6, y: 2 });
  expect(d0.base?.objectProfile?.cover).toBe("hard");
  expect(d1.base?.objectProfile?.cover).toBe("hard");

  // §14b-iv. The Recharge 6+ gate bites: the scripted turn-start 2 leaves it discharged, and the
  // next activation is refused pre-dice, naming the gate, with nothing applied.
  expectOk(await e14("set-activation", "--side", "npc"));
  expectOk(await e14("activate-unit", "quake"));
  expect((await stateOf(E14)).combatants.quake.current.affordanceState?.["npcf_earthshaker_shells_bombard:0"]?.discharged).toBeTruthy();
  const refused = expectRejected(await e14("activate", "quake", "npcf_earthshaker_shells_bombard:0", "--json"), "discharged (Recharge 6+)").json!;
  expect(refused.ok).toBe(false);
  expect(String(refused.reason ?? "")).toContain("discharged (Recharge 6+)");
  expect(statusNames((await stateOf(E14)).combatants.quake), "the refused activation loaded the shell").toEqual([]);

  // §14c. AIMED AT A BARE CELL: the sweep centres on the targeted space, not the firer. qnear is
  // 2 from the firer and 6 from the impact, so a mis-centred sweep would name it.
  const E15 = "npc-quake-cell";
  const e15 = enc(E15);
  expectOk(await e15("add", "--npc", "npcc_bombard", "--name", "Bombard", "--combatant-id", "qb2"));
  await mkEverests(E15, "Cell", "ctgt", "cadj", "crim", "cout", "qnear");
  for (const [id, at] of [["qb2", "0,0"], ["ctgt", "8,0"], ["cadj", "9,0"], ["crim", "11,0"], ["cout", "12,0"], ["qnear", "2,0"]] as const) {
    expectOk(await e15("place", "--combatant", id, "--to", at));
  }
  expectOk(await e15("set-activation", "--side", "npc"));
  expectOk(await e15("activate-unit", "qb2"));
  expectOk(await e15("activate", "qb2", "npcf_earthshaker_shells_bombard:0"));
  const cell = await e15(
    "barrage", "qb2", "--weapon", "npc:0", "--mounts", "npc:0", "--cell", "8,0", "--choice", "brace:ctgt=decline", "--choice", "brace:cadj=decline",
    "--site", "6,1", "--site", "6,2", "--json",
  );
  expect(cell.json?.ok).toBe(true);
  expectOk(cell);
  const rC = await lastResolution();
  const cSaves = stepsOf(rC).filter((s) => s.op === "save");
  expect(cSaves.map((s) => [s.actor, s.result])).toEqual([["cadj", "fail"], ["crim", "pass"], ["ctgt", "fail"]]);
  expect(cSaves.some((s) => s.actor === "qb2"), "the sweep re-centred on the firer").toBe(false);
  expect(cSaves.some((s) => s.actor === "qnear"), "the sweep re-centred on the firer").toBe(false);
  expect(cSaves.some((s) => s.actor === "cout")).toBe(false);
  expect(((rC.warnings ?? []) as string[]).some((x) => x.includes("could not resolve origin"))).toBe(false);
  expect(stepsOf(rC).filter((s) => s.op === "spawn_object").map((s) => s.combatant.pos)).toEqual([
    { grid: "square", x: 6, y: 1 },
    { grid: "square", x: 6, y: 2 },
  ]);
  const s14c = await stateOf(E15);
  for (const v of ["cadj", "ctgt"]) expect(statusNames(s14c.combatants[v])).toContain("Prone");
  for (const v of ["crim", "cout", "qnear", "qb2"]) expect(statusNames(s14c.combatants[v]), v).toEqual([]);
  expect(s14c.combatants.qnear.current.hp).toBe(s14c.combatants.qnear.base.maxHp);
}, 2 * PROOF_TIMEOUT_MS); // three encounters and eighteen `add` calls (~2.7s each in-process) sit at the default bound on their own

test("§15: a fielded NPC feature's narrated name carries no origin suffix", async () => {
  // d20=14 (+2, one Difficulty d6 of 3) vs Evasion 8: a hit; then 5 on the damage die.
  await up({ dice: [14, 3, 5] });
  const E16 = "npc-titling";
  const e16 = enc(E16);
  expectOk(await e16("add", "--npc", "npcc_bombard", "--name", "Bombard", "--combatant-id", "bombard"));
  // PC-side and disclosed: a hostile NPC's weapon name is redacted.
  expectOk(await e16("set-controller", "bombard", "--gm", "--side", "pc"));
  const tpilot = await createPilot("Titling", "Titling Tester");
  await createEverest(tpilot, "Titling Target");
  expectOk(await e16("add", "--pilot", tpilot, "--mech", "0", "--name", "Titling Target", "--combatant-id", "ttgt"));
  expectOk(await e16("place", "--combatant", "bombard", "--to", "0,0"));
  expectOk(await e16("place", "--combatant", "ttgt", "--to", "3,0"));
  expectOk(await e16("activate-unit", "bombard"));
  // Human-readable on purpose: the claim is what a GM READS. Brace is declined so the section
  // tests the narrated name, not the reaction window.
  // A Barrage: the Bombard Cannon is Superheavy (Core p.70).
  const receipt = expectOk(await e16("barrage", "bombard", "--weapon", "npc:0", "--mounts", "npc:0", "--target", "ttgt", "--choice", "brace:ttgt=decline")).stdout;
  expect(receipt).toMatch(/^ +1 Difficulty net: {2}Bombard Cannon −1$/m);
  // The exact defect, the live output of this drive before the fix.
  expect(receipt).not.toContain("Bombard Cannon Bombard");
  expect((await stateOf(E16)).combatants.ttgt.current.hp, "the narrated attack really applied: 10 - 5").toBe(5);
});

test("§16: the Ram Cannon is melee when adjacent and ranged beyond Threat; the terraforming rig cannot attack; the Goliath is Size 3", async () => {
  // 16a d20=18 + ONE accuracy d6 (4, the innate +1 alone: melee). 16c d20=18 + ONE difficulty d6
  // (3: +1 innate, -1 Engaged, -1 soft cover). 16b and 16d are refused and draw nothing.
  await up({
    dice: [18, 4, 18, 3],
    // The session-one pack, staged by the one script that defines "staged" (before boot: packs
    // are validated once at boot, which is why the script restarted after staging).
    seed: (dir) => {
      const staged = Bun.spawnSync(["bash", join(REPO_ROOT, "packs/session-one/scripts/stage-into-world.sh"), dir], { stderr: "pipe" });
      if (staged.exitCode !== 0) throw new Error(`stage-into-world failed: ${staged.stderr.toString()}`);
    },
  });
  const E17 = "npc-live";
  const e17 = enc(E17);
  expectOk(await e17("add", "--npc", "npcc_cataphract", "--tier", "1", "--template", "elite", "--name", "Prince", "--combatant-id", "prince"));
  await mkEverests(E17, "Live", "tnear", "tfar");
  expectOk(await e17("place", "--combatant", "prince", "--to", "0,0"));
  expectOk(await e17("place", "--combatant", "tnear", "--to", "1,0"));
  expectOk(await e17("place", "--combatant", "tfar", "--to", "4,0"));
  expectOk(await e17("status", "add", "--combatant", "tnear", "--status", "Soft Cover"));
  expectOk(await e17("status", "add", "--combatant", "tfar", "--status", "Soft Cover"));
  const p0 = (await stateOf(E17)).combatants.prince;
  const ram = (p0.base.weapons ?? []).find((x: { id: string }) => x.id === "npcf_ram_cannon_cataphract");
  expect(ram, "the Prince has no Ram Cannon").toBeDefined();
  expect(ram.eitherMode).toBe(true);
  expect(ram.accuracy).toBe(1);
  expect(p0.base.extraActivations).toBe(1);
  expect(statusNames(p0), "the Prince must be Engaged with tnear or 16a proves nothing").toContain("Engaged");
  const ramKey: string = ram.instanceId;

  // The per-turn mode latch: `weapon_mode:<key>` = (turnOrdinal+1)*2 + (ranged ? 1 : 0).
  const latchNow = async () => {
    const s = await stateOf(E17);
    const v = s.combatants.prince.current.resources?.[`weapon_mode:${ramKey}`];
    if (v === undefined || Math.floor(v / 2) - 1 !== s.activation.turnOrdinal) return "none";
    return v % 2 === 1 ? "ranged" : "melee";
  };
  const hpOf = async (id: string): Promise<number> => (await stateOf(E17)).combatants[id].current.hp;

  expectOk(await e17("set-activation", "--side", "npc"));
  expectOk(await e17("activate-unit", "prince"));

  // §16b. --mode melee against a target 4 away is refused before any dice: Threat 2, not Range 5.
  const tfarHp0 = await hpOf("tfar");
  expectRejected(await e17("attack", "prince", "tfar", "--mode", "melee", "--choice", "brace:tfar=decline", "--json"), "reaches Threat 2");
  expect(await hpOf("tfar")).toBe(tfarHp0);
  expect(await latchNow(), "a refused attack stamped the mode latch").toBe("none");

  // §16a. The adjacent swing is MELEE: net +1 records the kept d6 as +4 (ranged would be -4).
  const tnearHp0 = await hpOf("tnear");
  const atk16a = expectOk(await e17("attack", "prince", "tnear", "--choice", "brace:tnear=decline", "--json")).json!;
  expect(atk16a.ok).toBe(true);
  const hitA = stepsFind(await lastResolution(), "to_hit");
  expect(hitA?.target).toBe("tnear");
  expect(hitA?.accuracy, "net +1: melee skips Engaged and cover").toBe(4);
  expect(await hpOf("tnear")).toBe(tnearHp0 - 5);
  expect(await latchNow()).toBe("melee");

  // §16c. The Elite's SECOND activation is a new turn: ranged is open, and beyond Threat it is ranged.
  expectOk(await e17("end-turn", "prince"));
  expectOk(await e17("set-activation", "--side", "npc"));
  expectOk(await e17("activate-unit", "prince"));
  expect(await latchNow(), "the latch carried into the Elite's second turn").toBe("none");
  const atk16c = expectOk(await e17("attack", "prince", "tfar", "--choice", "brace:tfar=decline", "--json")).json!;
  expect(atk16c.ok).toBe(true);
  const hitC = stepsFind(await lastResolution(), "to_hit");
  expect(hitC?.target).toBe("tfar");
  expect(hitC?.accuracy, "net -1: +1 innate, -1 Engaged, -1 soft cover").toBe(-3);
  expect(await hpOf("tfar")).toBe(tfarHp0 - 5);
  expect(await latchNow()).toBe("ranged");

  // §16d. The terraforming rig refuses Ram, Grapple, Improvised Attack and Invade by name.
  expectOk(await e17("add", "--npc", "npcc_terraforming_rig", "--tier", "1", "--name", "Rig", "--combatant-id", "rig"));
  expectOk(await e17("place", "--combatant", "rig", "--to", "6,6"));
  expectOk(await e17("place", "--combatant", "prince", "--to", "10,6"));
  expectOk(await e17("end-turn", "prince"));
  expectOk(await e17("set-activation", "--side", "npc"));
  expectOk(await e17("activate-unit", "rig"));
  const princeHp0 = await hpOf("prince");
  for (const weapon of ["act_ram", "act_grapple", "act_improvised_attack"]) {
    expectRejected(await e17("attack", "rig", "prince", "--weapon", weapon, "--json"), "cannot make attacks (npcf_unarmed_plant)");
  }
  expectRejected(await e17("attack", "rig", "prince", "--tech", "--weapon", "act_invade", "--json"), "cannot make attacks (npcf_unarmed_plant)");
  const s16d = await stateOf(E17);
  expect(s16d.combatants.rig.base.npcFeatureEffectIds ?? []).toContain("npcf_unarmed_plant");
  expect(s16d.combatants.prince.current.hp, "a refused attack landed").toBe(princeHp0);
  expect(s16d.activation.turn, "a refused attack spent the rig's actions").toMatchObject({ phase: "acting", actor: "rig", budget: { actions: 2 } });

  // §16e. The Goliath spawns at Size 3.
  expectOk(await e17("add", "--npc", "npcc_goliath", "--tier", "1", "--name", "Goliath", "--combatant-id", "goliath"));
  expect((await stateOf(E17)).combatants.goliath.base.size).toBe(3);
});

function stepsFind(r: JsonRecord, op: string): JsonRecord | undefined {
  return (r.steps as JsonRecord[]).find((s) => s.op === op);
}

test("§17: the Goliath's Siege Armor, Crush Targeting and its reach wall, and Heavy Frame's veto on a forced Ram", async () => {
  // 17c: two unarmed hits [d20, 1d6]; 17f: the marked attack [d20, a 3-die Difficulty pool, 1d6].
  // Crush Targeting's grant draws nothing. 17g restarts on a generous all-20s stream.
  const pw = await up({ dice: [15, 5, 15, 5, 10, 4, 3, 2, 4] });
  const E18 = "npc-goliath";
  const e18 = enc(E18);

  // §17a. The Goliath, and near/far/faraway unarmed Everests at known footprint distances.
  expectOk(await e18("add", "--npc", "npcc_goliath", "--tier", "1", "--name", "Goliath", "--combatant-id", "goliath"));
  expectOk(await e18("place", "--combatant", "goliath", "--to", "2,2"));
  const gpilot = await createPilot("Scout", "Goliath Tester");
  for (const name of ["Close", "Far", "Faraway", "Rammer"]) await createEverest(gpilot, name);
  expectOk(await e18("add", "--pilot", gpilot, "--mech", "0", "--name", "Close", "--combatant-id", "near"));
  expectOk(await e18("add", "--pilot", gpilot, "--mech", "1", "--name", "Far", "--combatant-id", "far"));
  expectOk(await e18("add", "--pilot", gpilot, "--mech", "2", "--name", "Faraway", "--combatant-id", "faraway"));
  expectOk(await e18("place", "--combatant", "near", "--to", "4,2")); // footprint distance 1: not resisted
  expectOk(await e18("place", "--combatant", "far", "--to", "8,2")); // 5: resisted, within Sensors 10
  expectOk(await e18("place", "--combatant", "faraway", "--to", "14,2")); // 11: beyond Sensors 10

  // §17b. Reachability and the numbers every later assertion depends on.
  const g = (await stateOf(E18)).combatants.goliath.base;
  expect(g.armor).toBe(0);
  expect(g.evasion).toBe(6);
  expect(g.size).toBe(3);
  for (const id of ["npcf_crush_targeting_goliath", "npcf_heavy_frame_goliath", "npcf_guardian_goliath", "npcf_siege_armor_goliath"]) {
    expect(g.npcFeatureEffectIds ?? []).toContain(id);
  }
  expect(g.equippedSystems ?? [], "none of the Goliath features double-gather into equippedSystems").toEqual([]);
  expect((g.affordances ?? []).some((a: JsonRecord) => a.key === "npcf_crush_targeting_goliath:0" && a.recharge === 4)).toBe(true);
  expect(g.actionRanges?.["npcf_crush_targeting_goliath:0"]).toEqual([{ kind: "range", val: 10 }]);

  // §17c. SIEGE ARMOR: within range 3 is not resisted (5), beyond range 3 is (3).
  const before = (await stateOf(E18)).combatants.goliath.current.hp;
  expect(expectOk(await e18("attack", "near", "goliath", "--json")).json!.damage).toBe(5);
  expect(expectOk(await e18("attack", "far", "goliath", "--json")).json!.damage).toBe(3);
  expect(before - (await stateOf(E18)).combatants.goliath.current.hp).toBe(8);

  // §17d. The reach wall (a backend gate, so only a booted server can show it): a target beyond
  // Sensors 10 is refused by name, pre-dice, and nothing is spent.
  expectOk(await e18("set-activation", "--side", "npc"));
  expectOk(await e18("activate-unit", "goliath"));
  const ct0 = expectRejected(await e18("activate", "goliath", "npcf_crush_targeting_goliath:0", "--target", "faraway", "--json"), "outside").json!;
  expect(ct0.ok).toBe(false);
  expect(String(ct0.reason ?? ct0.error ?? "")).toContain("outside");
  const s17d = await stateOf(E18);
  expect(s17d.combatants.goliath.current.affordanceState?.["npcf_crush_targeting_goliath:0"], "the refused activation discharged").toBeFalsy();
  expect(statusNames(s17d.combatants.faraway)).not.toContain("Crush Targeting Target");

  // §17e. CRUSH TARGETING against a reachable target: the marker lands and the Recharge 4+ gate
  // discharges; a same-turn re-fire is refused.
  const ct1 = expectOk(await e18("activate", "goliath", "npcf_crush_targeting_goliath:0", "--target", "near", "--json")).json!;
  expect(ct1.ok).toBe(true);
  const s17e = await stateOf(E18);
  const mark = (s17e.combatants.near.statuses as Status[]).find((x) => x.name === "Crush Targeting Target");
  expect(mark, `near.statuses ${JSON.stringify(s17e.combatants.near.statuses)}`).toBeDefined();
  expect(mark!.source).toBe("goliath");
  expect(mark!.expiry).toEqual({ kind: "turn", edge: "start", who: "source" });
  expect(s17e.combatants.goliath.current.affordanceState?.["npcf_crush_targeting_goliath:0"]?.discharged).toBeTruthy();
  const ct2 = expectRejected(
    await e18("activate", "goliath", "npcf_crush_targeting_goliath:0", "--target", "far", "--json"),
    "already used this action this turn",
  ).json!;
  expect(ct2.ok).toBe(false);
  expect(statusNames((await stateOf(E18)).combatants.far), "the refused re-fire marked far").not.toContain("Crush Targeting Target");

  // §17f. The -3 penalty: near (marked) attacks someone OTHER than the marking Goliath; the
  // narrated receipt names it, and so does the durable feed.
  expectOk(await e18("end-turn", "goliath"));
  const out1 = await e18("attack", "near", "far");
  expect(`${out1.stdout}\n${out1.stderr}`).toContain("Crush Targeting Target");
  expect(await feedCount("Crush Targeting Target")).toBeGreaterThanOrEqual(1);

  // §17g. HEAVY FRAME: a GM force attack Ram from a Size-1 mech neither pushes nor Prones the Goliath.
  await pw.restart({ dice: [20, 20, 20, 20, 20, 20, 20, 20] });
  expectOk(await e18("add", "--pilot", gpilot, "--mech", "3", "--name", "Rammer", "--combatant-id", "rammer"));
  expectOk(await e18("place", "--combatant", "rammer", "--to", "0,2"));
  const gBefore = (await stateOf(E18)).combatants.goliath.pos;
  const ram = expectOk(await e18("force", "attack", "rammer", "goliath", "--weapon", "act_ram", "--push", "--json")).json!;
  expect(ram.target ?? null, "the forced Ram did not resolve against a real target (dice exhausted?)").not.toBeNull();
  expect(ram.target).not.toBe("");
  const s17g = await stateOf(E18);
  expect(s17g.combatants.goliath.pos).toEqual(gBefore);
  expect(statusNames(s17g.combatants.goliath)).not.toContain("Prone");
  expect(
    await feedCount(/can.t be (moved|pulled|knocked Prone|knocked back) by a smaller character \(npcf_heavy_frame_goliath\)/),
  ).toBeGreaterThanOrEqual(1);
});
