import { createScriptedRng } from '@iron-scribe/dice';
import {
  applyEvents,
  createInitialState,
  type Entity,
  type GameState,
} from '@iron-scribe/engine-core';
import { describe, expect, it } from 'vitest';

import { loadCatalog } from '../catalog/catalog.js';
import { characterToEntity } from './character.js';
import { dealDamage } from './deal-damage.js';
import { exhaustionOutcome } from './death-saves.js';
import { addEffect, concentratingEffect, hasEffect, readEffects } from './effects.js';
import { sampleCharacter } from './testing/sample.js';

const catalog = loadCatalog();

function makeHero(
  id: string,
  overrides: Parameters<typeof sampleCharacter>[0] = {},
  patch: Partial<Entity> = {},
): Entity {
  const base = characterToEntity(
    sampleCharacter({
      hpMax: 40,
      abilities: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 16 },
      ...overrides,
    }),
    id,
    { name: id },
  );
  return { ...base, ...patch };
}

function makeState(...actors: Entity[]): GameState {
  return applyEvents(
    createInitialState({ seed: 'conc-test' }),
    actors.map((entity) => ({ type: 'entity.spawned', entity })),
  );
}

function withBless(state: GameState, sourceId: string, targetIds: string[]): GameState {
  return applyEvents(
    state,
    addEffect(state, {
      kind: 'bless',
      label: 'Bless',
      sourceId,
      targetIds,
      concentration: true,
      expires: { on: 'startOfTurn', actorId: sourceId, rounds: 10 },
      clearsOnEncounterEnd: false,
      clearsOnIncapacitated: false,
      clearsOnRest: true,
    }).events,
  );
}

function withDodge(state: GameState, actorId: string): GameState {
  return applyEvents(
    state,
    addEffect(state, {
      kind: 'dodge',
      label: 'Dodge',
      sourceId: actorId,
      targetIds: [actorId],
      concentration: false,
      expires: { on: 'startOfTurn', actorId, rounds: 1 },
      clearsOnEncounterEnd: true,
      clearsOnIncapacitated: true,
      clearsOnRest: true,
    }).events,
  );
}

