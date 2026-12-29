import { describe, expect, test } from "bun:test";
import { moveCheckpointPromptId as registryId } from "./checkpointRegistry";
import { moveCheckpointPromptId as restated } from "./moveInterrupts";

describe("moveInterrupts' restated prompt-id builder", () => {
  test("builds the same ids as checkpointRegistry's, which it restates to avoid a load-order cycle", () => {
    expect(restated("interrupt", "archer")).toBe(registryId("interrupt", "archer"));
  });
});
