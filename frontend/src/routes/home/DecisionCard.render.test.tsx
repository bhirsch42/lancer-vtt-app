/**
 * The **rendered** COMMS reaction card (`comms-attack-reaction-cards` 4.1) and the floating prompt
 * window's matching body (4.2): the Brace card's header, question, tiles, one-line summary and
 * buttons, read off the real DOM of {@link DecisionCardView} and {@link PromptModal}.
 *
 * Mirrors `TargetForecastPanel.render.test.tsx`'s happy-dom discipline: register the DOM globals
 * before any hoisted react import, and unregister in a matched pair.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import type { GameDecisionMessage, PromptRequest } from "@lancer-vtt/shared";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { DecisionCardView } = await import("./DecisionCard");
const { PromptModal } = await import("../../lib/encounter/PromptModal");

/** Unmount the current render so a test can mount a second one (afterEach cleans up the last). */
function remount(): void {
  act(() => root?.unmount());
  host?.remove();
}

const BRACE_SUMMARY = "Uses your reaction · next turn: 1 quick action, no reactions";
const INTERCEDE_SENTENCE = "Guardian may Intercede — take Little Red Bus's damage instead?";
const INTERCEDE_OPTIONS = [
  { id: "use", label: "Use" },
  { id: "decline", label: "Decline" },
];
const BRACE_SENTENCE = "Brace? Resistance to all damage, heat, and burn from this attack, and +1 Difficulty to all other attacks against you until the end of your next turn.";

/** Ronin hits Little Red Bus (Brin's mech) for 8 kinetic; Braced it would take 4. */
const BRACE: GameDecisionMessage = {
  type: "game_decision",
  promptId: "brace:lrb",
  who: "lrb",
  whoSlotIds: ["brin"],
  kind: BRACE_SENTENCE,
  title: "Brace",
  summary: BRACE_SUMMARY,
  options: [
    { id: "brace", label: "Brace" },
    { id: "decline", label: "Decline" },
  ],
  incomingDamage: { type: "kinetic", rolled: 8, ifDeclined: 8, ifReacted: 4 },
  names: { lrb: "Little Red Bus", ronin: "Ronin", pollux: "Pollux", assault: "Assault" },
  source: "ronin",
};

const SLOTS = [
  { id: "gm", name: "GM", role: "gm" as const },
  { id: "brin", name: "Brin", role: "player" as const },
  { id: "cass", name: "Cass", role: "player" as const },
];
const BRIN = { actorId: "brin", role: "player" };
const CASS = { actorId: "cass", role: "player" };
const GM = { actorId: "gm", role: "gm" };

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});

function render(el: ReturnType<typeof createElement>): HTMLElement {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(el));
  return host;
}

type ViewProps = Parameters<typeof DecisionCardView>[0];
function card(props: Partial<ViewProps> = {}): HTMLElement {
  const el = render(
    createElement(DecisionCardView, {
      decision: BRACE,
      viewer: BRIN,
      slots: SLOTS,
      answerPrompt: () => true,
      ...props,
    }),
  );
  return el.querySelector<HTMLElement>(".comms-decision")!;
}

const text = (el: Element, sel: string) => el.querySelector(sel)?.textContent;
const tiles = (el: Element) => [...el.querySelectorAll(".rs-tile")].map((t) => [text(t, ".rs-tile-label"), text(t, ".rs-tile-value")]);
const buttons = (el: Element) => [...el.querySelectorAll<HTMLButtonElement>(".comms-decision-opt")];

