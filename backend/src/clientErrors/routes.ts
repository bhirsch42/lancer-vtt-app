/**
 * The two HTTP routes of the client crash-report subsystem, as a mountable unit.
 *
 * They live here rather than in `index.ts` so they can be integration-tested against a real Bun
 * server without the module-level singleton: a route only reachable through the singleton is a
 * route whose *wiring* nothing proves, and the wiring is exactly what a unit test of the handler
 * body cannot cover.
 */
import { Hono } from "hono";
import {
  CLIENT_ERROR_PATH,
  CLIENT_ERROR_TAIL_DEFAULT,
  HOST_KEY_HEADER,
  type ClientErrorAck,
  type ClientErrorListResponse,
} from "@lancer-vtt/shared";
import type { WorldStore } from "../world/store";
import { acceptClientErrors, describeRecord } from "./intake";
import { readJsonBody } from "../httpBody";

export type ClientErrorRouteDeps = {
  store: WorldStore;
  /** Where to look for `<dir>/assets/*.js.map` — `candidateDistDirs(import.meta.dir)`. */
  distDirs: string[];
  /** The GM host key the GET is gated on. */
  hostKey: string;
  /** The running release sha, stamped onto each record when known. */
  release?: string;
  /** Console echo; injected so tests don't spray crash lines through the runner's output. */
  onRecord?: (line: string) => void;
};

/**
 * Mount `POST` (unauthenticated intake) and `GET` (GM-gated review) at {@link CLIENT_ERROR_PATH}.
 *
 * The asymmetry is deliberate and is the subsystem's whole access model: a broken,
 * unauthenticated client must be able to *report*, but the log holds other players' URLs and
 * user agents, so *reading* it is an operator action. See `CLIENT_ERROR_PATH`'s doc in `shared/`.
 */
export function mountClientErrorRoutes(app: Hono, deps: ClientErrorRouteDeps): void {
  app.post(CLIENT_ERROR_PATH, async (c) => {
    const parsed = await readJsonBody<unknown>(c);
    if (!parsed.ok) return c.json({ error: "client-error: malformed JSON body" }, 400);
    const body = parsed.value;
    const stored = await acceptClientErrors(body, {
      store: deps.store,
      distDirs: deps.distDirs,
      release: deps.release,
      onRecord: (record) => deps.onRecord?.(describeRecord(record)),
    });
    const payload: ClientErrorAck = { stored };
    // Always 202 on a parseable body, even at zero stored: the client's contract is "any 2xx
    // means delivered, drop the batch", and a client that cannot form a valid report will not
    // form a better one on retry — answering 4xx would just pin it in a retry loop.
    return c.json(payload, 202);
  });

  app.get(CLIENT_ERROR_PATH, async (c) => {
    if (c.req.header(HOST_KEY_HEADER) !== deps.hostKey) {
      return c.json({ error: "client-error: GM host key required" }, 403);
    }
    const raw = Number(c.req.query("limit"));
    const limit = Number.isInteger(raw) && raw > 0 ? raw : CLIENT_ERROR_TAIL_DEFAULT;
    const payload: ClientErrorListResponse = { records: await deps.store.readClientErrors(limit) };
    return c.json(payload);
  });
}
