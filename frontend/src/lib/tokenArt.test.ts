import { describe, expect, it } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { CHASSIS_TOKEN_IDS, NPC_CLASS_TOKEN_IDS, PILOT_TOKEN_URL, chassisTokenUrls, npcClassArtUrl, tokenArtUrl, tokenImageFor, type TokenImage, type TokenImageCtx, type TokenRosterPilot, type TokenSubject } from "./tokenArt";

const TOKENS_DIR = join(import.meta.dir, "../../public/tokens");

describe("tokenArtUrl", () => {
  it("resolves a bespoke chassis token by frame id", () => {
    expect(tokenArtUrl("mf_blackbeard")).toBe("/tokens/mf_blackbeard.png");
    expect(tokenArtUrl("mf_vlad", 1)).toBe("/tokens/mf_vlad.png");
  });

  it("falls back to the size-keyed generic ring for frames the set lacks", () => {
    expect(tokenArtUrl("mf_caliban", 2)).toBe("/tokens/generic_size_2.png");
    expect(tokenArtUrl(null, 1)).toBe("/tokens/generic_size_1.png");
    expect(tokenArtUrl(undefined)).toBe("/tokens/generic_size_1.png");
  });

  it("snaps arbitrary sizes to the nearest available ring", () => {
    expect(tokenArtUrl(null, 0.5)).toBe("/tokens/generic_size_0.5.png");
    expect(tokenArtUrl(null, 0.25)).toBe("/tokens/generic_size_0.5.png");
    expect(tokenArtUrl(null, 4)).toBe("/tokens/generic_size_4.png");
    expect(tokenArtUrl(null, 9)).toBe("/tokens/generic_size_4.png");
  });
});

describe("token asset manifest", () => {
  const files = new Set(readdirSync(TOKENS_DIR));

  it("ships a file for every id in CHASSIS_TOKEN_IDS", () => {
    for (const id of CHASSIS_TOKEN_IDS) {
      expect(files.has(`${id}.png`)).toBe(true);
    }
  });

  it("lists every bespoke chassis token file in CHASSIS_TOKEN_IDS", () => {
    const onDisk = [...files].filter((f) => f.startsWith("mf_") && f.endsWith(".png"));
    for (const f of onDisk) {
      expect(CHASSIS_TOKEN_IDS.has(f.replace(/\.png$/, ""))).toBe(true);
    }
  });

  it("ships the generic rings each fallback resolves to and the pilot token", () => {
    for (const size of ["0.5", "1", "2", "3", "4"]) {
      expect(files.has(`generic_size_${size}.png`)).toBe(true);
    }
    expect(files.has(PILOT_TOKEN_URL.replace("/tokens/", ""))).toBe(true);
  });

  it("ships NPC class art for exactly the ids in NPC_CLASS_TOKEN_IDS", () => {
    const onDisk = readdirSync(join(TOKENS_DIR, "npc")).filter((f) => f.endsWith(".webp")).map((f) => f.replace(/\.webp$/, ""));
    expect(onDisk.sort()).toEqual([...NPC_CLASS_TOKEN_IDS].sort());
  });
});

describe("npcClassArtUrl", () => {
  it("names the class art for a class that has it, and nothing otherwise", () => {
    expect(npcClassArtUrl("npcc_ronin")).toBe("/tokens/npc/npcc_ronin.webp");
    expect(npcClassArtUrl("npcc_homebrew")).toBeUndefined();
    expect(npcClassArtUrl(undefined)).toBeUndefined();
  });
});

// ── tokenImageFor — one test per rung of the ladder, plus the traps the tracker names ──────────

const UPLOAD = "/api/uploads/mech-portraits/m1.png?v=3";
const PORTRAIT = "/api/uploads/pilot-portraits/p1.jpg?v=1";

