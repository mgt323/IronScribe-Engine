import { createScriptedRng } from '@iron-scribe/dice';
import {
  applyEvents,
  createInitialState,
  type Entity,
  type GameState,
} from '@iron-scribe/engine-core';
import { describe, expect, it } from 'vitest';

import { loadCatalog } from '../catalog/catalog.js';
import { monsterToEntity } from '../catalog/spawn.js';
import { characterToEntity } from './character.js';
import { dealDamage } from './deal-damage.js';
import { runDeathSave } from './death-save-roll.js';
import { exhaustionOutcome } from './death-saves.js';
import { addEffect, concentratingEffect, hasEffect, readEffects } from './effects.js';
import { runDndProcedure } from './procedures.js';
import { attackOnce, monsterAttack } from './resolve-attack.js';
import { resolveMultiattack } from './resolve-multiattack.js';
import { resolveSaveEffect } from './resolve-save.js';
import { resolveSpell } from './spells.js';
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

describe('Bless applied to attacks, saves and death saves (8C.06)', () => {
  const goblinTemplate = catalog.monsters.get('goblin-warrior');
  if (!goblinTemplate) throw new Error('missing goblin-warrior');

  it('adds Bless 1d4 to weapon/monster/spell attacks before the d20 and appends the note', () => {
    const hero = makeHero('hero', {
      abilities: { str: 10, dex: 16, con: 10, int: 10, wis: 10, cha: 16 },
      weaponProficiencies: ['simple'],
      weapons: ['dagger'],
      spellcastingAbility: 'cha',
      cantrips: ['fire-bolt'],
    });
    const gob = monsterToEntity(goblinTemplate, 'gob_1');
    const blessed = withBless(makeState(hero, gob), 'hero', ['hero', 'gob_1']);

    // Weapon attack: dagger bonus +5, AC 15. Scripted: 1d4=3, d20=7 -> 7+5+3=15 hit, then damage 1d4=2
    const wep = attackOnce(
      blessed,
      blessed.entities['hero']!,
      {
        bonus: 5,
        attackKind: 'melee',
        rollDamage: () => [{ type: 'piercing', amount: 4 }],
      },
      'gob_1',
      createScriptedRng([3, 7]),
      catalog,
    );
    expect(wep.facts[0]?.text).toBe('15 vs AC 15, hit +3 (Bless 1d4)');

    // Monster attack: scimitar +4 vs AC 13. Scripted: 1d4=2, d20=7 -> 7+4+2=13 hit, then hero conc save (1d4=3, d20=15)
    const scimitar = monsterAttack(blessed.entities['gob_1']!, 'scimitar', createScriptedRng([1]));
    const mon = attackOnce(
      blessed,
      blessed.entities['gob_1']!,
      scimitar,
      'hero',
      createScriptedRng([2, 7, 3, 15]),
      catalog,
    );
    expect(mon.facts[0]?.text).toBe('13 vs AC 13, hit +2 (Bless 1d4)');

    // Spell attack (Fire Bolt): spell attack +5 vs gob AC 15. Scripted: 1d4=4, d20=6 -> 6+5+4=15 hit
    const fireBolt = catalog.spells.get('fire-bolt');
    if (!fireBolt) throw new Error('missing fire-bolt');
    const spellRes = resolveSpell(
      blessed,
      {
        actorId: 'hero',
        action: {
          alias: 'A1',
          actionId: 'spell:fire-bolt',
          label: 'Fire Bolt',
          maxTargets: 1,
        },
        targets: [{ alias: 'T1', entityId: 'gob_1', name: 'Goblin Warrior' }],
        target: { alias: 'T1', entityId: 'gob_1', name: 'Goblin Warrior' },
      },
      createScriptedRng([4, 6, 3]),
      catalog,
    );
    expect(
      spellRes.facts.some((f) => f.key === 'attack' && f.text.includes('+4 (Bless 1d4)')),
    ).toBe(true);
  });

  it('adds Bless to procedure saves, skips auto-fail draws, and leaves ability checks unblessed', () => {
    const hero = makeHero('hero');
    const blessed = withBless(makeState(hero), 'hero', ['hero']);

    // Save: 1d4=3, d20=9 -> 12 vs DC 12 success
    const saveRes = runDndProcedure(
      blessed,
      { kind: 'save', actorId: 'hero', ability: 'wis', dc: 12 },
      createScriptedRng([3, 9]),
      catalog,
    );
    expect(saveRes.facts[0]?.text).toContain('12');
    expect(saveRes.facts[0]?.text).toContain('+3 (Bless 1d4)');
    expect(saveRes.facts[0]?.text).toContain('success');

    // Ability check: unblessed RNG sequence (no 1d4 draw!)
    const checkRes = runDndProcedure(
      blessed,
      { kind: 'check', actorId: 'hero', ability: 'wis', skill: null, dc: 10 },
      createScriptedRng([10]),
      catalog,
    );
    expect(checkRes.facts[0]?.text).toBe('Wisdom 10 vs DC 10, success');

    // Auto-fail save while paralyzed: does NOT draw 1d4 or d20
    const paralyzed = applyEvents(blessed, [
      {
        type: 'entity.systemDataSet',
        entityId: 'hero',
        key: 'conditions',
        value: { ids: ['paralyzed'], exhaustion: 0 },
      },
    ]);
    const autoFail = runDndProcedure(
      paralyzed,
      { kind: 'save', actorId: 'hero', ability: 'dex', dc: 12 },
      createScriptedRng([]),
      catalog,
    );
    expect(autoFail.facts[0]?.text).toBe('Dexterity auto-fail vs DC 12');
  });

  it('applies Bless to death saves while keeping natural 1/20 from the raw die', () => {
    const dying = makeHero(
      'hero',
      {},
      {
        hp: { current: 0, max: 10 },
        system: {
          ...makeHero('hero').system,
          conditions: { ids: ['unconscious'], exhaustion: 0 },
          deathSaves: { successes: 0, failures: 0, stable: false, dead: false },
        },
      },
    );
    const blessed = withBless(makeState(dying), 'hero', ['hero']);

    // d20=8 + bless 1d4=2 -> 10 vs DC 10 success
    const success = runDeathSave(blessed, 'hero', createScriptedRng([2, 8]));
    expect(success.facts[0]?.text).toBe('Death save 10 vs DC 10, success +2 (Bless 1d4)');

    // natural 1 stays two failures despite +4 Bless
    const nat1 = runDeathSave(blessed, 'hero', createScriptedRng([4, 1]));
    expect(nat1.facts[0]?.text).toContain('natural 1, two failures');
    expect(nat1.facts[0]?.text).toContain('+4 (Bless 1d4)');

    // natural 20 wakes immediately
    const nat20 = runDeathSave(blessed, 'hero', createScriptedRng([3, 20]));
    expect(nat20.facts[0]?.text).toContain('natural 20');
    expect(nat20.facts[0]?.text).toContain('+3 (Bless 1d4)');
  });

  it('drops Bless mid-area-save when the caster fails Concentration before the next target', () => {
    const caster = makeHero('caster');
    const ally = makeHero('ally');
    const blessed = withBless(makeState(caster, ally), 'caster', ['caster', 'ally']);

    // Caster: Bless 1d4=1, DEX save d20=1 -> fail, takes 10 damage, Conc save (1d4=1, d20=2 -> fail, drops Bless!)
    // Ally: NO Bless left! Just rolls DEX save d20=10 -> 10 vs DC 12 fail (no 1d4 drawn).
    const res = resolveSaveEffect(
      blessed,
      ['caster', 'ally'],
      { ability: 'dex', dc: 12, onSuccess: 'none', parts: [{ type: 'fire', amount: 10 }] },
      createScriptedRng([1, 1, 1, 2, 10]),
      catalog,
    );
    const saveFacts = res.facts.filter((f) => f.key === 'save');
    expect(saveFacts[0]?.text).toContain('+1 (Bless 1d4)');
    expect(saveFacts[1]?.text).not.toContain('Bless');
    expect(hasEffect(applyEvents(blessed, res.events), 'ally', 'bless')).toBe(false);
  });

  it('drops Bless on Multiattack hit 1 so hit 2 and the following save lose the bonus', () => {
    const abolethTemplate = catalog.monsters.get('aboleth');
    if (!abolethTemplate) throw new Error('missing aboleth');
    const abo = monsterToEntity(abolethTemplate, 'abo');
    const caster = makeHero('caster');
    const ally = makeHero('ally');
    const blessed = withBless(makeState(abo, caster, ally), 'caster', ['caster', 'abo', 'ally']);
    // Hit 1 (Tentacle): abo bless 1d4=2, d20=15 (hit), 2d6=6,6 (+5=17 dmg);
    //   caster Conc save: bless 1d4=1, d20=2 (3 vs DC 10 -> fail, drops Bless on everyone)
    // Hit 2 (Tentacle): no Bless draw; d20=15 (hit), 2d6=1,1 (+5=7 dmg)
    // Step 3 (Consume Memories): 3d6=1,1,1; no Bless draw; INT d20=18 (save)
    const rng = createScriptedRng([2, 15, 6, 6, 1, 2, 15, 1, 1, 1, 1, 1, 18]);
    const res = resolveMultiattack(
      blessed,
      {
        actorId: 'abo',
        action: {
          alias: 'A1',
          actionId: 'monster:multiattack',
          label: 'Multiattack',
          needsTarget: true,
        },
        target: { alias: 'T1', entityId: 'caster', label: 'caster' },
        targets: [{ alias: 'T1', entityId: 'caster', label: 'caster' }],
      },
      rng,
      catalog,
    );
    const attackFacts = res.facts.filter((f) => f.key === 'attack');
    expect(attackFacts).toHaveLength(2);
    expect(attackFacts[0]?.text).toContain('+2 (Bless 1d4)');
    expect(attackFacts[1]?.text).not.toContain('Bless');
    const saveFact = res.facts.find((f) => f.key === 'save');
    expect(saveFact?.text).not.toContain('Bless');
    expect(hasEffect(applyEvents(blessed, res.events), 'abo', 'bless')).toBe(false);
    expect(hasEffect(applyEvents(blessed, res.events), 'ally', 'bless')).toBe(false);
    expect(() => rng.int(1, 4)).toThrow(/exhausted/i);
  });
});
