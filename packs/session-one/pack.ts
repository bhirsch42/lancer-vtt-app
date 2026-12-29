/**
 * The session-one pack's source. `lvtt pack build packs/session-one` compiles every entry module
 * imported here into `sidecar/`. A new module needs an import and a place in the list:
 * `cli/src/packBuild.pin.test.ts` fails when a module under `entries/` isn't listed.
 */
import { definePack } from "@lancer-vtt/rules";
import terraformingTreads from "./entries/npcs/terraforming-treads";
import unarmedPlant from "./entries/npcs/unarmed-plant";

export default definePack({ id: "session-one", enriches: "Session One" }, [
  terraformingTreads,
  unarmedPlant,
]);
