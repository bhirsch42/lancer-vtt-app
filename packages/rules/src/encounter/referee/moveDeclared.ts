/**
 * **`move_declared`** (`event-engine-lifecycle` 5.1, D1): a declared move is raised into the call's
 * event loop before anything moves, and the movement interrupts fire on it (`decisions/0212` item
 * 3: an interrupt that resolves "before it resolves" fires on the declaration). The interrupts are
 * the checkpoint consumers' compiled offers (`../checkpointRegistry.ts`), consulted in their fixed
 * order with their prompt ids unchanged; an unanswered one halts the whole call.
 */
import { gatherMoveCheckpoint, type MoveCheckpointConsumer, type MoveCheckpointContext } from "../checkpointRegistry";
import type { EventLoop } from "../events/loop";

/** Raise `move_declared` for `checkpoint.declaredMove` into `loop`, its interrupts gathered from `consumers`. */
export function raiseMoveDeclared(loop: EventLoop, args: { checkpoint: MoveCheckpointContext; consumers: readonly MoveCheckpointConsumer[] | undefined }): void {
  const { checkpoint, consumers } = args;
  const { moverId, from, to, path, voluntary } = checkpoint.declaredMove;
  loop.raise(
    { kind: "move_declared", mover: moverId, from, to, ...(path !== undefined ? { path } : {}), voluntary: voluntary !== false },
    { trigger: () => gatherMoveCheckpoint(checkpoint, consumers) },
  );
}
