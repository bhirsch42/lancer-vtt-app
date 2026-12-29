/**
 * Component-tier proof for the **GM damage band**, `<GmDamageRow>` (the unit sheet's DAMAGE tray) —
 * the half of Phase 2 the pure model (`gmDamage.test.ts`) cannot reach.
 *
 * The model owns the arithmetic and the normalisation; this owns the WIRING, which is where the
 * band's real risks live: does APPLY actually reach `sendIntent` (and not `dispatch`, which would
 * compile fine and silently send a resolution down the command channel), does the AP control
 * genuinely disable for the types that ignore armor, and does a refused send surface rather than
 * looking like success. None of those can be asserted without mounting the component.
 *
 * Follows `RoomInspector.flow.test.tsx`'s registrator idiom verbatim — see its header for why the
 * `isRegistered` ownership guard and the matching `afterAll` unregister are mandatory rather than
 * decorative.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";

const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Combatant } from "@lancer-vtt/domain";
import type { EncounterIntent } from "@lancer-vtt/shared";
import type { Root } from "react-dom/client";

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { GmDamageRow } = await import("./RulingPalette");
const { GameSessionContext } = await import("../game/GameSessionProvider");

/**
 * A minimal authenticated GM session. The palette reads it only for the saved-ruling library
 * (empty here — this file tests the damage band, and the ruling rows have their own coverage),
 * but the component calls `useGameSessionContext()` unconditionally, so the provider is required
 * to mount at all. Shape mirrors `SheetPages.render.test.tsx`'s own `session`.
 */
function fakeSession() {
  return {
    status: "authenticated", reclaiming: false, slotList: null, actorId: "gm",
    selectedPilotId: null, token: "tok", role: "gm", hostKey: null, viewState: null,
    slots: [], tableScene: { kind: "narrative" }, activeEncounterId: null, passwordSet: false,
    savedRulings: [], saveRuling: () => {}, deleteSavedRuling: () => {},
    rejectReason: null, kickReason: null, feed: [], feedBaselineTs: 0, decisions: {},
    postChat: () => {}, selectPilot: () => {}, deselectPilot: () => {}, joinSlot: () => {},
    joinAsGm: () => {}, setTableScene: () => true, defineSlot: () => null,
    setSlotRole: () => {}, removeSlot: () => {}, setRoomPassword: () => {},
    sendFx: () => {}, setView: () => {}, forget: () => {},
  } as never;
}

