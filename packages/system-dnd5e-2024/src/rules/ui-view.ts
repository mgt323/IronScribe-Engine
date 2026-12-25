import type { Entity, EntityId, GameState, TurnBudget } from '@iron-scribe/engine-core';

import type { Catalog } from '../catalog/catalog.js';
import { combatPhase, readEncounter, type CombatPhase } from './combat.js';
import { readConditions } from './conditions.js';
import { readCreature } from './creature.js';
import { readDeathSaves, type DeathSaveState } from './death-saves.js';
import { concentratingEffect, effectsOn, type EffectKind } from './effects.js';
import { buildMenu } from './menu.js';
import { dndCanRest } from './rest.js';
import { buildCharacterSheetView, type DndCharacterSheetView } from './ui-sheet.js';

export type { DndCharacterSheetView } from './ui-sheet.js';

export type DndAttitudeValue = 'hostile' | 'neutral' | 'friendly';

export interface DndEntityEffectView {
  readonly id: string;
  readonly kind: EffectKind;
  readonly label: string;
  readonly roundsRemaining: number;
}

export interface DndEntityView {
  readonly id: EntityId;
  readonly name: string;
  readonly hp: { readonly current: number; readonly max: number };
  readonly ac: number;
  readonly attitude: DndAttitudeValue | null;
  readonly conditions: readonly string[];
  readonly exhaustion: number;
  readonly deathSaves: DeathSaveState | null;
  readonly effects: readonly DndEntityEffectView[];
  readonly concentratingOn: { readonly id: string; readonly label: string } | null;
}

export interface DndCombatView {
  readonly active: boolean;
  readonly round: number;
  readonly phase: CombatPhase;
  readonly currentActorId: EntityId | null;
  readonly turnBudget: TurnBudget | null;
}

export interface DndUiView {
  readonly combat: DndCombatView;
  readonly canShortRest: boolean;
  readonly canLongRest: boolean;
  readonly engaged: readonly DndEntityView[];
  readonly nearby: readonly DndEntityView[];
  readonly sheet: DndCharacterSheetView | null;
}

function readAttitude(entity: Entity): DndAttitudeValue | null {
  const raw = entity.system['attitude'];
  if (raw === 'hostile' || raw === 'neutral' || raw === 'friendly') return raw;
  return null;
}

function projectEntity(state: GameState, entity: Entity, catalog: Catalog): DndEntityView {
  const creature = readCreature(entity, catalog);
  const conditionState = readConditions(entity);
  const concentrating = concentratingEffect(state, entity.id);
  return {
    id: entity.id,
    name: entity.name,
    hp: { current: entity.hp.current, max: entity.hp.max },
    ac: creature.ac,
    attitude: readAttitude(entity),
    conditions: [...conditionState.ids],
    exhaustion: conditionState.exhaustion,
    deathSaves: readDeathSaves(entity),
    effects: effectsOn(state, entity.id).map((effect) => ({
      id: effect.id,
      kind: effect.kind,
      label: effect.label,
      roundsRemaining: effect.expires.rounds,
    })),
    concentratingOn: concentrating ? { id: concentrating.id, label: concentrating.label } : null,
  };
}

/** Projects engaged and nearby entities in spawn order, omitting gone entities. */
export function buildSceneEntities(
  state: GameState,
  catalog: Catalog,
): { readonly engaged: readonly DndEntityView[]; readonly nearby: readonly DndEntityView[] } {
  const engaged: DndEntityView[] = [];
  const nearby: DndEntityView[] = [];
  for (const id of state.spawnOrder) {
    const entity = state.entities[id];
    if (!entity || entity.proximity === 'gone') continue;
    const view = projectEntity(state, entity, catalog);
    if (entity.proximity === 'engaged') {
      engaged.push(view);
    } else {
      nearby.push(view);
    }
  }
  return { engaged, nearby };
}

/** Projects combat state, active turn budget, and rest eligibility for `actorId`. */
export function buildCombatView(
  state: GameState,
  actorId: EntityId,
  catalog: Catalog,
): {
  readonly combat: DndCombatView;
  readonly canShortRest: boolean;
  readonly canLongRest: boolean;
} {
  const encounter = readEncounter(state);
  const phase = combatPhase(state, actorId);
  const currentActorId = encounter
    ? (encounter.order[encounter.turnIndex]?.entityId ?? null)
    : null;
  const turnBudget = buildMenu(state, actorId, catalog).turnBudget ?? null;
  const { canShortRest, canLongRest } = dndCanRest(state, actorId);
  return {
    combat: {
      active: encounter !== null,
      round: encounter?.round ?? 0,
      phase,
      currentActorId,
      turnBudget,
    },
    canShortRest,
    canLongRest,
  };
}

/** Pure UI projection of combat, scene entities, rest eligibility, and character sheet. */
export function buildDndUiView(state: GameState, actorId: EntityId, catalog: Catalog): DndUiView {
  const { combat, canShortRest, canLongRest } = buildCombatView(state, actorId, catalog);
  const { engaged, nearby } = buildSceneEntities(state, catalog);
  const sheet = buildCharacterSheetView(state, actorId, catalog);
  return {
    combat,
    canShortRest,
    canLongRest,
    engaged,
    nearby,
    sheet,
  };
}
