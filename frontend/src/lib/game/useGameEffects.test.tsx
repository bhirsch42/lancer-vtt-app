/**
 * Render coverage for {@link DirectiveOverlay} — the browser end of the ephemeral FX
 * channel. The registry tests next door prove a directive reaches `fireTransient`; these
 * prove the thing a player actually *sees* comes out of the resulting overlay state.
 *
 * Driven through `react-dom/server`'s `renderToStaticMarkup`, which needs no DOM realm:
 * `DirectiveOverlay` is a pure function of its props with no hooks or effects, so a static
 * render is sufficient (same call as `ResultCard.test.tsx`, and it keeps this file out of
 * the happy-DOM registrator discipline entirely).
 */
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { DirectiveOverlay, type DirectiveOverlayState } from "./useGameEffects";

/** An overlay state with one transient flashing and no standing banner. */
function fx(effect: string, payload?: unknown): DirectiveOverlayState {
  return { banner: null, transient: { effect, payload } };
}

describe("DirectiveOverlay", () => {
  test.each([
    ["glitch", "lvtt-fx-glitch"],
    ["impact", "lvtt-fx-impact"],
    ["shake", "lvtt-fx-shake"],
  ])("%s mounts its overlay class", (effect, cls) => {
    expect(renderToStaticMarkup(<DirectiveOverlay state={fx(effect)} />)).toContain(cls);
  });

  test("only the flashing effect mounts — the transients never stack", () => {
    const html = renderToStaticMarkup(<DirectiveOverlay state={fx("shake")} />);
    expect(html).not.toContain("lvtt-fx-impact");
  });

  test("an unknown effect name renders nothing (forward-compatible, like the registry)", () => {
    expect(renderToStaticMarkup(<DirectiveOverlay state={fx("nonsuch")} />)).toBe("");
  });

  test("an idle overlay renders nothing at all", () => {
    expect(renderToStaticMarkup(<DirectiveOverlay state={{ banner: null, transient: null }} />)).toBe("");
  });

  test("the glitch carries its SIGNAL // RESYNC line", () => {
    expect(renderToStaticMarkup(<DirectiveOverlay state={fx("glitch")} />)).toContain("SIGNAL // RESYNC");
  });

  test.each([
    ["omninet", "lvtt-banner-omninet"],
    ["alert", "lvtt-banner-alert"],
    ["narration", "lvtt-banner-narration"],
  ] as const)("a %s banner renders its tone", (tone, cls) => {
    const html = renderToStaticMarkup(<DirectiveOverlay state={{ banner: { text: "Hold.", tone }, transient: null }} />);
    expect(html).toContain(cls);
    expect(html).toContain("Hold.");
  });

  test("a banner with no tone (saved before tones) reads as omninet", () => {
    const html = renderToStaticMarkup(<DirectiveOverlay state={{ banner: { text: "Hold." }, transient: null }} />);
    expect(html).toContain("lvtt-banner-omninet");
  });

  test("a transient and a standing banner can be on screen together", () => {
    const html = renderToStaticMarkup(
      <DirectiveOverlay state={{ banner: { text: "HOLD THE LINE." }, transient: { effect: "shake", payload: {} } }} />,
    );
    expect(html).toContain("lvtt-directive-banner");
    expect(html).toContain("lvtt-fx-shake");
  });
});
