import {
  applyEvents,
  EngineError,
  type CombatStep,
  type CoreEvent,
  type Entity,
  type EntityId,
  type Fact,
  type GameState,
  type Procedure,
  type Resolution,
} from '@iron-scribe/engine-core';

import type { Catalog } from '../catalog/catalog.js';
import { isIncapacitated, readConditions } from './conditions.js';
import { isDead, isDying } from './death-saves.js';
import { clearEncounterEndEffects, tickEffects } from './effects.js';
import type { EncounterState } from './initiative.js';
import { hydraTurnEnd } from './hydra.js';
import { buildMenu } from './menu.js';
import { chooseNpcAction } from './npc-policy.js';
import { expendedRecharges } from './usage.js';

/** The active encounter, or null when none is stored (absent, or set to null). */
export function readEncounter(state: GameState): EncounterState | null {
  const raw = state.system['encounter'];
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return raw as unknown as EncounterState;
}

function livingHostile(entity: Entity | undefined): boolean {
  return (
    entity?.proximity === 'engaged' &&
    entity.hp.current > 0 &&
    entity.system['attitude'] === 'hostile'
  );
}

function nearbyHostile(entity: Entity | undefined): boolean {
  return (
    entity?.proximity === 'nearby' &&
    entity.hp.current > 0 &&
    entity.system['attitude'] === 'hostile'
  );
}

function hasLivingHostiles(state: GameState): boolean {
  return state.spawnOrder.some((id) => livingHostile(state.entities[id]));
}

function canAct(entity: Entity | undefined): boolean {
  return (
    entity?.proximity === 'engaged' &&
    entity.hp.current > 0 &&
    !isIncapacitated(readConditions(entity))
  );
}

const advanceTurn = (label: string): CombatStep => ({
  kind: 'procedure',
  label,
  procedure: { kind: 'advanceTurn' },
});

/**
 * What the player's situation is, for status lines and the CLI.
 * - `none`: no encounter and the hero is fine
 * - `active`: an encounter runs and the hero can act
 * - `dying`: 0 HP, rolling Death Saving Throws on their turns
 * - `suspended`: the hero cannot act (stable at 0 HP, or incapacitated) and is not dying
 * - `dead`: terminal; the hero died and nothing more happens
 */
export type CombatPhase = 'none' | 'active' | 'dying' | 'suspended' | 'dead';

export function combatPhase(state: GameState, playerId: EntityId): CombatPhase {
  const player = state.entities[playerId];
  if (isDead(player)) return 'dead';
  if (isDying(player)) return 'dying';
  if (!readEncounter(state)) return 'none';
  return canAct(player) ? 'active' : 'suspended';
}

/**
 * The next engine-run step of an active encounter, or null when the player is up
 * (to act, or to roll a death save), the encounter is suspended (player cannot act
 * and is not dying, or is dead), or there is none.
 * An `action` step is followed by `turnEnd`; `procedure` steps end their own turn.
 * An NPC first rolls recharge for expended abilities, then follows `chooseNpcAction`
 * (`npc-policy.ts`). Iron Scribe tactical policy (not an SRD rule): an unconscious dying
 * hero is not on an NPC's target list, so hostiles hold their turn and the solo hero gets
 * to roll Death Saving Throws turn by turn instead of dying in the same round.
 */
export function dndNextCombatStep(
  state: GameState,
  playerId: EntityId,
  catalog: Catalog,
): CombatStep | null {
  const encounter = readEncounter(state);
  if (!encounter) return null;
  const phase = combatPhase(state, playerId);
  if (phase === 'dead' || phase === 'suspended') return null;
  const nearbyCanJoin = encounter.round >= 2 || !hasLivingHostiles(state);
  if (nearbyCanJoin && state.spawnOrder.some((id) => nearbyHostile(state.entities[id]))) {
    return {
      kind: 'procedure',
      label: 'Nearby hostiles join',
      procedure: { kind: 'engageNearby' },
    };
  }
  if (!hasLivingHostiles(state)) {
    return { kind: 'procedure', label: 'End of combat', procedure: { kind: 'endEncounter' } };
  }
  if (encounter.turnIndex >= encounter.order.length) {
    return {
      kind: 'procedure',
      label: 'Next round',
      procedure: { kind: 'advanceRound' },
    };
  }
  const currentId = encounter.order[encounter.turnIndex]?.entityId;
  if (currentId === undefined || currentId === playerId) return null;
  const npc = state.entities[currentId];
  const name = npc?.name ?? currentId;
  if (!npc || !livingHostile(npc)) return advanceTurn(`${name} skips a turn`);
  if (!encounter.recharged?.includes(currentId) && expendedRecharges(npc).length > 0) {
    return {
      kind: 'procedure',
      label: `${name} recharge`,
      procedure: { kind: 'recharge', actorId: currentId },
    };
  }
  const request = chooseNpcAction(state, currentId, playerId, catalog);
  if (!request) return advanceTurn(phase === 'dying' ? `${name} holds` : `${name} has no action`);
  return { kind: 'action', request };
}

