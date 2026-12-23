import type { Rng } from '@iron-scribe/dice';
import type { CoreEvent, Entity, Fact, GameState } from '@iron-scribe/engine-core';

import type { Weapon } from '../catalog/schema.js';
import type { AttackResult } from './attack.js';
import type { Character } from './character.js';
import { isIncapacitated, readConditions } from './conditions.js';
import { rollDice, type DamagePart } from './damage.js';
import type { EncounterState } from './initiative.js';

/** SRD 5.2.1 Rogue, Sneak Attack: 1d6 at level 1, +1d6 every two levels, 10d6 at level 20. */
export function sneakAttackDice(rogueLevel: number): number {
  return rogueLevel <= 0 ? 0 : Math.ceil(Math.min(rogueLevel, 20) / 2);
}

/** Dice for a weapon: a Rogue's finesse or ranged weapon only, else 0. */
export function sneakDiceFor(sheet: Character, weapon: Weapon): number {
  const eligible = weapon.properties.includes('finesse') || weapon.kind === 'ranged';
  return eligible ? sneakAttackDice(sheet.rogueLevel) : 0;
}

/** Turn key `round:turnIndex`, or null outside an encounter (no turn to count). */
function turnKey(state: GameState): string | null {
  const raw = state.system['encounter'];
  if (raw == null || typeof raw !== 'object') return null;
  const encounter = raw as unknown as EncounterState;
  return `${String(encounter.round)}:${String(encounter.turnIndex)}`;
}

function onAttackerSide(entity: Entity): boolean {
  return entity.system['attitude'] === undefined || entity.system['attitude'] === 'friendly';
}

/** Theater of the mind: an engaged, conscious ally of the attacker counts as within 5 feet. */
function hasAdjacentAlly(state: GameState, attacker: Entity, target: Entity): boolean {
  return state.spawnOrder.some((id) => {
    const other = state.entities[id];
    return (
      other !== undefined &&
      other.id !== attacker.id &&
      other.id !== target.id &&
      other.proximity === 'engaged' &&
      other.hp.current > 0 &&
      onAttackerSide(other) &&
      !isIncapacitated(readConditions(other))
    );
  });
}

/**
 * Whether this hit adds Sneak Attack (once per turn): Advantage on the roll, or an adjacent
 * ally of the attacker and no Disadvantage. Disadvantage always cancels it, even when
 * Advantage cancelled it out of the roll.
 */
export function sneakAttackApplies(
  state: GameState,
  attacker: Entity,
  target: Entity,
  dice: number,
  result: AttackResult,
): boolean {
  if (dice <= 0 || result.hadDisadvantage) return false;
  const key = turnKey(state);
  if (key !== null && attacker.system['sneakAttackTurn'] === key) return false;
  return result.hadAdvantage || hasAdjacentAlly(state, attacker, target);
}

/** Rolls the extra dice (doubled on a critical hit), adds them to the first damage part. */
export function sneakAttackEvents(
  state: GameState,
  attacker: Entity,
  dice: number,
  critical: boolean,
  rng: Rng,
  parts: readonly DamagePart[],
): { parts: DamagePart[]; events: CoreEvent[]; fact: Fact } {
  const extra = rollDice(`${String(dice)}d6`, rng, critical);
  const [first, ...rest] = parts;
  const merged: DamagePart[] = first
    ? [{ ...first, amount: first.amount + extra }, ...rest]
    : [{ type: 'piercing', amount: extra }];
  const key = turnKey(state);
  const events: CoreEvent[] =
    key === null
      ? []
      : [
          {
            type: 'entity.systemDataSet',
            entityId: attacker.id,
            key: 'sneakAttackTurn',
            value: key,
          },
        ];
  return {
    parts: merged,
    events,
    fact: { key: 'sneak', text: `Sneak Attack +${String(extra)} (${String(dice)}d6)` },
  };
}
