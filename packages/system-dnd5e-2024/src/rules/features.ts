import {
  EngineError,
  type Entity,
  type GameState,
  type MenuAction,
  type Resolution,
} from '@iron-scribe/engine-core';

import { readCharacter } from './character.js';
import { addEffect, hasEffect } from './effects.js';
import { useFeatureEvents, usesLeft } from './usage.js';

export const INNATE_SORCERY_ID = 'feature:innate-sorcery';

export interface FeatureSpec {
  readonly maxUses: number;
  readonly resetCadence: 'short' | 'long';
}

export const FEATURE_SPECS: Readonly<Record<string, FeatureSpec>> = {
  [INNATE_SORCERY_ID]: { maxUses: 2, resetCadence: 'long' },
};

const INNATE_SORCERY_MAX_USES = 2;

export type FeatureEntry = Pick<MenuAction, 'actionId' | 'label' | 'needsTarget' | 'cost'>;

function canActivateInnateSorcery(state: GameState, actor: Entity): boolean {
  const sheet = readCharacter(actor);
  return (
    sheet.sorcererLevel >= 1 &&
    usesLeft(actor, INNATE_SORCERY_ID, INNATE_SORCERY_MAX_USES) > 0 &&
    !hasEffect(state, actor.id, 'innate-sorcery')
  );
}

/** Class feature menu entries for a character (currently Innate Sorcery). */
export function featureEntries(state: GameState, actor: Entity): FeatureEntry[] {
  if (!canActivateInnateSorcery(state, actor)) return [];
  return [
    {
      actionId: INNATE_SORCERY_ID,
      label: 'Innate Sorcery',
      needsTarget: false,
      cost: 'bonus',
    },
  ];
}

/** Activates Innate Sorcery (Bonus Action, 10 rounds, non-Concentration, clears on rest). */
export function resolveInnateSorcery(state: GameState, actorId: string): Resolution {
  const actor = state.entities[actorId];
  if (!actor) throw new EngineError('unknown_entity', `Unknown entity: ${actorId}`);
  const sheet = readCharacter(actor);
  if (sheet.sorcererLevel < 1) {
    throw new EngineError('invalid_combat_state', `${actorId} has no Sorcerer levels`);
  }
  if (hasEffect(state, actorId, 'innate-sorcery')) {
    throw new EngineError('invalid_combat_state', 'Innate Sorcery is already active');
  }
  if (usesLeft(actor, INNATE_SORCERY_ID, INNATE_SORCERY_MAX_USES) <= 0) {
    throw new EngineError('invalid_combat_state', 'No Innate Sorcery uses remaining');
  }
  const useEvents = useFeatureEvents(actor, INNATE_SORCERY_ID);
  const added = addEffect(state, {
    kind: 'innate-sorcery',
    label: 'Innate Sorcery',
    sourceId: actor.id,
    targetIds: [actor.id],
    concentration: false,
    expires: { on: 'startOfTurn', actorId: actor.id, rounds: 10 },
    clearsOnEncounterEnd: false,
    clearsOnIncapacitated: false,
    clearsOnRest: true,
  });
  return {
    events: [...useEvents, ...added.events],
    facts: [{ key: 'effect', text: `${actor.name} activates Innate Sorcery` }, ...added.facts],
  };
}
