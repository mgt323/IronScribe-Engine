import { describe, expect, it } from 'vitest';

import { Character, characterToEntity, readCharacter } from './character.js';
import { sampleCharacter } from './testing/sample.js';

describe('character Hit Die (8D.01)', () => {
  it('parses a legacy sheet with no hitDie as 8', () => {
    const { hitDie: _ignored, ...legacy } = sampleCharacter();
    expect(Character.parse(legacy).hitDie).toBe(8);
  });

  it('round-trips 6, 8, 10 and 12 through characterToEntity and readCharacter', () => {
    for (const hitDie of [6, 8, 10, 12] as const) {
      const sheet = sampleCharacter({ hitDie });
      expect(sheet.hitDie).toBe(hitDie);
      const entity = characterToEntity(sheet, 'hero', { name: 'Hero' });
      expect(readCharacter(entity).hitDie).toBe(hitDie);
    }
  });

  it('rejects 7 and "d8"', () => {
    expect(Character.safeParse({ ...sampleCharacter(), hitDie: 7 }).success).toBe(false);
    expect(Character.safeParse({ ...sampleCharacter(), hitDie: 'd8' }).success).toBe(false);
  });
});