describe("DecisionCard — the Brace card (the design's recommended column)", () => {
  test("header names the unit and the deciding player; the question names the attacker", () => {
    const c = card({ viewer: CASS });
    expect(text(c, ".comms-decision-unit")).toBe("REACTION · Little Red Bus");
    expect(text(c, ".comms-decision-decider")).toBe("Brin DECIDES");
    expect(text(c, ".comms-decision-question")).toBe("Brace against Ronin's hit?");
  });

  test("two outcome tiles from the rolled damage: TAKE IT 8 KIN / BRACE 4 KIN", () => {
    expect(tiles(card())).toEqual([
      ["TAKE IT", "8 KIN"],
      ["BRACE", "4 KIN"],
    ]);
  });

  test("the one-line cost summary, and never the rules paragraph", () => {
    const c = card();
    expect(text(c, ".rs-summary")).toBe(BRACE_SUMMARY);
    expect(c.textContent).not.toContain("Resistance to all damage");
  });

  test("the decider: YOU DECIDE, enabled buttons (accept filled, decline outlined), a click answers", () => {
    const answered: string[] = [];
    const c = card({ answerPrompt: (id) => { answered.push(id); return true; } });
    expect(text(c, ".comms-decision-decider")).toBe("YOU DECIDE");
    const [brace, decline] = buttons(c);
    expect([brace!.textContent, decline!.textContent]).toEqual(["Brace", "Decline"]);
    expect(brace!.disabled || decline!.disabled).toBe(false);
    expect(brace!.classList.contains("comms-decision-opt-accept")).toBe(true);
    expect(decline!.classList.contains("comms-decision-opt-accept")).toBe(false);
    act(() => brace!.click());
    expect(answered).toEqual(["brace"]);
  });

  test("a spectator player sees the same card with inert buttons", () => {
    const answered: string[] = [];
    const c = card({ viewer: CASS, answerPrompt: (id) => { answered.push(id); return true; } });
    expect(buttons(c).every((b) => b.disabled)).toBe(true);
    act(() => buttons(c)[0]!.click());
    expect(answered).toEqual([]);
  });

  test("the GM backstop can answer a player's Brace, and the header still names the player", () => {
    const c = card({ viewer: GM });
    expect(text(c, ".comms-decision-decider")).toBe("Brin DECIDES");
    expect(buttons(c).some((b) => b.disabled)).toBe(false);
  });

  test("an area attack's second caught mech is the unit the header names", () => {
    const c = card({ decision: { ...BRACE, promptId: "brace:pollux", who: "pollux", whoSlotIds: ["cass"] }, viewer: CASS });
    expect(text(c, ".comms-decision-unit")).toBe("REACTION · Pollux");
    expect(text(c, ".comms-decision-decider")).toBe("YOU DECIDE");
  });

  test("a unit no player controls: GM DECIDES for a player, YOU DECIDE for the GM", () => {
    const { whoSlotIds: _drop, ...npcBrace } = BRACE;
    expect(text(card({ decision: npcBrace, viewer: CASS }), ".comms-decision-decider")).toBe("GM DECIDES");
    remount();
    expect(text(card({ decision: npcBrace, viewer: GM }), ".comms-decision-decider")).toBe("YOU DECIDE");
  });

  test("no source name ⇒ the question falls back to `Brace?`", () => {
    const { source: _drop, ...sourceless } = BRACE;
    expect(text(card({ decision: sourceless }), ".comms-decision-question")).toBe("Brace?");
  });

  test("a rider weapon's breakdown: each tile sums and lists every type", () => {
    const dmg = {
      type: "kinetic",
      rolled: 9,
      ifDeclined: 7,
      ifReacted: 4,
      breakdown: [
        { type: "kinetic", rolled: 6, ifDeclined: 5, ifReacted: 3 },
        { type: "burn", rolled: 3, ifDeclined: 2, ifReacted: 1 },
      ],
    };
    expect(tiles(card({ decision: { ...BRACE, incomingDamage: dmg } }))).toEqual([
      ["TAKE IT", "7 KIN + BURN"],
      ["BRACE", "4 KIN + BURN"],
    ]);
  });

  test("a Brace-shaped offer without a summary falls back to its authored sentence, no tiles", () => {
    const { summary: _drop, ...bare } = BRACE;
    const c = card({ decision: bare });
    expect(text(c, ".comms-decision-prompt")).toBe(BRACE_SENTENCE);
    expect(c.querySelector(".rs-tile-accept")).toBeNull();
  });

  test("an Intercede offer keeps its sentence naming whose damage it takes, and shows no Resistance tile", () => {
    const { summary: _s, ...rest } = BRACE;
    const c = card({
      decision: { ...rest, promptId: "bondmate#0:guardian", who: "guardian", kind: INTERCEDE_SENTENCE, title: "Intercede", options: INTERCEDE_OPTIONS },
    });
    expect(text(c, ".comms-decision-prompt")).toBe(INTERCEDE_SENTENCE);
    expect(c.querySelector(".rs-tile-accept")).toBeNull();
  });

  test("a decision without damage stakes (Overwatch) keeps its authored sentence and shows no tiles", () => {
    const sentence = "Assault may fire Overwatch at Little Red Bus (2 away; Rifle, Threat 3) before it moves — take the shot?";
    const { incomingDamage: _d, summary: _s, ...rest } = BRACE;
    const c = card({
      decision: { ...rest, who: "assault", whoSlotIds: ["cass"], kind: sentence, title: "Overwatch", options: [{ id: "take", label: "Take Overwatch" }, { id: "decline", label: "Decline" }] },
      viewer: CASS,
    });
    expect(text(c, ".comms-decision-unit")).toBe("REACTION · Assault");
    expect(text(c, ".comms-decision-prompt")).toBe(sentence);
    expect(c.querySelector(".rs-tile")).toBeNull();
  });

  test("narrative stage (no encounter controller): the decider is told where to respond, a spectator gets nothing", () => {
    const decider = card({ answerPrompt: undefined });
    expect(buttons(decider)).toEqual([]);
    expect(text(decider, ".comms-decision-elsewhere")).toBe("Respond when the GM puts this fight on the stage.");
    remount();
    const spectator = card({ viewer: CASS, answerPrompt: undefined });
    expect(spectator.querySelector(".comms-decision-elsewhere")).toBeNull();
  });
});

