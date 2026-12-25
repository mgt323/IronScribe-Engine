import { createScriptedRng } from '@iron-scribe/dice';
import {
  applyEvents,
  createInitialState,
  type Entity,
  type GameState,
} from '@iron-scribe/engine-core';
import { describe, expect, it } from 'vitest';

import {
  EffectExpiry,
  TimedEffect,
  concentratingEffect,
  effectsOn,
  hasEffect,
  readEffects,
} from '../index.js';
import {
  addEffect,
  clearEncounterEndEffects,
  clearIncapacitatedEffects,
  clearRestEffects,
  dropConcentration,
  rollBlessBonus,
  tickEffects,
} from './effects.js';

function makeActor(id: string, name = id): Entity {
  return {
    id,
    name,
    kind: 'character',
    hp: { current: 10, max: 10 },
    proximity: 'engaged',
    system: { conditions: { ids: ['poisoned'], exhaustion: 1 } },
  };
}

function makeState(...actors: Entity[]): GameState {
  return applyEvents(
    createInitialState({ seed: 'effects-test' }),
    actors.map((entity) => ({ type: 'entity.spawned', entity })),
  );
}

describe('timed effects registry (8C.01)', () => {
  it('returns [] when the registry is missing', () => {
    const state = makeState(makeActor('hero'));
    expect(readEffects(state)).toEqual([]);
    expect(effectsOn(state, 'hero')).toEqual([]);
    expect(hasEffect(state, 'hero', 'dodge')).toBe(false);
    expect(concentratingEffect(state, 'hero')).toBeNull();
  });

  it('rejects invalid persisted effect data', () => {
    const state = applyEvents(makeState(makeActor('hero')), [
      {
        type: 'state.systemDataSet',
        key: 'effects',
        value: [{ id: 'bad', kind: 'unknown' }],
      },
    ]);
    expect(() => readEffects(state)).toThrow();
  });

  it('validates EffectExpiry and TimedEffect strictly', () => {
    expect(EffectExpiry.safeParse({ on: 'startOfTurn', actorId: 'a', rounds: 0 }).success).toBe(
      false,
    );
    expect(EffectExpiry.safeParse({ on: 'endOfTurn', actorId: 'a', rounds: 1.5 }).success).toBe(
      false,
    );
    expect(
      TimedEffect.safeParse({
        id: 'eff:dodge:hero:1',
        kind: 'dodge',
        label: 'Dodge',
        sourceId: 'hero',
        targetIds: ['hero'],
        concentration: false,
        expires: { on: 'startOfTurn', actorId: 'hero', rounds: 1 },
        clearsOnEncounterEnd: true,
        clearsOnIncapacitated: true,
        clearsOnRest: true,
        extra: true,
      }).success,
    ).toBe(false);
  });

  it('adds, queries by target vs source, and leaves input state and conditions untouched', () => {
    const state = makeState(makeActor('cleric', 'Cleric'), makeActor('rogue', 'Rogue'));
    const snapshot = structuredClone(state);

    const res = addEffect(state, {
      kind: 'bless',
      label: 'Bless',
      sourceId: 'cleric',
      targetIds: ['rogue'],
      concentration: true,
      expires: { on: 'startOfTurn', actorId: 'cleric', rounds: 10 },
      clearsOnEncounterEnd: false,
      clearsOnIncapacitated: false,
      clearsOnRest: true,
    });

    expect(state).toEqual(snapshot);
    const next = applyEvents(state, res.events);
    expect(next.entities['cleric']?.system['conditions']).toEqual({
      ids: ['poisoned'],
      exhaustion: 1,
    });
    expect(next.entities['rogue']?.system['conditions']).toEqual({
      ids: ['poisoned'],
      exhaustion: 1,
    });

    expect(readEffects(next)).toHaveLength(1);
    expect(readEffects(next)[0]?.id).toBe('eff:bless:cleric:1');
    expect(hasEffect(next, 'rogue', 'bless')).toBe(true);
    expect(hasEffect(next, 'cleric', 'bless')).toBe(false);
    expect(effectsOn(next, 'rogue').map((e) => e.id)).toEqual(['eff:bless:cleric:1']);
    expect(effectsOn(next, 'cleric')).toEqual([]);
    expect(concentratingEffect(next, 'cleric')?.id).toBe('eff:bless:cleric:1');
    expect(concentratingEffect(next, 'rogue')).toBeNull();
  });

  it('assigns deterministic IDs filling gaps', () => {
    const state = applyEvents(makeState(makeActor('hero')), [
      {
        type: 'state.systemDataSet',
        key: 'effects',
        value: [
          {
            id: 'eff:dodge:hero:1',
            kind: 'dodge',
            label: 'Dodge',
            sourceId: 'hero',
            targetIds: ['hero'],
            concentration: false,
            expires: { on: 'startOfTurn', actorId: 'hero', rounds: 1 },
            clearsOnEncounterEnd: true,
            clearsOnIncapacitated: true,
            clearsOnRest: true,
          },
          {
            id: 'eff:dodge:hero:3',
            kind: 'dodge',
            label: 'Dodge',
            sourceId: 'hero',
            targetIds: ['hero'],
            concentration: false,
            expires: { on: 'startOfTurn', actorId: 'hero', rounds: 1 },
            clearsOnEncounterEnd: true,
            clearsOnIncapacitated: true,
            clearsOnRest: true,
          },
        ],
      },
    ]);

    const res = addEffect(state, {
      kind: 'dodge',
      label: 'Dodge',
      sourceId: 'hero',
      targetIds: ['hero'],
      concentration: false,
      expires: { on: 'startOfTurn', actorId: 'hero', rounds: 1 },
      clearsOnEncounterEnd: true,
      clearsOnIncapacitated: true,
      clearsOnRest: true,
    });
    const next = applyEvents(state, res.events);
    expect(readEffects(next).map((e) => e.id)).toEqual([
      'eff:dodge:hero:1',
      'eff:dodge:hero:3',
      'eff:dodge:hero:2',
    ]);
  });

  it('replays an add cleanly and replaces only the same caster concentration', () => {
    const state = makeState(
      makeActor('cleric1', 'Cleric One'),
      makeActor('cleric2', 'Cleric Two'),
      makeActor('ally', 'Ally'),
    );

    const dodge = addEffect(state, {
      kind: 'dodge',
      label: 'Dodge',
      sourceId: 'cleric1',
      targetIds: ['cleric1'],
      concentration: false,
      expires: { on: 'startOfTurn', actorId: 'cleric1', rounds: 1 },
      clearsOnEncounterEnd: true,
      clearsOnIncapacitated: true,
      clearsOnRest: true,
    });
    const s1 = applyEvents(state, dodge.events);

    const bless1 = addEffect(s1, {
      kind: 'bless',
      label: 'Bless',
      sourceId: 'cleric1',
      targetIds: ['cleric1', 'ally'],
      concentration: true,
      expires: { on: 'startOfTurn', actorId: 'cleric1', rounds: 10 },
      clearsOnEncounterEnd: false,
      clearsOnIncapacitated: false,
      clearsOnRest: true,
    });
    const s2 = applyEvents(s1, bless1.events);

    const bless2 = addEffect(s2, {
      kind: 'bless',
      label: 'Bless',
      sourceId: 'cleric2',
      targetIds: ['cleric2', 'ally'],
      concentration: true,
      expires: { on: 'startOfTurn', actorId: 'cleric2', rounds: 10 },
      clearsOnEncounterEnd: false,
      clearsOnIncapacitated: false,
      clearsOnRest: true,
    });
    const s3 = applyEvents(s2, bless2.events);

    const recast = addEffect(s3, {
      kind: 'bless',
      label: 'Bless',
      sourceId: 'cleric1',
      targetIds: ['cleric1'],
      concentration: true,
      expires: { on: 'startOfTurn', actorId: 'cleric1', rounds: 10 },
      clearsOnEncounterEnd: false,
      clearsOnIncapacitated: false,
      clearsOnRest: true,
    });
    const s4 = applyEvents(s3, recast.events);

    expect(recast.facts.some((f) => f.key === 'concentration')).toBe(true);
    expect(readEffects(s4).map((e) => [e.id, e.sourceId, e.targetIds])).toEqual([
      ['eff:dodge:cleric1:1', 'cleric1', ['cleric1']],
      ['eff:bless:cleric2:1', 'cleric2', ['cleric2', 'ally']],
      ['eff:bless:cleric1:1', 'cleric1', ['cleric1']],
    ]);

    // Replay from scratch matches
    const replayed = applyEvents(state, [
      ...dodge.events,
      ...bless1.events,
      ...bless2.events,
      ...recast.events,
    ]);
    expect(replayed).toEqual(s4);
  });

  it('dropConcentration removes the owned entry, emits a fact, and is a no-op when absent', () => {
    const state = makeState(makeActor('cleric', 'Cleric'), makeActor('ally', 'Ally'));
    expect(dropConcentration(state, 'cleric', 'lost')).toEqual({ events: [], facts: [] });

    const added = addEffect(state, {
      kind: 'bless',
      label: 'Bless',
      sourceId: 'cleric',
      targetIds: ['cleric', 'ally'],
      concentration: true,
      expires: { on: 'startOfTurn', actorId: 'cleric', rounds: 10 },
      clearsOnEncounterEnd: false,
      clearsOnIncapacitated: false,
      clearsOnRest: true,
    });
    const s1 = applyEvents(state, added.events);

    const dropped = dropConcentration(s1, 'cleric', 'failed save');
    expect(dropped.facts).toHaveLength(1);
    expect(dropped.facts[0]?.key).toBe('concentration');
    expect(dropped.facts[0]?.text).toContain('Bless');
    expect(dropped.facts[0]?.text).toContain('failed save');

    const s2 = applyEvents(s1, dropped.events);
    expect(readEffects(s2)).toEqual([]);
    expect(hasEffect(s2, 'ally', 'bless')).toBe(false);
    expect(concentratingEffect(s2, 'cleric')).toBeNull();
  });
});

