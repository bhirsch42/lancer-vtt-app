/**
 * The drag eraser's live erase (`useDrawGestures`): strokes the drag passes over leave this viewer's
 * board before the release, and the release still sends ONE batch, so the drag undoes as one step.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, expect, test } from "bun:test";
import type { Annotation, AnnotationId, EncounterCommand } from "@lancer-vtt/domain";
import { ok } from "@lancer-vtt/shared";
import type { Root } from "react-dom/client";
import type { DrawGestures } from "./useDrawGestures";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useDrawGestures, visibleAnnotations } = await import("./useDrawGestures");

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
});
afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});

const line = (id: string, x: number, authorSlotId = "gm"): Annotation => ({ id, kind: "polyline", points: [{ x, y: 0 }, { x, y: 100 }], color: "green", authorSlotId });

function mount(annotations: Record<AnnotationId, Annotation>) {
  const sent: EncounterCommand[] = [];
  const live: { g: DrawGestures | null } = { g: null };
  function Harness() {
    live.g = useDrawGestures({
      drawColor: "green",
      actorId: "gm",
      isGm: true,
      annotations,
      dispatch: (c) => {
        sent.push(c);
        return ok(undefined);
      },
    });
    return null;
  }
  root = createRoot(document.createElement("div"));
  act(() => root!.render(createElement(Harness)));
  const shown = () => Object.keys(visibleAnnotations(annotations, live.g!.erasingIds)).sort();
  return { live, sent, shown };
}

test("a stroke under the eraser's path leaves the board mid-drag, before any command is sent", () => {
  const { live, sent, shown } = mount({ a: line("a", 50), b: line("b", 150), c: line("c", 400) });
  act(() => live.g!.openEraser({ x: 0, y: 50 }));
  expect(shown()).toEqual(["a", "b", "c"]);
  act(() => live.g!.sampleEraser({ x: 100, y: 50 })); // crosses a
  expect(shown()).toEqual(["b", "c"]);
  act(() => live.g!.sampleEraser({ x: 200, y: 50 })); // crosses b
  expect(shown()).toEqual(["c"]);
  expect(sent).toEqual([]);

  act(() => live.g!.finishEraser());
  expect(sent).toHaveLength(1);
  const batch = sent[0]!;
  expect(batch.type).toBe("batch");
  expect(new Set((batch as { commands: { annotationId: string }[] }).commands.map((c) => c.annotationId))).toEqual(new Set(["a", "b"]));
  expect(live.g!.erasingIds.size).toBe(0);
});

test("an abandoned drag (Esc) sends nothing and brings the strokes back", () => {
  const { live, sent, shown } = mount({ a: line("a", 50) });
  act(() => live.g!.openEraser({ x: 0, y: 50 }));
  act(() => live.g!.sampleEraser({ x: 100, y: 50 }));
  expect(shown()).toEqual([]);
  act(() => live.g!.dropEraser());
  expect(shown()).toEqual(["a"]);
  act(() => live.g!.finishEraser());
  expect(sent).toEqual([]);
});