describe("DecisionCard — never un-dismissable (stuck-brace)", () => {
  test("a click that finds nothing to answer says so and offers Dismiss", () => {
    const dismissed: number[] = [];
    const c = card({ viewer: GM, answerPrompt: () => false, onDismiss: () => void dismissed.push(1) });
    act(() => buttons(c)[0]!.click());
    expect(c.textContent).toContain("No longer open here: this screen lost its copy of the decision");
    expect(buttons(c)).toEqual([]);
    const dismiss = c.querySelector<HTMLButtonElement>(".comms-decision-join")!;
    expect(dismiss.textContent).toBe("Dismiss");
    act(() => dismiss.click());
    expect(dismissed).toEqual([1]);
  });

  test("after a sent answer the buttons rest, so a double-click sends once", () => {
    const answered: string[] = [];
    const c = card({ answerPrompt: (id) => { answered.push(id); return true; } });
    act(() => buttons(c)[0]!.click());
    act(() => buttons(c)[1]!.click());
    expect(answered).toEqual(["brace"]);
    expect(buttons(c).every((b) => b.disabled)).toBe(true);
  });
});

describe("PromptModal — the floating window wears the same body for a damage reaction", () => {
  const BRACE_PROMPT: PromptRequest = {
    who: "lrb",
    promptId: "brace:lrb",
    prompt: BRACE_SENTENCE,
    title: "Brace",
    summary: BRACE_SUMMARY,
    options: BRACE.options,
    incomingDamage: BRACE.incomingDamage!,
    intent: { type: "request_attack", attacker: "ronin", target: { kind: "unit", id: "lrb" }, accuracy: 0 },
  };
  const modal = (prompt: PromptRequest, sourceName?: string) =>
    render(
      createElement(PromptModal, {
        prompt,
        deciderName: "Little Red Bus",
        ...(sourceName !== undefined ? { sourceName } : {}),
        onAnswer: () => {},
        onDismiss: () => {},
      }),
    );

  test("question + tiles + summary in place of the authored sentence", () => {
    const m = modal(BRACE_PROMPT, "Ronin");
    expect(text(m, ".pm-for")).toBe("For Little Red Bus");
    expect(text(m, ".pm-question")).toBe("Brace against Ronin's hit?");
    expect(tiles(m)).toEqual([
      ["TAKE IT", "8 KIN"],
      ["BRACE", "4 KIN"],
    ]);
    expect(text(m, ".rs-summary")).toBe(BRACE_SUMMARY);
    expect(m.querySelector(".pm-prompt")).toBeNull();
  });

  test("an Intercede prompt keeps its sentence naming whose damage it takes, and shows no Resistance tile", () => {
    const { summary: _s, ...rest } = BRACE_PROMPT;
    const m = modal({ ...rest, who: "guardian", promptId: "bondmate#0:guardian", prompt: INTERCEDE_SENTENCE, title: "Intercede", options: INTERCEDE_OPTIONS }, "Ronin");
    expect(text(m, ".pm-prompt")).toBe(INTERCEDE_SENTENCE);
    expect(m.textContent).toContain("Little Red Bus");
    expect(m.querySelector(".rs-tile-accept")).toBeNull();
  });

  test("a prompt without incomingDamage keeps its sentence and shows no tiles", () => {
    const { incomingDamage: _d, title: _t, summary: _s, ...plain } = BRACE_PROMPT;
    const m = modal({ ...plain, prompt: "Choose Hammer's damage type" });
    expect(text(m, ".pm-prompt")).toBe("Choose Hammer's damage type");
    expect(m.querySelector(".rs-tile")).toBeNull();
  });
});

describe("board-answered kinds (board-pick-prompts 4.1)", () => {
  const SITE: GameDecisionMessage = {
    ...BRACE,
    promptId: "deploy_site:earthshaker_debris:0",
    who: "boss",
    kind: "Bombard: place Debris 1 of 2",
    options: [
      { id: "7,5", label: "7,5", cell: { grid: "square", x: 7, y: 5 } },
      { id: "8,5", label: "8,5", cell: { grid: "square", x: 8, y: 5 } },
    ],
    answerKind: "cell",
  };

  test("a bystander GM's card keeps the list, and focusing an option reports it for the board's highlight, leaving reports null", () => {
    const seen: (string | null)[] = [];
    const c = card({ decision: SITE, viewer: GM, onHoverOption: (o) => seen.push(o?.id ?? null) });
    const [first, second] = buttons(c);
    expect(buttons(c).map((b) => b.textContent)).toEqual(["7,5", "8,5"]);
    act(() => first!.focus());
    act(() => second!.focus());
    act(() => second!.blur());
    expect(seen).toEqual(["7,5", null, "8,5", null]);
  });
});
