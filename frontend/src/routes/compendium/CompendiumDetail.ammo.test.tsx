/**
 * The AMMUNITION block's render proof — drives the REAL `<CompendiumRecordReader>` (the same
 * component the MECH sheet's ＋ INSTALL SYSTEM picker mounts) through happy-dom against the REAL
 * core compendium, mirroring the DOM-registration + `act`/`createRoot` discipline of the
 * `MechSheetEdit.*.test.tsx` harnesses.
 *
 * The view-model test in `compendiumData.test.ts` proves `buildDetail` carries `ammo[]`; this
 * proves the sheet actually SHOWS it. An Ammo Case's effect string ends by pointing at a list
 * ("…one of the following effects…at the listed cost"), so without the block the record renders
 * a pointer with nothing behind it.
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

// Deferred `import()`s — these must be evaluated AFTER `GlobalRegistrator.register()` above.
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { CompendiumRecordReader } = await import("./CompendiumDetail");

const source = new CompendiumSource(loadCoreCompendium());

describe("the record sheet's AMMUNITION block", () => {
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

  test("Ammo Case I renders every ammo option its effect string promises, with charge costs", () => {
    render({ type: "system", id: "ms_walking_armory_1" });
    const text = host.textContent ?? "";
    expect(text).toContain("one of the following effects");
    expect(text).toContain("AMMUNITION");
    for (const name of ["Thumper", "Shock", "Mag"]) expect(text).toContain(name);
    expect(text).toContain("The attack gains Knockback 1"); // Thumper's rules prose, not just its name
    expect(text).toContain("1 CHARGE");
  });

  test("Ammo Case II pluralizes the 2-charge options' cost chip", () => {
    render({ type: "system", id: "ms_walking_armory_2" });
    const text = host.textContent ?? "";
    expect(text).toContain("Sabot");
    expect(text).toContain("2 CHARGES");
  });

  test("a system with no ammo renders no AMMUNITION block at all", () => {
    render({ type: "system", id: "ms_stuncrown" });
    expect(host.textContent ?? "").not.toContain("AMMUNITION");
  });
});

// The other half of the matched pair — guarded so only the file that registered tears the realm
// down, never one an earlier file is still using.
afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
