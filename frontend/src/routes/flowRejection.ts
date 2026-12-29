/**
 * Shared support for the real-ws `*.flow.test.ts` files: read a server rejection as the event it is,
 * not as the controller's transient `rejection` slot. Test support only; nothing in the app imports it.
 */
import type { EncounterRejection, RemoteEncounterController } from "../lib/encounter/remoteEncounterController";

/**
 * Latch the first rejection `c` publishes; call it BEFORE sending the intent. Polling `c.rejection` is
 * racy: the next `encounter_change` clears it, the room sends a rejection at once but each broadcast
 * only after that command's store write lands, and a broadcast carries the LIVE state. So a client
 * (or a second gating client) can see the whole setup in an EARLIER command's broadcast, send its
 * intent, and have the later commands' trailing broadcasts clear the rejection before a load-starved
 * poll reads it. Neither a second-client gate nor `watermark >= lastSeq` closes that window, because
 * the first broadcast already carries the later state and watermark.
 */
export function latchRejection(c: RemoteEncounterController): () => EncounterRejection | null {
  let latched: EncounterRejection | null = null;
  c.subscribe(() => {
    latched ??= c.rejection;
  });
  return () => latched;
}
