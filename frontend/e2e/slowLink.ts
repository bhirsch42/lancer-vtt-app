/**
 * A **simulated slow link** for one server-side websocket connection — the seam behind the
 * harness's `setRosterWelcomeDelay` / `setEncounterWelcomeDelay` / `setGameWelcomeDelay`.
 *
 * Returns a `hold(action)` that runs socket actions (a `send`, a `close`) either immediately or
 * behind ONE shared timer, in order. `delayMs` is read live at the moment the first held action
 * arrives, so a flow can arm the delay mid-connection: while it is 0 and nothing has been held yet,
 * actions pass straight through; the first action seen while it is positive starts a single
 * `delayMs` gate, and that action and every later one on this connection queue behind it.
 *
 * One shared gate rather than a per-frame delay is deliberate: a per-frame timer would serialize
 * into N×delay and could invert order. Queuing `close` through the same gate keeps a
 * `send → close` pair (a `game_kicked` then the close) in order, instead of the close outrunning a
 * held frame.
 *
 * Delaying server-side rather than client-side is also deliberate: `playwright-core@1.49.1` has no
 * `routeWebSocket`, so a ws frame can't be held from the page, and killing a process to force
 * latency is banned here (it has taken out the developer's dev server). The client is untouched
 * and does not know it's being tested.
 */
export function slowLink(delayMs: () => number): (action: () => void) => void {
  let gate: Promise<void> | null = null;
  let queue: Promise<void> = Promise.resolve();
  return (action) => {
    if (gate === null) {
      const ms = delayMs();
      if (ms <= 0) {
        action();
        return;
      }
      gate = new Promise((r) => setTimeout(r, ms));
    }
    queue = queue
      .then(() => gate)
      .then(() => {
        try {
          action();
        } catch {
          /* socket closed while the frame was held — the drop is the point of the seam */
        }
      });
  };
}