describe('effect expiry and cleanup policies (8C.02)', () => {
  it('ticks only matching boundary and actorId, decrements 2 -> 1 -> removed, and emits expiry fact once', () => {
    const base = makeState(makeActor('a', 'Alpha'), makeActor('b', 'Beta'));
    const s1 = applyEvents(
      base,
      addEffect(base, {
        kind: 'innate-sorcery',
        label: 'Innate Sorcery',
        sourceId: 'a',
        targetIds: ['a'],
        concentration: false,
        expires: { on: 'startOfTurn', actorId: 'a', rounds: 2 },
        clearsOnEncounterEnd: false,
        clearsOnIncapacitated: false,
        clearsOnRest: true,
      }).events,
    );
    const s2 = applyEvents(
      s1,
      addEffect(s1, {
        kind: 'dodge',
        label: 'Dodge',
        sourceId: 'b',
        targetIds: ['b'],
        concentration: false,
        expires: { on: 'endOfTurn', actorId: 'b', rounds: 1 },
        clearsOnEncounterEnd: true,
        clearsOnIncapacitated: true,
        clearsOnRest: true,
      }).events,
    );

    // Mismatched boundary/actor are no-ops with no event write.
    expect(tickEffects(s2, 'endOfTurn', 'a')).toEqual({ events: [], facts: [] });
    expect(tickEffects(s2, 'startOfTurn', 'b')).toEqual({ events: [], facts: [] });

    // First matching tick: 2 -> 1, no expiry fact yet.
    const t1 = tickEffects(s2, 'startOfTurn', 'a');
    expect(t1.events).toHaveLength(1);
    expect(t1.facts).toEqual([]);
    const s3 = applyEvents(s2, t1.events);
    expect(readEffects(s3).find((e) => e.sourceId === 'a')?.expires.rounds).toBe(1);
    expect(readEffects(s3).find((e) => e.sourceId === 'b')?.expires.rounds).toBe(1);

    // Second matching tick: 1 -> removed, expiry fact emitted once.
    const t2 = tickEffects(s3, 'startOfTurn', 'a');
    expect(t2.events).toHaveLength(1);
    expect(t2.facts).toHaveLength(1);
    expect(t2.facts[0]?.key).toBe('effect');
    expect(t2.facts[0]?.text).toContain('Innate Sorcery');
    const s4 = applyEvents(s3, t2.events);
    expect(hasEffect(s4, 'a', 'innate-sorcery')).toBe(false);
    expect(readEffects(s4).every((e) => e.expires.rounds >= 1)).toBe(true);

    // Ticking again is a no-op.
    expect(tickEffects(s4, 'startOfTurn', 'a')).toEqual({ events: [], facts: [] });
  });

  it('clears incapacitated effects (owned Concentration or flagged target) without wiping another caster Bless', () => {
    const base = makeState(makeActor('c1', 'Cleric One'), makeActor('c2', 'Cleric Two'));
    const s1 = applyEvents(
      base,
      addEffect(base, {
        kind: 'bless',
        label: 'Bless',
        sourceId: 'c1',
        targetIds: ['c1', 'c2'],
        concentration: true,
        expires: { on: 'startOfTurn', actorId: 'c1', rounds: 10 },
        clearsOnEncounterEnd: false,
        clearsOnIncapacitated: false,
        clearsOnRest: true,
      }).events,
    );
    const s2 = applyEvents(
      s1,
      addEffect(s1, {
        kind: 'bless',
        label: 'Bless',
        sourceId: 'c2',
        targetIds: ['c1', 'c2'],
        concentration: true,
        expires: { on: 'startOfTurn', actorId: 'c2', rounds: 10 },
        clearsOnEncounterEnd: false,
        clearsOnIncapacitated: false,
        clearsOnRest: true,
      }).events,
    );
    const s3 = applyEvents(
      s2,
      addEffect(s2, {
        kind: 'dodge',
        label: 'Dodge',
        sourceId: 'c1',
        targetIds: ['c1'],
        concentration: false,
        expires: { on: 'startOfTurn', actorId: 'c1', rounds: 1 },
        clearsOnEncounterEnd: true,
        clearsOnIncapacitated: true,
        clearsOnRest: true,
      }).events,
    );

    const cleared = clearIncapacitatedEffects(s3, 'c1', 'incapacitated');
    expect(cleared.events).toHaveLength(1);
    expect(cleared.facts.some((f) => f.key === 'concentration')).toBe(true);
    expect(cleared.facts.some((f) => f.key === 'effect' && f.text.includes('Dodge'))).toBe(true);

    const s4 = applyEvents(s3, cleared.events);
    expect(readEffects(s4).map((e) => e.id)).toEqual(['eff:bless:c2:1']);

    // Nothing else to clear for c1.
    expect(clearIncapacitatedEffects(s4, 'c1', 'incapacitated')).toEqual({
      events: [],
      facts: [],
    });
  });

  it('clears only flagged effects on encounter end and rest', () => {
    const base = makeState(makeActor('hero', 'Hero'));
    const s1 = applyEvents(
      base,
      addEffect(base, {
        kind: 'dodge',
        label: 'Dodge',
        sourceId: 'hero',
        targetIds: ['hero'],
        concentration: false,
        expires: { on: 'startOfTurn', actorId: 'hero', rounds: 1 },
        clearsOnEncounterEnd: true,
        clearsOnIncapacitated: true,
        clearsOnRest: true,
      }).events,
    );
    const s2 = applyEvents(
      s1,
      addEffect(s1, {
        kind: 'innate-sorcery',
        label: 'Innate Sorcery',
        sourceId: 'hero',
        targetIds: ['hero'],
        concentration: false,
        expires: { on: 'startOfTurn', actorId: 'hero', rounds: 10 },
        clearsOnEncounterEnd: false,
        clearsOnIncapacitated: false,
        clearsOnRest: true,
      }).events,
    );

    const enc = clearEncounterEndEffects(s2);
    expect(enc.events).toHaveLength(1);
    const s3 = applyEvents(s2, enc.events);
    expect(readEffects(s3).map((e) => e.kind)).toEqual(['innate-sorcery']);
    expect(clearEncounterEndEffects(s3)).toEqual({ events: [], facts: [] });

    const rest = clearRestEffects(s3);
    expect(rest.events).toHaveLength(1);
    const s4 = applyEvents(s3, rest.events);
    expect(readEffects(s4)).toEqual([]);
    expect(clearRestEffects(s4)).toEqual({ events: [], facts: [] });
  });
});

