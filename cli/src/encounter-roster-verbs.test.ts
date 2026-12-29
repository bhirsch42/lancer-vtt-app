/** `add --object`'s flag → `ObjectProfile` mapping, the CLI's object authoring path. */
import { describe, expect, test } from "bun:test";
import { parseArgs } from "./args";
import { objectProfileFromArgs, vAdd } from "./encounter-roster-verbs";
import type { EncCtx } from "./encounter-verb-context";
import { EXIT } from "./report";

function profileOf(...flags: string[]) {
  return objectProfileFromArgs(parseArgs(["encounter", "add", "--object", "Wall", ...flags]));
}

describe("objectProfileFromArgs — `add --object` profile flags", () => {
  test("`--blocks-flight` authors a full-height object (flight-relevant-terrain Phase 4)", () => {
    expect(profileOf("--blocks-movement", "--blocks-sight", "--cover", "hard", "--blocks-flight")).toEqual({
      blocksMovement: true,
      blocksSight: true,
      cover: "hard",
      blocksFlight: true,
    });
  });

  test("without `--blocks-flight` the object stays flyable (no flag written)", () => {
    expect(profileOf("--blocks-movement", "--cover", "soft")).toEqual({ blocksMovement: true, cover: "soft" });
  });

  test("a bad `--cover` value is a usage error", () => {
    expect(profileOf("--cover", "thick")).toEqual({ error: 'add --object: --cover must be soft|hard (got "thick")' });
  });
});

describe("vAdd — `--owner` outside the drone/mine paths", () => {
  // The guard fires before any connection, so an unreachable url is never dialed.
  function ctx(failures: string[]): EncCtx {
    return {
      json: false,
      url: "ws://127.0.0.1:1/ws/encounter",
      encounterId: "e1",
      actorId: "gm",
      token: "",
      credential: { hostKey: "gm" },
      env: {},
      r: { out: () => {}, fail: (message, code) => (failures.push(message), code) },
    };
  }

  test("`--owner` on the mech path is a usage error naming set-controller, not silently dropped", async () => {
    const failures: string[] = [];
    const rc = await vAdd(parseArgs(["encounter", "add", "--pilot", "p1", "--owner", "alice"]), ctx(failures));
    expect(rc).toBe(EXIT.usage);
    expect(failures[0]).toContain("encounter set-controller");
  });

  test("`--owner` on the NPC path points at --slot", async () => {
    const failures: string[] = [];
    const rc = await vAdd(parseArgs(["encounter", "add", "--npc", "Assault", "--owner", "alice"]), ctx(failures));
    expect(rc).toBe(EXIT.usage);
    expect(failures[0]).toContain("--slot");
  });
});
