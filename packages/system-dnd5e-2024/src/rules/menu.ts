import {
  EngineError,
  type ActionCost,
  type ActionMenu,
  type Entity,
  type GameState,
  type MenuAction,
} from '@iron-scribe/engine-core';

import type { Catalog } from '../catalog/catalog.js';
import { readMonsterSnapshot } from '../catalog/spawn.js';
import { readCharacter } from './character.js';
import { isIncapacitated, readConditions } from './conditions.js';
import { isDead } from './death-saves.js';
import { expandMultiattackVariants, variantActionId, variantLabel } from './multiattack.js';
import { isSupportedSaveAction } from './resolve-save.js';
import { castableSpells, SPELL_PREFIX, spellMaxTargets } from './spell-data.js';
import { isActionAvailable } from './usage.js';

function isDownedLivingAlly(entity: Entity): boolean {
  return (
    entity.hp.current === 0 &&
    !isDead(entity) &&
    (entity.system['character'] !== undefined || entity.system['attitude'] === 'friendly')
  );
}

function targetsOf(
  state: GameState,
  actorId: string,
  includeDownedAllies: boolean,
): ActionMenu['targets'] {
  return state.spawnOrder
    .filter((id) => {
      if (id === actorId) return false;
      const entity = state.entities[id];
      if (entity?.proximity !== 'engaged') return false;
      return entity.hp.current > 0 || (includeDownedAllies && isDownedLivingAlly(entity));
    })
    .map((id, index) => ({
      alias: `T${String(index + 1)}`,
      entityId: id,
      label: state.entities[id]?.name ?? id,
    }));
}

type Entry = Pick<
  MenuAction,
  'actionId' | 'label' | 'needsTarget' | 'maxTargets' | 'validTargets' | 'cost'
>;

function spellCost(castingTime: string): ActionCost {
  return castingTime === 'Bonus Action' ? 'bonus' : 'action';
}

/** Drop a targeted entry whose `validTargets` is an explicit empty restriction. */
function usableEntry(entry: Entry): boolean {
  return !(
    entry.needsTarget &&
    entry.validTargets !== undefined &&
    entry.validTargets.length === 0
  );
}

function numbered(entries: readonly Entry[]): MenuAction[] {
  return entries.map(({ maxTargets, validTargets, ...entry }, index) => ({
    alias: `A${String(index + 1)}`,
    ...entry,
    ...(maxTargets !== undefined && maxTargets > 1 ? { maxTargets } : {}),
    ...(validTargets !== undefined ? { validTargets } : {}),
  }));
}

function weaponEntries(actor: Entity, catalog: Catalog, validTargets?: readonly string[]): Entry[] {
  return readCharacter(actor).weapons.map((id) => {
    const weapon = catalog.weapons.get(id);
    if (!weapon) throw new Error(`unknown weapon: ${id}`);
    return {
      actionId: `weapon:${id}`,
      label: weapon.name,
      needsTarget: true,
      cost: 'action',
      ...(validTargets !== undefined ? { validTargets } : {}),
    };
  });
}

/** Spells with a rules effect. Healing can target the caster (`:self`) or someone else. */
function spellEntries(
  actor: Entity,
  catalog: Catalog,
  hasOthers: boolean,
  standingTargets?: readonly string[],
): Entry[] {
  return castableSpells(actor, catalog).flatMap((spell): Entry[] => {
    const id = `${SPELL_PREFIX}${spell.id}`;
    const cost = spellCost(spell.castingTime);
    if (spell.heal === null) {
      return [
        {
          actionId: id,
          label: spell.name,
          needsTarget: true,
          maxTargets: spellMaxTargets(spell),
          cost,
          ...(standingTargets !== undefined ? { validTargets: standingTargets } : {}),
        },
      ];
    }
    const entries: Entry[] = [];
    if (actor.hp.current < actor.hp.max) {
      entries.push({
        actionId: `${id}:self`,
        label: `${spell.name} (self)`,
        needsTarget: false,
        cost,
      });
    }
    if (hasOthers) {
      entries.push({ actionId: id, label: spell.name, needsTarget: true, cost });
    }
    return entries;
  });
}

function monsterEntries(actor: Entity): Entry[] {
  const all = readMonsterSnapshot(actor).actions;
  const attacks = all.filter(
    (action) =>
      action.attackBonus !== null &&
      (action.kind === 'melee' || action.kind === 'ranged' || action.kind === 'meleeOrRanged'),
  );
  const saves = all.filter(isSupportedSaveAction);
  const entries: Entry[] = [...attacks, ...saves]
    .filter((action) => isActionAvailable(actor, action))
    .map((action) => ({
      actionId: `monster:${action.id}`,
      label: action.name,
      needsTarget: true,
      ...(action.kind === 'save' ? { maxTargets: 3 } : {}),
    }));
  const variants = expandMultiattackVariants(actor);
  entries.unshift(
    ...variants.map((variant, index) => ({
      actionId: variantActionId(index),
      label: variants.length === 1 ? 'Multiattack' : `Multiattack (${variantLabel(variant)})`,
      needsTarget: true,
      maxTargets: Math.min(3, variant.length),
    })),
  );
  return entries;
}

/** Weapons on a character sheet, or a monster's attacks (Multiattack first when automatable). */
export function buildMenu(state: GameState, actorId: string, catalog: Catalog): ActionMenu {
  const actor = state.entities[actorId];
  if (!actor) throw new EngineError('unknown_entity', `Unknown entity: ${actorId}`);
  const canAct = actor.hp.current > 0 && !isIncapacitated(readConditions(actor));
  const hasHeal =
    canAct &&
    actor.system['character'] !== undefined &&
    castableSpells(actor, catalog).some((spell) => spell.heal !== null);
  const targets = targetsOf(state, actorId, hasHeal);
  if (!canAct) {
    return { actions: [], targets };
  }
  if (actor.system['character'] !== undefined) {
    const standing = targets
      .filter((t) => (state.entities[t.entityId]?.hp.current ?? 0) > 0)
      .map((t) => t.alias);
    const standingTargets = standing.length < targets.length ? standing : undefined;
    const entries = [
      ...weaponEntries(actor, catalog, standingTargets),
      ...spellEntries(actor, catalog, targets.length > 0, standingTargets),
    ].filter(usableEntry);
    return { actions: numbered(entries), targets };
  }
  if (actor.system['monster'] !== undefined) {
    return { actions: numbered(monsterEntries(actor)), targets };
  }
  throw new EngineError('invalid_entity', `${actor.id} has no character or monster`);
}
