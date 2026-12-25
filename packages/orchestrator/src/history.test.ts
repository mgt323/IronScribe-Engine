import { createEngine, createInitialState, EngineError } from '@iron-scribe/engine-core';
import { createFakeSystem, makeEntity } from '@iron-scribe/engine-core/testing';
import { createScriptedLlmClient, type LlmClient } from '@iron-scribe/llm';
import { describe, expect, it } from 'vitest';

import { draftOf } from './helpers.js';
import { createHistory } from './history.js';
import { createOrchestrator } from './orchestrator.js';

const intent = (value: Record<string, unknown>) => JSON.stringify(value);
const idle = {
  spawnIsNew: true,
  spawn1Query: null,
  spawn1Count: null,
  spawn1Attitude: null,
  spawn2Query: null,
  spawn2Count: null,
  spawn2Attitude: null,
  spawn3Query: null,
  spawn3Count: null,
  spawn3Attitude: null,
  spawn1Proximity: null,
  spawn2Proximity: null,
  spawn3Proximity: null,
  checkAbility: null,
  checkSkill: null,
  wantsAction: false,
};

function scene(steps: Parameters<typeof createScriptedLlmClient>[0]) {
  const system = createFakeSystem();
  const engine = createEngine({ system, initialState: createInitialState({ seed: 'history' }) });
  engine.commit('hero', [{ type: 'entity.spawned', entity: makeEntity('hero') }]);
  const llm = createScriptedLlmClient(steps);
  const orchestrator = createOrchestrator({ engine, system, llm, actorId: 'hero' });
  return { engine, llm, orchestrator };
}