describe('rollBlessBonus (8C.04)', () => {
  it('returns zero without drawing when unblessed', () => {
    const state = makeState(makeActor('hero', 'Hero'));
    const rng = createScriptedRng([]);
    expect(rollBlessBonus(state, 'hero', rng)).toEqual({ bonus: 0, note: null });
  });

  it('rolls 1d4 once even with multiple Bless sources and formats the note', () => {
    const base = makeState(makeActor('c1', 'C1'), makeActor('c2', 'C2'), makeActor('hero', 'Hero'));
    const s1 = applyEvents(
      base,
      addEffect(base, {
        kind: 'bless',
        label: 'Bless',
        sourceId: 'c1',
        targetIds: ['hero'],
        concentration: true,
        expires: { on: 'startOfTurn', actorId: 'c1', rounds: 10 },
        clearsOnEncounterEnd: false,
        clearsOnIncapacitated: false,
        clearsOnRest: true,
      }).events,
    );
    const s2 = applyEvents(
      s1,
      addEffect(s1, {
        kind: 'bless',
        label: 'Bless',
        sourceId: 'c2',
        targetIds: ['hero'],
        concentration: true,
        expires: { on: 'startOfTurn', actorId: 'c2', rounds: 10 },
        clearsOnEncounterEnd: false,
        clearsOnIncapacitated: false,
        clearsOnRest: true,
      }).events,
    );
    const rng = createScriptedRng([3]);
    expect(rollBlessBonus(s2, 'hero', rng)).toEqual({ bonus: 3, note: '+3 (Bless 1d4)' });
    expect(() => rng.int(1, 4)).toThrow(/exhausted/i);
  });
});
