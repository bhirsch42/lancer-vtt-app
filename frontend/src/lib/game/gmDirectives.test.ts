/**
 * Unit coverage for the GM directive panel's pure logic. Proves the
 * GM-gating predicate, that every cue key maps to a REGISTERED ephemeral effect (so no key
 * fires a no-op directive the registry would drop), and that the durable view patches set/clear
 * the right field (an explicit `null` clears) — the load-bearing distinction between the two
 * channels, verifiable without a render harness.
 */
import { describe, expect, test } from "bun:test";
import { defaultEffectRegistry } from "./effectRegistry";
import { BANNER_TONES } from "@lancer-vtt/shared";
import {
  CUES,
  TONES,
  bannerPatch,
  canDirect,
  clearBannerPatch,
  cueSentLine,
  fxDirective,
} from "./gmDirectives";

describe("gmDirectives — GM gate", () => {
  test("the panel is available to a GM only", () => {
    expect(canDirect("gm")).toBe(true);
    expect(canDirect("player")).toBe(false);
    expect(canDirect(null)).toBe(false);
  });
});

describe("gmDirectives — cue keys", () => {
  test("the keys are GLITCH, IMPACT, SHAKE — and each maps to a registered EPHEMERAL effect", () => {
    const registry = defaultEffectRegistry();
    expect(CUES.map((c) => c.label)).toEqual(["GLITCH", "IMPACT", "SHAKE"]);
    for (const fx of CUES) {
      const handler = registry.get(fx.type);
      expect(handler).toBeDefined();
      // FX are fire-and-forget: a button must never fire a standing effect on the ephemeral channel.
      expect(handler?.kind).toBe("ephemeral");
    }
  });

  test("fxDirective builds the generic envelope (no per-effect message type)", () => {
    expect(fxDirective("shake")).toEqual({ type: "shake" });
  });

  test("the sent line names the cue and the player count", () => {
    expect(cueSentLine("IMPACT", 2)).toBe("> IMPACT sent to 2 players");
    expect(cueSentLine("GLITCH", 1)).toBe("> GLITCH sent to 1 player");
  });
});

describe("gmDirectives — durable view patches (set vs clear)", () => {
  test("bannerPatch sets the banner in its tone; clearBannerPatch clears it with an explicit null", () => {
    expect(bannerPatch("Hold the line.", "alert")).toEqual({ activeBanner: { text: "Hold the line.", tone: "alert" } });
    expect(clearBannerPatch()).toEqual({ activeBanner: null });
  });

  test("the tone picker offers every banner tone, in the wire's order", () => {
    expect(TONES.map((t) => t.tone)).toEqual([...BANNER_TONES]);
  });
});
