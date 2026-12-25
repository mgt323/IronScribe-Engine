import { applyEvents, createInitialState } from '@iron-scribe/engine-core';
import { describe, expect, it } from 'vitest';

import { FEATURE_SPECS } from '../index.js';
import { Character, characterToEntity, readCharacter } from './character.js';
import { INNATE_SORCERY_ID } from './features.js';
import { sampleCharacter } from './testing/sample.js';
import { readUsage, useFeatureEvents, usesLeft } from './usage.js';

describe('Sorcerer levels and limited feature uses (8C.09)', () => {
  it('defaults sorcererLevel to 0 and rejects invalid values', () => {
    const oldSheet = sampleCharacter();
    expect(Character.parse(oldSheet).sorcererLevel).toBe(0);
    expect(Character.safeParse({ ...oldSheet, sorcererLevel: -1 }).success).toBe(false);
    expect(Character.safeParse({ ...oldSheet, sorcererLevel: 21 }).success).toBe(false);
    expect(Character.safeParse({ ...oldSheet, sorcererLevel: 1.5 }).success).toBe(false);
    expect(
      readCharacter(characterToEntity({ ...oldSheet, sorcererLevel: 1 }, 's')).sorcererLevel,
    ).toBe(1);
  });

  it('tracks two Innate Sorcery uses down to zero while preserving other usage state', () => {
    expect(FEATURE_SPECS[INNATE_SORCERY_ID]).toEqual({ maxUses: 2, resetCadence: 'long' });
    const entity = characterToEntity(sampleCharacter({ sorcererLevel: 1 }), 'sorc', {
      name: 'Sorc',
    });
    const base = applyEvents(createInitialState({ seed: 'feat' }), [
      { type: 'entity.spawned', entity },
      {
        type: 'entity.systemDataSet',
        entityId: 'sorc',
        key: 'usage',
        value: { expended: ['breath'], counts: { 'other-feature': 1 } },
      },
    ]);

    const s0 = base.entities['sorc']!;
    expect(usesLeft(s0, INNATE_SORCERY_ID, 2)).toBe(2);

    const s1 = applyEvents(base, useFeatureEvents(s0, INNATE_SORCERY_ID)).entities['sorc']!;
    expect(usesLeft(s1, INNATE_SORCERY_ID, 2)).toBe(1);
    expect(readUsage(s1)).toEqual({
      expended: ['breath'],
      counts: { 'other-feature': 1, [INNATE_SORCERY_ID]: 1 },
    });

    const s2 = applyEvents(base, [
      ...useFeatureEvents(s0, INNATE_SORCERY_ID),
      ...useFeatureEvents(s1, INNATE_SORCERY_ID),
    ]).entities['sorc']!;
    expect(usesLeft(s2, INNATE_SORCERY_ID, 2)).toBe(0);
    expect(readUsage(s2)).toEqual({
      expended: ['breath'],
      counts: { 'other-feature': 1, [INNATE_SORCERY_ID]: 2 },
    });
  });
});
