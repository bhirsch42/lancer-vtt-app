/**
 * ARBITRARY CONTROL GRANT over the `lvtt` command surface (`projects/unit-control-assignment.md`
 * Phase G.1.6, `decisions/0179`): `lvtt encounter grant|revoke <unit> --slot <id>
 * [--control-only | --view-only]`, driven with real player credentials. Ported from
 * `cli/scripts/control-grant.sh`.
 *
 * The claim, in four parts:
 *  1. A GM can hand any slot control of any unit, including a GM-owned hostile NPC, and the grant
 *     changes nothing else: owner of record (null = GM) and allegiance (npc) stay put. That is
 *     what makes `grant` a different gesture from `set-controller`'s re-home.
 *  2. The grant is server-enforced: the granted slot's `set-hp` resolves, and the identical
 *     command from an ungranted slot is rejected with category "permission".
 *  3. CTRL and EYES are independent axes (ruling point 6): `--view-only` revokes the sheet and
 *     leaves the drive, and the revoked-EYES slot can still act.
 *  4. Revocation is real: once CTRL is gone the same slot is denied again.
 * Usage errors (`--control-only` with `--view-only`, no `--slot`, no `<combatant>`) exit 2 and
 * write nothing; an unknown combatant is exit 1, matching `set-controller`.
 *
 * Every step re-reads authoritative state with a GM `encounter show --json`, including after
 * each rejection, where "state unchanged" is what makes the rejection mean something.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { EXIT } from "../src/report";
import { PROOF_TIMEOUT_MS, ProofWorld, expectExit, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "control-grant";

let world: ProofWorld;
let gm: Lvtt;
let alice: Lvtt;
let bob: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ playerSlots: ["alice", "bob"], worldName: "Control Grant Proof World" });
  gm = world.gm;
  alice = world.as("alice");
  bob = world.as("bob");
});

afterEach(async () => {
  await world.down();
});

type Grants = { ctrl: unknown[]; eyes: unknown[]; owner: unknown; side: unknown; hp: number };

/** The four grant fields plus hp, off one fresh authoritative GM snapshot. */
async function readGrants(): Promise<Grants> {
  const h = expectOk(await gm("encounter", "show", "--encounter", ENC, "--json")).json!.state.combatants.hostile;
  return {
    ctrl: h.coControllerSlotIds ?? [],
    eyes: h.visibilityGrantSlotIds ?? [],
    owner: h.controllerSlotId ?? null,
    side: h.base.allegiance,
    hp: h.current.hp,
  };
}

/** The grant lists, and that the grant did not become a re-home: owner still GM, side still npc. */
async function expectGrants(ctrl: string[], eyes: string[], what: string): Promise<Grants> {
  const g = await readGrants();
  expect({ ctrl: g.ctrl, eyes: g.eyes }, `${what}: grant lists`).toEqual({ ctrl, eyes });
  expect({ owner: g.owner, side: g.side }, `${what}: the grant moved the owner or side (a re-home)`).toEqual({
    owner: null,
    side: "npc",
  });
  return g;
}

/** The human `encounter show` render, whose per-unit grants suffix is the GM's readout. */
async function render(): Promise<string> {
  return expectOk(await gm("encounter", "show", "--encounter", ENC)).stdout;
}

async function setHp(as: Lvtt, hp: number) {
  return as("encounter", "set-hp", "--combatant", "hostile", "--hp", String(hp), "--encounter", ENC, "--json");
}

/** A permission rejection: exit 1, the ownership gate's reason, rejected, category "permission". */
function expectPermissionDenied(r: Awaited<ReturnType<Lvtt>>): void {
  expectRejected(r, "set_hp denied (not controller)");
  expect(r.json!.rejected).toBe(true);
  expect(r.json!.category).toBe("permission");
}

