/**
 * The `packs/session-one` acceptance proof: our own content pack, built from `content/`, loads
 * through the REAL production path and puts a Size 4 terraforming rig on the board. Ported from
 * `packs/session-one/scripts/prove-spawn.sh`.
 *
 *   content/*.json -> build-lcp.ts -> session-one.lcp -> <world>/packs/ (+ the sidecar into
 *   <world>/sidecars/session-one/) -> a real backend boots -> `lvtt encounter add --npc` with no
 *   --packs flag (the pack must resolve from LVTT_WORLD/packs) -> the rig is on the board at Size 4.
 *
 * The sidecar half is proven separately, because `parseSidecar` drops the WHOLE sidecar on a
 * pack-level failure and the server still boots, and a boot that accepts a sidecar logs nothing.
 * So the world boots STRICT (`LVTT_ALLOW_SIDECARLESS` blank, the harness's default opt-out
 * overridden): session-one is its only sidecar, so it boots iff session-one contributed at least
 * one accepted overlay entry. The control boots the same world with the overlay file removed and
 * requires the refusal, so the positive boot can't be green for an unrelated reason.
 *
 * State claims read `<world>/encounters/<id>.json`, the server's durable through-write.
 * `terraformer.test.ts` covers what the marker DOES; this file covers what the spawn IS.
 *
 * Everything runs as the GM (host key), as the script did.
 */
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { PROOF_TIMEOUT_MS, ProofWorld, REPO_ROOT, expectOk, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "terraformer";
const CLASS_ID = "npcc_terraforming_rig";
const TREADS = "npcf_terraforming_treads";
const STAGE_PACK_SH = join(REPO_ROOT, "packs/session-one/scripts/stage-into-world.sh");
/** The marker the engine reads (`TERRAFORMING_STATUS`), written out literally, not read from the sidecar. */
const MARKER = "Terraforming";
/** The sidecarless-boot backstop armed: blank is "unset" to `sidecarlessBootError`. */
const STRICT_BOOT = { LVTT_ALLOW_SIDECARLESS: "" };

let world: ProofWorld | undefined;

afterEach(async () => {
  await world?.down();
  world = undefined;
});

/** Build packs/session-one and stage both halves through the one script that defines "staged". */
function stageSessionOne(dir: string): void {
  const staged = Bun.spawnSync(["bash", STAGE_PACK_SH, dir], { stderr: "pipe" });
  if (staged.exitCode !== 0) throw new Error(`stage-into-world failed: ${staged.stderr.toString()}`);
}

async function rigOnDisk(w: ProofWorld): Promise<JsonRecord> {
  const snap = JSON.parse(await Bun.file(join(w.dir, "encounters", `${ENC}.json`)).text());
  return snap.state.combatants.rig;
}

function statusNames(rig: JsonRecord): string[] {
  return (rig.statuses ?? []).map((s: { name: string }) => s.name);
}

test("a strict boot accepts the session-one sidecar, and the pack spawns the Size 4 rig from <world>/packs", async () => {
  // A strict world whose only sidecar is session-one coming up at all is the sidecar witness.
  world = await ProofWorld.up({ serverEnv: STRICT_BOOT, seed: stageSessionOne });
  const gm: Lvtt = world.gm;
  const enc = (...args: string[]) => gm("encounter", ...args, "--encounter", ENC);

  // Spawn with NO --packs: resolvePacksDir must find the pack at $LVTT_WORLD/packs. `place` is
  // force-apply but still checks footprint fit (decisions/0028), so landing it proves the 4-cell footprint.
  expectOk(await enc("add", "--npc", CLASS_ID, "--name", "Terraforming Rig", "--combatant-id", "rig"));
  expectOk(await enc("place", "--combatant", "rig", "--to", "0,0"));

  const rig = await rigOnDisk(world);
  expect(rig.kind).toBe("npc");
  expect(rig.sourceRef).toBe(CLASS_ID);
  expect(rig.base.size).toBe(4);
  expect(rig.base.maxHp).toBeGreaterThan(0);
  expect(rig.current.hp).toBe(rig.base.maxHp);
  // Weaponless, but modeled: an empty array, not absent.
  expect(rig.base.mounts).toEqual([]);
  expect(rig.base.npcFeatures.map((f: { name: string }) => f.name).sort()).toEqual([
    "Reinforced Chassis",
    "Terraforming Treads",
    "Unarmed",
  ]);
  // heatcap 0 omits the heat track rather than creating a zero-cap one.
  expect(rig.base.maxHeat).toBeUndefined();
  expect(rig.pos).toMatchObject({ x: 0, y: 0 });
  // The reachability vector: `base.equippedSystems` is the only id-source the overlay gather reads
  // for a spawned NPC, and tg_indestructible keeps System Trauma from switching the bulldoze off.
  const treads = rig.base.equippedSystems.find((s: { id: string }) => s.id === TREADS);
  expect(treads, `equippedSystems lacks ${TREADS}: the overlay entry is unreachable`).toBeDefined();
  expect(treads.tags.map((t: { id: string }) => t.id)).toContain("tg_indestructible");

  // The marker window: absent at spawn, present exactly once after a real turn start. The side is
  // set with the GM override WITHOUT --activating (which would bypass turn-start); the turn is
  // started with the gameplay verb.
  expect(statusNames(rig)).not.toContain(MARKER);
  expectOk(await enc("set-activation", "--side", "npc"));
  const activated = expectOk(await enc("activate-unit", "rig"));
  expect(`${activated.stdout}\n${activated.stderr}`).not.toContain("REJECTED");
  expect(statusNames(await rigOnDisk(world)).filter((n) => n === MARKER)).toEqual([MARKER]);
});

test("control: the same strict world with the session-one overlay file removed refuses to boot", async () => {
  let dir: string | undefined;
  try {
    const boot = ProofWorld.up({
      serverEnv: STRICT_BOOT,
      seed: async (d) => {
        dir = d;
        stageSessionOne(d);
        // A declared overlay file gone is a pack-level failure: parseSidecar drops the whole sidecar.
        await rm(join(d, "sidecars/session-one/overlay", `${TREADS}.json`));
      },
    });
    await expect(boot).rejects.toThrow("zero sidecar overlay entries");
  } finally {
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
});
