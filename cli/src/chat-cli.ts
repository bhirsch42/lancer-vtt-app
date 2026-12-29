/**
 * The `lvtt chat <verb>` command family — the **infra-free driver** for the game-scoped
 * chat & activity feed.
 *
 * Like every other `lvtt` family it is a thin **ws client of the authoritative server**: it
 * authenticates over REST (`POST /api/game/login`), opens a token-only `/ws/game` hello, and
 * drives the feed on that same socket. Two verbs:
 *
 *   - `post <text>` — send a `chat_post { text }` and await the server's `chat_appended`
 *     broadcast carrying OUR stamped entry as confirmation (the same proof-by-broadcast the
 *     other ws families use). The author is server-stamped — the CLI asserts no author.
 *   - `tail` — read-only: report the bounded feed tail the `game_welcome` carries (the same
 *     ~200-entry history a joining browser loads).
 *
 * The feed is NOT a Command: there is no reducer/undo here — `post` is a
 * fire-and-confirm append, `tail` a pure read. The CLI authenticates with its resolved
 * credential (`--as`/`--host-key`, `resolveCredential` — GM or any player slot; chat has
 * no GM assertion, D5); a running server is required (`--server` / `LVTT_SERVER` / `LVTT_URL`).
 */
import {
  WS_GAME_PATH,
  decodeMessage,
  encode,
  type GameClientMessage,
  type GameLoginRequest,
  type GameServerMessage,
  type FeedEntry,
  errorMessage,
} from "@lancer-vtt/shared";
import type { GameState } from "@lancer-vtt/domain";
import { optionValue, type ParsedArgs } from "./args";
import { EXIT, makeReporter, type Reporter } from "./report";
import { CredentialUsageError, driveWsRoundTrip, resolveCredential, resolveWsUrl } from "./wsRoundTrip";
import { restLogin } from "./gameLogin";
import { GameSessionError, resolveServerUrl } from "./game-session";

/** What one chat round-trip observed from the authority. */
type ChatResult = {
  /** The feed tail the welcome carried (oldest→newest). */
  feed: FeedEntry[];
  /** For `post`: our stamped entry, echoed back on the `chat_appended` broadcast. */
  appended: FeedEntry | null;
  /**
   * For `post`: the server's own refusal text, when the post was rejected instead of
   * appended (e.g. an over-cap message) — a private `SystemFeedEntry { event: "refused" }`
   * sent to our socket alone. `null` when the post was appended (or for `tail`).
   */
  refused: string | null;
  /** The authoritative game state (for slot-name resolution in the human output). */
  state: GameState | null;
};

/**
 * Authenticate with the resolved credential and drive the feed once. With `post` set,
 * send the chat line and await either the `chat_appended` broadcast carrying our own
 * stamped entry (matched by author slot + text — the feed also broadcasts our join
 * system-event, which we must not mistake for the post) OR a private `chat_appended`
 * carrying a `"refused"` system entry for our slot (the server rejected the post, e.g.
 * over the length cap) — resolved immediately, not settled, since a refusal is terminal
 * and no further confirmation is coming. With `post === null` it's read-only: report
 * the welcome's feed tail.
 *
 * **No GM assertion here (D5, `projects/lvtt-player-credential.md`) — chat never had
 * one.** Chat is legitimately a player gesture; a player credential posts/tails like
 * anyone else.
 */
async function runChatOnce(args: { serverUrl: string; credential: GameLoginRequest; post: string | null }): Promise<ChatResult> {
  const { serverUrl, credential, post } = args;
  const url = resolveWsUrl({ flagUrl: serverUrl, env: {}, defaultUrl: serverUrl, wsPath: WS_GAME_PATH });

  let token: string;
  try {
    const login = await restLogin(serverUrl, credential);
    token = login.token;
  } catch (err) {
    throw new GameSessionError(errorMessage(err));
  }

  let mySlotId: string | null = null;
  let state: GameState | null = null;
  let feed: FeedEntry[] = [];
  let appended: FeedEntry | null = null;
  let refused: string | null = null;
  let sent = false;
  const wanted = post?.trim() ?? null;

  const send = (ctl: { send(d: string): void }, msg: GameClientMessage) => ctl.send(encode(msg));

  return driveWsRoundTrip<ChatResult>(url, {
    settleMs: args.post === null ? undefined : 0, // a confirmed post can settle immediately
    makeError: (m) => new GameSessionError(m),
    onOpen: (ctl) => send(ctl, { type: "game_hello", token, tool: true }),
    onMessage: (data, ctl) => {
      const decoded = decodeMessage<GameServerMessage>(data);
      if (!decoded.ok) return; // decode-or-drop
      const msg = decoded.value;
      switch (msg.type) {
        case "game_reject":
          ctl.finish(new GameSessionError(`GM login rejected: ${msg.reason} (is the host key correct?)`));
          return;
        case "game_welcome": {
          mySlotId = msg.slotId;
          state = msg.state as GameState;
          feed = msg.feed;
          if (post === null) {
            ctl.arm(); // read-only: the welcome carries the tail
          } else {
            send(ctl, { type: "chat_post", text: post });
            sent = true;
            // Do NOT arm — wait for our own `chat_appended` (below) as the apply confirmation.
          }
          break;
        }
        case "chat_appended": {
          if (!sent || appended !== null || refused !== null) break;
          const e = msg.entry;
          // Our post, confirmed: a chat entry stamped with our slot + the text we sent.
          if (e.kind === "chat" && e.authorSlotId === mySlotId && e.text === wanted) {
            appended = e;
            ctl.arm();
          } else if (e.kind === "system" && e.event === "refused" && e.authorSlotId === mySlotId) {
            // Our post, refused: a private system entry for our slot alone. Terminal — resolve
            // now rather than arming the settle window, since no further confirmation follows.
            refused = e.text;
            ctl.finish();
          }
          break;
        }
      }
    },
    result: () => {
      if (mySlotId === null) throw new GameSessionError(`chat: ${url} closed before welcome`);
      return { feed, appended, refused, state };
    },
  });
}

