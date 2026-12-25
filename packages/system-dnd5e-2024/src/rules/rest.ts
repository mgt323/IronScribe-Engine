import { roll, type Rng } from '@iron-scribe/dice';
import {
  applyEvents,
  EngineError,
  type CoreEvent,
  type Entity,
  type Fact,
  type GameState,
  type Resolution,
} from '@iron-scribe/engine-core';
import { z } from 'zod';

import { readCharacter } from './character.js';
import { readEncounter } from './combat.js';
import { conditionEvents, readConditions } from './conditions.js';
import { healEvents, isDead, isDying } from './death-saves.js';
import { clearRestEffects } from './effects.js';
import { FEATURE_SPECS } from './features.js';
import { abilityModifier } from './modifiers.js';
import { readSlotsUsed } from './spell-data.js';
import { resetUsageEvents } from './usage.js';

/** Spent Hit Dice live in `entity.system.hitDiceUsed`, not on the sheet. Absent means 0. */
export function readHitDiceUsed(entity: Entity): number {
  const level = readCharacter(entity).level;
  const raw = entity.system['hitDiceUsed'];
  if (raw === undefined) return 0;
  return z.number().int().min(0).max(level).parse(raw);
}

export function hitDiceRemaining(entity: Entity): number {
  return readCharacter(entity).level - readHitDiceUsed(entity);
}

/**
 * Both rests are allowed only out of combat, for a living character who is not dying.
 * Missing actors, monsters, the dead, and the dying return false. HP, unused dice,
 * Incapacitated, and nearby enemies do not gate rest.
 */
export function dndCanRest(
  state: GameState,
  actorId: string,
): { canShortRest: boolean; canLongRest: boolean } {
  const allowed = canRestNow(state, actorId);
  return { canShortRest: allowed, canLongRest: allowed };
}

function canRestNow(state: GameState, actorId: string): boolean {
  if (readEncounter(state) !== null) return false;
  const entity = state.entities[actorId];
  if (!entity || entity.system['character'] === undefined) return false;
  return !isDead(entity) && !isDying(entity);
}

function featureCadenceMap(): Readonly<Record<string, 'short' | 'long'>> {
  const map: Record<string, 'short' | 'long'> = {};
  for (const [id, spec] of Object.entries(FEATURE_SPECS)) map[id] = spec.resetCadence;
  return map;
}

/** Usage and `clearsOnRest` effects. Does not tick rounds or break Hide. */
function restCleanup(state: GameState, actor: Entity, cadence: 'short' | 'long'): Resolution {
  const usage = resetUsageEvents(actor, cadence, featureCadenceMap());
  const effects = clearRestEffects(state);
  return { events: [...usage, ...effects.events], facts: [...effects.facts] };
}

function refuseIfCannotRest(
  state: GameState,
  actorId: string,
  flag: 'canShortRest' | 'canLongRest',
) {
  if (!dndCanRest(state, actorId)[flag]) {
    throw new EngineError('invalid_combat_state', 'Cannot rest right now');
  }
}

/** SRD 5.2.1 Short Rest: spend Hit Dice, heal, then short-cadence cleanup. */
export function runShortRest(
  state: GameState,
  actorId: string,
  hitDiceToSpend: number,
  rng: Rng,
): Resolution {
  refuseIfCannotRest(state, actorId, 'canShortRest');
  const actor = state.entities[actorId];
  if (!actor) throw new EngineError('invalid_combat_state', 'Cannot rest right now');
  if (hitDiceToSpend > hitDiceRemaining(actor)) {
    throw new EngineError('invalid_combat_state', 'Not enough Hit Dice remaining');
  }
  const sheet = readCharacter(actor);
  const con = abilityModifier(sheet.abilities.con);
  let rolled = 0;
  for (let i = 0; i < hitDiceToSpend; i += 1) {
    const die = roll(`1d${String(sheet.hitDie)}`, rng).total;
    rolled += Math.max(1, die + con);
  }
  const gain = Math.min(rolled, actor.hp.max - actor.hp.current);
  const healing =
    gain > 0 ? healEvents(actor, gain) : { events: [] as CoreEvent[], facts: [] as Fact[] };
  const events: CoreEvent[] = [...healing.events];
  const facts: Fact[] = [...healing.facts];
  if (hitDiceToSpend > 0) {
    events.push({
      type: 'entity.systemDataSet',
      entityId: actor.id,
      key: 'hitDiceUsed',
      value: readHitDiceUsed(actor) + hitDiceToSpend,
    });
  }
  const cleanup = restCleanup(state, actor, 'short');
  events.push(...cleanup.events);
  facts.push(...cleanup.facts);
  facts.push({
    key: 'rest',
    text: `${actor.name} finishes a Short Rest, spending ${String(hitDiceToSpend)} Hit Dice and regaining ${String(gain)} HP`,
  });
  return { events, facts };
}

/** SRD 5.2.1 Long Rest: full HP, all Hit Dice, slots, long cleanup, Exhaustion −1. No RNG. */
export function runLongRest(state: GameState, actorId: string): Resolution {
  refuseIfCannotRest(state, actorId, 'canLongRest');
  const actor = state.entities[actorId];
  if (!actor) throw new EngineError('invalid_combat_state', 'Cannot rest right now');
  readHitDiceUsed(actor);
  const missing = actor.hp.max - actor.hp.current;
  const healing =
    missing > 0 ? healEvents(actor, missing) : { events: [] as CoreEvent[], facts: [] as Fact[] };
  const events: CoreEvent[] = [...healing.events];
  const facts: Fact[] = [...healing.facts];
  if (readHitDiceUsed(actor) > 0) {
    events.push({
      type: 'entity.systemDataSet',
      entityId: actor.id,
      key: 'hitDiceUsed',
      value: 0,
    });
  }
  if (Object.keys(readSlotsUsed(actor)).length > 0) {
    events.push({
      type: 'entity.systemDataSet',
      entityId: actor.id,
      key: 'spellSlotsUsed',
      value: {},
    });
  }
  const running = applyEvents(state, healing.events);
  const updated = running.entities[actorId];
  if (!updated) throw new EngineError('invalid_combat_state', 'Cannot rest right now');
  const exhaustion = readConditions(updated).exhaustion;
  if (exhaustion > 0) {
    events.push(...conditionEvents(updated, { op: 'setExhaustion', level: exhaustion - 1 }, []));
  }
  const cleanup = restCleanup(state, actor, 'long');
  events.push(...cleanup.events);
  facts.push(...cleanup.facts);
  facts.push({
    key: 'rest',
    text: `${actor.name} finishes a Long Rest, recovering ${String(missing)} HP, all Hit Dice, and spent resources`,
  });
  return { events, facts };
}
