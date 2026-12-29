/**
 * `useFeedHold` at its render seam: a new roll card must never reach a COMMITTED frame while its
 * dice are airborne (`comms-roll-card-one-frame-flash`).
 *
 * The probe renders the feed minus the held ids, exactly as COMMS.app does, and records the DOM in
 * a `useLayoutEffect` — which runs after commit but before the browser paints. So a card seen there
 * is a card that would have painted. A hold computed in a passive effect fails this: the first
 * commit after the entry lands shows it, and only then does the effect withhold it.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see `GmSlots.flow.test.tsx` and
// `frontend/src/domRealmContainment.pin.test.ts`.
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { FeedEntry } from "@lancer-vtt/shared";
import type { Root } from "react-dom/client";

const React = await import("react");
const { act, useLayoutEffect } = React;
const { createRoot } = await import("react-dom/client");
const { useFeedHold } = await import("./useFeedHold");
const { registerResolutionThrow, resetResolutionThrows } = await import("./resolutionThrows");

const BASE = 1000;

function rollCard(id: string, ts: number): FeedEntry {
  return {
    kind: "roll",
    id,
    authorSlotId: "p1",
    ts,
    notation: "1d6",
    groups: [{ sides: 6, draws: [4], kept: [true], sign: 1 }],
    total: 4,
  } as unknown as FeedEntry;
}

function chatLine(id: string, ts: number): FeedEntry {
  return { kind: "chat", id, authorSlotId: "p1", ts, text: "nice shot" } as unknown as FeedEntry;
}

/** Every committed frame's visible entry ids, in commit order. */
let frames: string[][] = [];

function Probe({ feed }: { feed: readonly FeedEntry[] }) {
  const held = useFeedHold(feed, BASE);
  const shown = feed.filter((e) => !held.has(e.id));
  useLayoutEffect(() => {
    frames.push(Array.from(document.querySelectorAll("li")).map((li) => li.id));
  });
  return (
    <ul>
      {shown.map((e) => (
        <li key={e.id} id={e.id} />
      ))}
    </ul>
  );
}

describe("useFeedHold — a held card never paints", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    resetResolutionThrows();
    frames = [];
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    resetResolutionThrows();
  });

  test("a live roll card is absent from every committed frame until its dice settle, then appears", async () => {
    const backfill = [chatLine("c0", BASE - 5)];
    await act(async () => root.render(<Probe feed={backfill} />));
    expect(frames.at(-1)).toEqual(["c0"]);

    frames = [];
    const live = [...backfill, rollCard("r1", BASE + 1), chatLine("c1", BASE + 2)];
    await act(async () => root.render(<Probe feed={live} />));
    // No frame — not even the first one after the entry lands — shows the airborne card, while the
    // chat line beside it is live at once.
    expect(frames.length).toBeGreaterThan(0);
    for (const frame of frames) expect(frame).toEqual(["c0", "c1"]);

    // A re-render over a new feed reference must not re-hold, nor drop, anything.
    await act(async () => root.render(<Probe feed={[...live]} />));
    expect(frames.at(-1)).toEqual(["c0", "c1"]);

    await act(async () => {
      registerResolutionThrow("r1", Promise.resolve());
      await Promise.resolve();
    });
    expect(frames.at(-1)).toEqual(["c0", "r1", "c1"]);

    // Once released it stays released across later renders.
    await act(async () => root.render(<Probe feed={[...live, chatLine("c2", BASE + 3)]} />));
    expect(frames.at(-1)).toEqual(["c0", "r1", "c1", "c2"]);
  });

  test("a backfilled roll card (at or below the baseline) renders in the first frame", async () => {
    await act(async () => root.render(<Probe feed={[rollCard("old", BASE)]} />));
    expect(frames[0]).toEqual(["old"]);
  });
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
