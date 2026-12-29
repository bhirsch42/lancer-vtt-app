/**
 * ANNOTATIONS: the visual-only drawn layer (`decisions/0070`), the first map primitive a player
 * may write. Ported from `cli/scripts/annotations.sh`.
 *
 * Half 1 drives `lvtt encounter annotate` as the GM: add a polyline and a freehand stroke (points
 * verbatim), list both, remove one, then undo re-adds it and redo removes it again.
 *
 * Half 2 is the ownership gate (`decisions/0070` §3), over raw `/ws/encounter` sockets bound by
 * seeded reclaim tokens, as the script did: Alice authors a stroke, Bob's remove of it is
 * rejected with category "permission" and the stroke survives, and Alice's own remove applies.
 *
 * The script had no failing assertion: every step only had to exit 0, and its ws driver printed
 * whatever arrived and exited 0 either way. This port asserts each claim its comments make on the
 * `annotate list --json` record and on the ws reply type.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({
    // The script's seed: a GM slot plus two player slots with known reclaim tokens, so Half 2 can
    // bind non-GM encounter sockets without the REST login handshake.
    seed: async (dir) => {
      const slot = (id: string, name: string, role: "gm" | "player") => ({
        id,
        name,
        role,
        viewState: { activeBanner: null },
      });
      const session = {
        state: {
          schemaVersion: 1,
          id: "game",
          name: "Annotations Proof World",
          passwordHash: null,
          slots: { gm: slot("gm", "GM", "gm"), alice: slot("alice", "Alice", "player"), bob: slot("bob", "Bob", "player") },
        },
        tokens: { alice: "tok-alice", bob: "tok-bob" },
      };
      await writeFile(join(dir, "session.json"), `${JSON.stringify(session, null, 2)}\n`);
    },
  });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

type Annotation = { id: string; kind: string; points: { x: number; y: number }[]; color: string; authorSlotId: string | null };

async function annotations(): Promise<Record<string, Annotation>> {
  const r = expectOk(await gm("encounter", "annotate", "list", "--json"));
  const list = r.json!.annotations as Annotation[];
  return Object.fromEntries(list.map((a) => [a.id, a]));
}

type WsOutcome =
  | { kind: "applied" }
  | { kind: "rejected"; category: string; reason: string }
  | { kind: "join_rejected"; reason: string }
  | { kind: "timeout" };

/** Join `/ws/encounter` with a reclaim token, send one command, and report the first outcome. */
function encounterCommandAs(token: string, command: Record<string, unknown>): Promise<WsOutcome> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`${world.server}/ws/encounter`);
    let done = false;
    const finish = (outcome: WsOutcome) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      ws.close();
      resolve(outcome);
    };
    const timer = setTimeout(() => finish({ kind: "timeout" }), 5_000);
    ws.onopen = () => ws.send(JSON.stringify({ type: "encounter_join", encounterId: "default", token }));
    ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data)) as Record<string, any>;
      if (m.type === "encounter_reject") return finish({ kind: "join_rejected", reason: m.reason });
      if (m.type === "encounter_welcome") return ws.send(JSON.stringify({ type: "encounter_command", command }));
      if (m.type === "encounter_command_rejected") return finish({ kind: "rejected", category: m.category, reason: m.reason });
      if (m.type === "encounter_change") return finish({ kind: "applied" });
    };
  });
}

test("the GM adds, lists, removes, undoes and redoes annotations through lvtt encounter annotate", async () => {
  const poly = expectOk(
    await gm("encounter", "annotate", "add", "--kind", "polyline", "--point", "0,0", "--point", "40,0", "--point", "40,40", "--color", "cyan", "--json"),
  );
  const polyId = poly.json!.annotationId as string;
  expect(polyId).toBeTruthy();

  const free = expectOk(
    await gm(
      "encounter", "annotate", "add", "--kind", "freehand",
      "--point", "2,2", "--point", "6,5", "--point", "9,3", "--point", "12,7",
      "--color", "amber", "--json",
    ),
  );
  const freeId = free.json!.annotationId as string;
  expect(freeId).toBeTruthy();
  expect(freeId).not.toBe(polyId);

  // Both present, points verbatim.
  const both = await annotations();
  expect(Object.keys(both).sort()).toEqual([polyId, freeId].sort());
  expect(both[polyId]).toMatchObject({
    kind: "polyline",
    color: "cyan",
    points: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }],
  });
  expect(both[freeId]).toMatchObject({
    kind: "freehand",
    color: "amber",
    points: [{ x: 2, y: 2 }, { x: 6, y: 5 }, { x: 9, y: 3 }, { x: 12, y: 7 }],
  });

  expectOk(await gm("encounter", "annotate", "remove", "--id", polyId, "--json"));
  expect(Object.keys(await annotations())).toEqual([freeId]);

  // Undo re-adds the polyline exactly as it was.
  expectOk(await gm("encounter", "undo", "--json"));
  const undone = await annotations();
  expect(Object.keys(undone).sort()).toEqual([polyId, freeId].sort());
  expect(undone[polyId]).toEqual(both[polyId]!);

  // Redo removes it again.
  expectOk(await gm("encounter", "redo", "--json"));
  expect(Object.keys(await annotations())).toEqual([freeId]);
});

test("a player cannot erase another player's annotation, but can erase their own", async () => {
  const strokeId = "alice-stroke-1";
  const add = {
    type: "add_annotation",
    annotation: { id: strokeId, kind: "polyline", points: [{ x: 5, y: 5 }, { x: 15, y: 5 }], color: "pink", authorSlotId: "alice" },
  };
  const remove = { type: "remove_annotation", annotationId: strokeId };

  expect(await encounterCommandAs("tok-alice", add)).toEqual({ kind: "applied" });
  expect((await annotations())[strokeId]).toMatchObject({ authorSlotId: "alice", color: "pink" });

  // Bob's erase is denied by the ownership gate, and the stroke is still there.
  const bob = await encounterCommandAs("tok-bob", remove);
  expect(bob).toMatchObject({ kind: "rejected", category: "permission" });
  expect((await annotations())[strokeId]).toMatchObject({ authorSlotId: "alice" });

  // Alice's own erase applies, and the stroke is gone.
  expect(await encounterCommandAs("tok-alice", remove)).toEqual({ kind: "applied" });
  expect((await annotations())[strokeId]).toBeUndefined();
});
