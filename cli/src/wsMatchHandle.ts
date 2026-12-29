/**
 * `WsMatchHandle` — the **thinnest possible ws wrapper** implementing `@lancer-vtt/ai`'s
 * transport-agnostic `MatchHandle` seam (`packages/ai/src/matchHandle.ts`). This is the ONLY
 * ws-concrete piece of that seam — the policy loop (`autoplayActivation`) is written once,
 * entirely against the abstraction, in `packages/ai`.
 *
 * Wraps `runEncounterOnce` directly (the same primitive `vSuggest`'s read step and every
 * mutating verb's `drive()` ultimately call) — one short-lived ws round trip per `submit()`/
 * `getState()`, exactly like every other `lvtt encounter` verb. Deliberately does NOT go
 * through `drive()`: `drive()` is CLI-report shaping (prints, picks an `EXIT` code), and a
 * policy loop wants the halt as data, not as a process outcome. `drive()` is honest about a
 * prompt now (it returns `EXIT.needsDecision`), but reading `res.prompt`/`res.rejection` as
 * plain fields is still the right seam here: this handle never touches a process exit code at
 * all, and it must answer prompts in-loop rather than surface them.
 */
import type { EncounterCommand } from "@lancer-vtt/domain";
import type { MatchHandle, MatchObservation, MatchOp } from "@lancer-vtt/ai";
import { runEncounterOnce, type EncounterDrive } from "./encounter-session";

export type WsMatchHandleArgs = {
  url: string;
  encounterId: string;
  /** The attribution identity this handle's socket binds as (the CLI's verified GM slot id). */
  actorId: string;
  /** The reclaim token presented on each `encounter_join`. */
  token: string;
};

function toDrive(op: MatchOp): EncounterDrive {
  return op.kind === "intent" ? { type: "intent", intent: op.intent } : (op.command as EncounterCommand);
}

export class WsMatchHandle implements MatchHandle {
  private readonly args: WsMatchHandleArgs;

  constructor(args: WsMatchHandleArgs) {
    this.args = args;
  }

  get actorId(): string {
    return this.args.actorId;
  }

  async getState(): ReturnType<MatchHandle["getState"]> {
    const res = await runEncounterOnce({ url: this.args.url, encounterId: this.args.encounterId, build: null, actorId: this.args.actorId, token: this.args.token });
    return res.state;
  }

  async submit(op: MatchOp): Promise<MatchObservation> {
    const res = await runEncounterOnce({
      url: this.args.url,
      encounterId: this.args.encounterId,
      build: () => toDrive(op),
      actorId: this.args.actorId,
      token: this.args.token,
    });
    return {
      state: res.state,
      resolutionSteps: res.resolutionSteps,
      // `EncounterResult.about` — the resolution breadcrumb, first-wins across this round trip
      // (`encounter-session.ts`), forwarded so `summarizeMatchOp`/`summarizeAutoplayStep` can
      // narrate through the shared narrator (`resolution-narration` 2.4). Spread so the field is
      // ABSENT rather than explicitly `undefined` when the resolution carried none.
      ...(res.about ? { about: res.about } : {}),
      prompt: res.prompt ?? null,
      rejection: res.rejection ?? null,
    };
  }
}
