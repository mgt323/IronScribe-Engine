import { createEngine, createInitialState, EngineError } from '@iron-scribe/engine-core';
import { createFakeSystem, makeEntity } from '@iron-scribe/engine-core/testing';
import { createScriptedLlmClient, type LlmClient } from '@iron-scribe/llm';
import { describe, expect, it } from 'vitest';

import { createOrchestrator, hydrateOrchestrator, type SessionSnapshot } from './index.js';

describe('session snapshot export', () => {
  it('exports exact versioned snapshot keys, original seed type, and active commits without secrets or internal state', async () => {
    const system = createFakeSystem();
    const seed = '0042';
    const engine = createEngine({ system, initialState: createInitialState({ seed }) });
    engine.commit('hero', [{ type: 'entity.spawned', entity: makeEntity('hero') }]);
    const llm = createScriptedLlmClient([
      { text: 'Two rats.' },
      { text: 'Poked rat 1.' },
      { text: 'Poked rat 2.' },
      { text: 'Another rat.' },
    ]);
    const orchestrator = createOrchestrator({ engine, system, llm, actorId: 'hero' });

    await orchestrator.runSpawn({ query: 'rat', count: 2, attitude: 'hostile' });
    await orchestrator.runAction({ actorId: 'hero', actionAlias: 'A1', targetAlias: 'T1' });
    await orchestrator.runAction({ actorId: 'hero', actionAlias: 'A1', targetAlias: 'T2' });

    // Undo T2 -> lastTargetId should be rat_1, and redo commits must NOT be exported.
    orchestrator.undoTurn();
    const afterUndo: SessionSnapshot = orchestrator.exportSession(seed);
    expect(Object.keys(afterUndo).sort()).toEqual([
      'actorId',
      'commits',
      'lastTargetId',
      'logs',
      'seed',
      'version',
    ]);
    expect(afterUndo.version).toBe(1);
    expect(afterUndo.seed).toBe('0042');
    expect(typeof afterUndo.seed).toBe('string');
    expect(afterUndo.actorId).toBe('hero');
    expect(afterUndo.lastTargetId).toBe('rat_1');
    expect(afterUndo.commits).toHaveLength(engine.commits.length);
    // Append-only display log still has all 3 turns even though turn 3 was undone.
    expect(afterUndo.logs).toHaveLength(3);

    // Redo T2 -> lastTargetId should be rat_2.
    orchestrator.redoTurn();
    const afterRedo = orchestrator.exportSession(seed);
    expect(afterRedo.lastTargetId).toBe('rat_2');
    expect(afterRedo.commits).toHaveLength(engine.commits.length);

    // Further play must not mutate the previously exported snapshot.
    const serializedBefore = JSON.stringify(afterRedo);
    await orchestrator.runSpawn({ query: 'rat', count: 1, attitude: 'hostile' });
    expect(JSON.stringify(afterRedo)).toBe(serializedBefore);

    // No raw state, RNG cursor, pending state, history stacks, or credentials.
    const parsed = JSON.parse(serializedBefore) as Record<string, unknown>;
    expect(parsed).not.toHaveProperty('state');
    expect(parsed).not.toHaveProperty('rng');
    expect(parsed).not.toHaveProperty('redo');
    expect(parsed).not.toHaveProperty('pending');
    expect(parsed).not.toHaveProperty('pendingClarification');
    expect(parsed).not.toHaveProperty('undoStack');
    expect(parsed).not.toHaveProperty('redoStack');
    expect(parsed).not.toHaveProperty('llm');
    expect(parsed).not.toHaveProperty('headers');
    expect(parsed).not.toHaveProperty('apiKey');
    expect(parsed).not.toHaveProperty('env');
  });
});