export function dndTurnEnd(
  state: GameState,
  actorId: EntityId,
  catalog?: Catalog,
): Procedure | null {
  const encounter = readEncounter(state);
  if (!encounter || encounter.order[encounter.turnIndex]?.entityId !== actorId) return null;
  const actor = state.entities[actorId];
  if (
    encounter.turnEnded ||
    catalog === undefined ||
    actor?.system['character'] === undefined ||
    !canAct(actor)
  ) {
    return { kind: 'advanceTurn' };
  }
  const menu = buildMenu(state, actorId, catalog);
  return menu.actions.some((action) => action.cost !== 'endTurn') ? null : { kind: 'advanceTurn' };
}

/** Encounter state for a new turn or round: recharge and turn spending reset. */
function freshTurn(encounter: EncounterState): EncounterState {
  const {
    recharged: _recharged,
    turnActionUsed: _turnActionUsed,
    turnBonusUsed: _turnBonusUsed,
    turnEnded: _turnEnded,
    turnSpellSlotUsed: _turnSpellSlotUsed,
    ...rest
  } = encounter;
  return rest;
}

function canTickStart(state: GameState, actorId: string | undefined): boolean {
  if (actorId === undefined) return false;
  const entity = state.entities[actorId];
  return entity !== undefined && entity.proximity !== 'gone' && !isDead(entity);
}

/** `advanceTurn`, `advanceRound` and `endEncounter`: pure state changes, no dice. */
export function runCombatProcedure(
  state: GameState,
  kind: 'advanceTurn' | 'advanceRound' | 'endEncounter',
): Resolution {
  const encounter = readEncounter(state);
  if (!encounter) throw new EngineError('invalid_combat_state', 'No active encounter');
  const setEncounter = (value: EncounterState | null): CoreEvent => ({
    type: 'state.systemDataSet',
    key: 'encounter',
    value: value as never,
  });
  if (kind === 'endEncounter') {
    if (hasLivingHostiles(state)) {
      throw new EngineError('invalid_combat_state', 'Hostile creatures are still standing');
    }
    const cleared = clearEncounterEndEffects(state);
    return { events: [setEncounter(null), ...cleared.events], facts: cleared.facts };
  }
  if (kind === 'advanceRound') {
    if (encounter.turnIndex < encounter.order.length) {
      throw new EngineError('invalid_combat_state', 'The round is not over');
    }
    const events: CoreEvent[] = [
      setEncounter({
        ...freshTurn(encounter),
        round: encounter.round + 1,
        turnIndex: 0,
        acted: [],
      }),
    ];
    const facts: Fact[] = [];
    const firstId = encounter.order[0]?.entityId;
    if (canTickStart(state, firstId) && firstId !== undefined) {
      const ticked = tickEffects(state, 'startOfTurn', firstId);
      events.push(...ticked.events);
      facts.push(...ticked.facts);
    }
    return { events, facts };
  }
  const current = encounter.order[encounter.turnIndex];
  if (!current) throw new EngineError('invalid_combat_state', 'Nobody is left to act this round');
  const nextIndex = encounter.turnIndex + 1;
  const events: CoreEvent[] = [
    setEncounter({
      ...freshTurn(encounter),
      turnIndex: nextIndex,
      acted: [...encounter.acted, current.entityId],
    }),
  ];
  const facts: Fact[] = [];
  let running = applyEvents(state, events);

  const outTick = tickEffects(running, 'endOfTurn', current.entityId);
  if (outTick.events.length > 0 || outTick.facts.length > 0) {
    events.push(...outTick.events);
    facts.push(...outTick.facts);
    running = applyEvents(running, outTick.events);
  }

  const hydra = hydraTurnEnd(running, current.entityId);
  if (hydra.events.length > 0 || hydra.facts.length > 0) {
    events.push(...hydra.events);
    facts.push(...hydra.facts);
    running = applyEvents(running, hydra.events);
  }

  const nextId = encounter.order[nextIndex]?.entityId;
  if (canTickStart(running, nextId) && nextId !== undefined) {
    const inTick = tickEffects(running, 'startOfTurn', nextId);
    events.push(...inTick.events);
    facts.push(...inTick.facts);
  }
  return { events, facts };
}
