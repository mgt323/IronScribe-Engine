import { type Engine, type EntityId, type RuleSystem } from '@iron-scribe/engine-core';
import type { LlmClient, StructuredPrompt } from '@iron-scribe/llm';

import { advanceCombatUntilPlayer, performBound, runDyingTurn, runPlayerTurn } from './combat.js';
import { answerOf, draftOf, performed, spawnDirect, type Applied } from './helpers.js';
import { createHistory } from './history.js';
import { spawnFrom, type PendingSpawn } from './spawn-turn.js';
import { actionFrom, checkFrom, readIntent } from './steps.js';
import type {
  Orchestrator,
  RunTurnOptions,
  TurnLogEntry,
  TurnResult,
  TurnStatus,
} from './types.js';

export function createOrchestrator(options: {
  engine: Engine;
  system: RuleSystem;
  llm: LlmClient;
  actorId: EntityId;
  initial?: {
    readonly logs?: readonly TurnLogEntry[];
    readonly lastTargetId?: EntityId | null;
  };
}): Orchestrator {
  const { engine, system, llm, actorId, initial } = options;
  const ctx = {
    engine,
    system,
    llm,
    actorId,
    memory: { lastTargetId: initial?.lastTargetId ?? null },
  };
  const history = createHistory({
    engine,
    llm,
    actorId,
    memory: ctx.memory,
    ...(initial?.logs ? { initialLogs: initial.logs } : {}),
  });
  /** An ambiguous slot waits here so the answer keeps the rest of the turn. */
  let pending: PendingSpawn | null = null;

  async function runMechanics(
    rawInput: string,
    run: RunTurnOptions | undefined,
  ): Promise<TurnResult> {
    let input = rawInput;
    const snapBefore = engine.snapshot();
    const targetBefore = ctx.memory.lastTargetId;
    const rngBefore = engine.state.rng;
    const started = engine.commits.length;
    const prompts: StructuredPrompt[] = [];
    const rawResponses: string[] = [];
    try {
      if (system.isActorDefeated?.(engine.state, actorId)) {
        // Terminal: the hero is dead. No model call, no state change.
        pending = null;
        const none = draftOf(input, [], [], [], [], rngBefore, 'none', null);
        return history.record(none, null, null);
      }
      const dying = system.playerTurnProcedure?.(engine.state, actorId) ?? null;
      if (dying) {
        // The player's text is flavor for the narration, never an action.
        pending = null;
        const facts = runDyingTurn(engine, system, actorId, dying);
        const commits = engine.commits.slice(started);
        const draft = draftOf(input, [], [], commits, facts, rngBefore, 'resolved', null);
        return await history.finishResolved(draft, snapBefore, targetBefore, run);
      }
      const answered = pending ? answerOf(pending, input) : null;
      pending = null;
      const intent =
        answered?.intent ?? (await readIntent(ctx, input, run?.signal, prompts, rawResponses));
      if (answered) input = answered.input;
      const spawned = spawnFrom(ctx, intent, answered);
      if (spawned.clarification) {
        engine.restore(snapBefore);
        if (spawned.progress) {
          pending = { input, ...spawned.progress, clarification: spawned.clarification };
        }
        return history.record(
          draftOf(
            input,
            prompts,
            rawResponses,
            [],
            [],
            rngBefore,
            'clarify',
            spawned.clarification,
          ),
          null,
          null,
        );
      }
      const facts = [
        ...spawned.facts,
        ...checkFrom(ctx, intent),
        ...(await actionFrom(ctx, intent, input, prompts, rawResponses, run?.signal)),
      ];
      const commits = engine.commits.slice(started);
      const status: TurnStatus = commits.length === 0 ? 'none' : 'resolved';
      const draft = draftOf(input, prompts, rawResponses, commits, facts, rngBefore, status, null);
      if (commits.length === 0) return history.record(draft, null, null);
      return await history.finishResolved(draft, snapBefore, targetBefore, run);
    } catch (error) {
      engine.restore(snapBefore);
      ctx.memory.lastTargetId = targetBefore;
      throw error;
    }
  }

  async function runDirect(
    input: string,
    apply: () => Applied,
    run: RunTurnOptions | undefined,
  ): Promise<TurnResult> {
    const snapBefore = engine.snapshot();
    const targetBefore = ctx.memory.lastTargetId;
    const rngBefore = engine.state.rng;
    try {
      pending = null;
      if (system.isActorDefeated?.(engine.state, actorId)) {
        return history.record(draftOf(input, [], [], [], [], rngBefore, 'none', null), null, null);
      }
      const applied = apply();
      if (applied.clarification) {
        return history.record(
          draftOf(input, [], [], [], [], rngBefore, 'clarify', applied.clarification),
          null,
          null,
        );
      }
      if (applied.commits.length === 0) {
        return history.record(
          draftOf(input, [], [], [], applied.facts, rngBefore, 'none', null),
          null,
          null,
        );
      }
      return await history.finishResolved(
        draftOf(input, [], [], applied.commits, applied.facts, rngBefore, 'resolved', null),
        snapBefore,
        targetBefore,
        run,
      );
    } catch (error) {
      engine.restore(snapBefore);
      ctx.memory.lastTargetId = targetBefore;
      throw error;
    }
  }

  return {
    engine,
    actorId,
    get logs() {
      return history.logs;
    },
    get pendingClarification() {
      return pending?.clarification ?? null;
    },
    get canUndoTurn() {
      return history.canUndo;
    },
    get canRedoTurn() {
      return history.canRedo;
    },
    exportSession(seed) {
      return {
        version: 1,
        seed,
        actorId,
        commits: [...engine.commits],
        logs: [...history.logs],
        lastTargetId: ctx.memory.lastTargetId,
      };
    },
    runTurn: (input, run) => runMechanics(input, run),
    runAction: (request, run) =>
      runDirect(
        [
          'act',
          request.actionAlias,
          ...(request.targetAliases?.length ? request.targetAliases : [request.targetAlias ?? '']),
        ]
          .join(' ')
          .trim(),
        () => {
          const started = engine.commits.length;
          const menuBefore = engine.menu(actorId);
          const dying = system.playerTurnProcedure?.(engine.state, actorId) ?? null;
          const facts = dying
            ? runDyingTurn(engine, system, actorId, dying)
            : runPlayerTurn(
                engine,
                system,
                actorId,
                request.targetAlias !== null || (request.targetAliases?.length ?? 0) > 0,
                () => performBound(engine, actorId, request, menuBefore, ctx.memory),
              );
          return { commits: engine.commits.slice(started), facts, clarification: null };
        },
        run,
      ),
    runSpawn: (request, run) =>
      runDirect(`spawn ${request.query}`, () => spawnDirect(engine, system, request), run),
    runProcedureTurn: (label, procedure, run) =>
      runDirect(
        label,
        () =>
          performed(engine, () => {
            const commit = engine.runProcedure(label, procedure);
            const rest = advanceCombatUntilPlayer(engine, system, actorId);
            return { ...commit, facts: [...commit.facts, ...rest] };
          }),
        run,
      ),
    undoTurn() {
      history.undo(() => {
        pending = null;
      });
    },
    redoTurn() {
      history.redo(() => {
        pending = null;
      });
    },
  };
}
