import {
  EngineError,
  type ActionCost,
  type ActionMenu,
  type Entity,
  type GameState,
  type MenuAction,
  type TurnBudget,
} from '@iron-scribe/engine-core';

import type { Catalog } from '../catalog/catalog.js';
import type { Spell } from '../catalog/schema-spell.js';
import { readMonsterSnapshot } from '../catalog/spawn.js';
import { readCharacter } from './character.js';
import { isIncapacitated, readConditions } from './conditions.js';
import { isDead } from './death-saves.js';
import { featureEntries } from './features.js';
import type { EncounterState } from './initiative.js';
import { expandMultiattackVariants, variantActionId, variantLabel } from './multiattack.js';
import { isSupportedSaveAction } from './resolve-save.js';
import { castableSpells, SPELL_PREFIX, spellMaxTargets } from './spell-data.js';
import { isActionAvailable } from './usage.js';

function isAlly(entity: Entity): boolean {
  return entity.system['character'] !== undefined || entity.system['attitude'] === 'friendly';
}

function isDownedLivingAlly(entity: Entity): boolean {
  return entity.hp.current === 0 && !isDead(entity) && isAlly(entity);
}

function targetsOf(
  state: GameState,
  actorId: string,
  includeDownedAllies: boolean,
  includeSelf = false,
): ActionMenu['targets'] {
  const others = state.spawnOrder.filter((id) => {
    if (id === actorId) return false;
    const entity = state.entities[id];
    if (entity?.proximity !== 'engaged') return false;
    return entity.hp.current > 0 || (includeDownedAllies && isDownedLivingAlly(entity));
  });
  const ids = includeSelf ? [...others, actorId] : others;
  return ids.map((id, index) => ({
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

function encounterOf(state: GameState): EncounterState | null {
  const raw = state.system['encounter'];
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return raw as unknown as EncounterState;
}

function isActiveCharacter(state: GameState, actorId: string, actor: Entity): boolean {
  if (actor.system['character'] === undefined) return false;
  const encounter = encounterOf(state);
  return encounter !== null && encounter.order[encounter.turnIndex]?.entityId === actorId;
}

/** Slot-spending spells drop for the rest of the turn once one slot is spent. */
function menuSpells(actor: Entity, catalog: Catalog, slotSpent: boolean): Spell[] {
  const spells = castableSpells(actor, catalog);
  return slotSpent ? spells.filter((spell) => spell.level === 0) : spells;
}

function legalOnMenu(entry: Entry, targets: ActionMenu['targets']): boolean {
  if (!entry.needsTarget) return true;
  const allowed = entry.validTargets ?? targets.map((target) => target.alias);
  return allowed.some((alias) => targets.some((target) => target.alias === alias));
}

function remainingThisTurn(
  entry: { readonly cost?: ActionCost },
  encounter: EncounterState,
): boolean {
  if (entry.cost === 'action' && encounter.turnActionUsed) return false;
  if (entry.cost === 'bonus' && encounter.turnBonusUsed) return false;
  return true;
}

function budgetOf(entries: readonly Entry[], targets: ActionMenu['targets']): TurnBudget {
  const legal = entries.filter((entry) => legalOnMenu(entry, targets));
  return {
    action: legal.some((entry) => entry.cost === 'action'),
    bonus: legal.some((entry) => entry.cost === 'bonus'),
    canEndTurn: legal.some((entry) => entry.cost === 'endTurn'),
  };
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
  spells: readonly Spell[],
  hasOthers: boolean,
  standingTargets?: readonly string[],
  blessTargets?: readonly string[],
  healTargets?: readonly string[],
): Entry[] {
  return spells.flatMap((spell): Entry[] => {
    const id = `${SPELL_PREFIX}${spell.id}`;
    const cost = spellCost(spell.castingTime);
    if (spell.id === 'bless') {
      return [
        {
          actionId: id,
          label: spell.name,
          needsTarget: true,
          maxTargets: spellMaxTargets(spell),
          cost,
          ...(blessTargets !== undefined ? { validTargets: blessTargets } : {}),
        },
      ];
    }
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
      entries.push({
        actionId: id,
        label: spell.name,
        needsTarget: true,
        cost,
        ...(healTargets !== undefined ? { validTargets: healTargets } : {}),
      });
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
  const active = canAct && isActiveCharacter(state, actorId, actor);
  const encounter = encounterOf(state);
  const rawSpells =
    actor.system['character'] !== undefined
      ? menuSpells(actor, catalog, Boolean(active && encounter?.turnSpellSlotUsed))
      : [];
  const spells =
    active && encounter
      ? rawSpells.filter((spell) =>
          remainingThisTurn({ cost: spellCost(spell.castingTime) }, encounter),
        )
      : rawSpells;
  const hasHeal = canAct && spells.some((spell) => spell.heal !== null);
  const hasBless = canAct && spells.some((spell) => spell.id === 'bless');
  const targets = targetsOf(state, actorId, hasHeal, hasBless);
  if (!canAct) {
    return { actions: [], targets };
  }
  if (active && encounter?.turnEnded) {
    return { actions: [], targets };
  }
  if (actor.system['character'] !== undefined) {
    const others = targets.filter((t) => t.entityId !== actorId);
    const standing = others
      .filter((t) => (state.entities[t.entityId]?.hp.current ?? 0) > 0)
      .map((t) => t.alias);
    const standingTargets = standing.length < targets.length ? standing : undefined;
    const healTargets = hasBless ? others.map((t) => t.alias) : undefined;
    const blessTargets = hasBless
      ? targets
          .filter((t) => {
            if (t.entityId === actorId) return true;
            const ent = state.entities[t.entityId];
            return ent !== undefined && ent.hp.current > 0 && isAlly(ent);
          })
          .map((t) => t.alias)
      : undefined;
    let entries = [
      ...weaponEntries(actor, catalog, standingTargets),
      ...spellEntries(actor, spells, others.length > 0, standingTargets, blessTargets, healTargets),
      ...featureEntries(state, actor),
    ].filter(usableEntry);
    if (active && encounter) {
      entries.push({
        actionId: 'combat:dodge',
        label: 'Dodge',
        needsTarget: false,
        cost: 'action',
      });
      entries = entries.filter(
        (entry) => remainingThisTurn(entry, encounter) && legalOnMenu(entry, targets),
      );
      entries.push({
        actionId: 'combat:end-turn',
        label: 'End Turn',
        needsTarget: false,
        cost: 'endTurn',
      });
      return {
        actions: numbered(entries),
        targets,
        turnBudget: budgetOf(entries, targets),
      };
    }
    return { actions: numbered(entries), targets };
  }
  if (actor.system['monster'] !== undefined) {
    return { actions: numbered(monsterEntries(actor)), targets };
  }
  throw new EngineError('invalid_entity', `${actor.id} has no character or monster`);
}
