/**
 * Unit tests for the **client effect registry**. Proves the
 * load-bearing design choice: a directive `type` maps to a handler, the standing vs
 * ephemeral channels stay distinct, `viewState` derives the standing directives
 * (so a reconnecting client gets its banner back), and — the point — a NEW effect needs only a
 * `register(...)` call, no protocol change.
 */
import { describe, expect, test } from "bun:test";
import {
  defaultEffectRegistry,
  directivesForViewState,
  register,
  runDirective,
  type EffectContext,
} from "./effectRegistry";

/** A recording effect context. */
function recorder(): EffectContext & { log: string[] } {
  const log: string[] = [];
  return {
    log,
    setBanner: (b) => log.push(`banner:${b ? `${b.text}${b.tone ? `/${b.tone}` : ""}` : "null"}`),
    fireTransient: (effect, payload) => log.push(`fx:${effect}:${JSON.stringify(payload ?? null)}`),
  };
}

describe("effect registry — default effects", () => {
  test("navigate is no longer an effect: the screen pin was removed, so an old directive is ignored", () => {
    const reg = defaultEffectRegistry();
    const ctx = recorder();
    runDirective({ registry: reg, directive: { type: "navigate", payload: { screen: "encounter" } }, ctx });
    expect(ctx.log).toEqual([]);
  });

  test("banner (standing) carries its tone through to the overlay", () => {
    const reg = defaultEffectRegistry();
    const ctx = recorder();
    runDirective({ registry: reg, directive: { type: "banner", payload: { banner: { text: "Breach.", tone: "alert" } } }, ctx });
    expect(ctx.log).toEqual(["banner:Breach./alert"]);
  });

  test("impact (ephemeral) fires the impact transient, and the retired flash is an alias for it", () => {
    const reg = defaultEffectRegistry();
    const ctx = recorder();
    runDirective({ registry: reg, directive: { type: "impact" }, ctx, expectedKind: "ephemeral" });
    runDirective({ registry: reg, directive: { type: "flash" }, ctx, expectedKind: "ephemeral" });
    expect(ctx.log).toEqual(["fx:impact:null", "fx:impact:null"]);
  });

  test("banner (standing) pins text, and clears on null", () => {
    const reg = defaultEffectRegistry();
    const ctx = recorder();
    runDirective({ registry: reg, directive: { type: "banner", payload: { banner: { text: "Hold the line." } } }, ctx });
    runDirective({ registry: reg, directive: { type: "banner", payload: { banner: null } }, ctx });
    expect(ctx.log).toEqual(["banner:Hold the line.", "banner:null"]);
  });

  test("glitch (ephemeral) fires a transient", () => {
    const reg = defaultEffectRegistry();
    const ctx = recorder();
    runDirective({ registry: reg, directive: { type: "glitch" }, ctx });
    expect(ctx.log).toEqual(["fx:glitch:null"]);
  });

  test("full-repair (ephemeral) fires the FULL REPAIR banner with its subtitle", () => {
    const reg = defaultEffectRegistry();
    const ctx = recorder();
    runDirective({ registry: reg, directive: { type: "full-repair", payload: { sub: "SQUAD · 3 PILOTS" } }, ctx, expectedKind: "ephemeral" });
    expect(ctx.log).toEqual(['fx:full-repair:{"sub":"SQUAD · 3 PILOTS"}']);
  });

  test("an unknown directive type is ignored (forward-compatible)", () => {
    const reg = defaultEffectRegistry();
    const ctx = recorder();
    runDirective({ registry: reg, directive: { type: "nonsuch" }, ctx });
    expect(ctx.log).toEqual([]);
  });
});

describe("effect registry — channel guard (standing vs ephemeral stay distinct)", () => {
  test("expectedKind drops a directive delivered on the wrong channel", () => {
    const reg = defaultEffectRegistry();
    const ctx = recorder();
    // glitch is ephemeral — running it as "standing" is dropped.
    runDirective({ registry: reg, directive: { type: "glitch" }, ctx, expectedKind: "standing" });
    // banner is standing — running it as "ephemeral" is dropped.
    runDirective({ registry: reg, directive: { type: "banner", payload: { banner: { text: "x" } } }, ctx, expectedKind: "ephemeral" });
    expect(ctx.log).toEqual([]);
    // Each on its correct channel runs.
    runDirective({ registry: reg, directive: { type: "glitch" }, ctx, expectedKind: "ephemeral" });
    runDirective({ registry: reg, directive: { type: "banner", payload: { banner: { text: "x" } } }, ctx, expectedKind: "standing" });
    expect(ctx.log).toEqual(["fx:glitch:null", "banner:x"]);
  });
});

describe("effect registry — viewState → standing directives (re-shown on reconnect)", () => {
  test("a banner derives a banner directive, tone included", () => {
    const dirs = directivesForViewState({ activeBanner: { text: "Incoming.", tone: "narration" } });
    expect(dirs).toEqual([{ type: "banner", payload: { banner: { text: "Incoming.", tone: "narration" } } }]);
  });

  test("a null banner still emits a (clearing) banner directive", () => {
    const dirs = directivesForViewState({ activeBanner: null });
    expect(dirs).toEqual([{ type: "banner", payload: { banner: null } }]);
  });

  test("applying the derived standing directives re-shows the banner in its tone", () => {
    const reg = defaultEffectRegistry();
    const ctx = recorder();
    for (const d of directivesForViewState({ activeBanner: { text: "Go.", tone: "alert" } })) {
      runDirective({ registry: reg, directive: d, ctx, expectedKind: "standing" });
    }
    expect(ctx.log).toEqual(["banner:Go./alert"]);
  });
});

describe("effect registry — extensibility (a new effect needs no protocol change)", () => {
  test("registering a new ephemeral effect is one call; it fires by type with no wire change", () => {
    const reg = defaultEffectRegistry();
    // THE POINT: a brand-new effect, registered in one line.
    register(reg, "shake", { kind: "ephemeral", run: (payload, ctx) => ctx.fireTransient("shake", payload) });
    const ctx = recorder();
    // It fires through the SAME generic envelope the wire already carries.
    runDirective({ registry: reg, directive: { type: "shake", payload: { intensity: 5 } }, ctx, expectedKind: "ephemeral" });
    expect(ctx.log).toEqual([`fx:shake:${JSON.stringify({ intensity: 5 })}`]);
  });
});
