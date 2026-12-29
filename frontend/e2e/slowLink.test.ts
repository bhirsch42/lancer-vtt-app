/**
 * Pins the e2e harness's slow-link seam: `slowLink` itself, and its wiring onto `/ws/game` via
 * `setGameWelcomeDelay` (the roster/encounter knobs had it; the game socket did not, so a
 * frame-ordering race on it could not be made reproducible).
 *
 * A plain unit test on the `.test.ts` suffix — no browser. The wiring half boots `bootBackend`
 * (the in-process Bun server, no SPA build needed) and drives a real `WebSocket`.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { WS_GAME_PATH, decode, encode, type GameServerMessage } from "@lancer-vtt/shared";
import { GM_TOKEN, bootBackend, seedStore } from "./harness";
import { slowLink } from "./slowLink";

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("slowLink", () => {
  test("delay 0 runs actions synchronously", () => {
    const log: string[] = [];
    const hold = slowLink(() => 0);
    hold(() => log.push("a"));
    hold(() => log.push("b"));
    expect(log).toEqual(["a", "b"]);
  });

  test("an armed delay holds every action behind one gate and releases them in order", async () => {
    const log: string[] = [];
    const hold = slowLink(() => 60);
    hold(() => log.push("send"));
    hold(() => log.push("close"));
    await tick(20);
    expect(log).toEqual([]);
    await tick(80);
    expect(log).toEqual(["send", "close"]);
  });

  test("arming mid-connection delays the next action and keeps later ones behind it", async () => {
    let ms = 0;
    const log: string[] = [];
    const hold = slowLink(() => ms);
    hold(() => log.push("early"));
    ms = 60;
    hold(() => log.push("held-1"));
    ms = 0; // disarming does not let a later frame overtake a held one
    hold(() => log.push("held-2"));
    expect(log).toEqual(["early"]);
    await tick(100);
    expect(log).toEqual(["early", "held-1", "held-2"]);
  });
});

describe("bootBackend setGameWelcomeDelay", () => {
  let backend: Awaited<ReturnType<typeof bootBackend>>;
  beforeAll(async () => {
    backend = await bootBackend(seedStore());
  });
  afterAll(() => backend.stop());

  /** Open `/ws/game`, send the GM hello, and resolve with how long `game_welcome` took. */
  const timeToWelcome = () =>
    new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`${backend.url.replace(/^http/, "ws")}${WS_GAME_PATH}`);
      let sentAt = 0;
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error("no game_welcome within 3s"));
      }, 3000);
      ws.onopen = () => {
        sentAt = performance.now();
        ws.send(encode({ type: "game_hello", token: GM_TOKEN }));
      };
      ws.onmessage = (evt) => {
        const msg = decode<GameServerMessage>(String(evt.data));
        if (msg.type !== "game_welcome") return;
        clearTimeout(timer);
        const elapsed = performance.now() - sentAt;
        ws.close();
        resolve(elapsed);
      };
    });

  test("the game welcome is held for the armed delay, and passes straight through at 0", async () => {
    backend.setGameWelcomeDelay(400);
    const held = await timeToWelcome();
    backend.setGameWelcomeDelay(0);
    const fast = await timeToWelcome();
    expect(held).toBeGreaterThanOrEqual(380);
    expect(fast).toBeLessThan(held - 200);
  });
});
