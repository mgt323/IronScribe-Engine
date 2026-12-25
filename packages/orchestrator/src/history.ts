import {
  EngineError,
  type Engine,
  type EngineSnapshot,
  type EntityId,
} from '@iron-scribe/engine-core';
import type { LlmClient } from '@iron-scribe/llm';

import { resultOf, type Draft } from './helpers.js';
import { narrateFacts } from './narrate.js';
import { buildNarrationPrompt } from './prompts.js';
import type { RunTurnOptions, TurnLogEntry, TurnResult } from './types.js';

interface HistoryEntry {
  readonly snapshotBefore: EngineSnapshot;
  readonly snapshotAfter: EngineSnapshot;
  readonly lastTargetBefore: EntityId | null;
  readonly lastTargetAfter: EntityId | null;
  readonly logEntry: TurnLogEntry;
}

/** Per-orchestrator logs, undo/redo stacks, and narration bookkeeping. */
export function createHistory(options: {
  engine: Engine;
  llm: LlmClient;
  actorId: EntityId;
  memory?: { lastTargetId: EntityId | null };
  initialLogs?: readonly TurnLogEntry[];
}) {
  const { engine, llm, actorId } = options;
  const memory = options.memory ?? { lastTargetId: null };
  let logs: TurnLogEntry[] = [...(options.initialLogs ?? [])];
  let undoStack: HistoryEntry[] = [];
  let redoStack: HistoryEntry[] = [];

  const record = (
    draft: Draft,
    narration: string | null,
    narrationError: string | null,
  ): TurnResult => {
    const logEntry: TurnLogEntry = {
      turnIndex: logs.length,
      input: draft.input,
      status: draft.status,
      prompts: draft.prompts,
      rawResponses: draft.rawResponses,
      commits: draft.commits,
      facts: draft.facts,
      narration,
      narrationError,
      rngBefore: draft.rngBefore,
      rngAfter: engine.state.rng,
    };
    logs = [...logs, logEntry];
    return {
      status: draft.status,
      commits: draft.commits,
      facts: draft.facts,
      narration,
      narrationError,
      clarification: draft.clarification,
      logEntry,
    };
  };

  /** Mechanics are already committed. Narration failing leaves them committed. */
  const finishResolved = async (
    draft: Draft,
    snapBefore: EngineSnapshot,
    lastTargetBefore: EntityId | null,
    run: RunTurnOptions | undefined,
  ): Promise<TurnResult> => {
    const base: TurnLogEntry = {
      turnIndex: logs.length,
      input: draft.input,
      status: 'resolved',
      prompts: draft.prompts,
      rawResponses: draft.rawResponses,
      commits: draft.commits,
      facts: draft.facts,
      narration: null,
      narrationError: null,
      rngBefore: draft.rngBefore,
      rngAfter: engine.state.rng,
    };
    const entry: HistoryEntry = {
      snapshotBefore: snapBefore,
      snapshotAfter: engine.snapshot(),
      lastTargetBefore,
      lastTargetAfter: memory.lastTargetId,
      logEntry: base,
    };
    undoStack = [...undoStack, entry];
    redoStack = [];
    logs = [...logs, base];
    if (draft.facts.length === 0) {
      return { ...resultOf(base), clarification: null };
    }
    const prompt = buildNarrationPrompt(draft.input, draft.facts, engine.state, actorId);
    const told = await narrateFacts(llm, prompt, run);
    const logEntry: TurnLogEntry = {
      ...base,
      prompts: [...base.prompts, prompt],
      rawResponses: told.narration ? [...base.rawResponses, told.narration] : base.rawResponses,
      narration: told.narration,
      narrationError: told.narrationError,
    };
    undoStack = [...undoStack.slice(0, -1), { ...entry, logEntry }];
    logs = [...logs.slice(0, -1), logEntry];
    return { ...resultOf(logEntry), clarification: null };
  };

  const undo = (onReady?: () => void): void => {
    const entry = undoStack.at(-1);
    if (!entry) throw new EngineError('nothing_to_undo', 'Nothing to undo');
    onReady?.();
    engine.restore(entry.snapshotBefore);
    memory.lastTargetId = entry.lastTargetBefore;
    undoStack = undoStack.slice(0, -1);
    redoStack = [...redoStack, entry];
  };

  const redo = (onReady?: () => void): void => {
    const entry = redoStack.at(-1);
    if (!entry) throw new EngineError('nothing_to_redo', 'Nothing to redo');
    onReady?.();
    engine.restore(entry.snapshotAfter);
    memory.lastTargetId = entry.lastTargetAfter;
    redoStack = redoStack.slice(0, -1);
    undoStack = [...undoStack, entry];
  };

  return {
    get logs() {
      return logs;
    },
    get canUndo() {
      return undoStack.length > 0;
    },
    get canRedo() {
      return redoStack.length > 0;
    },
    record,
    finishResolved,
    undo,
    redo,
  };
}
