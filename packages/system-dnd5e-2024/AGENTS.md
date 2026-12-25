# @iron-scribe/system-dnd5e-2024

## Purpose

D&D 5e 2024 rules plus SRD 5.2.1 data import (own schema). Implements
`RuleSystem`. Must not import `@iron-scribe/llm` or the orchestrator. Ship
required CC-BY-4.0 SRD attribution; no non-SRD Wizards content.

## Public interface

Catalog (stages 3 and 3b) and rules (stage 4). `createDnd5eSystem({ catalog })`
implements `RuleSystem`.

- `loadCatalog()` -> `{ monsters, weapons, armor, gear, magicItems, spells,
conditions, damageTypes, abilityScores, skills }`, each a `CatalogSection`
  with `get(id)`, `find(query)`, `list()`
- `find`: exact id/name match (case, punctuation and `-`/`_` insensitive) wins;
  otherwise every entry whose name contains all query words as whole words.
  1 result = proceed, 0 or many = ask the user
- `monsterToEntity(template, entityId, { name? })` copies HP and stores the full
  `Monster` in `entity.system.monster`; `readMonsterSnapshot(entity)` reads it
- Schemas: `Monster`, `Weapon`, `Armor` (`body` | `shield`), `Gear`, `MagicItem`,
  `RuleEntry`, `Spell` (`mechanics`: `override` | `parsed` | `text-only`)
- Dice strings are plain dice only (validated with `parseFormula`); spells use
  `addSpellcastingMod`; spell `save` is `{ ability, onSuccess: 'half' | 'none' }`
- `Character` lives in `entity.system.character` (level, abilities, save and skill
  proficiencies, weapon proficiencies, carried weapon ids, armor id or null,
  shield, `hpMax`, `hitDie` (`6 | 8 | 10 | 12`, default `8`), optional `rogueLevel`,
  optional `sorcererLevel`). `characterToEntity` / `readCharacter`.
  The sheet stores no class label. Sneak Attack (Rogue) and Innate Sorcery (Sorcerer) are wired;
  other class features stay deferred
- `readCreature(entity, catalog)` is the shared view: mods, AC, saves, skills,
  initiative (Dexterity modifier only), defenses, condition immunities
- Menu: `weapon:<id>` for each carried weapon, then character spells (below); `monster:<actionId>` for each
  melee or ranged monster attack, with Multiattack variants first when
  `expandMultiattackVariants` accepts them (see 7B.3 below), then supported
  monster save actions. Targets are other engaged creatures above 0 HP (plus
  living downed allies when the actor can cast a healing spell; non-healing
  actions restrict to standing aliases via `validTargets`).
  Incapacitated creatures (including paralyzed, stunned, unconscious) offer nothing
- `resolve` is `resolveAction` (`resolve-action.ts`), the one dispatcher: weapon and monster attacks,
  Multiattack, monster save actions, character spells. An attack rolls to hit, then damage, then
  immunity / resistance / vulnerability (`dealDamage`, shared by every effect). Facts are engine
  text (`attack`, `damage`, `hp`, `use`, `save`, `spell`). Death rules: see Dying below
- `runProcedure`: `check` `{ actorId, ability, skill|null, dc }`, `save`
  `{ actorId, ability, dc }`, `initiative` `{ surprised }`, `search`
  `{ kind: 'search', actorId }`, `shortRest` `{ actorId, hitDiceToSpend }`,
  `longRest` `{ actorId }`. Payloads are Zod-checked. Initiative writes
  `state.system.encounter`. Search is a Wisdom (Perception) check against a
  hidden creature's stored Stealth total. Rest procedures: see 8D below
- `checkCatalog` lists abilities and skill ids. `resolveCheckDc(state, context)`
  returns `SRD_TYPICAL_DC` when `context.difficulty` is set: Very Easy 5, Easy 10,
  Medium 15, Hard 20, Very Hard 25, Nearly Impossible 30. Otherwise it returns
  `PROJECT_DEFAULT_CHECK_DC` (12). That 12 is a Stage 6 fallback, not an SRD band,
  and the model never supplies it
