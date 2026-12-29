/**
 * The **campaign codex boot path** — the world-folder half of the codex.
 *
 * The schema rules themselves are proven server-free in
 * `packages/domain/src/codex/validate.test.ts`; what this file proves is the *posture*,
 * which is the part that differs from every other world-folder reader and is therefore
 * the part that can regress unnoticed:
 *
 *  - **Absent `codex.json` boots silently.** Every world that exists today has no codex
 *    file, so this is not a nice-to-have — a warning here would fire on every test, every
 *    CLI proof, and every real server the developer runs.
 *  - **A structurally broken `codex.json` refuses to boot, descriptively.** The opposite
 *    of the `packs/` log-and-skip, on purpose: see `WorldRooms.boot`'s comment.
 *  - **A dangling `links`/`location` reference does NOT refuse the boot.** The developer
 *    hand-edits this file mid-campaign and will, on occasion, remove an entry something
 *    else still points at — refusing to boot over one stale cross-link would be the worst
 *    failure this system can have. The world boots with the reference dropped and a loud
 *    warning logged. See `validateCodexContent`'s doc comment and `projects/codex-v1/plan.md` §4.
 *
 * Both store impls are exercised — the `FsWorldStore` case is what proves the file is
 * actually read from `<world>/codex.json` and not from a name only the fixture agrees on.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyRoster, emptyRoster } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { InMemoryWorldStore } from "./memoryStore";
import { FsWorldStore } from "./fsStore";
import { WorldRooms } from "./rooms";
import type { WorldStore } from "./store";

const compendium = loadCoreCompendium();
const diceFor = () => scriptedDiceSource([10, 3, 3]);
const boot = (store: WorldStore) =>
  WorldRooms.boot(store, { compendium, diceFor });

const CODEX = JSON.stringify({
  entries: [
    {
      id: "beltran",
      kind: "person",
      name: "M. Beltran",
      facts: [{ id: "role", text: "Dispatch officer, Union Colonial Escort Desk." }],
      links: ["aubade"],
    },
    { id: "aubade", kind: "place", name: "Aubade", facts: [], chart: { x: 0, y: 0 } },
  ],
});

describe("WorldRooms.boot — the codex is optional", () => {
  test("a world with no codex.json boots, serving an empty codex", async () => {
    const world = await boot(new InMemoryWorldStore());
    expect(world.codexContent()).toEqual({ entries: [] });
  });

  test("a world with a valid codex.json boots and serves its entries", async () => {
    const world = await boot(InMemoryWorldStore.fixture({ codex: CODEX }));
    expect(world.codexContent().entries.map((e) => e.id)).toEqual(["beltran", "aubade"]);
    expect(world.codexContent().entries[0]?.facts[0]?.text).toContain("Dispatch officer");
  });
});

describe("WorldRooms.boot — a broken codex is a hard, descriptive fail-to-boot", () => {
  test("malformed JSON refuses the boot, naming the file", async () => {
    const store = InMemoryWorldStore.fixture({ codex: "{ entries: [" });
    await expect(boot(store)).rejects.toThrow(/codex\.json/);
  });

  test("a duplicate entry id refuses the boot, naming the id", async () => {
    const store = InMemoryWorldStore.fixture({
      codex: JSON.stringify({
        entries: [
          { id: "beltran", kind: "person", name: "One", facts: [] },
          { id: "beltran", kind: "person", name: "Two", facts: [] },
        ],
      }),
    });
    await expect(boot(store)).rejects.toThrow(/beltran/);
  });

  test("the refusal explains itself — the reader is a GM whose server will not start", async () => {
    const store = InMemoryWorldStore.fixture({ codex: "{ entries: [" });
    let message = "";
    try {
      await boot(store);
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    expect(message).toContain("refusing to boot");
    expect(message).toContain("codex/scripts/stage-into-world.sh");
    expect(message).toContain("remove it to boot with no codex at all");
  });
});

describe("WorldRooms.boot — a dangling links/location reference degrades instead of blocking the boot", () => {
  test("a dangling cross-link does not stop the boot — the reference is dropped and a warning is logged", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const store = InMemoryWorldStore.fixture({
        codex: JSON.stringify({
          entries: [{ id: "beltran", kind: "person", name: "M. Beltran", facts: [], links: ["shai"] }],
        }),
      });
      const world = await boot(store);
      expect(world.codexContent().entries[0]?.links).toEqual([]);
      expect(warn).toHaveBeenCalled();
      const lines = warn.mock.calls.map((c) => String(c[0]));
      expect(lines.some((l) => l.includes("beltran") && l.includes("shai"))).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  test("a dangling location does not stop the boot — the reference is dropped and a warning is logged", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const store = InMemoryWorldStore.fixture({
        codex: JSON.stringify({
          entries: [{ id: "beltran", kind: "person", name: "M. Beltran", facts: [], location: "nowhere" }],
        }),
      });
      const world = await boot(store);
      expect(world.codexContent().entries[0]?.location).toBeUndefined();
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});

describe("WorldRooms.boot — a lancer's file resolves its pilot against the roster (decisions/0205)", () => {
  /** A roster holding one pilot, `p-whiz`, built through the real reducer. */
  const rosterWithWhiz = () => {
    const r = applyRoster(
      emptyRoster(),
      { type: "create_pilot", actorId: "gm", pilotId: "p-whiz", callsign: "Whiz", name: "Percival Roundabout", owner: null },
      { compendium },
    );
    if (!r.ok) throw r.error;
    return r.value.state;
  };
  const LANCER_CODEX = JSON.stringify({
    entries: [
      { id: "whiz", kind: "person", name: "Percival Roundabout", facts: [], pilot: "p-whiz" },
      { id: "guvna", kind: "person", name: "Montgomery Chapman", facts: [], pilot: "p-gone" },
    ],
  });

  test("a pilot id on the roster is kept; one naming no roster pilot is dropped with a warning, and the world boots", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const world = await boot(InMemoryWorldStore.fixture({ codex: LANCER_CODEX, roster: { state: rosterWithWhiz() } }));
      const [whiz, guvna] = world.codexContent().entries;
      expect(whiz?.pilot).toBe("p-whiz");
      expect(guvna?.id).toBe("guvna");
      expect(guvna?.pilot).toBeUndefined();
      const lines = warn.mock.calls.map((c) => String(c[0]));
      expect(lines.some((l) => l.includes("guvna") && l.includes("p-gone"))).toBe(true);
      expect(lines.some((l) => l.includes("p-whiz"))).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("FsWorldStore — the codex is read from <world>/codex.json", () => {
  let dir = "";
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "lvtt-codex-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("an absent file reads as null and boots empty", async () => {
    const store = new FsWorldStore(dir);
    expect(await store.readCodex()).toBeNull();
    expect((await boot(store)).codexContent()).toEqual({ entries: [] });
  });

  test("a file at that exact path is loaded", async () => {
    await writeFile(join(dir, "codex.json"), CODEX, "utf8");
    const world = await boot(new FsWorldStore(dir));
    expect(world.codexContent().entries.map((e) => e.name)).toEqual(["M. Beltran", "Aubade"]);
  });

  test("a broken file on disk refuses the boot", async () => {
    await writeFile(join(dir, "codex.json"), "{ nope", "utf8");
    await expect(boot(new FsWorldStore(dir))).rejects.toThrow(/refusing to boot/);
  });
});
