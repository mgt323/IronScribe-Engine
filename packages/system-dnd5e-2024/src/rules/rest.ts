import type { Entity, GameState } from '@iron-scribe/engine-core';
import { z } from 'zod';

import { readCharacter } from './character.js';
import { readEncounter } from './combat.js';
import { isDead, isDying } from './death-saves.js';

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
