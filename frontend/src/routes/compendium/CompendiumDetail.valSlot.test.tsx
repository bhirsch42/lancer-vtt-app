/**
 * The `{VAL}` value slot's **reachability** proof — `valSlot.test.ts` proves the splitter, this
 * proves the real record sheet actually reaches it with real `@massif/lancer-data` tag records.
 * Drives `<CompendiumRecordReader>` (the same component the editor's ＋ add pickers mount) through
 * happy-dom, mirroring the harness discipline of `CompendiumDetail.ammo.test.tsx`.
 *
 * What this pins: a tag *definition* has no value to bind, so the upstream placeholder reaches the
 * screen — `Threat {VAL}` in the heading, `within {VAL} spaces` in the body — and must arrive
 * **marked up as a slot token** rather than as bare, unstyled prose. The literal `{VAL}` text is
 * the wanted outcome, so the thing to assert is that it is **wrapped**, never that it is absent.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// `bun test` runs every matched file in ONE process — a sibling file may already have registered.
// Register/unregister in a MATCHED PAIR — see the `afterAll` at the bottom of this file.
// `register()` is process-global and permanent, and a whole `bun test` shard is ONE process, so an
// unpaired registration hands happy-DOM's `Response`/`fetch`/`WebSocket` to every file that runs
// after this one — which reds any test that re-serves the backend through `Bun.serve`.
// `GmSlots.flow.test.tsx`'s header carries the full mechanism; the pin that enforces the pair is
// `frontend/src/domRealmContainment.pin.test.ts`.
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import type { Root } from "react-dom/client";
import { CompendiumSource, type Ref } from "./compendiumData";
import { VAL_SLOT_CLASS, VAL_SLOT_TEXT } from "./valSlot";

// Deferred `import()`s — these must be evaluated AFTER `GlobalRegistrator.register()` above.
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { CompendiumRecordReader } = await import("./CompendiumDetail");

const source = new CompendiumSource(loadCoreCompendium());

describe("the record sheet's unbound `{VAL}` slots", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  const render = (item: Ref) => act(() => root.render(<CompendiumRecordReader source={source} item={item} />));

  test("every `{VAL}` on Threat's sheet is wrapped — none of them arrives as bare prose", () => {
    render({ type: "tag", id: "tg_threat" });
    const text = host.textContent ?? "";
    expect(text).toContain("Overwatch attacks within");
    // heading + the two occurrences in the description — three slots on this one sheet.
    const slots = [...host.querySelectorAll(`.${VAL_SLOT_CLASS}`)];
    expect(slots).toHaveLength(3);
    // The load-bearing assertion, and the reason it counts rather than just checking presence: the
    // sheet must hold exactly as many `{VAL}` occurrences as it holds wrapped tokens. A placeholder
    // that reached the screen *outside* a token would make these two numbers differ.
    expect(text.match(/\{VAL\}/g) ?? []).toHaveLength(slots.length);
    for (const slot of slots) expect(slot.textContent).toBe("{VAL}");
  });

  test("the heading's placeholder becomes a slot chip, not stripped text", () => {
    render({ type: "tag", id: "tg_threat" });
    // The header is the sheet's first big name read; assert the chip is INSIDE it, not merely
    // somewhere on the page (the body prose has its own).
    const heading = [...host.querySelectorAll("div")].find((el) => el.textContent?.startsWith("Threat"));
    expect(heading?.querySelector(`.${VAL_SLOT_CLASS}`)?.textContent).toBe(VAL_SLOT_TEXT);
  });

  test("a LEADING placeholder works too — `{VAL}/Turn` keeps its trailing text", () => {
    render({ type: "tag", id: "tg_turn" });
    expect(host.textContent ?? "").toContain("{VAL}/Turn");
    const slots = [...host.querySelectorAll(`.${VAL_SLOT_CLASS}`)];
    expect(slots.length).toBeGreaterThan(0);
    for (const slot of slots) expect(slot.textContent).toBe(VAL_SLOT_TEXT);
  });

  test("a tag with no placeholder gets no chip at all — the treatment is conditional", () => {
    render({ type: "tag", id: "tg_smart" });
    expect(host.querySelectorAll(`.${VAL_SLOT_CLASS}`)).toHaveLength(0);
  });

  test("a BOUND tag instance still shows its real number — `tagLabel`, not a slot", () => {
    // The existing substitution path is untouched: the War Pike carries `tg_knockback` with
    // `val: 1`, so its TAGS row reads "Knockback 1". The slot is the unbound case only.
    render({ type: "weapon", id: "mw_war_pike" });
    const text = host.textContent ?? "";
    expect(text).not.toContain("{VAL}");
    expect(text).toContain("Knockback 1");
    expect(host.querySelectorAll(`.${VAL_SLOT_CLASS}`)).toHaveLength(0);
  });
});

// The other half of the matched pair — guarded so only the file that registered tears the realm
// down, never one an earlier file is still using.
afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
