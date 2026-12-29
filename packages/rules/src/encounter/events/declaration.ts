/**
 * **Declaring spends** (`decisions/0212` items 8 and 9). A declaration's cost is raised beside it,
 * and preventing the action does not refund the cost unless the preventing replacement says so
 * (`Replacement.refund`). RAW's case is Impending Threat's "lose the triggering action/movement".
 *
 * The kind and its settlement only (kernel 4.2): `refereeIntent` opens its declaration without a
 * cost, and `event-engine-costs` moves the real spends (action points, the reaction slot) onto this.
 */
import type { ResolutionLedger } from "../effects/resolutionLedger";
import { emitEvent, type DeclarationCostEvent } from "./gameEvents";
import type { ActionDeclaredEvent, Cause, EventLoop, Happened, Replacement } from "./loop";

export type DeclareArgs = {
  loop: EventLoop;
  /** The action's ledger: the declaration's cost settles there at the action's end. */
  ledger: ResolutionLedger;
  event: ActionDeclaredEvent;
  replacements?: readonly Replacement[];
  /** The declaration's cause. Absent, the running event: the cost's cause too, so the two are siblings. */
  cause?: Cause;
};

/**
 * Raise the declaration's cost, then open the declaration. Returns the declaration, or `undefined`
 * when a replacement prevented it; the cost stands either way, refunded only by a `refund` replacement.
 */
export function declare(args: DeclareArgs): Happened | undefined {
  const { loop, ledger, event, replacements, cause } = args;
  const cost: DeclarationCostEvent = { kind: "declaration", carrier: event.actor, action: event.action };
  ledger.loop ??= loop;
  emitEvent(ledger, cost);
  return loop.open(event, {
    ...(replacements !== undefined ? { replacements } : {}),
    cancelled: (by) => {
      if (by.refund !== true) return;
      const at = ledger.events?.indexOf(cost) ?? -1;
      if (at !== -1) ledger.events![at] = { ...cost, refunded: true };
    },
  }, cause);
}
