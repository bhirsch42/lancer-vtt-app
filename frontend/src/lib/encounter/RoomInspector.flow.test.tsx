/**
 * Component-tier proof for `RoomInspectorBody`'s `isGm` capability gate. `CombatStage.tsx`'s
 * `roomsListening` gate already keeps a player's client from mounting this window at all, but the
 * component taking a capability prop is the *structural* repair, and the only place a cheap,
 * non-browser, permanent guard can attach. Rendering the body directly, off ONE `Room` fixture,
 * both directions, is what keeps that guard from being hollow: same component, same fixture, one
 * prop different.
 *
 * Follows `GmSlots.flow.test.tsx`'s idiom verbatim — `@happy-dom/global-registrator` with the
 * `isRegistered` guard, `IS_REACT_ACT_ENVIRONMENT`, react/react-dom as dynamic imports below the
 * type-only ones (react-dom feature-detects `window` at module-load time, so it must load AFTER
 * `GlobalRegistrator.register()` runs).
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";

/**
 * **This file MUST hand the process back the way it found it — see the `afterAll` below.**
 *
 * `GlobalRegistrator.register()` is process-global and permanent: it `defineProperty`s happy-DOM's
 * versions of ~every DOM global (including `Response`, `Request`, `Headers`, `fetch`, `WebSocket`)
 * onto `globalThis`. `bun test` runs every file of a shard in ONE process (`scripts/test.ts` spawns
 * `bun test <paths>` per shard), so without a matching unregister, every test file that runs AFTER
 * this one inherits a DOM realm it never asked for.
 *
 * That is not hypothetical — it reds the real-ws integration tests, which re-serve the backend
 * through `Bun.serve`, whose handler returns `new Response(...)` resolved off the global. Under
 * happy-DOM that global is happy-DOM's `Response`, and Bun rejects it from a different realm:
 * `error: Expected a Response object, but received 'Response { ... }'` — a message that names the
 * right class and still fails, which is why it reads as nonsense at the failure site.
 *
 * **Do not read a registrator file's apparent safety as design — it is collation.** bun walks files
 * in path order (ASCII, capitals first), so a registrator under `frontend/src/routes/` happens to
 * run after every `frontend/src/lib/` test and its poison lands on files that already wanted a DOM.
 * This file sits under `lib/`, beside the real-ws integration tests, and `RoomInspector` sorts
 * before `remoteEncounter`. Any new real-ws test whose path sorts after a registrator breaks the
 * same way, with a failure pointing nowhere near the cause. Containment here — not relocation — is
 * the fix.
 */
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Room } from "@lancer-vtt/domain";
import type { EncounterDispatch } from "./StatusEditor";
import type { Root } from "react-dom/client";

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { RoomInspectorBody } = await import("./CombatWindows");

// Two rects so the per-rect ✕ assertion (one row isn't enough to distinguish "gated" from
// "no per-rect UI at all") is non-trivial.
const ROOM: Room = {
  id: "room-1",
  name: "Cargo Bay",
  rects: [
    { x: 8, y: 8, w: 2, h: 2 },
    { x: 10, y: 8, w: 1, h: 1 },
  ],
};

const noopDispatch: EncounterDispatch = () => ({ ok: true, value: undefined });

describe("<RoomInspectorBody> — isGm capability gate (gm-only-affordance-leaks 1.4)", () => {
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

  function mount(isGm: boolean) {
    act(() => {
      root.render(
        <RoomInspectorBody room={ROOM} actorId="gm" disabled={false} dispatch={noopDispatch} isGm={isGm} />,
      );
    });
  }

  test("isGm={false} — no rename field, no per-rect ✕, no Delete room, but the identity block stays", () => {
    mount(false);

    expect(container.querySelector('input')).toBeNull(); // the rename NameField's only input
    expect(container.querySelector(".npc-ctl-rect-x")).toBeNull();
    expect(container.querySelectorAll(".npc-ctl-rect-x")).toHaveLength(0);
    expect(container.querySelector(".npc-ctl-edit-actions")).toBeNull();
    expect(Array.from(container.querySelectorAll("button")).some((b) => b.textContent?.trim() === "Delete room")).toBe(
      false,
    );

    // The positive half is what makes this negative mean something — assert the identity text
    // (room name + `room · N□ · M m³`) is present in BOTH directions, so the negative isn't
    // satisfied by a component that rendered nothing at all.
    expect(container.textContent).toContain("Cargo Bay");
    expect(container.textContent).toContain("room · 5□"); // 2x2 + 1x1 = 5 floor cells
  });

  test("isGm={true} — rename field, both per-rect ✕ buttons, and Delete room are all present", () => {
    mount(true);

    expect(container.querySelector('input')).not.toBeNull(); // the rename NameField
    expect(container.querySelectorAll(".npc-ctl-rect-x")).toHaveLength(2); // one per rect
    expect(container.querySelector(".npc-ctl-edit-actions")).not.toBeNull();
    expect(Array.from(container.querySelectorAll("button")).some((b) => b.textContent?.trim() === "Delete room")).toBe(
      true,
    );

    // Same identity text as the negative case — same fixture, only isGm differs.
    expect(container.textContent).toContain("Cargo Bay");
    expect(container.textContent).toContain("room · 5□");
  });
});

// Hand the process back as we found it. `unregister()` restores the property DESCRIPTORS captured
// at register time (and deletes the ones that did not previously exist), so `Response`/`fetch`/
// `WebSocket` return to Bun's natives for every file that runs after this one. Guarded on
// REGISTERED_BY_THIS_FILE so that if some earlier file owns the DOM realm, we never tear down a
// window it is still using — only the registrar unregisters.
afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
