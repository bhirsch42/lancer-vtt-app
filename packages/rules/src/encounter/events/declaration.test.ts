/**
 * Declaring spends (kernel 4.2, `decisions/0212` item 9): the declaration's cost is raised beside it
 * and settles even when a replacement prevents the action, unless the replacement refunds it.
 */
import { describe, expect, test } from "bun:test";
import { scriptedDiceSource } from "../../dice";
import { createResolutionLedger } from "../effects/resolutionLedger";
import { declare } from "./declaration";
import { settleEvents } from "./gameEvents";
import { createEventLoop, type ActionDeclaredEvent, type Replacement } from "./loop";

const BRACE: ActionDeclaredEvent = { kind: "action_declared", actor: "B", action: "brace", isReaction: true, targets: [] };
const cancel = (refund: boolean): Replacement => ({ id: "cancel_their_brace", replace: () => null, ...(refund ? { refund: true as const } : {}) });

function run(replacements?: Replacement[]) {
  const loop = createEventLoop({ dice: scriptedDiceSource([]) });
  const ledger = createResolutionLedger("settles");
  const declared = declare({ loop, ledger, event: BRACE, ...(replacements !== undefined ? { replacements } : {}) });
  return { loop, declared, settled: settleEvents(ledger) };
}

describe("declaring spends", () => {
  test("a declaration that lands: it is open, and its cost settles beside it", () => {
    const { loop, declared, settled } = run();
    expect(declared?.event).toEqual(BRACE);
    expect(loop.current()).toBe(declared);
    expect(settled.declarations).toEqual([{ carrier: "B", action: "brace", refunded: false }]);
    expect(loop.log.map((h) => [h.event.kind, h.cause])).toEqual([["cost", null], ["action_declared", null]]);
  });

  test("a prevented declaration still pays: the action never happens, the cost settles", () => {
    const { loop, declared, settled } = run([cancel(false)]);
    expect(declared).toBeUndefined();
    expect(loop.log.map((h) => h.event.kind)).toEqual(["cost"]);
    expect(settled.declarations).toEqual([{ carrier: "B", action: "brace", refunded: false }]);
  });

  test("refund: true waives it", () => {
    const { declared, settled } = run([cancel(true)]);
    expect(declared).toBeUndefined();
    expect(settled.declarations).toEqual([{ carrier: "B", action: "brace", refunded: true }]);
  });
});