type ChatCtx = { json: boolean; serverUrl: string; credential: GameLoginRequest; r: Reporter };

/** Resolve a slot id → its display name off the welcome state (GM/callsign), falling back to the id. */
function slotName(state: GameState | null, slotId: string): string {
  if (slotId === "") return "system";
  const slot = state?.slots[slotId];
  return slot?.name ?? slotId;
}

/** One feed line, formatted for the human terminal. */
function formatEntry(e: FeedEntry, state: GameState | null): string {
  const who = slotName(state, e.authorSlotId);
  if (e.kind === "chat") return `  ${who}: ${e.text}`;
  if (e.kind === "system") return `  * ${e.text}`;
  if (e.kind === "emote") {
    // The entry carries no `text`; compose the line here, mirroring `emoteLine.ts`'s
    // browser-side composition (a plain terminal line, not the italic HTML form).
    return e.target !== undefined ? `  * ${who} kissed ${e.target} 💋` : `  * ${who} blew a kiss 💋`;
  }
  return `  ${who} rolled ${e.notation} = ${e.total}`; // roll
}

async function vPost(parsed: ParsedArgs, ctx: ChatCtx): Promise<number> {
  // The text is a positional (after "chat" and "post") or `--text`; joined positionals let an
  // unquoted multi-word post still work (`lvtt chat post hello there`).
  const text = optionValue(parsed, "text") ?? parsed.positionals.slice(2).join(" ");
  if (text.trim() === "") return ctx.r.fail("chat post needs a <message> (or --text)", EXIT.usage);
  const res = await runChatOnce({ serverUrl: ctx.serverUrl, credential: ctx.credential, post: text });
  // A refusal IS a failure — the server explained why the post didn't land; surface its own
  // text and exit non-zero (never 0), distinct from the genuine no-response timeout below.
  if (res.refused !== null) {
    return ctx.r.fail(res.refused, EXIT.failed);
  }
  if (res.appended === null) {
    return ctx.r.fail("chat post: server did not confirm the message (no chat_appended)", EXIT.failed);
  }
  ctx.r.out(() => console.log(`posted: ${formatEntry(res.appended!, res.state).trim()}`), {
    ok: true,
    entry: res.appended,
  });
  return EXIT.ok;
}

async function vTail(_parsed: ParsedArgs, ctx: ChatCtx): Promise<number> {
  const res = await runChatOnce({ serverUrl: ctx.serverUrl, credential: ctx.credential, post: null });
  ctx.r.out(
    () => {
      console.log(`feed (${res.feed.length}):`);
      for (const e of res.feed) console.log(formatEntry(e, res.state));
    },
    { ok: true, feed: res.feed },
  );
  return EXIT.ok;
}

const CHAT_VERBS: Record<string, (parsed: ParsedArgs, ctx: ChatCtx) => Promise<number>> = {
  post: vPost,
  tail: vTail,
};

/**
 * Dispatch `lvtt chat <verb> ...`. A ws client of the authoritative server (`--server` /
 * `LVTT_SERVER` / `LVTT_URL` required), authenticated with the CLI's resolved
 * credential (`--as`/`--host-key`, `resolveCredential`) — chat has no GM assertion
 * (D5): a player credential posts/tails like anyone else.
 */
export async function runChat(
  parsed: ParsedArgs,
  json: boolean,
  env: Record<string, string | undefined>,
): Promise<number> {
  const r = makeReporter(json, "chat");

  const verb = parsed.positionals[1];
  if (verb === undefined) return r.fail("chat needs a verb — run `lvtt chat --help`", EXIT.usage);
  const handler = CHAT_VERBS[verb];
  if (!handler) return r.fail(`unknown chat verb "${verb}" — run \`lvtt chat --help\``, EXIT.usage);

  const flag = optionValue(parsed, "server");
  if (flag === undefined && env.LVTT_SERVER === undefined && env.LVTT_URL === undefined) {
    return r.fail("chat needs a server — pass --server <ws-url> or set LVTT_SERVER", EXIT.usage);
  }
  const serverUrl = resolveServerUrl(flag, env);

  try {
    // A malformed --as/--host-key combination never opens a connection — a usage
    // error (EXIT.usage), not a transport failure.
    const credential = resolveCredential(parsed, env);
    const ctx: ChatCtx = { json, serverUrl, credential, r };
    return await handler(parsed, ctx);
  } catch (err) {
    if (err instanceof CredentialUsageError) return r.fail(err.message, EXIT.usage);
    if (err instanceof GameSessionError) return r.fail(err.message, EXIT.transport);
    return r.fail(errorMessage(err), EXIT.failed);
  }
}