test("grant hands a hostile NPC to a slot without re-homing it; CTRL and EYES revoke independently; revocation is real", async () => {
  // 1. A GM-owned HOSTILE NPC: the case set-controller's --side guard refuses and grant must allow.
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Hostile", "--name", "Enemy Ace", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Enemy Mech", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("encounter", "add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Hostile", "--combatant-id", "hostile", "--encounter", ENC));
  expectOk(await gm("encounter", "set-controller", "hostile", "--gm", "--side", "npc", "--encounter", ENC));
  const seeded = await readGrants();
  expect({ owner: seeded.owner, side: seeded.side, ctrl: seeded.ctrl, eyes: seeded.eyes }).toEqual({
    owner: null,
    side: "npc",
    ctrl: [],
    eyes: [],
  });

  // 2. grant with no flags ⇒ both axes; owner and side untouched; the show suffix renders it.
  expectOk(await gm("encounter", "grant", "hostile", "--slot", "alice", "--encounter", ENC));
  const granted = await expectGrants(["alice"], ["alice"], "step 2");
  expect(await render()).toContain("ctrl[alice] eyes[alice]");

  // 3. As alice: set-hp on the granted hostile resolves and the hp genuinely moves.
  const hp0 = granted.hp;
  const newHp = hp0 === 1 ? 2 : 1;
  const ok3 = expectOk(await setHp(alice, newHp));
  expect(ok3.json!.ok).toBe(true);
  const after3 = await readGrants();
  expect(after3.hp).toBe(newHp);
  expect(after3.hp).not.toBe(hp0);

  // 4. As bob (no grant): the identical command is denied, hp unchanged.
  const bobHp = after3.hp === 5 ? 6 : 5;
  expectPermissionDenied(await setHp(bob, bobHp));
  expect((await readGrants()).hp).toBe(after3.hp);

  // 5. revoke --view-only: CTRL survives, EYES is gone; the suffix keeps ctrl[…] and drops eyes[…].
  expectOk(await gm("encounter", "revoke", "hostile", "--slot", "alice", "--view-only", "--encounter", ENC));
  const viewRevoked = await expectGrants(["alice"], [], "step 5");
  const render5 = await render();
  expect(render5).toContain("ctrl[alice]");
  expect(render5).not.toContain("eyes[");

  // 6. As alice with EYES revoked and CTRL intact: set-hp still resolves.
  const hp6 = viewRevoked.hp === 7 ? 8 : 7;
  const ok6 = expectOk(await setHp(alice, hp6));
  expect(ok6.json!.ok).toBe(true);
  expect((await readGrants()).hp).toBe(hp6);

  // 7. Full revoke: both lists empty, owner and side untouched, no suffix at all.
  expectOk(await gm("encounter", "revoke", "hostile", "--slot", "alice", "--encounter", ENC));
  const revoked = await expectGrants([], [], "step 7");
  expect(await render()).not.toMatch(/ctrl\[|eyes\[/);

  // 8. As alice post-revocation: the same command is denied again, hp unchanged.
  const hp8 = revoked.hp === 9 ? 10 : 9;
  expectPermissionDenied(await setHp(alice, hp8));
  expect((await readGrants()).hp).toBe(revoked.hp);

  // Re-arm a grant so the usage-error steps have live state they could destroy.
  expectOk(await gm("encounter", "grant", "hostile", "--slot", "bob", "--encounter", ENC));
  await expectGrants(["bob"], ["bob"], "usage-error setup");

  const usageError = async (label: string, ...args: string[]) => {
    expectExit(await gm("encounter", ...args, "--encounter", ENC), EXIT.usage);
    await expectGrants(["bob"], ["bob"], label);
  };

  // 9. --control-only and --view-only contradict each other.
  await usageError("grant --control-only --view-only", "grant", "hostile", "--slot", "alice", "--control-only", "--view-only");
  await usageError("revoke --control-only --view-only", "revoke", "hostile", "--slot", "bob", "--control-only", "--view-only");

  // 10. No --slot: there is no default grantee.
  await usageError("grant with no --slot", "grant", "hostile");
  await usageError("revoke with no --slot", "revoke", "hostile");

  // 11. No <combatant> is a usage error; an unknown combatant is a failed lookup (exit 1, as
  //     set-controller gives), and writes nothing either.
  await usageError("grant with no <combatant>", "grant", "--slot", "alice");
  expectExit(await gm("encounter", "grant", "no-such-unit", "--slot", "alice", "--encounter", ENC), EXIT.failed);
  await expectGrants(["bob"], ["bob"], "unknown combatant");
});