const PILOTS: Record<string, TokenRosterPilot> = {
  p1: {
    image: PORTRAIT,
    mechs: [
      { id: "m1", frameId: "mf_vlad", image: UPLOAD },
      { id: "m2", frameId: "mf_vlad" },
      { id: "m3", frameId: "mf_vlad", image: "" },
    ],
  },
  p2: { mechs: [] },
};

function ctx(over: Partial<TokenImageCtx> = {}): TokenImageCtx {
  return { pilots: PILOTS, isMasked: () => false, npcRole: (id) => (id === "npcc_assault" || id === "npcc_homebrew" ? "striker" : undefined), ...over };
}

function mech(over: Partial<TokenSubject> = {}): TokenSubject {
  return { id: "c1", kind: "mech", sourceRef: "mf_vlad", pilotId: "p1", sourcePrintedMechId: "m1", ...over };
}

describe("tokenImageFor — mechs", () => {
  it("the player's uploaded mech image comes first, ahead of the chassis token", () => {
    expect(tokenImageFor(mech(), ctx())).toEqual({ kind: "image", tier: "mech-upload", url: UPLOAD, framed: false });
  });

  it("no upload: the chassis top-down token, flagged framed", () => {
    expect(tokenImageFor(mech({ sourcePrintedMechId: "m2" }), ctx())).toEqual({ kind: "chassis", tier: "chassis-token", url: "/tokens/mf_vlad.png", framed: true });
  });

  it("an empty-string image is unset, not a URL", () => {
    expect(tokenImageFor(mech({ sourcePrintedMechId: "m3" }), ctx()).tier).toBe("chassis-token");
  });

  it("a chassis the token set lacks falls to its box art, unframed", () => {
    expect(tokenImageFor(mech({ sourceRef: "mf_atlas", sourcePrintedMechId: "m2" }), ctx())).toEqual({ kind: "chassis", tier: "box-art", url: "/frames/mf_atlas.png", framed: false });
  });

  it("the Everest (no chassis token) resolves to its vendored box art", () => {
    expect(tokenImageFor(mech({ sourceRef: "mf_standard_pattern_i_everest", sourcePrintedMechId: "m2" }), ctx())).toEqual({ kind: "chassis", tier: "box-art", url: "/frames/mf_standard_pattern_i_everest.png", framed: false });
  });

  it("no frame at all is the generic ring", () => {
    expect(tokenImageFor(mech({ sourceRef: undefined, sourcePrintedMechId: "m2" }), ctx()).tier).toBe("generic");
  });

  it("a dangling sourcePrintedMechId skips the upload rung and still resolves the spawned chassis", () => {
    // p1 owns m1, which HAS an upload — a dangling id must not fall onto some other mech's art.
    expect(tokenImageFor(mech({ sourcePrintedMechId: "gone" }), ctx())).toEqual({ kind: "chassis", tier: "chassis-token", url: "/tokens/mf_vlad.png", framed: true });
  });

  it("a dangling pilotId, and a roster that has not arrived yet, resolve the chassis the same way", () => {
    expect(tokenImageFor(mech({ pilotId: "nobody" }), ctx()).tier).toBe("chassis-token");
    expect(tokenImageFor(mech(), ctx({ pilots: undefined })).tier).toBe("chassis-token");
  });
});

describe("tokenImageFor — pilots", () => {
  it("the uploaded portrait of the roster pilot the combatant came from", () => {
    expect(tokenImageFor({ id: "c2", kind: "pilot", sourceRef: "p1" }, ctx())).toEqual({ kind: "image", tier: "pilot-portrait", url: PORTRAIT, framed: false });
  });

  it("no portrait, or no roster pilot: the stock pilot token", () => {
    const stock: TokenImage = { kind: "chassis", tier: "pilot-token", url: PILOT_TOKEN_URL, framed: true };
    expect(tokenImageFor({ id: "c2", kind: "pilot", sourceRef: "p2" }, ctx())).toEqual(stock);
    expect(tokenImageFor({ id: "c2", kind: "pilot", sourceRef: "nobody" }, ctx())).toEqual(stock);
  });
});