describe('hydrateOrchestrator', () => {
  it('replays commits through JSON round-trip with identical state, RNG, logs, target, and next roll', async () => {
    const system = createFakeSystem();
    const seed = 'hydrate-1';
    const engine = createEngine({ system, initialState: createInitialState({ seed }) });
    engine.commit('hero', [{ type: 'entity.spawned', entity: makeEntity('hero') }]);
    const llm = createScriptedLlmClient([{ text: 'A rat.' }, { text: 'Poked.' }]);
    const orchestrator = createOrchestrator({ engine, system, llm, actorId: 'hero' });

    await orchestrator.runSpawn({ query: 'rat', count: 1, attitude: 'hostile' });
    await orchestrator.runAction({ actorId: 'hero', actionAlias: 'A1', targetAlias: 'T1' });

    const serialized = JSON.stringify(orchestrator.exportSession(seed));
    const parsed: unknown = JSON.parse(serialized);

    let llmCalls = 0;
    const countingLlm: LlmClient = {
      generateObject: () => {
        llmCalls += 1;
        return Promise.reject(new Error('unexpected LLM call'));
      },
      generateText: () => {
        llmCalls += 1;
        return Promise.reject(new Error('unexpected LLM call'));
      },
      async *streamText() {
        llmCalls += 1;
        await Promise.resolve();
        yield* [];
      },
    };

    const hydrated = hydrateOrchestrator({ system, llm: countingLlm, snapshot: parsed });
    expect(llmCalls).toBe(0);
    expect(hydrated.actorId).toBe('hero');
    expect(hydrated.engine.commits).toEqual(engine.commits);
    expect(hydrated.engine.state).toEqual(engine.state);
    expect(hydrated.engine.state.rng).toEqual(engine.state.rng);
    expect(hydrated.logs).toEqual(orchestrator.logs);
    expect(hydrated.exportSession(seed).lastTargetId).toBe('rat_1');
    expect(hydrated.pendingClarification).toBeNull();
    expect(hydrated.canUndoTurn).toBe(false);
    expect(hydrated.canRedoTurn).toBe(false);

    // Next seeded roll on both engines must be identical.
    const nextOriginal = engine.perform({ actorId: 'hero', actionAlias: 'A1', targetAlias: 'T1' });
    const nextHydrated = hydrated.engine.perform({
      actorId: 'hero',
      actionAlias: 'A1',
      targetAlias: 'T1',
    });
    expect(nextHydrated.facts).toEqual(nextOriginal.facts);
    expect(hydrated.engine.state).toEqual(engine.state);
    expect(hydrated.engine.state.rng).toEqual(engine.state.rng);
  });

  it('starts a fresh undo boundary and continues log indices on new turns', async () => {
    const system = createFakeSystem();
    const seed = 'hydrate-undo';
    const engine = createEngine({ system, initialState: createInitialState({ seed }) });
    engine.commit('hero', [{ type: 'entity.spawned', entity: makeEntity('hero') }]);
    const origLlm = createScriptedLlmClient([{ text: 'A rat.' }]);
    const orig = createOrchestrator({ engine, system, llm: origLlm, actorId: 'hero' });
    await orig.runSpawn({ query: 'rat', count: 1, attitude: 'hostile' });

    const hydrated = hydrateOrchestrator({
      system,
      llm: createScriptedLlmClient([{ text: 'Poked.' }]),
      snapshot: JSON.parse(JSON.stringify(orig.exportSession(seed))) as unknown,
    });
    expect(hydrated.canUndoTurn).toBe(false);
    expect(hydrated.canRedoTurn).toBe(false);
    expect(() => hydrated.undoTurn()).toThrow(EngineError);

    const turn = await hydrated.runAction({
      actorId: 'hero',
      actionAlias: 'A1',
      targetAlias: 'T1',
    });
    expect(turn.logEntry.turnIndex).toBe(1);
    expect(hydrated.canUndoTurn).toBe(true);
    hydrated.undoTurn();
    expect(hydrated.canUndoTurn).toBe(false);
    expect(hydrated.canRedoTurn).toBe(true);
    hydrated.redoTurn();
    expect(hydrated.canUndoTurn).toBe(true);
    expect(hydrated.canRedoTurn).toBe(false);
  });

  it('rejects missing or unsupported snapshot versions before envelope parsing', () => {
    const system = createFakeSystem();
    const llm = createScriptedLlmClient([]);
    for (const bad of [null, 'bad', {}, { version: 2 }, { version: '1' }]) {
      expect(() => hydrateOrchestrator({ system, llm, snapshot: bad })).toThrow(
        'Unsupported snapshot version',
      );
    }
  });

  it('rejects invalid envelopes, missing actors, and failed menu sanity checks', () => {
    const baseSystem = createFakeSystem();
    const llm = createScriptedLlmClient([]);
    expect(() =>
      hydrateOrchestrator({
        system: baseSystem,
        llm,
        snapshot: { version: 1, seed: 's', actorId: 'hero' },
      }),
    ).toThrow();

    expect(() =>
      hydrateOrchestrator({
        system: baseSystem,
        llm,
        snapshot: {
          version: 1,
          seed: 's',
          actorId: 'missing_hero',
          commits: [],
          logs: [],
          lastTargetId: null,
        },
      }),
    ).toThrow(EngineError);

    const engine = createEngine({
      system: baseSystem,
      initialState: createInitialState({ seed: 's' }),
    });
    engine.commit('hero', [{ type: 'entity.spawned', entity: makeEntity('hero') }]);
    const brokenSystem = {
      ...baseSystem,
      availableActions() {
        throw new Error('corrupt entity system');
      },
    };
    expect(() =>
      hydrateOrchestrator({
        system: brokenSystem,
        llm,
        snapshot: {
          version: 1,
          seed: 's',
          actorId: 'hero',
          commits: [...engine.commits],
          logs: [],
          lastTargetId: null,
        },
      }),
    ).toThrow('corrupt entity system');
  });

  it('clears a stale lastTargetId and does not let display logs alter replayed state', async () => {
    const system = createFakeSystem();
    const seed = 'hydrate-stale';
    const engine = createEngine({ system, initialState: createInitialState({ seed }) });
    engine.commit('hero', [{ type: 'entity.spawned', entity: makeEntity('hero') }]);
    const orig = createOrchestrator({
      engine,
      system,
      llm: createScriptedLlmClient([{ text: 'A rat.' }]),
      actorId: 'hero',
    });
    await orig.runSpawn({ query: 'rat', count: 1, attitude: 'hostile' });

    const snap = orig.exportSession(seed);
    const tampered = {
      ...snap,
      lastTargetId: 'ghost_rat',
      logs: [{ ...snap.logs[0], narration: 'tampered display text' }],
    };
    const hydrated = hydrateOrchestrator({
      system,
      llm: createScriptedLlmClient([]),
      snapshot: tampered,
    });
    expect(hydrated.exportSession(seed).lastTargetId).toBeNull();
    expect(hydrated.engine.state).toEqual(engine.state);
    expect(hydrated.engine.state.rng).toEqual(engine.state.rng);
    expect(hydrated.logs[0]?.narration).toBe('tampered display text');
  });
});
