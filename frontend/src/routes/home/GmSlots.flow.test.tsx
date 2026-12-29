/**
 * A component-render test at the USERS page's own boundary (`<GmSlots>`), mirroring
 * `PilotSheetEdit.draftText.test.tsx`'s idiom (`@happy-dom/global-registrator` +
 * `react-dom/client`). `<GmSlots>` reads the app-wide Game session straight from context (like
 * `GmDirectivePanel`), so this feeds a FAKE `GameSession` through the exported
 * `GameSessionContext` rather than the real hook/socket — the wire-level proof that
 * `defineSlot` sends the right `game_command` frame lives in the real-ws
 * `defineSlotEmit.integration.test.ts`; this test is about the window's OWN contract:
 *
 *  (a) typing a name under ADD A SEAT and clicking ADD calls `session.defineSlot` with exactly
 *      the trimmed name (the page's whole responsibility toward the wire) — and nothing
 *      renders optimistically from that click alone;
 *  (b) the list is driven ONLY by `session.slots` — a fresh row shows up the moment the
 *      session's `slots` prop changes (simulating the `game_change` broadcast this
 *      component would receive in the real app), never before. `<GmSlots>` holds no local
 *      slot-list state at all, so there is nothing else that COULD have produced the row;
 *  (c) each seat names the pilot it flies, looked up in the roster by owner;
 *  (d) a seat's controls live behind a tap on its row, and REMOVE… always asks first, warning
 *      when the seat is linked; the viewer's own seat offers no controls at all.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";

/**
 * **Register and unregister in a MATCHED PAIR — see the `afterAll` at the bottom of this file.**
 * This file is the one most other component tests say they copy "verbatim", so the shape here is
 * the shape the suite inherits. Copy the pair, not just the registration.
 *
 * `GlobalRegistrator.register()` is process-global and permanent: it `defineProperty`s happy-DOM's
 * versions of ~every DOM global (`Response`, `Request`, `Headers`, `fetch`, `WebSocket`, …) onto
 * `globalThis`. `scripts/test.ts` spawns ONE `bun test` per shard, so a whole shard shares one
 * process — without the unregister, every file that runs after this one inherits a DOM realm it
 * never asked for.
 *
 * The damage is **cross-realm `Response`, not `WebSocket`.** Tests that re-serve the backend through
 * `Bun.serve` return `new Response(...)` resolved off the global; under happy-DOM that is
 * happy-DOM's `Response` and Bun rejects it as foreign — `error: Expected a Response object, but
 * received 'Response { ... }'`, an error that names the right class, still fails, and points nowhere
 * near this file. That is not hypothetical — it has taken the whole suite red.
 *
 * The `REGISTERED_BY_THIS_FILE` flag is not decoration. `unregister()` restores the property
 * descriptors captured at register time, so an unguarded unregister would tear down a realm an
 * earlier file may still be using. Only the file that registered may unregister.
 *
 * Enforced by `frontend/src/domRealmContainment.pin.test.ts`.
 */
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import type { PilotData, RosterCommand } from "@lancer-vtt/domain";
import type { GameSession, SlotPresence } from "../../lib/game/useGameSession";
import type { Root } from "react-dom/client";

// Deferred: react/react-dom + anything importing them must load AFTER
// GlobalRegistrator.register() runs (react-dom feature-detects `window` at module-load time), so
// these stay dynamic imports below the type-only ones above.
const { act, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { GameSessionContext } = await import("../../lib/game/GameSessionProvider");
const { LocalRosterController } = await import("../../lib/roster/localRosterController");
const { GmSlots } = await import("./GmSlots");

const compendium = loadCoreCompendium();

/** Pilots built through the REAL `applyRoster` reducer, never hand-written JSON. */
function buildPilots(specs: { id: string; owner: string; callsign: string; name: string }[]): Record<string, PilotData> {
  const c = new LocalRosterController(compendium, "gm");
  for (const p of specs) {
    const cmd: RosterCommand = { type: "create_pilot", actorId: "gm", pilotId: p.id, callsign: p.callsign, name: p.name, owner: p.owner };
    const res = c.dispatch(cmd);
    if (!res.ok) throw new Error(`fixture setup failed: ${res.error}`);
  }
  return c.getSnapshot().state.pilots as Record<string, PilotData>;
}

/** A minimal but type-complete fake `GameSession`, GM-authenticated as slot "gm", with no slots yet. */
function fakeSession(
  overrides: Partial<GameSession> & {
    onDefineSlot?: (name: string, role?: string) => void;
    onSetSlotRole?: (slotId: string, role: string) => void;
    onRemoveSlot?: (slotId: string) => void;
    onSetRoomPassword?: (password: string | null) => void;
  },
): GameSession {
  const { onDefineSlot, onSetSlotRole, onRemoveSlot, onSetRoomPassword, ...rest } = overrides;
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
    hostKey: "gm",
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
    defineSlot: (name, role) => {
      onDefineSlot?.(name, role);
      return name;
    },
    setSlotRole: (slotId, role) => {
      onSetSlotRole?.(slotId, role);
      return true;
    },
    removeSlot: (slotId) => {
      onRemoveSlot?.(slotId);
      return true;
    },
    setRoomPassword: (password) => {
      onSetRoomPassword?.(password);
      return true;
    },
    sendFx: () => true,
    setView: () => true,
    forget: () => {},
    ...rest,
  };
}

