/**
 * Pilot skill-trigger and talent verbs over the `lvtt roster` command surface, and talent-bonus
 * sourcing into the computed mech sheet (pilot-fidelity Phase 3). Ported from
 * `cli/scripts/build-pilot-talents.sh`.
 *
 * A level-1 pilot allocates a legal skill trigger (`set-trigger`) and legal talent ranks
 * (`set-talent`); a talent rank that pushes the total over the `3 + level` budget is rejected by
 * the reducer over the wire and leaves the pilot unchanged. The computed sheet then shows a
 * talent-borne `hp` bonus.
 *
 * Why a synthetic talent: no core talent's rank bonuses touch a mech stat compute.ts computes,
 * so the world is seeded with a one-talent `.lcp` (`t_synthetic_hp`, rank 1 -> `{id:"hp", val:5}`)
 * in `<world>/packs/`. The server loads it at boot and the CLI loads the same pack for `show`.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { PROOF_TIMEOUT_MS, ProofWorld, REPO_ROOT, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

// `fflate` is a dependency of packages/compendium, not of the cli; resolve it from there, as the
// script did by running its seeding from that directory.
const { zipSync, strToU8 } = createRequire(join(REPO_ROOT, "packages/compendium/package.json"))("fflate") as {
  zipSync: (files: Record<string, Uint8Array>) => Uint8Array;
  strToU8: (text: string) => Uint8Array;
};

async function seedSyntheticTalentPack(worldDir: string): Promise<void> {
  const talents = [
    {
      id: "t_synthetic_hp",
      name: "Synthetic Vitality",
      description: "A test-only talent: rank I grants +5 HP. No core talent moves a mech stat; this fixture proves the compute.ts talent-bonus seam.",
      ranks: [
        { name: "Iron Skin", description: "+5 HP.", bonuses: [{ id: "hp", val: 5 }] },
        { name: "Iron Skin II", description: "(no bonus — proves cumulative-rank summing is per-rank)." },
      ],
    },
  ];
  const zip = zipSync({
    "lcp_manifest.json": strToU8(JSON.stringify({ name: "Synthetic Talent Pack", author: "pilot-fidelity proof", version: "1.0.0" })),
    "talents.json": strToU8(JSON.stringify(talents)),
  });
  const dir = join(worldDir, "packs");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "synthetic-talents.lcp"), zip);
}

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ seed: seedSyntheticTalentPack });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

/** The pilot's allocated talent ranks as `talentId:rank` rows, from the typed `roster show` record. */
async function talentRows(pilotId: string): Promise<string[]> {
  const pilot = expectOk(await gm("roster", "show", "--pilot", pilotId, "--json")).json!.pilot;
  return pilot.talents.map((t: { talentId: string; rank: number }) => `${t.talentId}:${t.rank}`);
}

test("build-pilot-talents: legal trigger + talent ranks, over-budget talent rejected, talent hp bonus reaches the computed sheet", async () => {
  // 1. A level-1 pilot: skill budget 4+1=5, talent budget 3+1=4.
  const pilotId = expectOk(await gm("roster", "create-pilot", "--callsign", "Mystic", "--name", "Ada Vex", "--json")).json!.pilotId as string;
  expectOk(await gm("roster", "set-level", "--pilot", pilotId, "--level", "1"));

  // 2. A legal skill trigger.
  expectOk(await gm("roster", "set-trigger", "--pilot", pilotId, "--skill", "sk_act_unseen_or_unheard", "--value", "2"));

  // 3. A legal talent rank: the synthetic talent, rank 1.
  expectOk(await gm("roster", "set-talent", "--pilot", pilotId, "--talent", "t_synthetic_hp", "--rank", "1"));

  // 4. t_ace rank 3 brings the total to 1+3 = 4, at the cap; t_bonded rank 1 would make 5 > 4.
  expectOk(await gm("roster", "set-talent", "--pilot", pilotId, "--talent", "t_ace", "--rank", "3"));
  const atCap = await talentRows(pilotId);
  expect(atCap).toEqual(["t_synthetic_hp:1", "t_ace:1", "t_ace:2", "t_ace:3"]);
  expectRejected(
    await gm("roster", "set-talent", "--pilot", pilotId, "--talent", "t_bonded", "--rank", "1", "--json"),
    "total talent ranks 5 would exceed budget 4 (3 + level 1)",
  );
  expect(await talentRows(pilotId)).toEqual(atCap);

  // 5. A mech on the Everest frame, so there is a computed sheet to read.
  const mechId = expectOk(await gm("roster", "create-mech", "--pilot", pilotId, "--name", "Test Rig", "--json")).json!.mechId as string;
  expectOk(await gm("roster", "select-frame", "--pilot", pilotId, "--mech", mechId, "--frame", "mf_standard_pattern_i_everest"));

  // 6. Everest hp 10 + grit 1 + hull 0 = 11; the synthetic talent's rank-1 bonus adds 5.
  const shown = expectOk(await gm("roster", "show", "--pilot", pilotId, "--json")).json!;
  expect(shown.pilot.mechs[0].stats.hp).toBe(16);
});
