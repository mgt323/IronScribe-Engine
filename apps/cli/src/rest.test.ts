import { describe, expect, it } from 'vitest';

import { ARCHETYPE_LABEL } from './archetypes.js';
import { defaultAdventurerSheet, defaultSorcererSheet } from './index.js';

describe('CLI rest presets (8D.01)', () => {
  it('stores Rogue hitDie 8 and Sorcerer hitDie 6 without changing HP maxima or labels', () => {
    const rogue = defaultAdventurerSheet();
    const sorcerer = defaultSorcererSheet();
    expect(rogue.hitDie).toBe(8);
    expect(sorcerer.hitDie).toBe(6);
    expect(rogue.hpMax).toBe(10);
    expect(sorcerer.hpMax).toBe(8);
    expect(ARCHETYPE_LABEL.rogue.hitDie).toBe('d8');
    expect(ARCHETYPE_LABEL.sorcerer.hitDie).toBe('d6');
  });
});
