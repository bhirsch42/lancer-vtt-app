/**
 * The core-rulebook pack's source. `lvtt pack build packs/core-rulebook` compiles every entry module
 * imported here into `sidecar/`. A new module needs an import and a place in the list:
 * `cli/src/packBuild.pin.test.ts` fails when a module under `entries/` isn't listed.
 */
import { definePack } from "@lancer-vtt/rules";
import prototype3 from "./entries/weapons/prototype-3";
import prototype1 from "./entries/weapons/prototype-1";
import fuelRodGun from "./entries/weapons/fuel-rod-gun";
import autopod from "./entries/weapons/autopod";
import kraulRifle from "./entries/weapons/kraul-rifle";
import assaultCannon from "./entries/weapons/assault-cannon";
import leviathanHeavyAssaultCannon from "./entries/weapons/leviathan-heavy-assault-cannon";
import walkingArmory3 from "./entries/systems/walking-armory-3";
import walkingArmory2 from "./entries/systems/walking-armory-2";
import empPulse from "./entries/systems/emp-pulse";
import clampBombs from "./entries/systems/clamp-bombs";
import chargedStake from "./entries/systems/charged-stake";
import blinkshield from "./entries/systems/blinkshield";
import blackIceModule from "./entries/systems/black-ice-module";
import scorpionV701 from "./entries/systems/scorpion-v70-1";
import autoStabilizingHardpoints from "./entries/core-bonuses/auto-stabilizing-hardpoints";
import improvedArmament from "./entries/core-bonuses/improved-armament";
import integratedWeapon from "./entries/core-bonuses/integrated-weapon";
import mountRetrofitting from "./entries/core-bonuses/mount-retrofitting";
import neurolinkTargeting from "./entries/core-bonuses/neurolink-targeting";
import overpowerCaliber from "./entries/core-bonuses/overpower-caliber";
import everestHyperspecFuelInjector from "./entries/frames/everest-hyperspec-fuel-injector";
import everestHyperspecFuelInjectorBoost from "./entries/frames/everest-hyperspec-fuel-injector-boost";
import everestInitiative from "./entries/frames/everest-initiative";
import everestReplaceableParts from "./entries/frames/everest-replaceable-parts";
import goblinFragile from "./entries/frames/goblin-fragile";
import goblinLiturgicode from "./entries/frames/goblin-liturgicode";
import duskWingFragile from "./entries/frames/dusk-wing-fragile";
import drakeSlow from "./entries/frames/drake-slow";
import barbarossaSlow from "./entries/frames/barbarossa-slow";
import blackbeardExposedReactor from "./entries/frames/blackbeard-exposed-reactor";
import gygesFrame from "./entries/core-bonuses/gyges-frame";
import kaiBioplating from "./entries/core-bonuses/kai-bioplating";
import theLessonOfDisbelief from "./entries/core-bonuses/the-lesson-of-disbelief";
import armorySculptedChassis from "./entries/core-bonuses/armory-sculpted-chassis";
import mourningCloakBioticComponents from "./entries/frames/mourning-cloak-biotic-components";
import shermanSuperiorReactor from "./entries/frames/sherman-superior-reactor";
import acidSpittleMonstrosity from "./entries/npcs/acid-spittle-monstrosity";
import guardianSentinel from "./entries/npcs/guardian-sentinel";
import guardianBastion from "./entries/npcs/guardian-bastion";
import heavyFrameDemolisher from "./entries/npcs/heavy-frame-demolisher";
import siegeArmorPyro from "./entries/npcs/siege-armor-pyro";
import regeneratorExotic from "./entries/npcs/regenerator-exotic";
import nailGunBerserker from "./entries/npcs/nail-gun-berserker";
import demolitionHammerDemolisher from "./entries/npcs/demolition-hammer-demolisher";
import stingerPistolHornet from "./entries/npcs/stinger-pistol-hornet";
import markerRifleScout from "./entries/npcs/marker-rifle-scout";
import gravityRifleSpacer from "./entries/npcs/gravity-rifle-spacer";
import gravitonLanceBarricade from "./entries/npcs/graviton-lance-barricade";
import boardingLeashPirate from "./entries/npcs/boarding-leash-pirate";
import adhesiveSecretionsMonstrosity from "./entries/npcs/adhesive-secretions-monstrosity";
import aggressionBerserker from "./entries/npcs/aggression-berserker";
import avalancheChargeBerserker from "./entries/npcs/avalanche-charge-berserker";
import barrelRollAce from "./entries/npcs/barrel-roll-ace";
import blindWitch from "./entries/npcs/blind-witch";
import blurWitch from "./entries/npcs/blur-witch";
import burrowerMonstrosity from "./entries/npcs/burrower-monstrosity";
import carbonFiberSwordRonin from "./entries/npcs/carbon-fiber-sword-ronin";
import chaffGrunt from "./entries/npcs/chaff-grunt";
import chaffLaunchersAce from "./entries/npcs/chaff-launchers-ace";
import chainAxeBerserker from "./entries/npcs/chain-axe-berserker";
import chainWitch from "./entries/npcs/chain-witch";
import chargeCataphract from "./entries/npcs/charge-cataphract";
import clusterMunitionsBombard from "./entries/npcs/cluster-munitions-bombard";
import corrosiveBiteMonstrosity from "./entries/npcs/corrosive-bite-monstrosity";
import crushTargetingGoliath from "./entries/npcs/crush-targeting-goliath";
import defenseNetAegis from "./entries/npcs/defense-net-aegis";
import defensiveGrappleSniper from "./entries/npcs/defensive-grapple-sniper";
import drainSystemsSpecter from "./entries/npcs/drain-systems-specter";
import droneBarrageHive from "./entries/npcs/drone-barrage-hive";
import earthshakerShellsBombard from "./entries/npcs/earthshaker-shells-bombard";
import fortressOperator from "./entries/npcs/fortress-operator";
import fortressPriest from "./entries/npcs/fortress-priest";
import fortressSpecter from "./entries/npcs/fortress-specter";
import fortressUltra from "./entries/npcs/fortress-ultra";
import graspingClawsMonstrosity from "./entries/npcs/grasping-claws-monstrosity";
import guardianAegis from "./entries/npcs/guardian-aegis";
import guardianGoliath from "./entries/npcs/guardian-goliath";
import haBlackwallSystemAegis from "./entries/npcs/ha-blackwall-system-aegis";
import hardenedTargetExotic from "./entries/npcs/hardened-target-exotic";
import hardenedTargetPriest from "./entries/npcs/hardened-target-priest";
import hardenedTargetVeteran from "./entries/npcs/hardened-target-veteran";
import hardlightCoverSystemAegis from "./entries/npcs/hardlight-cover-system-aegis";
import heavyFrameGoliath from "./entries/npcs/heavy-frame-goliath";
import hunkerDownAssault from "./entries/npcs/hunker-down-assault";
import impaleCataphract from "./entries/npcs/impale-cataphract";
import leadTheChargeUltra from "./entries/npcs/lead-the-charge-ultra";
import legionUltra from "./entries/npcs/legion-ultra";
import missilePodsRainmaker from "./entries/npcs/missile-pods-rainmaker";
import naturalCamouflageMonstrosity from "./entries/npcs/natural-camouflage-monstrosity";
import painTransferenceWitch from "./entries/npcs/pain-transference-witch";
import impendingThreatArcher from "./entries/npcs/impending-threat-archer";
import movingTargetSniper from "./entries/npcs/moving-target-sniper";
import suppressArcher from "./entries/npcs/suppress-archer";
import pauseEngineBastion from "./entries/npcs/pause-engine-bastion";
import pointDefenseShieldCataphract from "./entries/npcs/point-defense-shield-cataphract";
import prowlSpecter from "./entries/npcs/prowl-specter";
import rampageMonstrosity from "./entries/npcs/rampage-monstrosity";
import rapidResponse from "./entries/npcs/rapid-response";
import razorSwarmsHive from "./entries/npcs/razor-swarms-hive";
import reboundRonin from "./entries/npcs/rebound-ronin";
import regenerativeShieldingAegis from "./entries/npcs/regenerative-shielding-aegis";
import regeneratorMonstrosity from "./entries/npcs/regenerator-monstrosity";
import siegeArmorBombard from "./entries/npcs/siege-armor-bombard";
import siegeArmorGoliath from "./entries/npcs/siege-armor-goliath";
import snipersMarkSniper from "./entries/npcs/snipers-mark-sniper";
import spinedMonstrosity from "./entries/npcs/spined-monstrosity";
import sscFlightSystemAce from "./entries/npcs/ssc-flight-system-ace";
import stampedeDefenseBerserker from "./entries/npcs/stampede-defense-berserker";
import strafeAce from "./entries/npcs/strafe-ace";
import supremeMeleeUltra from "./entries/npcs/supreme-melee-ultra";
import swiftMonstrosity from "./entries/npcs/swift-monstrosity";
import tearDownWitch from "./entries/npcs/tear-down-witch";
import temperedHideMonstrosity from "./entries/npcs/tempered-hide-monstrosity";
import trampleCataphract from "./entries/npcs/trample-cataphract";
import weakGrunt from "./entries/npcs/weak-grunt";
import weaknessAnalyzerSpecter from "./entries/npcs/weakness-analyzer-specter";
import wingedMonstrosity from "./entries/npcs/winged-monstrosity";
import assaultHardsuit from "./entries/pilot-gear/assault-hardsuit";
import corrective from "./entries/pilot-gear/corrective";
import fragGrenades from "./entries/pilot-gear/frag-grenades";
import heavyHardsuit from "./entries/pilot-gear/heavy-hardsuit";
import lightHardsuit from "./entries/pilot-gear/light-hardsuit";
import mobilityHardsuit from "./entries/pilot-gear/mobility-hardsuit";
import patch from "./entries/pilot-gear/patch";
import sleepingBag from "./entries/pilot-gear/sleeping-bag";
import stealthHardsuit from "./entries/pilot-gear/stealth-hardsuit";
import stims from "./entries/pilot-gear/stims";
import thermiteCharge from "./entries/pilot-gear/thermite-charge";
import argonautShieldStatus from "./entries/statuses/argonaut-shield";
import bondmateStatus from "./entries/statuses/bondmate";
import cableWinchAttachedStatus from "./entries/statuses/cable-winch-attached";
import towingStatus from "./entries/statuses/towing";
import coveringFireMarkStatus from "./entries/statuses/covering-fire-mark";
import coveringFireWatcherStatus from "./entries/statuses/covering-fire-watcher";
import crushTargetingTargetStatus from "./entries/statuses/crush-targeting-target";
import exemplarsMarkStatus from "./entries/statuses/exemplars-mark";
import hunterLockMarkStatus from "./entries/statuses/hunter-lock-mark";
import stasisBoltChargedStatus from "./entries/statuses/stasis-bolt-charged";
import mimicMeshTargetStatus from "./entries/statuses/mimic-mesh-target";
import kraulImpaledStatus from "./entries/statuses/kraul-impaled";
import assaultCannonSpunUpStatus from "./entries/statuses/assault-cannon-spun-up";
import markerlitStatus from "./entries/statuses/markerlit";
import markerRifleMarkStatus from "./entries/statuses/marker-rifle-mark";
import leviathanSpunUpStatus from "./entries/statuses/leviathan-spun-up";
import kraulLineStatus from "./entries/statuses/kraul-line";
import leadershipDieStatus from "./entries/statuses/leadership-die";
import pauseEngineShieldStatus from "./entries/statuses/pause-engine-shield";
import personalShieldStatus from "./entries/statuses/personal-shield";
import rodeoRiderStatus from "./entries/statuses/rodeo-rider";
import extinguishedStatus from "./entries/statuses/extinguished";
import gravityGrenadeStatus from "./entries/statuses/gravity-grenade";
import powerUpStatus from "./entries/statuses/power-up";
import projectedShieldStatus from "./entries/statuses/projected-shield";
import snipersMarkStatus from "./entries/statuses/snipers-mark";
import seaLegs from "./entries/statuses/sea-legs";
import spaceborn from "./entries/talents/spaceborn";
import hackSlashStatus from "./entries/statuses/hack-slash";
import shrikeCodeStatus from "./entries/statuses/shrike-code";
import mirageStatus from "./entries/statuses/mirage";
import trackingBugStatus from "./entries/statuses/tracking-bug";
import neurospike from "./entries/systems/neurospike";
import trackingBug from "./entries/systems/tracking-bug";
import viralLogicSuite from "./entries/systems/viral-logic-suite";
import banishStatus from "./entries/statuses/banish";
import logicBombStatus from "./entries/statuses/logic-bomb";
import beckoner from "./entries/systems/beckoner";
import h0rOsSystemUpgradeI from "./entries/systems/h0r-os-system-upgrade-i";
import tearFirmament from "./entries/systems/tear-firmament";
import accelerate from "./entries/systems/accelerate";
import jamCockpitStatus from "./entries/statuses/jam-cockpit";
import disableLifeSupportStatus from "./entries/statuses/disable-life-support";
import stasisStatus from "./entries/statuses/stasis";
import stayOfExecutionStatus from "./entries/statuses/stay-of-execution";
import steadyAimStatus from "./entries/statuses/steady-aim";
import weaknessAnalyzerPrimedStatus from "./entries/statuses/weakness-analyzer-primed";
import activeCamouflage from "./entries/systems/active-camouflage";
import argonautShield from "./entries/systems/argonaut-shield";
import bulwarkMods from "./entries/systems/bulwark-mods";
import cableWinchSystem from "./entries/systems/cable-winch-system";
import compConClassAssistantUnit from "./entries/systems/comp-con-class-assistant-unit";
import customPaintJob from "./entries/systems/custom-paint-job";
import evaModule from "./entries/systems/eva-module";
import spacebornEva from "./entries/systems/spaceborn-eva";
import expandedCompartment from "./entries/systems/expanded-compartment";
import ferrousLash from "./entries/systems/ferrous-lash";
import hiveDrone from "./entries/systems/hive-drone";
import sentinelDrone from "./entries/systems/sentinel-drone";
import restockDrone from "./entries/systems/restock-drone";
import puppetmaster from "./entries/systems/puppetmaster";
import hunterLock from "./entries/systems/hunter-lock";
import lotusProjector from "./entries/systems/lotus-projector";
import manipulators from "./entries/systems/manipulators";
import markerlight from "./entries/systems/markerlight";
import patternAJerichoDeployableCover from "./entries/systems/pattern-a-jericho-deployable-cover";
import patternASmokeCharges from "./entries/systems/pattern-a-smoke-charges";
import patternBHexCharges from "./entries/systems/pattern-b-hex-charges";
import bbBreachBlastCharges from "./entries/systems/bb-breach-blast-charges";
import mesmerCharges from "./entries/systems/mesmer-charges";
import blinkCharges from "./entries/systems/blink-charges";
import reactiveWeave from "./entries/systems/reactive-weave";
import multiGearManeuverSystem from "./entries/systems/multi-gear-maneuver-system";
import forgeClamps from "./entries/systems/forge-clamps";
import forgeClamped from "./entries/statuses/forge-clamped";
import totalStrengthSuiteI from "./entries/systems/total-strength-suite-i";
import siegeStabilizers from "./entries/systems/siege-stabilizers";
import siegeStabilizersStatus from "./entries/statuses/siege-stabilizers";
import syntheticMuscleNetting from "./entries/systems/synthetic-muscle-netting";
import highStressMagClamps from "./entries/systems/high-stress-mag-clamps";
import reactorStabilizer from "./entries/systems/reactor-stabilizer";
import studentClassNhp from "./entries/systems/student-class-nhp";
import explosiveVents from "./entries/systems/explosive-vents";
import externalBatteries from "./entries/systems/external-batteries";
import flashCharges from "./entries/systems/flash-charges";
import groundingCharges from "./entries/systems/grounding-charges";
import rollerDirectedPayloadCharges from "./entries/systems/roller-directed-payload-charges";
import webjawSnare from "./entries/systems/webjaw-snare";
import javelinRockets from "./entries/systems/javelin-rockets";
import personalizations from "./entries/systems/personalizations";
import rapidBurstJumpJetSystem from "./entries/systems/rapid-burst-jump-jet-system";
import scannerSwarm from "./entries/systems/scanner-swarm";
import siegeRam from "./entries/systems/siege-ram";
import stableStructure from "./entries/systems/stable-structure";
import stasisGenerator from "./entries/systems/stasis-generator";
import stasisBolt from "./entries/systems/stasis-bolt";
import enclavePatternSupportShield from "./entries/systems/enclave-pattern-support-shield";
import mimicMesh from "./entries/systems/mimic-mesh";
import stayOfExecution from "./entries/systems/stay-of-execution";
import turretDrones from "./entries/systems/turret-drones";
import type3ProjectedShield from "./entries/systems/type-3-projected-shield";
import typeIFlightSystem from "./entries/systems/type-i-flight-system";
import accurate from "./entries/tags/accurate";
import ai from "./entries/tags/ai";
import archaic from "./entries/tags/archaic";
import arcing from "./entries/tags/arcing";
import grenade from "./entries/tags/grenade";
import heatSelf from "./entries/tags/heat-self";
import inaccurate from "./entries/tags/inaccurate";
import indestructible from "./entries/tags/indestructible";
import loading from "./entries/tags/loading";
import noCascade from "./entries/tags/no-cascade";
import ordnance from "./entries/tags/ordnance";
import setDamageType from "./entries/tags/set-damage-type";
import smart from "./entries/tags/smart";
import thrown from "./entries/tags/thrown";
import ace from "./entries/talents/ace";
import blackThumb from "./entries/talents/black-thumb";
import bonded from "./entries/talents/bonded";
import brawler from "./entries/talents/brawler";
import brutal from "./entries/talents/brutal";
import centimane from "./entries/talents/centimane";
import combinedArms from "./entries/talents/combined-arms";
import crackShot from "./entries/talents/crack-shot";
import droneCommander from "./entries/talents/drone-commander";
import duelist from "./entries/talents/duelist";
import engineer from "./entries/talents/engineer";
import executioner from "./entries/talents/executioner";
import exemplar from "./entries/talents/exemplar";
import greaseMonkey from "./entries/talents/grease-monkey";
import gunslinger from "./entries/talents/gunslinger";
import hacker from "./entries/talents/hacker";
import heavyGunner from "./entries/talents/heavy-gunner";
import hunter from "./entries/talents/hunter";
import infiltrator from "./entries/talents/infiltrator";
import juggernaut from "./entries/talents/juggernaut";
import leader from "./entries/talents/leader";
import nuclearCavalier from "./entries/talents/nuclear-cavalier";
import siegeSpecialist from "./entries/talents/siege-specialist";
import skirmisher from "./entries/talents/skirmisher";
import spotter from "./entries/talents/spotter";
import stormbringer from "./entries/talents/stormbringer";
import tactician from "./entries/talents/tactician";
import technophile from "./entries/talents/technophile";
import vanguard from "./entries/talents/vanguard";
import walkingArmory from "./entries/talents/walking-armory";
import barbarossaIntegrated from "./entries/weapons/barbarossa-integrated";
import concussionMissiles from "./entries/weapons/concussion-missiles";
import powerKnuckles from "./entries/weapons/power-knuckles";
import veilRifle from "./entries/weapons/veil-rifle";
import fusionRifle from "./entries/weapons/fusion-rifle";
import unraveler from "./entries/weapons/unraveler";
import sharangaMissiles from "./entries/weapons/sharanga-missiles";
import xiaoliCombatSheathe from "./entries/weapons/xiaoli-combat-sheathe";
import impactLance from "./entries/weapons/impact-lance";
import annihilator from "./entries/weapons/annihilator";
import chainAxe from "./entries/weapons/chain-axe";
import foldKnife from "./entries/weapons/fold-knife";
import shatterhead from "./entries/weapons/shatterhead-colony-missiles";
import magneticCannon from "./entries/weapons/magnetic-cannon";

