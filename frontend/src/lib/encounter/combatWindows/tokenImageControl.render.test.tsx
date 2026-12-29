/**
 * The GM's Token image control (`projects/token-art.md` Phase 3.2), rendered: Upload posts the
 * picked file and dispatches `set_token_image` with the URL the upload returned; Clear dispatches
 * the clearing command; a rejected type or a failed upload dispatches nothing and shows the reason.
 *
 * Same happy-dom module-load-order discipline as `protocolBadge.render.test.tsx`.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` below and
// `frontend/src/domRealmContainment.pin.test.ts`.
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import type { Combatant, EncounterCommand } from "@lancer-vtt/domain";
import { err, ok, type Result } from "@lancer-vtt/shared";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { TokenImageControl } = await import("./TokenImageControl");

const URL_SET = "/api/uploads/token-images/enc--crate.png?v=1";
const URL_NEW = "/api/uploads/token-images/enc--crate.png?v=2";

let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});

function crate(tokenImage?: string): Combatant {
  return {
    id: "crate",
    kind: "object",
    name: "Crate",
    base: { maxHp: 10, armor: 0, evasion: 5, edef: 5, speed: 0, size: 1, attackBonus: 0, weapons: [], allegiance: "npc" },
    current: { hp: 10 },
    statuses: [],
    ...(tokenImage !== undefined ? { tokenImage } : {}),
  };
}

type Harness = { sent: EncounterCommand[]; uploads: { encounterId: string; combatantId: string; name: string }[] };

function mount(c: Combatant, uploadResult: Result<string, string> = ok(URL_NEW)): Harness {
  const h: Harness = { sent: [], uploads: [] };
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      createElement(TokenImageControl, {
        combatant: c,
        encounterId: "enc",
        actorId: "gm",
        dispatch: (cmd: EncounterCommand) => {
          h.sent.push(cmd);
          return ok(undefined);
        },
        upload: async (args) => {
          h.uploads.push({ encounterId: args.encounterId, combatantId: args.combatantId, name: args.file.name });
          return uploadResult;
        },
      }),
    ),
  );
  return h;
}

function fileInput(): HTMLInputElement {
  const el = host!.querySelector<HTMLInputElement>('input[type="file"]');
  if (!el) throw new Error("no file input rendered");
  return el;
}

function clearButton(): HTMLButtonElement {
  const el = [...host!.querySelectorAll("button")].find((b) => b.textContent === "Clear");
  if (!el) throw new Error("no Clear button rendered");
  return el;
}

async function pick(file: File): Promise<void> {
  const input = fileInput();
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("TokenImageControl", () => {
  test("Upload posts the file for this encounter and unit, then dispatches set_token_image with the returned URL", async () => {
    const h = mount(crate());
    await pick(new File([new Uint8Array([1])], "crate.png", { type: "image/png" }));
    expect(h.uploads).toEqual([{ encounterId: "enc", combatantId: "crate", name: "crate.png" }]);
    expect(h.sent).toEqual([{ type: "set_token_image", actorId: "gm", combatantId: "crate", image: URL_NEW }]);
  });

  test("Clear dispatches the clearing command, and is disabled while nothing is set", () => {
    const unset = mount(crate());
    expect(clearButton().disabled).toBe(true);
    act(() => root!.unmount());
    root = undefined;
    host?.remove();

    const h = mount(crate(URL_SET));
    expect(host!.querySelector(".cw-token-image-preview img")?.getAttribute("src")).toBe(URL_SET);
    expect(clearButton().disabled).toBe(false);
    act(() => clearButton().click());
    expect(h.sent).toEqual([{ type: "set_token_image", actorId: "gm", combatantId: "crate" }]);
    expect(unset.sent).toEqual([]);
  });

  test("an unsupported type is refused before any upload, and a failed upload dispatches nothing", async () => {
    const h = mount(crate(), err("image upload failed: 413"));
    await pick(new File([new Uint8Array([1])], "crate.gif", { type: "image/gif" }));
    expect(h.uploads).toEqual([]);
    expect(host!.querySelector('[role="alert"]')?.textContent).toContain("PNG, JPG, or WEBP");

    await pick(new File([new Uint8Array([1])], "crate.png", { type: "image/png" }));
    expect(h.uploads.length).toBe(1);
    expect(h.sent).toEqual([]);
    expect(host!.querySelector('[role="alert"]')?.textContent).toBe("image upload failed: 413");
  });
});
