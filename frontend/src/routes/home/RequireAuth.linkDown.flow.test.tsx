/**
 * `RequireAuth` keeps its children mounted through a transport drop, and hosts the one app-wide
 * link pill (`connection-grace` 1.2 and 1.4).
 *
 * A wifi blip used to unmount every guarded route behind the full-screen "Relinking to the
 * omninet…" card, destroying the desktop's windows and drafts and COMBAT.app's Pixi renderer.
 * The session now reports that case as `linkDown`, and the gate renders its children through it.
 * The pin is a mount counter in the child: an implementation that re-renders the child after a
 * remount would still show the right text, so the text alone proves nothing.
 *
 * Lives under `routes/home/` for the happy-DOM containment reason every component test here
 * carries (`GmSlots.flow.test.tsx`'s header).
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` at the bottom of this file, and
// `frontend/src/domRealmContainment.pin.test.ts` for the pin that enforces it.
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import type { GameSession } from "../../lib/game/useGameSession";

// Deferred: react-dom feature-detects `window` at module-load time.
const { act, useEffect } = await import("react");
const { createRoot } = await import("react-dom/client");
const { GameSessionContext } = await import("../../lib/game/GameSessionProvider");
const { RequireAuth } = await import("../../lib/game/RequireAuth");
const { useLinkReport, LINK_PILL_DELAY_MS } = await import("../../lib/linkHealth");

function session(over: Partial<GameSession>): GameSession {
  return {
    status: "authenticated",
    reclaiming: false,
    linkDown: false,
    linkStale: false,
    reconnect: () => {},
    slotList: null,
    actorId: "gm",
    selectedPilotId: null,
    token: "tok",
    role: "gm",
    hostKey: null,
    viewState: null,
    slots: [],
    playerBanner: null,
    tableScene: { kind: "narrative" },
    activeEncounterId: null,
    backdrop: null,
    passwordSet: false,
    savedRulings: [],
    saveRuling: () => true,
    deleteSavedRuling: () => true,
    rejectReason: null,
    kickReason: null,
    feed: [],
    feedBaselineTs: 0,
    decisions: {},
    dismissDecision: () => {},
    postChat: () => true,
    selectPilot: () => {},
    deselectPilot: () => {},
    joinSlot: () => {},
    joinAsGm: () => {},
    setTableScene: () => true,
    setBackdrop: () => true,
    defineSlot: () => null,
    setSlotRole: () => true,
    removeSlot: () => true,
    setRoomPassword: () => true,
    sendFx: () => true,
    setView: () => true,
    forget: () => {},
    ...over,
  };
}

/** What a transport drop of a welcomed session looks like to the gate (`useGameSession`'s onclose). */
const DROPPED: Partial<GameSession> = { status: "connecting", reclaiming: true, linkDown: true };

let mounts = 0;
function Surface({ room }: { room?: { down: boolean; lost: boolean; reconnect: () => void } }) {
  useEffect(() => {
    mounts += 1;
  }, []);
  useLinkReport(room?.down ?? false, room?.lost ?? false, room?.reconnect ?? (() => {}));
  return <div className="surface">the board</div>;
}

describe("RequireAuth through a transport drop (connection-grace 1.2/1.4)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    mounts = 0;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  const render = async (s: GameSession, room?: Parameters<typeof Surface>[0]["room"]) => {
    await act(async () => {
      root.render(
        <GameSessionContext.Provider value={s}>
          <RequireAuth>
            <Surface room={room} />
          </RequireAuth>
        </GameSessionContext.Provider>,
      );
    });
  };

  test("a drop keeps the children mounted — same instance, no boot card", async () => {
    await render(session({}));
    expect(container.querySelector(".surface")).not.toBeNull();
    expect(mounts).toBe(1);

    await render(session(DROPPED));
    expect(container.querySelector(".surface")?.textContent).toBe("the board");
    expect(container.querySelector("[class^='gms-boot']")).toBeNull();
    // ── The core assertion: never remounted across the drop. ──
    expect(mounts).toBe(1);

    await render(session({}));
    expect(mounts).toBe(1);
  });

  test("a first-load reclaim (never welcomed) still holds instead of rendering children", async () => {
    await render(session({ status: "connecting", reclaiming: true, actorId: null, token: null, role: null }));
    expect(container.querySelector(".surface")).toBeNull();
  });

  test("the pill shows RELINKING… only after the delay, and not at all while every socket is up", async () => {
    await render(session({}));
    expect(container.querySelector(".lvtt-link-pill")).toBeNull();

    await render(session(DROPPED));
    expect(container.querySelector(".lvtt-link-pill")).toBeNull(); // a sub-second blip shows nothing
    await act(async () => {
      await new Promise((r) => setTimeout(r, LINK_PILL_DELAY_MS + 100));
    });
    expect(container.querySelector(".lvtt-link-pill")?.textContent).toContain("RELINKING…");

    await render(session({}));
    expect(container.querySelector(".lvtt-link-pill")).toBeNull();
  });

  test("any socket's spent budget escalates; RELINK NOW revives the session and every DOWN room only", async () => {
    let sessionRevived = 0;
    let roomRevived = 0;
    await render(session({ ...DROPPED, linkStale: false, reconnect: () => (sessionRevived += 1) }), {
      down: true,
      lost: true,
      reconnect: () => (roomRevived += 1),
    });
    const pill = container.querySelector(".lvtt-link-pill--lost");
    expect(pill?.textContent).toContain("STILL RELINKING");
    expect(pill?.textContent).not.toMatch(/reload/i);

    await act(async () => {
      (container.querySelector(".lvtt-relink-btn") as HTMLButtonElement).click();
    });
    expect(sessionRevived).toBe(1);
    expect(roomRevived).toBe(1);

    // A room that is up is not torn down by the press.
    await render(session({ ...DROPPED, linkStale: true, reconnect: () => (sessionRevived += 1) }), {
      down: false,
      lost: false,
      reconnect: () => (roomRevived += 1),
    });
    await act(async () => {
      (container.querySelector(".lvtt-relink-btn") as HTMLButtonElement).click();
    });
    expect(sessionRevived).toBe(2);
    expect(roomRevived).toBe(1);
  });
});

// The other half of the matched pair.
afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