describe("tokenImageFor — NPCs, objects, deployables", () => {
  it("an NPC of a class with art draws that art, unframed", () => {
    expect(tokenImageFor({ id: "n1", kind: "npc", sourceRef: "npcc_assault" }, ctx())).toEqual({ kind: "image", tier: "npc-class", url: "/tokens/npc/npcc_assault.webp", framed: false });
  });

  it("an NPC of a class without art is the generic ring carrying its class role", () => {
    expect(tokenImageFor({ id: "n1", kind: "npc", sourceRef: "npcc_homebrew" }, ctx())).toEqual({ kind: "generic", tier: "generic", url: null, framed: false, glyph: "STR" });
  });

  it("an NPC whose class the compendium doesn't know, and an object, carry no glyph", () => {
    expect(tokenImageFor({ id: "n1", kind: "npc", sourceRef: "npcc_unknown" }, ctx()).glyph).toBeUndefined();
    expect(tokenImageFor({ id: "o1", kind: "object" }, ctx())).toEqual({ kind: "generic", tier: "generic", url: null, framed: false });
  });
});

describe("tokenImageFor — a masked hostile reveals nothing", () => {
  const masked = ctx({ isMasked: (id) => id === "c1" || id === "n1" });

  it("a masked mech with an upload gets the bare masked ring — no art, no url", () => {
    expect(tokenImageFor(mech(), masked)).toEqual({ kind: "generic", tier: "masked", url: null, framed: false });
  });

  it("a masked NPC loses its class art and its role glyph", () => {
    for (const sourceRef of ["npcc_assault", "npcc_homebrew"]) {
      const r = tokenImageFor({ id: "n1", kind: "npc", sourceRef }, masked);
      expect(r).toEqual({ kind: "generic", tier: "masked", url: null, framed: false });
    }
  });

  it("masking is per combatant: an unmasked unit beside it keeps its art", () => {
    expect(tokenImageFor(mech({ id: "c9" }), masked).tier).toBe("mech-upload");
  });
});

describe("tokenImageFor — the GM-set image", () => {
  const GM_SET = "/api/uploads/token-images/enc--c1.png?v=9";

  it("wins over a mech's upload, a pilot's portrait, and an NPC's or object's generic ring", () => {
    const gmSet: TokenImage = { kind: "image", tier: "gm-set", url: GM_SET, framed: false };
    expect(tokenImageFor(mech({ tokenImage: GM_SET }), ctx())).toEqual(gmSet);
    expect(tokenImageFor({ id: "c2", kind: "pilot", sourceRef: "p1", tokenImage: GM_SET }, ctx())).toEqual(gmSet);
    expect(tokenImageFor({ id: "n1", kind: "npc", sourceRef: "npcc_assault", tokenImage: GM_SET }, ctx())).toEqual(gmSet);
    expect(tokenImageFor({ id: "o1", kind: "object", tokenImage: GM_SET }, ctx())).toEqual(gmSet);
  });

  it("an empty string is unset: the unit resolves as if the GM never set one", () => {
    expect(tokenImageFor(mech({ tokenImage: "" }), ctx()).tier).toBe("mech-upload");
  });

  it("the mask still wins: a masked hostile with a GM-set image shows the bare masked ring", () => {
    const masked = ctx({ isMasked: (id) => id === "n1" });
    expect(tokenImageFor({ id: "n1", kind: "npc", sourceRef: "npcc_assault", tokenImage: GM_SET }, masked)).toEqual({ kind: "generic", tier: "masked", url: null, framed: false });
  });
});

describe("chassisTokenUrls", () => {
  it("names a token only for frames the set has", () => {
    expect(chassisTokenUrls(["mf_vlad", "mf_atlas", "mf_blackbeard"])).toEqual(["/tokens/mf_vlad.png", "/tokens/mf_blackbeard.png"]);
  });
});