/** A plain target. Nothing about the band reads the combatant beyond its id and name. */
const TARGET: Combatant = {
  id: "amech",
  kind: "mech",
  name: "Bulwark",
  base: { maxHp: 10, maxHeat: 6, armor: 1, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
  current: { hp: 10, heat: 0 },
  statuses: [],
};

let host: HTMLDivElement;
let root: Root;
let sent: EncounterIntent[];
/** What `sendIntent` returns — flipped to false to exercise the refused-send path. */
let sendAccepts: boolean;

beforeEach(() => {
  sent = [];
  sendAccepts = true;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});

async function mount(): Promise<void> {
  await act(async () => {
    root.render(
      <GameSessionContext.Provider value={fakeSession()}>
      <GmDamageRow
        combatant={TARGET}
        sendIntent={(intent) => {
          if (!sendAccepts) return false;
          sent.push(intent);
          return true;
        }}
      />
      </GameSessionContext.Provider>,
    );
  });
}

function q<T extends HTMLElement>(selector: string): T {
  const el = host.querySelector<T>(selector);
  if (el === null) throw new Error(`the damage band rendered no ${selector}`);
  return el;
}

/** Type into a controlled input the way a real keystroke does — see `TrackBar.emptyInput.test.tsx` for why the prototype setter is required. */
async function type(el: HTMLInputElement, text: string): Promise<void> {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  if (setValue === undefined) throw new Error("no native value setter to drive");
  await act(async () => {
    setValue.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function pickType(value: string): Promise<void> {
  const select = q<HTMLSelectElement>('select[aria-label="damage type"]');
  const setValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
  if (setValue === undefined) throw new Error("no native value setter to drive");
  await act(async () => {
    setValue.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function apply(): Promise<void> {
  await act(async () => q<HTMLButtonElement>(".unit-sheet-damage-apply").click());
}

describe("<GmDamageRow> — the GM damage band", () => {
  test("APPLY sends a request_gm_damage INTENT", async () => {
    // The channel is the point. Sending this as a command would bypass the referee that runs the
    // cascade; `GmDamageRow` takes no `dispatch` at all, so the type rules that out.
    await mount();
    await type(q<HTMLInputElement>('input[aria-label="damage amount"]'), "7");
    await apply();

    expect(sent).toEqual([{ type: "request_gm_damage", target: "amech", amount: 7, damageType: "kinetic" }]);
  });

  test("the amount clears after a send but the TYPE is kept", async () => {
    // A GM adjudicating a hazard hits several units with the same kind of damage in a row.
    // Re-picking the type each time is the friction this band exists to remove; re-using the
    // AMOUNT silently would be the dangerous half of that convenience.
    await mount();
    await pickType("energy");
    await type(q<HTMLInputElement>('input[aria-label="damage amount"]'), "4");
    await apply();

    expect(q<HTMLInputElement>('input[aria-label="damage amount"]').value).toBe("");
    expect(q<HTMLSelectElement>('select[aria-label="damage type"]').value).toBe("energy");
  });

  test("AP rides the intent for a physical type", async () => {
    await mount();
    await act(async () => q<HTMLInputElement>('input[aria-label="armor piercing"]').click());
    await type(q<HTMLInputElement>('input[aria-label="damage amount"]'), "6");
    await apply();

    expect(sent[0]).toEqual({ type: "request_gm_damage", target: "amech", amount: 6, damageType: "kinetic", ap: true });
  });

  test("AP is DISABLED for burn and heat, and never reaches the wire even if it was ticked first", async () => {
    // Ticking AP while on kinetic and then switching to burn is the ordinary way to reach this
    // state, so the guard has to hold on the OUTPUT, not just on the control's enabled-ness.
    await mount();
    await act(async () => q<HTMLInputElement>('input[aria-label="armor piercing"]').click());
    await pickType("burn");

    expect(q<HTMLInputElement>('input[aria-label="armor piercing"]').disabled).toBe(true);
    await type(q<HTMLInputElement>('input[aria-label="damage amount"]'), "3");
    await apply();
    expect("ap" in sent[0]!).toBe(false);
  });

  test("an unparseable amount states the reason and sends NOTHING", async () => {
    await mount();
    await type(q<HTMLInputElement>('input[aria-label="damage amount"]'), "-2");
    await apply();

    expect(sent).toEqual([]);
    expect(host.querySelector(".unit-sheet-ruling-err")?.textContent).toContain("negative");
  });

  test("a REFUSED send surfaces instead of looking like success", async () => {
    // `sendIntent` returns false when the socket is not live. Clearing the field on a refusal
    // would look identical to a successful adjudication and lose the GM's input.
    await mount();
    sendAccepts = false;
    await type(q<HTMLInputElement>('input[aria-label="damage amount"]'), "5");
    await apply();

    expect(sent).toEqual([]);
    expect(host.querySelector(".unit-sheet-ruling-err")?.textContent).toContain("not connected");
    expect(q<HTMLInputElement>('input[aria-label="damage amount"]').value).toBe("5");
  });

  test("the destination hint changes with the type — it is not decoration", async () => {
    await mount();
    const hint = () => host.querySelector(".unit-sheet-damage-hint")?.textContent ?? "";
    const physical = hint();
    await pickType("heat");
    expect(hint()).not.toBe(physical);
    await pickType("burn");
    expect(hint()).not.toBe(physical);
  });
});