- Combat (7A): `state.system.encounter` is `{round, turnIndex, acted, order}`,
  plus optional 8B flags `turnActionUsed`, `turnBonusUsed`, `turnEnded`,
  `turnSpellSlotUsed` (absent means false).
  `initiative` gives one shared d20 per `templateRef` (ties: total, DEX score,
  player, spawn order). Procedures `advanceTurn`, `advanceRound`, `endEncounter`
  are dice-free. `nextCombatStep` has NPCs follow `chooseNpcAction` (`npc-policy.ts`); null means the player is up or combat is suspended (player down,
  hostiles alive). `endEncounter` only when no living engaged hostile remains.
  A nearby hostile is pulled in (`engageNearby`) on round 2+ or once no engaged
  hostile remains (never for a `dead` or `suspended` hero), rolls initiative, and
  is inserted into the order: the current turn stays put, and anyone inserted
  earlier in the round is marked acted. `afterSpawn` does the same for an engaged
  reinforcement (`joinEncounter`). A `templateRef` already in the order keeps that
  roll. Both `rollInitiative` and `joinEncounter` share `initiativeStats` /
  `rollGroupInitiative` (including Exhaustion penalties)
- `resolveSpawn` priority: exact id/name, `DEFAULT_MONSTER_VARIANTS` (an Iron
  Scribe UX policy, not SRD), then `catalog.monsters.find`. A spawn during an
  encounter is a reinforcement (`proximity` `nearby` waits to be engaged).
  A plural is singularized only when that lookup is empty (`wolves` → `wolf`).
  Ambiguous matches are capped at 10.
  Count is 1..10. Attitude is `hostile`, `neutral`, or `friendly` (default
  `hostile`) and is stored on `entity.system.attitude`. `SpawnRequest.turnTotal`,
  when set, is the sum of every spawn count in the turn and must be from the
  request's own count up to 10 (`MAX_TURN_SPAWN`)
- Dying (7B.1, SRD 5.2.1): `entity.system.deathSaves` is `{successes, failures, stable, dead}`
  (null = not dying). Reduced to 0 HP: Unconscious plus a fresh tally; a remainder at or above
  the HP maximum is instant death. Damage at 0 HP: 1 failure (2 on a critical hit), ends
  stability. Procedure `deathSave { actorId }`: d20 minus 2 per Exhaustion level against DC 10;
  natural 1 (two failures) and natural 20 (1 HP, wakes) read the unmodified die. 3 successes:
  stable; 3 failures: dead. `healEvents` wakes a hero at 0 HP. Exhaustion 6 is death
  (`exhaustionOutcome`). Iron Scribe rules, not SRD: a solo hero (no conscious friendly ally)
  who stabilizes rests 1d4 hours, regains 1 HP and the encounter ends (no soft-lock, no world
  clock); hostiles hold their turn against a dying hero so the solo hero rolls saves turn by turn
  (the dying hero is not on any NPC target list). `combatPhase` is `none | active | dying |
suspended | dead`; dead keeps the encounter but nothing runs. `playerTurnProcedure` returns the
  death save, `isActorDefeated` is dead
- Spells (7B.2): `Character` has optional `spellcastingAbility`, `cantrips`, `preparedSpells`,
  `spellSlots` (totals by level; defaults mean "casts nothing"). `validateCharacterSpells(sheet,
catalog, allowlist?)`. Spent slots are `entity.system.spellSlotsUsed` (`{ "1": 1 }`), written
  by the cast's events and cleared to `{}` by Long Rest. A spell is on the menu only if the rules can resolve it (heal, or an
  effect with damage; `mechanics: 'text-only'` is never offered, e.g. Mage Hand) and, above level 0,
  a slot of its level is left. No upcasting: a spell uses its own level's slot. Attack spells use
  prof + casting mod and cantrip dice by character level; save spells use DC 8 + prof + casting
  mod. Save effects (spells and monster save actions) roll the damage ONCE, then each living,
  deduplicated target saves: a failure takes it all, a success half (rounded down per damage part)
  or none; defenses apply per target. Magic Missile: dart i goes to `targets[i mod n]` for every
  supplied slot, a dart whose target is down is lost, never redirected. Healing is `spell:<id>:self` (no target) or `spell:<id>`;
  healing a creature at 0 HP wakes it (`healEvents`). `maxTargets` is 3 for save effects and Magic
  Missile, else 1. Spell id sets for presets live in the CLI, not here