describe('Concentration checks after damage (8C.05)', () => {
  it('uses DC 10 for small damage and preserves the effect on success', () => {
    const state = withBless(makeState(makeHero('caster'), makeHero('ally')), 'caster', [
      'caster',
      'ally',
    ]);
    // Self-blessed: rolls 1d4 (1) then d20 (9) -> 9 + 1 = 10 vs DC 10 -> success
    const rng = createScriptedRng([1, 9]);
    const res = dealDamage(state, 'caster', [{ type: 'slashing', amount: 5 }], false, catalog, rng);
    const next = applyEvents(state, res.events);
    expect(concentratingEffect(next, 'caster')).not.toBeNull();
    expect(hasEffect(next, 'ally', 'bless')).toBe(true);
    const fact = res.facts.find((f) => f.key === 'concentration');
    expect(fact?.text).toContain('DC 10');
    expect(fact?.text).toContain('10');
    expect(fact?.text).toContain('+1 (Bless 1d4)');
    expect(fact?.text).toContain('success');
  });

  it('uses DC 12 for 25 total summed damage and drops all targets on failure', () => {
    const state = withBless(makeState(makeHero('caster'), makeHero('ally')), 'caster', [
      'caster',
      'ally',
    ]);
    // Self-blessed: rolls 1d4 (1) then d20 (10) -> 10 + 1 = 11 vs DC 12 -> failure
    const rng = createScriptedRng([1, 10]);
    const res = dealDamage(
      state,
      'caster',
      [
        { type: 'slashing', amount: 15 },
        { type: 'fire', amount: 10 },
      ],
      false,
      catalog,
      rng,
    );
    const next = applyEvents(state, res.events);
    expect(concentratingEffect(next, 'caster')).toBeNull();
    expect(hasEffect(next, 'ally', 'bless')).toBe(false);
    expect(readEffects(next)).toEqual([]);
    const concFacts = res.facts.filter((f) => f.key === 'concentration');
    expect(concFacts.some((f) => f.text.includes('DC 12') && f.text.includes('failure'))).toBe(
      true,
    );
    expect(concFacts.some((f) => f.text.includes('loses Concentration'))).toBe(true);
  });

  it('includes proficient CON save bonus and Exhaustion penalty', () => {
    const baseCaster = makeHero('caster', {
      level: 1,
      abilities: { str: 10, dex: 10, con: 14, int: 10, wis: 10, cha: 16 },
      saveProficiencies: ['con'],
    });
    const caster: Entity = {
      ...baseCaster,
      system: { ...baseCaster.system, conditions: { ids: [], exhaustion: 1 } },
    };
    // saveBonus('con') = +2 (CON) + 2 (prof) = +4; exhaustion = -2; net +2
    const state = withBless(makeState(caster), 'caster', ['caster']);
    // 1d4 (1) + d20 (7) + 2 = 10 vs DC 10 -> success
    const rng = createScriptedRng([1, 7]);
    const res = dealDamage(
      state,
      'caster',
      [{ type: 'bludgeoning', amount: 6 }],
      false,
      catalog,
      rng,
    );
    const next = applyEvents(state, res.events);
    expect(concentratingEffect(next, 'caster')).not.toBeNull();
    expect(
      res.facts.some(
        (f) => f.key === 'concentration' && f.text.includes('10 +1 (Bless 1d4) vs DC 10'),
      ),
    ).toBe(true);
  });

  it('does not roll for zero damage, non-casters, incapacitated casters, or 0 HP', () => {
    const caster = makeHero('caster');
    const ally = makeHero('ally');
    const base = withBless(makeState(caster, ally), 'caster', ['caster', 'ally']);

    // Zero damage
    const rZero = dealDamage(
      base,
      'caster',
      [{ type: 'slashing', amount: 0 }],
      false,
      catalog,
      createScriptedRng([]),
    );
    expect(rZero.facts.filter((f) => f.key === 'concentration')).toEqual([]);

    // Non-caster taking damage
    const rAlly = dealDamage(
      base,
      'ally',
      [{ type: 'slashing', amount: 5 }],
      false,
      catalog,
      createScriptedRng([]),
    );
    expect(rAlly.facts.filter((f) => f.key === 'concentration')).toEqual([]);

    // Blessed non-caster falling to 0 HP does NOT break caster's spell
    const rAllyDown = dealDamage(
      base,
      'ally',
      [{ type: 'slashing', amount: 40 }],
      false,
      catalog,
      createScriptedRng([]),
    );
    const afterAllyDown = applyEvents(base, rAllyDown.events);
    expect(hasEffect(afterAllyDown, 'caster', 'bless')).toBe(true);
    expect(hasEffect(afterAllyDown, 'ally', 'bless')).toBe(true);

    // Caster dropping to 0 HP clears Concentration without rolling
    const rCasterDown = dealDamage(
      base,
      'caster',
      [{ type: 'slashing', amount: 40 }],
      false,
      catalog,
      createScriptedRng([]),
    );
    const afterCasterDown = applyEvents(base, rCasterDown.events);
    expect(concentratingEffect(afterCasterDown, 'caster')).toBeNull();
    expect(hasEffect(afterCasterDown, 'ally', 'bless')).toBe(false);
    expect(rCasterDown.facts.some((f) => f.key === 'concentration')).toBe(true);
  });

  it('clears Concentration without rolling when already incapacitated', () => {
    const stunned = makeHero('caster', {}, {});
    const stunnedState = applyEvents(withBless(makeState(stunned), 'caster', ['caster']), [
      {
        type: 'entity.systemDataSet',
        entityId: 'caster',
        key: 'conditions',
        value: { ids: ['stunned'], exhaustion: 0 },
      },
    ]);
    const res = dealDamage(
      stunnedState,
      'caster',
      [{ type: 'slashing', amount: 5 }],
      false,
      catalog,
      createScriptedRng([]),
    );
    const next = applyEvents(stunnedState, res.events);
    expect(concentratingEffect(next, 'caster')).toBeNull();
    expect(res.facts.some((f) => f.key === 'concentration')).toBe(true);
  });

  it('exhaustionOutcome clears owned Concentration and Dodge on Exhaustion 6 when state is given', () => {
    const hero = makeHero('caster');
    const state = withDodge(withBless(makeState(hero), 'caster', ['caster']), 'caster');

    // Without state: existing signature still works
    const noState = exhaustionOutcome(state.entities['caster']!, 6, []);
    expect(noState.facts.some((f) => f.key === 'dead')).toBe(true);

    // Immune to exhaustion: nothing cleared
    const immune = exhaustionOutcome(state.entities['caster']!, 6, ['exhaustion'], state);
    expect(immune.events).toEqual([]);
    expect(immune.facts).toEqual([]);

    // With state: clears Concentration and Dodge
    const killed = exhaustionOutcome(state.entities['caster']!, 6, [], state);
    const after = applyEvents(state, killed.events);
    expect(readEffects(after)).toEqual([]);
    expect(killed.facts.some((f) => f.key === 'concentration')).toBe(true);
    expect(killed.facts.some((f) => f.key === 'effect' && f.text.includes('Dodge'))).toBe(true);
  });
});