// The harness re-exposes its own `setSession` so a test can push a fresh `GameSession`
// through the tree — simulating a `game_change` broadcast updating `session.slots` mid-test.
// The same idea as `PilotSheetEdit.draftText.test.tsx`'s reconcile.
let setSessionExternal!: (updater: (s: GameSession) => GameSession) => void;

function Harness({ initial, pilots }: { initial: GameSession; pilots: Record<string, PilotData> }) {
  const [session, setSession] = useState(initial);
  setSessionExternal = setSession;
  return (
    <GameSessionContext.Provider value={session}>
      <GmSlots pilots={pilots} />
    </GameSessionContext.Provider>
  );
}

const you: SlotPresence = { id: "gm", name: "GM", role: "gm", connected: true };
const alice: SlotPresence = { id: "alice", name: "Alice", role: "player", connected: false };
const bob: SlotPresence = { id: "bob", name: "Bob", role: "player", connected: true }; // LINKED
const gm2: SlotPresence = { id: "gm2", name: "Cass", role: "gm", connected: false };

describe("<GmSlots> — the USERS page", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  function mount(initial: GameSession, pilots: Record<string, PilotData> = {}) {
    act(() => {
      root.render(<Harness initial={initial} pilots={pilots} />);
    });
  }

  /** The input a `<label>` with exactly this text names. */
  function labelledInput(text: string): HTMLInputElement {
    const label = Array.from(container.querySelectorAll("label")).find((l) => l.textContent === text);
    const el = label ? (container.querySelector(`[id="${label.htmlFor}"]`) as HTMLInputElement | null) : null;
    if (!el) throw new Error(`input labelled "${text}" not found`);
    return el;
  }

  function typeInto(el: HTMLInputElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function buttonLabelled(label: string): HTMLButtonElement | null {
    return container.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement | null;
  }

  function buttonTexted(text: string): HTMLButtonElement | null {
    return (Array.from(container.querySelectorAll("button")).find((b) => b.textContent === text) as HTMLButtonElement | undefined) ?? null;
  }

  /** A seat's row (its whole block, toggle plus any open controls), by seat name. */
  function seatRow(name: string): HTMLElement | null {
    return (Array.from(container.querySelectorAll(".gms-seat")).find((r) => r.querySelector(".gms-seat-name")?.textContent === name) as HTMLElement | undefined) ?? null;
  }

  /** Tap a seat's row to open its controls. */
  function expand(name: string) {
    const toggle = seatRow(name)?.querySelector(".gms-seat-toggle") as HTMLButtonElement | null;
    if (!toggle) throw new Error(`seat row "${name}" not found`);
    act(() => {
      toggle.click();
    });
  }

  function click(btn: HTMLButtonElement | null) {
    if (!btn) throw new Error("button not found");
    act(() => {
      btn.click();
    });
  }

  // ── define_slot ─────────────────────────────────────────────────────────────────────────
  test("typing a name and clicking ADD calls session.defineSlot with exactly the trimmed name", () => {
    const calls: { name: string; role?: string }[] = [];
    mount(fakeSession({ onDefineSlot: (name, role) => calls.push({ name, role }) }));

    act(() => {
      typeInto(labelledInput("ADD A SEAT"), "  Cass Vantage  ");
    });
    click(buttonLabelled("Add seat"));

    expect(calls).toEqual([{ name: "Cass Vantage", role: undefined }]); // trimmed; role left to the hook's default
    // The input clears after a successful define (so a second name can be typed right away).
    expect(labelledInput("ADD A SEAT").value).toBe("");
  });

  test("a defineSlot local no-op (null return — socket down/unauthenticated) leaves the typed name in the input", () => {
    mount(fakeSession({ defineSlot: () => null }));

    act(() => {
      typeInto(labelledInput("ADD A SEAT"), "Cass Vantage");
    });
    click(buttonLabelled("Add seat"));

    expect(labelledInput("ADD A SEAT").value).toBe("Cass Vantage");
  });

  test("a blank/whitespace-only name never calls defineSlot (the button is disabled)", () => {
    const calls: string[] = [];
    mount(fakeSession({ onDefineSlot: (name) => calls.push(name) }));

    expect(buttonLabelled("Add seat")!.disabled).toBe(true);
    act(() => {
      typeInto(labelledInput("ADD A SEAT"), "   ");
    });
    expect(buttonLabelled("Add seat")!.disabled).toBe(true);
    click(buttonLabelled("Add seat"));
    expect(calls).toHaveLength(0);
  });

  test("the list renders OFF session.slots ONLY — a row appears the moment the broadcast-driven prop changes, never before", () => {
    mount(fakeSession({ slots: [you] }));

    expect(seatRow("Bob")).toBeNull();

    // Clicking ADD fires the emit, but WITHOUT the broadcast coming back, still nothing
    // renders — proving there is no optimistic local list.
    act(() => {
      typeInto(labelledInput("ADD A SEAT"), "Bob");
    });
    click(buttonLabelled("Add seat"));
    expect(seatRow("Bob")).toBeNull();

    // Simulate the `game_change` broadcast landing: session.slots now carries a free "bob".
    act(() => {
      setSessionExternal((s) => ({ ...s, slots: [you, { ...bob, connected: false }] }));
    });
    expect(seatRow("Bob")!.querySelector(".gms-seat-status")!.textContent).toBe("OPEN");

    // A live connection flips the status — again, purely off the prop.
    act(() => {
      setSessionExternal((s) => ({ ...s, slots: [you, bob] }));
    });
    expect(seatRow("Bob")!.querySelector(".gms-seat-status")!.textContent).toBe("LINKED");
  });

  test("the summary counts seats and linked seats off session.slots", () => {
    mount(fakeSession({ slots: [you, alice, bob] }));
    const stats = Array.from(container.querySelectorAll(".gms-users-stat")).map((s) => s.textContent);
    expect(stats).toEqual(["3SEATS", "2LINKED NOW", "OFFROOM LOCK"]);
  });

  test("renders nothing for a non-GM session (the server's isGm gate is the real wall; this is the affordance)", () => {
    mount(fakeSession({ role: "player" }));
    expect(container.querySelector(".gms-users")).toBeNull();
    expect(container.querySelector("input")).toBeNull();
  });

  // ── the pilot each seat flies ───────────────────────────────────────────────────────────
  describe("the pilot line", () => {
    test("each seat names the pilot it owns as CALLSIGN · Name, and NO PILOT YET when it owns none", () => {
      const pilots = buildPilots([
        { id: "p1", owner: "alice", callsign: "Fire Horse", name: "Amelia Earhart" },
        { id: "p2", owner: "gm", callsign: "Warden", name: "Not Bob's" },
      ]);
      mount(fakeSession({ slots: [you, alice, bob] }), pilots);

      expect(seatRow("Alice")!.querySelector(".gms-seat-flies")!.textContent).toBe("FIRE HORSE · Amelia Earhart");
      // Bob owns nothing — the GM's pilot is not his, however it sorts.
      expect(seatRow("Bob")!.querySelector(".gms-seat-flies")!.textContent).toBe("NO PILOT YET");
    });

    test("a seat owning several pilots shows the first by callsign and a +N count", () => {
      const pilots = buildPilots([
        { id: "p1", owner: "alice", callsign: "Zephyr", name: "Zed" },
        { id: "p2", owner: "alice", callsign: "Anvil", name: "" },
      ]);
      mount(fakeSession({ slots: [you, alice] }), pilots);

      expect(seatRow("Alice")!.querySelector(".gms-seat-flies")!.textContent).toBe("ANVIL +1");
    });
  });

  // ── the viewer's own seat ───────────────────────────────────────────────────────────────
  test("your own seat is the GAME MASTER card, marked YOU, with no controls — even with a co-GM present", () => {
    const roleCalls: string[] = [];
    mount(fakeSession({ slots: [you, gm2, alice], onSetSlotRole: (id) => roleCalls.push(id) }));

    const card = container.querySelector(".gms-users-you")!;
    expect(card.textContent).toContain("GM");
    expect(card.textContent).toContain("YOU");
    expect(card.querySelector("button")).toBeNull();
    expect(seatRow("GM")).toBeNull(); // not a tappable seat row
    expect(buttonLabelled("Demote GM to player")).toBeNull();
    expect(buttonLabelled("Remove GM")).toBeNull();
    expect(roleCalls).toHaveLength(0);
  });

  test("a seat's controls are hidden until its row is tapped, and one row is open at a time", () => {
    mount(fakeSession({ slots: [you, alice, bob] }));

    expect(buttonLabelled("Promote Alice to GM")).toBeNull();
    expand("Alice");
    expect(buttonLabelled("Promote Alice to GM")).not.toBeNull();
    expect(seatRow("Alice")!.textContent).toContain("SEAT ID alice");

    expand("Bob");
    expect(buttonLabelled("Promote Alice to GM")).toBeNull();
    expect(buttonLabelled("Promote Bob to GM")).not.toBeNull();

    expand("Bob"); // tapping the open row closes it
    expect(buttonLabelled("Promote Bob to GM")).toBeNull();
  });

  // ── set_slot_role ──────────────────────────────────────────────────────────────────────
  describe("set_slot_role", () => {
    test("a player seat offers MAKE CO-GM, which calls session.setSlotRole(id, \"gm\")", () => {
      const calls: { slotId: string; role: string }[] = [];
      mount(fakeSession({ slots: [you, alice], onSetSlotRole: (slotId, role) => calls.push({ slotId, role }) }));

      expand("Alice");
      expect(buttonLabelled("Demote Alice to player")).toBeNull();
      click(buttonLabelled("Promote Alice to GM"));

      expect(calls).toEqual([{ slotId: "alice", role: "gm" }]);
    });

    test("a co-GM seat that isn't yours sits under GAME MASTER and offers MAKE PLAYER", () => {
      const calls: { slotId: string; role: string }[] = [];
      mount(fakeSession({ slots: [you, gm2], onSetSlotRole: (slotId, role) => calls.push({ slotId, role }) }));

      const gmSection = container.querySelector(".gms-users-you")!.parentElement!;
      expect(gmSection.contains(seatRow("Cass"))).toBe(true);
      expand("Cass");
      click(buttonLabelled("Demote Cass to player"));

      expect(calls).toEqual([{ slotId: "gm2", role: "player" }]);
    });

    test("the room's only GM seat offers no demote or remove (mirrors the reducer's last-GM refusal)", () => {
      // The viewer is signed in on a seat that is not in the list, so gm2 is the only GM seat.
      mount(fakeSession({ actorId: "elsewhere", slots: [gm2, alice] }));

      expand("Cass");
      expect(buttonLabelled("Demote Cass to player")).toBeNull();
      expect(buttonLabelled("Remove Cass")).toBeNull();
      expect(seatRow("Cass")!.textContent).toContain("can't be demoted or removed");

      // A second GM seat un-locks it: mirrors `isOnlyGmSlot`/the reducer's `gmCount <= 1`.
      act(() => {
        setSessionExternal((s) => ({ ...s, slots: [gm2, { ...gm2, id: "gm3", name: "Dee" }, alice] }));
      });
      expect(buttonLabelled("Demote Cass to player")).not.toBeNull();
    });
  });

  // ── remove_slot ────────────────────────────────────────────────────────────────────────
  describe("remove_slot", () => {
    test("REMOVE… on an OPEN seat asks first and does NOT call removeSlot yet; no linked warning", () => {
      const calls: string[] = [];
      mount(fakeSession({ slots: [you, alice], onRemoveSlot: (id) => calls.push(id) }));

      expand("Alice");
      click(buttonLabelled("Remove Alice"));

      expect(calls).toHaveLength(0);
      const confirm = seatRow("Alice")!.querySelector(".gms-seat-confirm")!.textContent!;
      expect(confirm).toContain("Remove Alice's seat?");
      expect(confirm).toContain("Their pilot stays in the roster.");
      expect(confirm).not.toContain("linked");
    });

    test("REMOVE… on a LINKED seat warns that the player will be dropped", () => {
      mount(fakeSession({ slots: [you, bob] }));

      expand("Bob");
      click(buttonLabelled("Remove Bob"));

      expect(seatRow("Bob")!.querySelector(".gms-seat-confirm")!.textContent).toContain("They are linked right now and will be dropped.");
    });

    test("REMOVE SEAT calls session.removeSlot once and closes the row", () => {
      const calls: string[] = [];
      mount(fakeSession({ slots: [you, bob], onRemoveSlot: (id) => calls.push(id) }));

      expand("Bob");
      click(buttonLabelled("Remove Bob"));
      click(buttonLabelled("Confirm remove Bob"));

      expect(calls).toEqual(["bob"]);
      expect(buttonLabelled("Confirm remove Bob")).toBeNull();
      expect(seatRow("Bob")!.querySelector(".gms-seat-controls")).toBeNull();
    });

    test("KEEP calls removeSlot ZERO times and returns to the seat's controls", () => {
      const calls: string[] = [];
      mount(fakeSession({ slots: [you, bob], onRemoveSlot: (id) => calls.push(id) }));

      expand("Bob");
      click(buttonLabelled("Remove Bob"));
      click(buttonLabelled("Cancel remove Bob"));

      expect(calls).toHaveLength(0);
      expect(buttonLabelled("Remove Bob")).not.toBeNull();
    });

    test("a removed row disappears off the BROADCAST (session.slots changing) — never from the click alone", () => {
      mount(fakeSession({ slots: [you, alice] }));

      expand("Alice");
      click(buttonLabelled("Remove Alice"));
      click(buttonLabelled("Confirm remove Alice"));

      // Nothing here updates session.slots, so the row must still be present. Proves GmSlots
      // holds no local "removed" set of its own.
      expect(seatRow("Alice")).not.toBeNull();

      act(() => {
        setSessionExternal((s) => ({ ...s, slots: [you] }));
      });
      expect(seatRow("Alice")).toBeNull();
    });
  });

  // ── game_set_password ─────────────────────────────────────────────────────────────
  describe("room lock", () => {
    test("typing a password and clicking SET calls session.setRoomPassword with exactly the typed value", () => {
      const calls: (string | null)[] = [];
      mount(fakeSession({ onSetRoomPassword: (p) => calls.push(p) }));

      act(() => {
        typeInto(labelledInput("SET A PASSWORD"), "hunter2");
      });
      click(buttonLabelled("Set room password"));

      expect(calls).toEqual(["hunter2"]);
      // The plaintext is never left sitting in the field once sent.
      expect(labelledInput("SET A PASSWORD").value).toBe("");
    });

    test("UNLOCK ROOM calls session.setRoomPassword(null)", () => {
      const calls: (string | null)[] = [];
      mount(fakeSession({ passwordSet: true, onSetRoomPassword: (p) => calls.push(p) }));

      click(buttonTexted("UNLOCK ROOM"));
      expect(calls).toEqual([null]);
    });

    test("UNLOCK ROOM is absent when no password is set", () => {
      mount(fakeSession({ passwordSet: false }));
      expect(buttonTexted("UNLOCK ROOM")).toBeNull();
    });

    test("the lock state renders OFF session.passwordSet ONLY — flips the moment the broadcast-driven prop changes, never before", () => {
      mount(fakeSession({ passwordSet: false }));

      expect(container.textContent).toContain("Unlocked.");
      act(() => {
        typeInto(labelledInput("SET A PASSWORD"), "hunter2");
      });
      click(buttonLabelled("Set room password"));
      // No broadcast yet — still unlocked; there is no optimistic local flip.
      expect(container.textContent).toContain("Unlocked.");

      act(() => {
        setSessionExternal((s) => ({ ...s, passwordSet: true }));
      });
      expect(container.textContent).toContain("Locked. Anyone joining needs the room password");
      expect(labelledInput("CHANGE PASSWORD")).not.toBeNull();
      expect(container.querySelectorAll(".gms-users-stat")[2]!.textContent).toBe("ONROOM LOCK");
    });
  });
});

// Hand the process back as we found it — the other half of the matched pair documented at the top.
// Guarded so only the file that registered tears the realm down.
afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