- Monster save actions (7B.2): offered only with `kind: 'save'`, a DC, damage dice and
  `onSuccess` of `half` or `none` (`other` is never read as "no damage"). Conditions the stat block adds on a
  failed save (Grappled, Restrained) are not applied yet. `entity.system.usage`
  (`{ expended, counts }`, `usage.ts`) records limited actions: recharge and per-rest actions become
  expended after one use, per-day actions count uses. Recharge rolls are implemented in 7B.3
  (`runRecharge`, rolled at the start of the NPC's turn). `resetUsageEvents` clears only the
  keys due on the requested rest (8D). Monster Spellcasting is not on the menu yet
- Hide (7C.3, SRD 5.2.1): a Stealth check is Hide at DC 15 before combat, or
  during combat when `entity.system.canHide` is true or `unawareOf` is a
  non-empty list of ids. Cover and heavy obscurement stay deferred; `canHide`
  and `unawareOf` are the current stand-ins. Success
  grants Invisible and stores the total on `entity.system.hiddenStealthDc`.
  An opponent whose Passive Perception meets that total spots them immediately.
  Hide ends when the creature makes an attack roll, casts a verbal spell, or
  an opponent's Perception check (Search) meets the total. Other Stealth checks
  stay a fact only. Surprise is Disadvantage on initiative; Invisible is
  Advantage; both together are a normal roll (`resolveRollMode`).
  `encounterStart` puts opponents below the Hide total, and ids in `unawareOf`,
  on the `surprised` list
- Pure helpers: `abilityModifier`, `proficiencyBonus`, `abilityCheck`,
  `skillCheck`, `savingThrow`, `attackRoll`, `weaponAttackBonus`,
  `rollWeaponDamage`, `rollMonsterDamage`, `applyDefenses`, `rollInitiative`,
  `conditionEvents`, `rollEffects`, `readConditions`

Theater of the mind: melee counts as within 5 feet and ranged does not, so
Prone and the paralyzed/unconscious critical-hit rule need no grid. Conditional
defenses stay notes and do not change damage. Monster initiative has no bonus
beyond Dexterity. Sneak Attack (Rogue) and Innate Sorcery (Sorcerer) are
wired; other class features stay deferred.

## Data

- `data/srd-5.2.1/raw` is the full 2024 data set (25 files) from 5e-srd-api,
  pinned in `SOURCE.json`. Refresh with
  `pnpm --filter @iron-scribe/system-dnd5e-2024 srd:import`; never in CI
- `src/catalog/upstream/` is copied from the same commit by `srd:import`. Never
  edit it by hand. It is exempt from style rules (Prettier, max-lines, lint style)
  but not from typecheck or the strict validation test. Handwritten production
  code may only `import type` from it (ESLint enforces this)
- Validation: committed data is checked against upstream's strict schemas in
  `srd:import` and `raw-validation.test.ts`, and against our own schemas in
  `catalog-data.test.ts`. `loadCatalog()` trusts it and runs no Zod. Data from
  outside the repo (saves, future content packs) must be validated when loaded
- `src/catalog/overrides.ts` holds rules data upstream lacks; every entry must
  cite its SRD 5.2.1 section
- Zod 4 API only (`z.strictObject`, `{ error }`); no `zod/v3`

## Test rules

- Write failing tests from SRD examples (checks, attacks, damage, conditions),
  then implement until they pass.
- Catalog lookups must not invent hit points or armor class.
- Keep files under about 300 lines.

## 7B.3: Multiattack variants, Hydra, recharge, NPC policy

- `expandMultiattackVariants(entity)` is pure: every complete variant (fixed steps plus each
  combination of `choose` options). A step must be an attack or a supported save action with uses
  left; one bad fixed step gives `[]`. `"Number of Heads"` reads `entity.system.hydra`. Step `i` aims
  at `targets[step] ?? targets.at(-1) ?? first`; a step on a downed target is skipped, never redirected
- Hydra (`hydra.ts`, SRD 5.2.1 Multiple Heads): `entity.system.hydra` is written by events only.
  25 damage in a turn kills a head; no heads left kills it; at the end of its turn it regrows two
  heads per head lost and regains 20 HP, unless fire damage hurt it. Outside combat each hit is
  judged on its own and `damageThisTurn` stays 0. Head-loss and regrowth `hydra` facts use the
  display name; `hp` and `defeated` facts use the entity id. Regrowth that heals emits one `hp`
  fact with the post-heal total. Reactive Heads is out of scope (reactions). Turn damage resets
  at the end of every combatant's turn (`advanceTurn`)
- Recharge: procedure `{ kind: 'recharge', actorId }` rolls 1d6 for each expended recharge action at
  the start of an NPC's turn, once per turn (`encounter.recharged`, cleared by `advanceTurn`)
- Iron Scribe NPC tactical policy (not SRD, `npc-policy.ts`): targets are the hero and friendly NPCs
  above 0 HP, lowest HP first (ties: hero, spawn order); a dying hero is not a target, so hostiles
  hold. Actions by expected damage (save: 0.65 per creature, up to 3; attack: damage x hit chance);
  ties go to Multiattack, then melee, then menu order. A Multiattack splits across two targets when
  the first would fall to one step

## Sneak Attack (Rogue)

- `Character.rogueLevel` (0 = not a Rogue) gives `ceil(level / 2)` d6 (`sneakAttackDice`, 10d6 cap).
  `sneak-attack.ts` is wired into `attackOnce`; weapon attacks only, finesse or ranged weapons
- Applies on a hit with Advantage on the roll, or an engaged, conscious (not incapacitated) ally of the
  attacker (the player side: no attitude or `friendly`) and no Disadvantage. Disadvantage always
  cancels it, even when Advantage cancelled it out of the d20 (`AttackResult.hadAdvantage/hadDisadvantage`)
- Once per turn: `entity.system.sneakAttackTurn` is `round:turnIndex`, so a reaction on another
  creature's turn can use it again. Outside an encounter no turn is tracked
- Extra dice are added to the weapon damage part (one defense pass), doubled on a critical hit; fact `sneak`

## Action economy (8B)

- Character weapons cost `action`. A character spell costs `bonus` when
  `castingTime === 'Bonus Action'`, otherwise `action`. No spell-id special
  case. Monster menus stay unpriced
- Hide a `:self` heal at full HP. Drop a targeted entry whose `validTargets`
  is an explicit empty list. Omitted `validTargets` means every listed target
- On the active character's turn, drop entries whose cost is already spent,
  and drop a targeted entry with no legal target. After one spell slot is
  spent this turn (`turnSpellSlotUsed`), leveled spells leave the menu;
  cantrips stay. Append targetless `combat:end-turn` (`cost: 'endTurn'`).
  `turnBudget` is derived from the remaining legal entries (`true` = usable
  now). `canEndTurn` follows the presence of End Turn. An already-ended turn
  offers `{ actions: [], targets }` and no budget
- A successful resolve by the current combatant writes the matching spent
  flag. A slot spell also sets `turnSpellSlotUsed`. End Turn sets `turnEnded`
  and records `${name} ends their turn`
- `freshTurn` strips the four flags (and `recharged`) on `advanceTurn` and
  `advanceRound`. `joinEncounter` does not reset them
- `dndTurnEnd(state, actorId, catalog?)`: not the current actor or no
  encounter → `null`. `turnEnded`, omitted catalog, an NPC, or a creature
  that cannot act → `advanceTurn`. Otherwise rebuild the menu and return
  `null` while any action cost is not `endTurn`; if End Turn is the only
  legal move, advance automatically. `createDnd5eSystem` passes the catalog
- Follow-up for 8C (`menu.ts`): resolved in 8C.07 — active character menus
  filter `spells` by `spellCost` and `remainingThisTurn` before computing
  `hasHeal` and building targets

## Timed effects, turn boundaries & Concentration (8C)

- Registry (`effects.ts`): `state.system.effects` holds strictly validated
  `TimedEffect[]` (`EffectExpiry`, `TimedEffect`, `readEffects`, `effectsOn`,
  `hasEffect`, `concentratingEffect` exported from `src/index.ts`; writers stay
  internal). IDs are deterministic `eff:<kind>:<sourceId>:<n>` filling gaps.
  Kinds: `innate-sorcery`, `dodge`, `bless`.
- One Concentration effect per source: `addEffect` replaces an existing owned
  Concentration entry and emits a `concentration` fact; `dropConcentration`
  removes the entire owned entry.
- Turn lifecycle (`combat.ts`): `advanceTurn` ticks outgoing `endOfTurn`,
  runs `hydraTurnEnd` (even for the final actor), and ticks incoming
  `startOfTurn` when present, not `gone`, and not `isDead` (dying 0-HP actors
  still tick). `advanceRound` wraps to index 0 and ticks that actor's
  `startOfTurn`. `endEncounter` (and `death-save-roll.ts` solo recovery)
  clears `clearsOnEncounterEnd` effects only; minute buffs persist across combat.
- Roll support (`attack.ts`, `checks.ts`, `effects.ts`): optional
  `extraBonus` on `AttackInput` and `D20TestInput`; `rollBlessBonus` draws one
  `1d4` (no stacking) before the d20 on attacks, saves, and death saves (not
  checks, damage, initiative, DCs, or auto-failing saves).
- Concentration (`deal-damage.ts`): required final `rng: Rng` parameter. After
  positive damage, 0 HP / dead / Incapacitated clears owned Concentration and
  flagged effects without rolling; otherwise a concentrating defender rolls CON
  save vs `Math.max(10, Math.floor(total / 2))` with Bless `extraBonus`.
  `exhaustionOutcome(entity, level, immunities, state?)` clears owned
  Concentration and Dodge on Exhaustion 6 when `state` is provided.
- Dodge (`menu.ts`, `resolve-action.ts`, `resolve-attack.ts`, `resolve-save.ts`,
  `procedures.ts`): `combat:dodge` is offered on-turn as a targetless Action
  before End Turn. Grants self Dodge (1 round, `startOfTurn`, non-Concentration,
  all three cleanup flags true): attackers have Disadvantage and defender has
  Advantage on DEX saves while not incapacitated.
- Innate Sorcery (`features.ts`, `usage.ts`, `spells.ts`): `FEATURE_SPECS` is
  exported from `src/index.ts` (`feature:innate-sorcery`: 2 uses, long rest).
  `usesLeft` / `useFeatureEvents` track uses in `entity.system.usage.counts`.
  Bonus Action, 10 rounds, `startOfTurn`, non-Concentration, clears on rest
  only. Grants +1 spell save DC and Advantage on spell attacks.
- Bless (`spell-data.ts`, `menu.ts`, `spells.ts`): `EFFECT_SPELLS` contains
  `'bless'`. Targets 1–3 distinct standing engaged allies and self (appended
  last via `includeSelf` only when Bless is usable; excluded from `standing`
  and targeted heals). Concentration, 10 rounds, `startOfTurn` on caster, clears
  on rest only. Menu order: weapons → spells → features → Dodge → End Turn.

## Short Rest, Long Rest & resource recovery (8D)

- Readers (exported, not on `RuleSystem`): `readHitDiceUsed(entity)` validates
  `entity.system.hitDiceUsed` as an integer `0..character.level` (absent = 0);
  `hitDiceRemaining` is level minus used; `dndCanRest(state, actorId)` returns
  `{ canShortRest, canLongRest }`. Both flags are true only when
  `readEncounter` is null, the actor exists and is a character, and the actor
  is neither dead nor dying. Missing ids return false. HP, unused dice,
  Incapacitated, and nearby enemies do not gate rest.
- Guards: invalid payloads throw `unknown_alias` / `Invalid procedure`. A
  refused rest throws `invalid_combat_state` / `Cannot rest right now`. Short
  Rest rejects `hitDiceToSpend` above remaining with
  `Not enough Hit Dice remaining` before any roll.
- Short Rest (`runShortRest`): each spent die rolls `1d<hitDie>` + CON mod,
  floored at 1; the sum is capped at missing HP and applied once through
  `healEvents` (positive healing wakes a stable 0 HP hero). A zero-die rest
  still emits a `rest` fact and cleanup, with no `hp` fact and no RNG draw.
- Long Rest (`runLongRest`): heal missing HP, set `hitDiceUsed` to 0 when any
  were spent, clear `spellSlotsUsed` when it has keys, reduce Exhaustion by 1
  after healing (re-read the actor so `unconscious` removal is not overwritten),
  and always emit a `rest` fact. No RNG, clock, or cooldown.
- Cadence (`resetUsageEvents`): Short Rest drops known `perRest` ids and short
  feature counts; Long Rest also drops `perDay` and long feature counts,
  including short features. Recharge ids, unknown keys, and retained order stay.
  `clearsOnRest` effects expire; Hide (`invisible`, `hiddenStealthDc`) does not.
  Cleanup runs even when nothing else changes. One rest is one engine commit.

## Pure UI projection (8E)

- `buildDndUiView(state, actorId, catalog): DndUiView` (`ui-view.ts`, `ui-sheet.ts`, exported from `src/index.ts`) — pure read-only projection returning `{ combat, canShortRest, canLongRest, engaged, nearby, sheet }`.
- `combat`: `{ active, round, phase, currentActorId, turnBudget }` (`turnBudget` mirrors `buildMenu(state, actorId, catalog).turnBudget ?? null`).
- `engaged` / `nearby`: `DndEntityView[]` in spawn order (omitting `gone` entities), with `effects` (`effectsOn`) and `concentratingOn` (`concentratingEffect`) separated.
- `sheet`: `DndCharacterSheetView | null` (`null` for non-character actors), projecting level, numeric `hitDie`, `hitDiceRemaining`/`Max`, HP, AC, `proficiencyBonus`, all 6 `saves`, all 18 `skills`, `weapons`, `armor`, `shield`, `spellcasting` (effective DC including active Innate Sorcery `+1`), and `features` (`feature:innate-sorcery` remaining/max when `sorcererLevel >= 1`).
- `hiddenStealthDc(entity)` is exported from `src/index.ts` for reading stored Hide DC.