export default definePack({ id: "core-rulebook", enriches: "Lancer Core Book" }, [
  autoStabilizingHardpoints,
  improvedArmament,
  integratedWeapon,
  mountRetrofitting,
  neurolinkTargeting,
  overpowerCaliber,
  everestHyperspecFuelInjector,
  everestHyperspecFuelInjectorBoost,
  everestInitiative,
  everestReplaceableParts,
  goblinFragile,
  goblinLiturgicode,
  duskWingFragile,
  drakeSlow,
  barbarossaSlow,
  blackbeardExposedReactor,
  gygesFrame,
  kaiBioplating,
  theLessonOfDisbelief,
  armorySculptedChassis,
  mourningCloakBioticComponents,
  shermanSuperiorReactor,
  acidSpittleMonstrosity,
  guardianSentinel,
  guardianBastion,
  heavyFrameDemolisher,
  siegeArmorPyro,
  regeneratorExotic,
  nailGunBerserker,
  demolitionHammerDemolisher,
  stingerPistolHornet,
  markerRifleScout,
  gravityRifleSpacer,
  gravitonLanceBarricade,
  boardingLeashPirate,
  adhesiveSecretionsMonstrosity,
  aggressionBerserker,
  avalancheChargeBerserker,
  barrelRollAce,
  blindWitch,
  blurWitch,
  burrowerMonstrosity,
  carbonFiberSwordRonin,
  chaffGrunt,
  chaffLaunchersAce,
  chainWitch,
  chainAxeBerserker,
  chargeCataphract,
  clusterMunitionsBombard,
  corrosiveBiteMonstrosity,
  crushTargetingGoliath,
  defenseNetAegis,
  drainSystemsSpecter,
  droneBarrageHive,
  earthshakerShellsBombard,
  fortressOperator,
  fortressPriest,
  fortressSpecter,
  fortressUltra,
  graspingClawsMonstrosity,
  guardianAegis,
  guardianGoliath,
  haBlackwallSystemAegis,
  hardenedTargetExotic,
  hardenedTargetPriest,
  hardenedTargetVeteran,
  hardlightCoverSystemAegis,
  heavyFrameGoliath,
  hunkerDownAssault,
  impaleCataphract,
  missilePodsRainmaker,
  legionUltra,
  naturalCamouflageMonstrosity,
  painTransferenceWitch,
  pauseEngineBastion,
  rapidResponse,
  leadTheChargeUltra,
  defensiveGrappleSniper,
  impendingThreatArcher,
  movingTargetSniper,
  suppressArcher,
  pointDefenseShieldCataphract,
  prowlSpecter,
  rampageMonstrosity,
  razorSwarmsHive,
  reboundRonin,
  regenerativeShieldingAegis,
  regeneratorMonstrosity,
  siegeArmorBombard,
  siegeArmorGoliath,
  snipersMarkSniper,
  spinedMonstrosity,
  sscFlightSystemAce,
  stampedeDefenseBerserker,
  strafeAce,
  supremeMeleeUltra,
  swiftMonstrosity,
  tearDownWitch,
  temperedHideMonstrosity,
  trampleCataphract,
  weakGrunt,
  weaknessAnalyzerSpecter,
  wingedMonstrosity,
  assaultHardsuit,
  corrective,
  fragGrenades,
  heavyHardsuit,
  lightHardsuit,
  mobilityHardsuit,
  patch,
  sleepingBag,
  stealthHardsuit,
  stims,
  thermiteCharge,
  argonautShieldStatus,
  bondmateStatus,
  cableWinchAttachedStatus,
  towingStatus,
  coveringFireMarkStatus,
  coveringFireWatcherStatus,
  crushTargetingTargetStatus,
  exemplarsMarkStatus,
  hunterLockMarkStatus,
  stasisBoltChargedStatus,
  mimicMeshTargetStatus,
  kraulImpaledStatus,
  assaultCannonSpunUpStatus,
  markerlitStatus,
  markerRifleMarkStatus,
  leviathanSpunUpStatus,
  kraulLineStatus,
  leadershipDieStatus,
  pauseEngineShieldStatus,
  personalShieldStatus,
  rodeoRiderStatus,
  extinguishedStatus,
  gravityGrenadeStatus,
  powerUpStatus,
  projectedShieldStatus,
  snipersMarkStatus,
  seaLegs,
  spaceborn,
  hackSlashStatus,
  shrikeCodeStatus,
  mirageStatus,
  trackingBugStatus,
  neurospike,
  trackingBug,
  viralLogicSuite,
  banishStatus,
  logicBombStatus,
  h0rOsSystemUpgradeI,
  beckoner,
  tearFirmament,
  accelerate,
  jamCockpitStatus,
  disableLifeSupportStatus,
  stasisStatus,
  stayOfExecutionStatus,
  steadyAimStatus,
  weaknessAnalyzerPrimedStatus,
  activeCamouflage,
  argonautShield,
  bulwarkMods,
  cableWinchSystem,
  compConClassAssistantUnit,
  customPaintJob,
  evaModule,
  spacebornEva,
  expandedCompartment,
  ferrousLash,
  hiveDrone,
  sentinelDrone,
  restockDrone,
  puppetmaster,
  hunterLock,
  lotusProjector,
  manipulators,
  markerlight,
  patternAJerichoDeployableCover,
  patternASmokeCharges,
  patternBHexCharges,
  bbBreachBlastCharges,
  mesmerCharges,
  blinkCharges,
  reactiveWeave,
  multiGearManeuverSystem,
  forgeClamps,
  forgeClamped,
  totalStrengthSuiteI,
  siegeStabilizers,
  siegeStabilizersStatus,
  syntheticMuscleNetting,
  highStressMagClamps,
  reactorStabilizer,
  studentClassNhp,
  explosiveVents,
  externalBatteries,
  flashCharges,
  groundingCharges,
  rollerDirectedPayloadCharges,
  webjawSnare,
  javelinRockets,
  personalizations,
  rapidBurstJumpJetSystem,
  scannerSwarm,
  siegeRam,
  stableStructure,
  stasisGenerator,
  stasisBolt,
  enclavePatternSupportShield,
  mimicMesh,
  stayOfExecution,
  turretDrones,
  type3ProjectedShield,
  typeIFlightSystem,
  accurate,
  ai,
  archaic,
  arcing,
  grenade,
  heatSelf,
  inaccurate,
  indestructible,
  loading,
  noCascade,
  ordnance,
  setDamageType,
  smart,
  thrown,
  ace,
  blackThumb,
  bonded,
  brawler,
  brutal,
  centimane,
  combinedArms,
  crackShot,
  droneCommander,
  duelist,
  engineer,
  executioner,
  exemplar,
  greaseMonkey,
  gunslinger,
  hacker,
  heavyGunner,
  hunter,
  infiltrator,
  juggernaut,
  leader,
  nuclearCavalier,
  siegeSpecialist,
  skirmisher,
  spotter,
  stormbringer,
  tactician,
  technophile,
  vanguard,
  walkingArmory,
  barbarossaIntegrated,
  concussionMissiles,
  powerKnuckles,
  veilRifle,
  fusionRifle,
  unraveler,
  sharangaMissiles,
  xiaoliCombatSheathe,
  impactLance,
  annihilator,
  chainAxe,
  foldKnife,
  shatterhead,
  magneticCannon,
  scorpionV701,
  blackIceModule,
  blinkshield,
  chargedStake,
  clampBombs,
  empPulse,
  walkingArmory2,
  walkingArmory3,
  fuelRodGun,
  autopod,
  kraulRifle,
  assaultCannon,
  leviathanHeavyAssaultCannon,
  prototype1,
  prototype3,
]);
