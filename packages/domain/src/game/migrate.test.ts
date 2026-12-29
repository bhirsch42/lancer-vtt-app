import { describe, expect, test } from "bun:test";
import type { GameState } from "./types";
import { CURRENT_GAME_SCHEMA_VERSION, DEFAULT_GAME_ID, emptyGame, migrate } from "./migrate";

/**
 * The **preventive** totality pin for the durable Game's migrator (`decisions/0169`,
 * `projects/encounter-migrator-unwired.md` Phase 1 step 5).
 *
 * This migrator is **not** broken. It is hand-enumerated exactly like the encounter one — it
 * rebuilds `GameState` from an object literal rather than spreading its input — and it drops
 * nothing today. The reason it is correct is worth stating precisely, because it is not a
 * property anybody maintains: **every one of `GameState`'s seven fields is REQUIRED**, and a
 * missing required property in a literal typed `GameState` is a compile error. TypeScript has
 * been enforcing totality here for free, invisibly and incidentally.
 *
 * That protection survives an eighth *required* field and **dies at the first *optional* one**.
 * From that moment this migrator silently drops it on every world load — and unlike the
 * encounter migrator, **this one actually runs in production** (`backend/src/world/rooms.ts`
 * calls `migrateGame(sessionFile?.state ?? null)` at boot), with no test red and no type error.
 * That is the identical mechanism that ate fourteen fields from the encounter migrator.
 *
 * So `Required<GameState>` below is a **no-op annotation today**, and saying so is the point:
 * it is the line that starts doing work on the day the compiler stops. The round-trip assertion
 * is the second half — the annotation forces the fixture to carry the new field, and the
 * assertion then fails until the literal in `migrate.ts` carries it too.
 *
 * **Why the roster migrator gets no equivalent pin.** `packages/domain/src/migrate.ts` is the
 * positive control for this whole class: it never rebuilds a typed object from an enumerated
 * literal. It spreads the pilots map (`{ ...(state.pilots) }`), each per-pilot transform spreads
 * the pilot, and the pipeline operates on `Record<string, Record<string, unknown>>` rather than
 * on `PilotData`, so unknown fields survive every rung. Spread-based construction **cannot
 * exhibit the defect**, and a pin over it would assert a property the shape already guarantees.
 * That is the pattern the encounter migrator should have used; where a literal is kept instead,
 * it gets pinned.
 */

/** Every field of `GameState` set to a distinguishable non-default value. */
const FULL: Required<GameState> = {
  schemaVersion: CURRENT_GAME_SCHEMA_VERSION,
  id: "campaign-game",
  name: "The Long Rim",
  slots: {
    "slot-gm": {
      id: "slot-gm",
      name: "GM",
      role: "gm",
      viewState: { activeBanner: { text: "SIGNAL LOST", image: "/uploads/banners/static.png", tone: "alert" } },
    },
    "slot-1": {
      id: "slot-1",
      name: "Brin",
      role: "player",
      viewState: { activeBanner: null },
    },
  },
  passwordHash: "$argon2id$v=19$m=65536,t=3,p=4$deadbeef$cafebabe",
  tableScene: { kind: "encounter", encounterId: "hangar-bay" },
  savedRulings: {
    "sr-1": {
      id: "sr-1",
      label: "Catwalk footing",
      status: "Impaired",
      defaultReason: "the grating is buckling underfoot",
      ruling: { accuracy: -1, verb: "skirmish", consumeOnAttack: true },
      expiry: { kind: "save_ends", stat: "agility" },
    },
  },
  backdrop: "verdigris",
};

describe("game migrate — totality over the whole of GameState (decisions/0169, preventive)", () => {
  test("a fully-populated current-version blob round-trips IDENTICALLY", () => {
    expect(migrate(FULL, "fallback-id", "Fallback")).toEqual(FULL);
  });

  test("the round-trip is a fixed point — re-migrating the output changes nothing", () => {
    expect(migrate(migrate(FULL, "fallback-id", "Fallback"), "fallback-id", "Fallback")).toEqual(FULL);
  });
});

describe("game migrate — the seam's existing behaviour", () => {
  test("garbage / null -> an empty Game at the current version, under the fallback identity", () => {
    expect(migrate(null, "fid", "fname")).toEqual(emptyGame("fid", "fname"));
    expect(migrate(42, "fid", "fname")).toEqual(emptyGame("fid", "fname"));
  });

  test("a partial blob is re-stamped and defaulted, keeping what it did carry", () => {
    const out = migrate({ id: "kept" }, "fid", "fname");
    expect(out.schemaVersion).toBe(CURRENT_GAME_SCHEMA_VERSION);
    expect(out.id).toBe("kept");
    expect(out.name).toBe("fname");
    expect(out.slots).toEqual({});
    expect(out.passwordHash).toBeNull();
    expect(out.tableScene).toEqual({ kind: "narrative" });
    expect(out.savedRulings).toEqual({});
  });

  test("a world saved with an active encounter migrates to that encounter's table scene (website-shell 2.1)", () => {
    expect(migrate({ id: "g", activeEncounterId: "hangar-bay" }).tableScene).toEqual({ kind: "encounter", encounterId: "hangar-bay" });
    expect(migrate({ id: "g", activeEncounterId: null }).tableScene).toEqual({ kind: "narrative" });
    // The migrated blob carries no trace of the retired pointer.
    expect(Object.keys(migrate({ id: "g", activeEncounterId: "hangar-bay" }))).not.toContain("activeEncounterId");
  });

  test("a malformed persisted table scene falls back to narrative", () => {
    expect(migrate({ id: "g", tableScene: { kind: "encounter", encounterId: 7 } }).tableScene).toEqual({ kind: "narrative" });
    expect(migrate({ id: "g", tableScene: "narrative" }).tableScene).toEqual({ kind: "narrative" });
  });

  test("a world saved with a pinned screen loads, and the retired currentScreen is dropped", () => {
    const old = {
      id: "g",
      slots: {
        p1: { id: "p1", name: "Brin", role: "player", viewState: { activeBanner: { text: "Hold." } } },
        p2: { id: "p2", name: "Sam", role: "player", viewState: { currentScreen: null, activeBanner: null } },
      },
    };
    const out = migrate(old);
    expect(out.slots.p1!.viewState).toEqual({ activeBanner: { text: "Hold." } });
    expect(out.slots.p2!.viewState).toEqual({ activeBanner: null });
    expect(out.slots.p1!.name).toBe("Brin");
  });

  test("emptyGame stamps the current version and the default id", () => {
    expect(emptyGame().schemaVersion).toBe(CURRENT_GAME_SCHEMA_VERSION);
    expect(emptyGame().id).toBe(DEFAULT_GAME_ID);
  });
});