describe('turn history helper', () => {
  it('logs none and clarify without pushing undo entries', async () => {
    const { orchestrator } = scene([
      {
        text: intent({ ...idle, spawn1Query: 'goblin', spawn1Count: 1, spawn1Attitude: 'hostile' }),
      },
      { text: intent({ ...idle, spawnIsNew: false }) },
    ]);
    const clarify = await orchestrator.runTurn('A goblin steps out.');
    expect(clarify.status).toBe('clarify');
    expect(orchestrator.logs).toHaveLength(1);
    expect(orchestrator.logs[0]?.status).toBe('clarify');
    expect(orchestrator.canUndoTurn).toBe(false);
    const none = await orchestrator.runTurn('I look around.');
    expect(none.status).toBe('none');
    expect(orchestrator.logs).toHaveLength(2);
    expect(orchestrator.logs[1]?.status).toBe('none');
    expect(orchestrator.canUndoTurn).toBe(false);
  });

  it('records resolved log fields, RNG before and after, and both snapshots', async () => {
    const { engine, orchestrator } = scene([
      { text: intent({ ...idle, wantsAction: true }) },
      {
        text: intent({
          kind: 'action',
          actionAlias: 'A2',
          targetAlias: null,
          secondaryTargetAlias: null,
          tertiaryTargetAlias: null,
        }),
      },
      { text: 'Waited.' },
    ]);
    const before = engine.snapshot();
    const rngBefore = engine.state.rng;
    const result = await orchestrator.runTurn('I wait.');
    expect(result.status).toBe('resolved');
    expect(result.logEntry.turnIndex).toBe(0);
    expect(result.logEntry.input).toBe('I wait.');
    expect(result.logEntry.rngBefore).toEqual(rngBefore);
    expect(result.logEntry.rngAfter).toEqual(engine.state.rng);
    expect(result.logEntry.commits).toHaveLength(1);
    expect(result.logEntry.facts.map((fact) => fact.key)).toEqual(['wait']);
    expect(result.logEntry.narration).toBe('Waited.');
    expect(result.logEntry.narrationError).toBeNull();
    expect(result.logEntry.prompts.length).toBeGreaterThan(0);
    orchestrator.undoTurn();
    expect(engine.snapshot()).toEqual(before);
    orchestrator.redoTurn();
    expect(engine.state.rng).toEqual(result.logEntry.rngAfter);
    expect(engine.commits).toHaveLength(result.logEntry.commits.length + 1);
  });

  it('invalidates redo on a new resolved turn and keeps logs across undo and redo', async () => {
    const { orchestrator } = scene([{ text: 'Noted.' }, { text: 'Again.' }]);
    await orchestrator.runSpawn({ query: 'rat', count: 1, attitude: 'hostile' });
    expect(orchestrator.logs).toHaveLength(1);
    orchestrator.undoTurn();
    expect(orchestrator.canRedoTurn).toBe(true);
    expect(orchestrator.logs).toHaveLength(1);
    await orchestrator.runSpawn({ query: 'rat', count: 1, attitude: 'hostile' });
    expect(orchestrator.canRedoTurn).toBe(false);
    expect(orchestrator.logs).toHaveLength(2);
    orchestrator.undoTurn();
    orchestrator.redoTurn();
    expect(orchestrator.logs).toHaveLength(2);
  });

  it('skips narration when a resolved turn has no facts', async () => {
    const system = createFakeSystem();
    const engine = createEngine({ system, initialState: createInitialState({ seed: 'empty' }) });
    engine.commit('hero', [{ type: 'entity.spawned', entity: makeEntity('hero') }]);
    let narrated = 0;
    const llm: LlmClient = {
      generateObject: () => Promise.reject(new Error('no object call')),
      generateText: () => {
        narrated += 1;
        return Promise.resolve({ text: 'should not run', usage: null, latencyMs: 0 });
      },
      async *streamText() {
        narrated += 1;
        await Promise.resolve();
        yield 'should not run';
      },
    };
    const history = createHistory({ engine, llm, actorId: 'hero' });
    const snapBefore = engine.snapshot();
    const rngBefore = engine.state.rng;
    engine.commit('silent', []);
    const result = await history.finishResolved(
      draftOf('silent', [], [], engine.commits.slice(-1), [], rngBefore, 'resolved', null),
      snapBefore,
      null,
      undefined,
    );
    expect(narrated).toBe(0);
    expect(result.narration).toBeNull();
    expect(result.facts).toEqual([]);
    expect(history.canUndo).toBe(true);
    expect(history.logs).toHaveLength(1);
  });

  it('registers the resolved entry before narration and attaches the reply to that same turn', async () => {
    let release!: (text: string) => void;
    const held = new Promise<string>((resolve) => {
      release = resolve;
    });
    const system = createFakeSystem();
    const engine = createEngine({ system, initialState: createInitialState({ seed: 'hold' }) });
    engine.commit('hero', [{ type: 'entity.spawned', entity: makeEntity('hero') }]);
    const scripted = createScriptedLlmClient([
      { text: intent({ ...idle, wantsAction: true }) },
      {
        text: intent({
          kind: 'action',
          actionAlias: 'A2',
          targetAlias: null,
          secondaryTargetAlias: null,
          tertiaryTargetAlias: null,
        }),
      },
    ]);
    const llm: LlmClient = {
      generateObject: (request) => scripted.generateObject(request),
      generateText: async () => ({
        text: await held,
        usage: null,
        latencyMs: 0,
      }),
      streamText: (request) => scripted.streamText(request),
    };
    const orchestrator = createOrchestrator({ engine, system, llm, actorId: 'hero' });
    const pending = orchestrator.runTurn('I wait.');
    await expect.poll(() => orchestrator.canUndoTurn).toBe(true);
    expect(orchestrator.logs).toHaveLength(1);
    expect(orchestrator.logs[0]?.status).toBe('resolved');
    expect(orchestrator.logs[0]?.narration).toBeNull();
    release('Waited.');
    const result = await pending;
    expect(orchestrator.logs).toHaveLength(1);
    expect(result.logEntry.narration).toBe('Waited.');
    expect(result.logEntry.prompts.at(-1)?.scene).toContain('Facts:');
  });

  it('keeps mechanics committed when narration fails and attaches the error to the same entry', async () => {
    const system = createFakeSystem();
    const engine = createEngine({
      system,
      initialState: createInitialState({ seed: 'fail-narr' }),
    });
    engine.commit('hero', [{ type: 'entity.spawned', entity: makeEntity('hero') }]);
    const scripted = createScriptedLlmClient([
      { text: intent({ ...idle, wantsAction: true }) },
      {
        text: intent({
          kind: 'action',
          actionAlias: 'A2',
          targetAlias: null,
          secondaryTargetAlias: null,
          tertiaryTargetAlias: null,
        }),
      },
    ]);
    const orchestrator = createOrchestrator({
      engine,
      system,
      llm: {
        generateObject: (request) => scripted.generateObject(request),
        generateText: () => Promise.reject(new Error('narration down')),
        async *streamText() {
          await Promise.resolve();
          yield* [];
        },
      },
      actorId: 'hero',
    });
    const result = await orchestrator.runTurn('I wait.');
    expect(result.status).toBe('resolved');
    expect(result.narration).toBeNull();
    expect(result.narrationError).toBe('narration down');
    expect(engine.commits.some((commit) => commit.label === 'Wait')).toBe(true);
    expect(orchestrator.logs).toHaveLength(1);
    expect(orchestrator.logs[0]?.narrationError).toBe('narration down');
    expect(orchestrator.canUndoTurn).toBe(true);
  });

  it('undo and redo keep the original empty-stack errors and make no model calls', async () => {
    let calls = 0;
    const system = createFakeSystem();
    const engine = createEngine({ system, initialState: createInitialState({ seed: 'undo-llm' }) });
    engine.commit('hero', [{ type: 'entity.spawned', entity: makeEntity('hero') }]);
    const scripted = createScriptedLlmClient([{ text: 'Noted.' }]);
    const orchestrator = createOrchestrator({
      engine,
      system,
      llm: {
        generateObject: (request) => {
          calls += 1;
          return scripted.generateObject(request);
        },
        generateText: (request) => {
          calls += 1;
          return scripted.generateText(request);
        },
        streamText: (request) => {
          calls += 1;
          return scripted.streamText(request);
        },
      },
      actorId: 'hero',
    });
    expect(() => orchestrator.undoTurn()).toThrow(EngineError);
    expect(() => orchestrator.undoTurn()).toThrow(/Nothing to undo/);
    expect(() => orchestrator.redoTurn()).toThrow(/Nothing to redo/);
    await orchestrator.runSpawn({ query: 'rat', count: 1, attitude: 'hostile' });
    const afterTurn = calls;
    expect(afterTurn).toBeGreaterThan(0);
    orchestrator.undoTurn();
    orchestrator.redoTurn();
    expect(calls).toBe(afterTurn);
    expect(orchestrator.logs).toHaveLength(1);
  });

  it('restores target memory across undo, redo, branching, targetless steps, and multi-commit turns', async () => {
    const { engine, orchestrator } = scene([
      { text: 'Two rats.' },
      // Turn 1: multi-commit (check + poke T1 -> rat_1)
      {
        text: intent({
          ...idle,
          checkAbility: 'dex',
          checkSkill: 'stealth',
          wantsAction: true,
        }),
      },
      {
        text: intent({
          kind: 'action',
          actionAlias: 'A1',
          targetAlias: 'T1',
          secondaryTargetAlias: null,
          tertiaryTargetAlias: null,
        }),
      },
      { text: 'Poked rat 1.' },
      // Turn 2: targetless step (wait) -> preserves rat_1
      { text: intent({ ...idle, wantsAction: true }) },
      {
        text: intent({
          kind: 'action',
          actionAlias: 'A2',
          targetAlias: null,
          secondaryTargetAlias: null,
          tertiaryTargetAlias: null,
        }),
      },
      { text: 'Waited.' },
      // Turn 3: direct runAction targeting T2 (rat_2)
      { text: 'Poked rat 2.' },
      // Turn 4: none + clarify (no undo entry, no target change)
      { text: intent({ ...idle, wantsAction: false }) },
      {
        text: intent({ ...idle, spawn1Query: 'goblin', spawn1Count: 1, spawn1Attitude: 'hostile' }),
      },
      // Turn 5 (after undo to rat_1): decision prompt should show T1 (rat_1) as last target
      { text: intent({ ...idle, wantsAction: true }) },
      {
        text: intent({
          kind: 'none',
          actionAlias: null,
          targetAlias: null,
          secondaryTargetAlias: null,
          tertiaryTargetAlias: null,
        }),
      },
      // Turn 6 (after redo to rat_2): decision prompt should show T2 (rat_2) as last target
      { text: intent({ ...idle, wantsAction: true }) },
      {
        text: intent({
          kind: 'none',
          actionAlias: null,
          targetAlias: null,
          secondaryTargetAlias: null,
          tertiaryTargetAlias: null,
        }),
      },
      // Turn 7 (after undo to rat_1, branch with runAction on T1):
      { text: 'Branched on rat 1.' },
      // Turn 8 (after undo all the way to null): decision prompt has no last target
      { text: intent({ ...idle, wantsAction: true }) },
      {
        text: intent({
          kind: 'none',
          actionAlias: null,
          targetAlias: null,
          secondaryTargetAlias: null,
          tertiaryTargetAlias: null,
        }),
      },
    ]);

    await orchestrator.runSpawn({ query: 'rat', count: 2, attitude: 'hostile' });
    expect(engine.state.entities['rat_1']).toBeTruthy();
    expect(engine.state.entities['rat_2']).toBeTruthy();

    // Multi-commit turn targeting T1 (rat_1)
    const t1 = await orchestrator.runTurn('Sneak and poke rat 1.');
    expect(t1.commits).toHaveLength(2);

    // Targetless step (Wait)
    await orchestrator.runTurn('I wait.');

    // Direct runAction targeting T2 (rat_2)
    await orchestrator.runAction({ actorId: 'hero', actionAlias: 'A1', targetAlias: 'T2' });

    // none & clarify push no undo entry
    const none = await orchestrator.runTurn('I ponder.');
    expect(none.status).toBe('none');
    const clarify = await orchestrator.runTurn('A goblin appears.');
    expect(clarify.status).toBe('clarify');

    // Undo Turn 3 (rat_2 -> rat_1)
    orchestrator.undoTurn();
    const probeRat1 = await orchestrator.runTurn('Probe after undo.');
    expect(probeRat1.status).toBe('none');
    expect(probeRat1.logEntry.prompts.at(-1)?.scene).toContain(
      'use T1 (Rat) only if that alias is legal',
    );

    // Redo Turn 3 (rat_1 -> rat_2)
    orchestrator.redoTurn();
    const probeRat2 = await orchestrator.runTurn('Probe after redo.');
    expect(probeRat2.status).toBe('none');
    expect(probeRat2.logEntry.prompts.at(-1)?.scene).toContain(
      'use T2 (Rat) only if that alias is legal',
    );

    // Undo Turn 3 and branch with runAction on T1
    orchestrator.undoTurn();
    await orchestrator.runAction({ actorId: 'hero', actionAlias: 'A1', targetAlias: 'T1' });
    expect(orchestrator.canRedoTurn).toBe(false);

    // Undo branch, targetless Wait, and Turn 1 -> back to null
    orchestrator.undoTurn();
    orchestrator.undoTurn();
    orchestrator.undoTurn();
    const probeNull = await orchestrator.runTurn('Probe at null.');
    expect(probeNull.logEntry.prompts.at(-1)?.scene).not.toContain('only if that alias is legal');
  });

  it('rolls back target memory when turnEnd throws in runTurn or runAction, and keeps it on narration error', async () => {
    let failTurnEnd = false;
    const baseSystem = createFakeSystem();
    const system = {
      ...baseSystem,
      turnEnd() {
        if (failTurnEnd) throw new Error('turnEnd boom');
        return null;
      },
    };
    const engine = createEngine({ system, initialState: createInitialState({ seed: 'rollback' }) });
    engine.commit('hero', [{ type: 'entity.spawned', entity: makeEntity('hero') }]);
    const scripted = createScriptedLlmClient([
      { text: 'Two rats.' },
      // Establish rat_1 as initial target
      { text: 'Poked rat 1.' },
      // runTurn tries to target T2 (rat_2), but turnEnd throws
      { text: intent({ ...idle, wantsAction: true }) },
      {
        text: intent({
          kind: 'action',
          actionAlias: 'A1',
          targetAlias: 'T2',
          secondaryTargetAlias: null,
          tertiaryTargetAlias: null,
        }),
      },
      // Probe decision prompt after runTurn rollback -> must still be T1
      { text: intent({ ...idle, wantsAction: true }) },
      {
        text: intent({
          kind: 'none',
          actionAlias: null,
          targetAlias: null,
          secondaryTargetAlias: null,
          tertiaryTargetAlias: null,
        }),
      },
      // Probe decision prompt after runAction rollback -> must still be T1
      { text: intent({ ...idle, wantsAction: true }) },
      {
        text: intent({
          kind: 'none',
          actionAlias: null,
          targetAlias: null,
          secondaryTargetAlias: null,
          tertiaryTargetAlias: null,
        }),
      },
      // Narration error on T2 -> keeps T2!
      { text: intent({ ...idle, wantsAction: true }) },
      {
        text: intent({
          kind: 'none',
          actionAlias: null,
          targetAlias: null,
          secondaryTargetAlias: null,
          tertiaryTargetAlias: null,
        }),
      },
    ]);
    let failNarration = false;
    const llm: LlmClient = {
      generateObject: (req) => scripted.generateObject(req),
      generateText: (req) =>
        failNarration ? Promise.reject(new Error('narration failed')) : scripted.generateText(req),
      streamText: (req) => scripted.streamText(req),
    };
    const orchestrator = createOrchestrator({ engine, system, llm, actorId: 'hero' });
    await orchestrator.runSpawn({ query: 'rat', count: 2, attitude: 'hostile' });
    await orchestrator.runAction({ actorId: 'hero', actionAlias: 'A1', targetAlias: 'T1' });

    const snapBefore = engine.snapshot();
    const rngBefore = engine.state.rng;
    const canUndoBefore = orchestrator.canUndoTurn;
    const canRedoBefore = orchestrator.canRedoTurn;

    failTurnEnd = true;
    await expect(orchestrator.runTurn('Poke rat 2.')).rejects.toThrow('turnEnd boom');
    expect(engine.snapshot()).toEqual(snapBefore);
    expect(engine.state.rng).toEqual(rngBefore);
    expect(orchestrator.canUndoTurn).toBe(canUndoBefore);
    expect(orchestrator.canRedoTurn).toBe(canRedoBefore);

    failTurnEnd = false;
    const probe1 = await orchestrator.runTurn('Probe 1.');
    expect(probe1.logEntry.prompts.at(-1)?.scene).toContain(
      'use T1 (Rat) only if that alias is legal',
    );

    failTurnEnd = true;
    await expect(
      orchestrator.runAction({ actorId: 'hero', actionAlias: 'A1', targetAlias: 'T2' }),
    ).rejects.toThrow('turnEnd boom');
    expect(engine.snapshot()).toEqual(snapBefore);
    expect(engine.state.rng).toEqual(rngBefore);
    expect(orchestrator.canUndoTurn).toBe(canUndoBefore);
    expect(orchestrator.canRedoTurn).toBe(canRedoBefore);

    failTurnEnd = false;
    const probe2 = await orchestrator.runTurn('Probe 2.');
    expect(probe2.logEntry.prompts.at(-1)?.scene).toContain(
      'use T1 (Rat) only if that alias is legal',
    );

    failNarration = true;
    const kept = await orchestrator.runAction({
      actorId: 'hero',
      actionAlias: 'A1',
      targetAlias: 'T2',
    });
    expect(kept.narrationError).toBe('narration failed');
    failNarration = false;

    orchestrator.undoTurn();
    orchestrator.redoTurn();
    const probe3 = await orchestrator.runTurn('Probe after narration error.');
    expect(probe3.logEntry.prompts.at(-1)?.scene).toContain(
      'use T2 (Rat) only if that alias is legal',
    );
  });
});
