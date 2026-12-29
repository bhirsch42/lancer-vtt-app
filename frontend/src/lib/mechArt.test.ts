import { describe, expect, it } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { frameArtUrl, MIRRORED_FRAME_IDS, resolveMechArtUrl } from "./mechArt";

const FRAMES_DIR = join(import.meta.dir, "../../public/frames");

describe("resolveMechArtUrl", () => {
  it("resolves a frame id to its vendored chassis art path", () => {
    expect(resolveMechArtUrl({ frameId: "mf_everest" })).toBe("/frames/mf_everest.png");
  });

  it("returns undefined when no frame is picked yet", () => {
    expect(resolveMechArtUrl({ frameId: null })).toBeUndefined();
    expect(resolveMechArtUrl({ frameId: undefined })).toBeUndefined();
    expect(resolveMechArtUrl({})).toBeUndefined();
  });

  it("prefers an uploaded image over chassis art", () => {
    expect(resolveMechArtUrl({ frameId: "mf_everest", image: "/api/uploads/mech-portraits/MID.png" })).toBe(
      "/api/uploads/mech-portraits/MID.png",
    );
  });

  it("falls back to chassis art when image is unset (empty string, the clear convention)", () => {
    expect(resolveMechArtUrl({ frameId: "mf_everest", image: "" })).toBe("/frames/mf_everest.png");
  });

  it("returns undefined when there's neither an uploaded image nor a frame", () => {
    expect(resolveMechArtUrl({ image: "" })).toBeUndefined();
  });

  it("resolves the Everest to its vendored substitute art (Massif ships only a placeholder for it)", () => {
    expect(resolveMechArtUrl({ frameId: "mf_standard_pattern_i_everest" })).toBe("/frames/mf_standard_pattern_i_everest.png");
  });
});

/**
 * The precache sweep fetches exactly `MIRRORED_FRAME_IDS`, so a list that drifts from the
 * directory either warms a 404 or silently stops covering a file that ships. Pinned in BOTH
 * directions for that reason — the same manifest shape `tokenArt.test.ts` uses.
 */
describe("frame art manifest", () => {
  const files = new Set(readdirSync(FRAMES_DIR));

  it("ships a file for every id in MIRRORED_FRAME_IDS", () => {
    for (const id of MIRRORED_FRAME_IDS) {
      expect(files.has(`${id}.png`)).toBe(true);
    }
  });

  it("lists every mirrored PNG on disk in MIRRORED_FRAME_IDS", () => {
    const ids = new Set(MIRRORED_FRAME_IDS);
    for (const f of files) {
      if (!f.endsWith(".png")) continue;
      expect(ids.has(f.replace(/\.png$/, ""))).toBe(true);
    }
  });

  it("has no duplicate ids", () => {
    expect(new Set(MIRRORED_FRAME_IDS).size).toBe(MIRRORED_FRAME_IDS.length);
  });

  it("builds art URLs through the one shared template", () => {
    expect(frameArtUrl("mf_atlas")).toBe("/frames/mf_atlas.png");
    expect(resolveMechArtUrl({ frameId: "mf_atlas" })).toBe(frameArtUrl("mf_atlas"));
  });
});
