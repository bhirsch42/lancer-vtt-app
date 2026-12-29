/**
 * The track events and the boundary (`event-engine-cascades` 2.1, C1, C2), pinned on the loop: an
 * event's steps fold as it lands, its core rules run at once, and every other listener runs at the
 * boundary, in event order, caused by its own event.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState, type ResolvedStep } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../../dice";
import { SEED_OVERLAY } from "../effects";
import { createEventLoop, type KernelEvent } from "./loop";
import { raiseTrackEvent, scratchTarget, type CascadeContext } from "./trackEvents";

const mech: Combatant = {
  id: "M",
  kind: "mech",
  name: "M",
  base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, maxStructure: 4, maxStress: 4, allegiance: "pc" },
  current: { hp: 20, heat: 0, structure: 4, stress: 4 },
  statuses: [],
};

function context(): CascadeContext {
  const state: EncounterState = unwrap(applyEncounter(emptyEncounter("enc", "A"), { type: "add_combatant", actorId: "gm", combatant: mech })).state;
  return { state, targetId: "M", overlay: SEED_OVERLAY, dice: scriptedDiceSource([]), loop: createEventLoop({ dice: scriptedDiceSource([]) }), turnOrdinal: 0 };
}

const kind = (e: KernelEvent) => (e.kind === "family" ? e.family : e.kind);
const lose = (): ResolvedStep => ({ op: "structure_delta", target: "M", delta: -1 });

describe("track events fold as they land; core rules run at once", () => {
  test("each event's steps land on the record and the scratch, so the next reads the track it left", () => {
    const ctx = context();
    const steps: ResolvedStep[] = [];
    const seen: number[] = [];
    for (const remaining of [3, 2]) {
      raiseTrackEvent({ ctx, event: { kind: "structure_lost", combatant: "M", remaining }, grounds: [lose()], steps, core: () => seen.push(scratchTarget(ctx).current.structure!) });
    }
    expect(seen).toEqual([3, 2]);
    expect(steps).toHaveLength(2);
    // The base itself is untouched: only its scratch moved.
    expect(ctx.state.combatants.M!.current.structure).toBe(4);
  });
});

describe("the boundary delivers the other listeners after the landing, in event order", () => {
  test("listeners run after land returns, each caused by its own event; a raise inside one descends from it", () => {
    const ctx = context();
    const steps: ResolvedStep[] = [];
    const order: string[] = [];
    ctx.loop.boundary(() => {
      for (const remaining of [3, 2]) {
        raiseTrackEvent({
          ctx,
          event: { kind: "structure_lost", combatant: "M", remaining },
          grounds: [lose()],
          steps,
          core: () => order.push(`core ${remaining}`),
          listeners: () => {
            order.push(`listener ${remaining}`);
            ctx.loop.raise({ kind: "family", family: "track_damage", subject: "M" }, { trigger: () => undefined });
          },
        });
      }
      order.push("landed");
    });
    expect(order).toEqual(["core 3", "core 2", "landed", "listener 3", "listener 2"]);
    expect(ctx.loop.log.map((h) => [h.id, kind(h.event), h.cause])).toEqual([
      ["e0", "structure_lost", null],
      ["e1", "structure_lost", null],
      ["e2", "track_damage", { event: "e0" }],
      ["e3", "track_damage", { event: "e1" }],
    ]);
  });

  test("a boundary opened inside another joins it: the outermost delivers", () => {
    const ctx = context();
    const order: string[] = [];
    ctx.loop.boundary(() => {
      ctx.loop.boundary(() => raiseTrackEvent({ ctx, event: { kind: "heat_cleared", combatant: "M" }, steps: [], listeners: () => order.push("listener") }));
      order.push("inner done");
    });
    expect(order).toEqual(["inner done", "listener"]);
  });

  test("a listener that defers more queues it behind the rest", () => {
    const ctx = context();
    const order: string[] = [];
    ctx.loop.boundary(() => {
      raiseTrackEvent({ ctx, event: { kind: "heat_exceeded", combatant: "M" }, steps: [], listeners: () => {
        order.push("a");
        raiseTrackEvent({ ctx, event: { kind: "heat_cleared", combatant: "M" }, steps: [], listeners: () => order.push("c") });
      } });
      raiseTrackEvent({ ctx, event: { kind: "heat_cleared", combatant: "M" }, steps: [], listeners: () => order.push("b") });
    });
    expect(order).toEqual(["a", "b", "c"]);
  });

  test("with no boundary open, a listener runs at once, caused by its event", () => {
    const ctx = context();
    raiseTrackEvent({ ctx, event: { kind: "destroyed", combatant: "M" }, steps: [], listeners: () => ctx.loop.raise({ kind: "family", family: "destruction", subject: "M" }, { trigger: () => undefined }) });
    expect(ctx.loop.log.map((h) => h.cause)).toEqual([null, { event: "e0" }]);
  });

  test("a halt inside a delivery escapes the boundary and drops its queue; the re-run from the top delivers afresh", () => {
    const run = (halt: boolean) => {
      const ctx = context();
      const order: string[] = [];
      const go = () =>
        ctx.loop.boundary(() => {
          raiseTrackEvent({ ctx, event: { kind: "stress_lost", combatant: "M", remaining: 3 }, steps: [], listeners: () => {
            order.push("first");
            if (halt) throw new Error("needs a decision");
          } });
          raiseTrackEvent({ ctx, event: { kind: "stress_lost", combatant: "M", remaining: 2 }, steps: [], listeners: () => order.push("second") });
        });
      return { ctx, order, go };
    };
    const halted = run(true);
    expect(halted.go).toThrow("needs a decision");
    expect(halted.order).toEqual(["first"]);
    // Nothing stale is left queued on the loop: a later boundary delivers only its own.
    const after: string[] = [];
    halted.ctx.loop.boundary(() => raiseTrackEvent({ ctx: halted.ctx, event: { kind: "heat_cleared", combatant: "M" }, steps: [], listeners: () => after.push("own") }));
    expect(after).toEqual(["own"]);
    const rerun = run(false);
    rerun.go();
    expect(rerun.order).toEqual(["first", "second"]);
  });
});
