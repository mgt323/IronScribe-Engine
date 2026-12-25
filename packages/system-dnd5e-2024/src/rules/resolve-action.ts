import type { Rng } from '@iron-scribe/dice';
import {
  EngineError,
  type Entity,
  type Resolution,
  type ResolvedRequest,
  type GameState,
} from '@iron-scribe/engine-core';

import type { Catalog } from '../catalog/catalog.js';
import type { MonsterAction } from '../catalog/schema-monster.js';
import { readMonsterSnapshot } from '../catalog/spawn.js';
import { readEncounter } from './combat.js';
import { entityOf } from './deal-damage.js';
import { addEffect } from './effects.js';
import { INNATE_SORCERY_ID, resolveInnateSorcery } from './features.js';
import type { EncounterState } from './initiative.js';
import { resolveAttack } from './resolve-attack.js';
import { resolveMultiattack } from './resolve-multiattack.js';
import { resolveMonsterSave } from './resolve-save.js';
import { MULTIATTACK_ID } from './multiattack.js';
import { SPELL_PREFIX } from './spell-data.js';
import { resolveSpell } from './spells.js';
import { isActionAvailable, useActionEvents } from './usage.js';

function monsterAction(actor: Entity, request: ResolvedRequest): MonsterAction | undefined {
  const id = request.action.actionId;
  if (!id.startsWith('monster:')) return undefined;
  const wanted = id.slice('monster:'.length);
  if (actor.system['monster'] === undefined) return undefined;
  return readMonsterSnapshot(actor).actions.find((entry) => entry.id === wanted);
}

function dispatch(
  state: GameState,
  request: ResolvedRequest,
  rng: Rng,
  catalog: Catalog,
): Resolution {
  const actor = entityOf(state, request.actorId);
  if (request.action.actionId === 'combat:end-turn') {
    return { events: [], facts: [{ key: 'turn', text: `${actor.name} ends their turn` }] };
  }
  if (request.action.actionId === 'combat:dodge') {
    const added = addEffect(state, {
      kind: 'dodge',
      label: 'Dodge',
      sourceId: actor.id,
      targetIds: [actor.id],
      concentration: false,
      expires: { on: 'startOfTurn', actorId: actor.id, rounds: 1 },
      clearsOnEncounterEnd: true,
      clearsOnIncapacitated: true,
      clearsOnRest: true,
    });
    return {
      events: added.events,
      facts: [{ key: 'effect', text: `${actor.name} takes the Dodge action` }, ...added.facts],
    };
  }
  if (request.action.actionId === INNATE_SORCERY_ID) {
    return resolveInnateSorcery(state, actor.id);
  }
  if (request.action.actionId.startsWith(SPELL_PREFIX)) {
    return resolveSpell(state, request, rng, catalog);
  }
  const action = monsterAction(actor, request);
  if (action && !isActionAvailable(actor, action)) {
    throw new EngineError('invalid_combat_state', `${action.name} has no uses left`);
  }
  if (request.action.actionId.startsWith(MULTIATTACK_ID)) {
    return resolveMultiattack(state, request, rng, catalog);
  }
  const done =
    action?.kind === 'save'
      ? resolveMonsterSave(
          state,
          actor,
          action,
          request.targets.map((target) => target.entityId),
          rng,
          catalog,
        )
      : resolveAttack(state, request, rng, catalog);
  if (!action) return done;
  return { events: [...done.events, ...useActionEvents(actor, action)], facts: done.facts };
}

function spentSpellSlot(request: ResolvedRequest, resolution: Resolution): boolean {
  return resolution.events.some(
    (event) =>
      event.type === 'entity.systemDataSet' &&
      event.entityId === request.actorId &&
      event.key === 'spellSlotsUsed',
  );
}

/** After a successful resolve, record Action/Bonus/slot use for the current combatant. */
function accountTurn(
  state: GameState,
  request: ResolvedRequest,
  resolution: Resolution,
): Resolution {
  const encounter = readEncounter(state);
  if (!encounter || encounter.order[encounter.turnIndex]?.entityId !== request.actorId) {
    return resolution;
  }
  const cost = request.action.cost ?? 'action';
  const next: EncounterState = {
    ...encounter,
    ...(cost === 'action' ? { turnActionUsed: true } : {}),
    ...(cost === 'bonus' ? { turnBonusUsed: true } : {}),
    ...(cost === 'endTurn' ? { turnEnded: true } : {}),
    ...(spentSpellSlot(request, resolution) ? { turnSpellSlotUsed: true } : {}),
  };
  return {
    events: [
      ...resolution.events,
      { type: 'state.systemDataSet', key: 'encounter', value: next as never },
    ],
    facts: resolution.facts,
  };
}

/**
 * The one entry point for menu actions: weapon and monster attacks, Multiattack, monster
 * save actions, and character spells. A limited monster action records its use as an event.
 * Successful resolution by the current combatant also records turn spending.
 */
export function resolveAction(
  state: GameState,
  request: ResolvedRequest,
  rng: Rng,
  catalog: Catalog,
): Resolution {
  return accountTurn(state, request, dispatch(state, request, rng, catalog));
}
