// Test-runner preload (wired via bunfig.toml `[test] preload`). Runs once per
// `bun test` process before any test file.
//
// Shrinks the CLI websocket settle window (`driveWsRoundTrip`, cli/src/wsRoundTrip.ts).
// The suite drives hundreds of CLI round-trips against an in-process localhost server,
// where the server's reply lands sub-millisecond — so the production 60ms quiet-window
// is almost entirely dead time (cli/src/encounter.test.ts alone made 47 round-trips,
// ~2.8s of pure waiting). 15ms keeps comfortable margin over localhost frame timing
// (and GC pauses) while reclaiming the bulk of it. `??=` so an explicit env wins.
process.env.LVTT_WS_SETTLE_MS ??= "15";

// Default-URL sentinel. `cli/src/{roster,game}-session.ts` resolve a server URL as
// `flag ?? env.LVTT_SERVER ?? env.LVTT_URL ?? DEFAULT_SERVER_URL` (the dev backend,
// ws://localhost:3001) — so any code path under test that falls through to the
// built-in default (rather than getting an explicit env object or flag) would
// silently converse with whatever's actually bound to :3001, including a live dev/QA
// server during factory shifts. That's slow (a real round-trip instead of a local
// one) at best and cross-talks with real state (extra pilots, extra rooms) at worst —
// and it fails, if at all, only after a multi-second hang. Pointing the default at an
// unroutable loopback port (nothing listens on :9, `discard`'s traditional port) makes
// any such fallback fail instantly and loudly with a connection error instead. `??=`
// so an explicit env wins: every test that constructs its own `env` object (the norm —
// see cli/src/cli.test.ts's `resolveUrl(url, { ... })` calls) is unaffected, and the
// `{}`-env usage tests never read `process.env` in the first place and stay green.
process.env.LVTT_URL ??= "ws://127.0.0.1:9";
process.env.LVTT_SERVER ??= "ws://127.0.0.1:9";

// Schema-check every overlay entry the rules loader gathers, so a hand-written test overlay
// can't run malformed (`packages/rules/src/encounter/effects/overlayCheck.ts`). Set before
// any rules module loads, because the loader reads it once at import.
process.env.LVTT_CHECK_OVERLAY_ENTRIES ??= "1";

// A hand-run `bun test` of a `*.e2e.ts` queues for an e2e slot before any test file loads.
// (Static imports hoist, so this evaluates first; nothing in it reads the env set above.)
import "./test-queue-preload";
