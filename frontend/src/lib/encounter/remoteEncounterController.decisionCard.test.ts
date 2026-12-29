/**
 * The COMMS decision card's answer seam (`stuck-brace`): {@link RemoteEncounterController.answerDecision}
 * answers the card's OWN prompt id, a GM falls back to the server's record once this client no
 * longer holds the prompt, and `encounter_prompt_withdrawn` drops a retired prompt.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter } from "@lancer-vtt/domain";
import { decode, type EncounterClientMessage, type PromptRequest } from "@lancer-vtt/shared";
import { RemoteEncounterController } from "./remoteEncounterController";

function setup(opts: { gm: boolean }) {
  const sent: EncounterClientMessage[] = [];
  const c = new RemoteEncounterController("enc-1", {
    send: (data) => sent.push(decode<EncounterClientMessage>(data)),
    close: () => {},
    token: "t",
  });
  c.viewerIsGm = opts.gm;
  c.handle({
    type: "encounter_welcome", protocol: 1, you: { id: "gm", name: "GM" }, encounterId: "enc-1",
    state: emptyEncounter("enc-1", "Fight"), packs: [],
  });
  sent.length = 0;
  return { c, sent };
}

const brace = (who: string): PromptRequest => ({
  who,
  promptId: `brace:${who}`,
  prompt: "Brace?",
  title: "Brace",
  options: [{ id: "brace", label: "Brace" }, { id: "decline", label: "Decline" }],
  intent: { type: "request_attack", attacker: "starfighter", target: { kind: "unit", id: who }, accuracy: 0 },
});

const answeredKeys = (sent: EncounterClientMessage[]) =>
  sent.flatMap((m) => (m.type === "encounter_intent" && "choices" in m.intent ? Object.keys(m.intent.choices ?? {}) : []));

describe("answerDecision — the card answers its own prompt", () => {
  test("with two cards up, each answers its own prompt, not the newest", () => {
    const { c, sent } = setup({ gm: true });
    c.handle({ type: "encounter_prompt", prompt: brace("beakman") });
    c.handle({ type: "encounter_prompt", prompt: brace("other") });
    expect(c.answerDecision("brace:beakman", "brace")).toBe("sent");
    expect(answeredKeys(sent)).toEqual(["brace:beakman"]);
    expect(c.promptFor("brace:other")).not.toBeNull();
  });

  test("a GM whose copy is gone asks the server to answer from its record", () => {
    const { c, sent } = setup({ gm: true });
    c.handle({ type: "encounter_prompt", prompt: brace("beakman") });
    expect(c.answerDecision("brace:beakman", "brace")).toBe("sent");
    sent.length = 0;
    // The second click, after the first already spent the local copy.
    expect(c.answerDecision("brace:beakman", "decline")).toBe("sent");
    expect(sent).toEqual([{ type: "encounter_force_decision", promptId: "brace:beakman", optionId: "decline" }]);
  });

  test("a player holding no copy gets 'gone' and sends nothing", () => {
    const { c, sent } = setup({ gm: false });
    expect(c.answerDecision("brace:beakman", "brace")).toBe("gone");
    expect(sent).toEqual([]);
  });

  test("encounter_prompt_withdrawn drops only the withdrawn prompt", () => {
    const { c } = setup({ gm: false });
    c.handle({ type: "encounter_prompt", prompt: brace("beakman") });
    c.handle({ type: "encounter_prompt", prompt: brace("other") });
    c.handle({ type: "encounter_prompt_withdrawn", promptIds: ["brace:beakman"], reason: "once per turn" });
    expect(c.promptFor("brace:beakman")).toBeNull();
    expect(c.promptFor("brace:other")).not.toBeNull();
  });
});
