import type { Entity, GameState } from '@iron-scribe/engine-core';

import type { Catalog } from '../catalog/catalog.js';
import { ABILITIES, type Ability } from '../catalog/schema.js';
import { readCharacter, type Character } from './character.js';
import { readCreature } from './creature.js';
import { hasEffect } from './effects.js';
import { FEATURE_SPECS } from './features.js';
import { proficiencyBonus } from './modifiers.js';
import { hitDiceRemaining } from './rest.js';
import { readSlotsUsed, spellAttackBonus, spellSaveDc } from './spell-data.js';
import { usesLeft } from './usage.js';

export interface DndSaveView {
  readonly id: Ability;
  readonly label: string;
  readonly bonus: number;
  readonly proficient: boolean;
}

export interface DndSkillView {
  readonly id: string;
  readonly label: string;
  readonly bonus: number;
  readonly proficient: boolean;
  readonly expertise: boolean;
}

export interface DndSpellSlotView {
  readonly level: number;
  readonly remaining: number;
  readonly max: number;
}

export interface DndSpellSummaryView {
  readonly id: string;
  readonly name: string;
}

export interface DndSpellcastingView {
  readonly ability: Ability;
  readonly attackBonus: number;
  readonly saveDc: number;
  readonly cantrips: readonly DndSpellSummaryView[];
  readonly preparedSpells: readonly DndSpellSummaryView[];
  readonly slots: readonly DndSpellSlotView[];
}

export interface DndFeatureView {
  readonly id: string;
  readonly label: string;
  readonly remaining: number;
  readonly max: number;
}

export interface DndCharacterSheetView {
  readonly level: number;
  readonly hitDie: 6 | 8 | 10 | 12;
  readonly hitDiceRemaining: number;
  readonly hitDiceMax: number;
  readonly hp: { readonly current: number; readonly max: number };
  readonly ac: number;
  readonly proficiencyBonus: number;
  readonly saves: readonly DndSaveView[];
  readonly skills: readonly DndSkillView[];
  readonly weapons: readonly string[];
  readonly armor: string | null;
  readonly shield: boolean;
  readonly spellcasting: DndSpellcastingView | null;
  readonly features: readonly DndFeatureView[];
}

function buildSpellcastingView(
  state: GameState,
  entity: Entity,
  sheet: Character,
  catalog: Catalog,
): DndSpellcastingView | null {
  if (sheet.spellcastingAbility === null) return null;
  const used = readSlotsUsed(entity);
  const innate = hasEffect(state, entity.id, 'innate-sorcery');
  const spellList = (ids: readonly string[]): DndSpellSummaryView[] =>
    ids.map((id) => ({ id, name: catalog.spells.get(id)?.name ?? id }));
  return {
    ability: sheet.spellcastingAbility,
    attackBonus: spellAttackBonus(sheet),
    saveDc: spellSaveDc(sheet) + (innate ? 1 : 0),
    cantrips: spellList(sheet.cantrips),
    preparedSpells: spellList(sheet.preparedSpells),
    slots: Object.entries(sheet.spellSlots).map(([level, max]) => ({
      level: Number(level),
      remaining: Math.max(0, max - (used[level] ?? 0)),
      max,
    })),
  };
}

function buildFeatureViews(entity: Entity, sheet: Character): DndFeatureView[] {
  const features: DndFeatureView[] = [];
  if (sheet.sorcererLevel >= 1) {
    const spec = FEATURE_SPECS['feature:innate-sorcery'];
    if (spec) {
      features.push({
        id: 'feature:innate-sorcery',
        label: 'Innate Sorcery',
        remaining: usesLeft(entity, 'feature:innate-sorcery', spec.maxUses),
        max: spec.maxUses,
      });
    }
  }
  return features;
}

/** Projects a character actor's sheet, returning `null` for non-character actors. */
export function buildCharacterSheetView(
  state: GameState,
  actorId: string,
  catalog: Catalog,
): DndCharacterSheetView | null {
  const entity = state.entities[actorId];
  if (!entity || entity.system['character'] === undefined) return null;
  const sheet = readCharacter(entity);
  const creature = readCreature(entity, catalog);
  const skillMap = new Map(sheet.skillProficiencies.map((entry) => [entry.skill, entry]));
  return {
    level: sheet.level,
    hitDie: sheet.hitDie,
    hitDiceRemaining: hitDiceRemaining(entity),
    hitDiceMax: sheet.level,
    hp: { current: entity.hp.current, max: entity.hp.max },
    ac: creature.ac,
    proficiencyBonus: proficiencyBonus(sheet.level),
    saves: ABILITIES.map((id) => ({
      id,
      label: catalog.abilityScores.get(id)?.name ?? id.toUpperCase(),
      bonus: creature.saveBonus(id),
      proficient: sheet.saveProficiencies.includes(id),
    })),
    skills: catalog.skills.list().map((skill) => {
      const prof = skillMap.get(skill.id);
      return {
        id: skill.id,
        label: skill.name,
        bonus: creature.skillBonus(skill.id),
        proficient: prof !== undefined,
        expertise: prof?.expertise ?? false,
      };
    }),
    weapons: [...sheet.weapons],
    armor: sheet.armor,
    shield: sheet.shield,
    spellcasting: buildSpellcastingView(state, entity, sheet, catalog),
    features: buildFeatureViews(entity, sheet),
  };
}
