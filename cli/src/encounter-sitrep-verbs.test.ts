/**
 * `parseZoneArg` — the `sitrep set --zone` grammar. The case with teeth is the trailing flags:
 * without them an authored Recon sitrep has no hidden True CZ, and an authored deployment zone
 * has no owning side, because nothing else on the CLI reaches `SitrepZone.side`/`hidden`.
 */
import { describe, expect, test } from "bun:test";
import { parseZoneArg } from "./encounter-sitrep-verbs";

describe("parseZoneArg", () => {
  test("the bare shape takes the type's default kind and sets no flags", () => {
    expect(parseZoneArg("lz:1,2,3,4", "clear")).toEqual({ ok: true, value: { id: "lz", kind: "clear", rects: [{ x: 1, y: 2, w: 3, h: 4 }] } });
  });

  test("hidden marks Recon's True CZ, with an empty kind segment taking the default", () => {
    expect(parseZoneArg("cz-nw:2,2,4,4::hidden", "recon")).toEqual({
      ok: true,
      value: { id: "cz-nw", kind: "control", rects: [{ x: 2, y: 2, w: 4, h: 4 }], hidden: true },
    });
  });

  test("side=pc|npc sets a deployment zone's owning side", () => {
    expect(parseZoneArg("start:0,0,3,20:deploy_pc:side=pc", "control")).toEqual({
      ok: true,
      value: { id: "start", kind: "deploy_pc", rects: [{ x: 0, y: 0, w: 3, h: 20 }], side: "pc" },
    });
    const both = parseZoneArg("den:0,0,2,2:deploy_enemy:side=npc:hidden", "control");
    expect(both.ok && both.value).toMatchObject({ side: "npc", hidden: true });
  });

  test("an unknown, malformed or repeated flag is refused, not dropped", () => {
    for (const raw of ["a:0,0,1,1:control:side=neutral", "a:0,0,1,1:control:secret", "a:0,0,1,1:control:hidden:hidden", "a:0,0,1,1:control:side=pc:side=npc"]) {
      const r = parseZoneArg(raw, "control");
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toContain("flag");
    }
  });
});
