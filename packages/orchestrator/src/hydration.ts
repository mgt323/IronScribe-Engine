import {
  EngineError,
  createEngine,
  createInitialState,
  type Commit,
  type RuleSystem,
} from '@iron-scribe/engine-core';
import type { LlmClient } from '@iron-scribe/llm';
import { z } from 'zod';

import { createOrchestrator } from './orchestrator.js';
import type { Orchestrator, TurnLogEntry } from './types.js';

const SessionSnapshotEnvelope = z.object({
  version: z.literal(1),
  seed: z.union([z.string(), z.number()]),
  actorId: z.string(),
  commits: z.array(z.unknown()),
  logs: z.array(z.unknown()),
  lastTargetId: z.string().nullable(),
});

/** Reconstructs an Orchestrator by replaying engine commits from a versioned snapshot. */
export function hydrateOrchestrator(options: {
  system: RuleSystem;
  llm: LlmClient;
  snapshot: unknown;
}): Orchestrator {
  const { system, llm, snapshot } = options;
  if (
    typeof snapshot !== 'object' ||
    snapshot === null ||
    !('version' in snapshot) ||
    snapshot.version !== 1
  ) {
    throw new Error('Unsupported snapshot version');
  }
  const parsed = SessionSnapshotEnvelope.parse(snapshot);
  const engine = createEngine({ system, initialState: createInitialState({ seed: parsed.seed }) });
  engine.restore({ commits: parsed.commits as Commit[], redo: [] });
  if (!engine.state.entities[parsed.actorId]) {
    throw new EngineError('unknown_entity', `Unknown actor: ${parsed.actorId}`);
  }
  system.availableActions(engine.state, parsed.actorId);
  const lastTargetId =
    parsed.lastTargetId !== null && engine.state.entities[parsed.lastTargetId]
      ? parsed.lastTargetId
      : null;
  return createOrchestrator({
    engine,
    system,
    llm,
    actorId: parsed.actorId,
    initial: {
      logs: parsed.logs as TurnLogEntry[],
      lastTargetId,
    },
  });
}
