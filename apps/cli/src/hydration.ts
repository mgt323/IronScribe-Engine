import type { LlmClient } from '@iron-scribe/llm';
import { hydrateOrchestrator } from '@iron-scribe/orchestrator';
import {
  createDnd5eSystem,
  readCharacter,
  validateCharacterSpells,
  type Catalog,
} from '@iron-scribe/system-dnd5e-2024';
import { z } from 'zod';

import { ARCHETYPES } from './archetypes.js';
import type { CliSession } from './session.js';

const CliSaveEnvelope = z.object({
  snapshot: z.unknown(),
  characterName: z.string(),
  backstory: z.string().nullable(),
  archetype: z.enum(ARCHETYPES),
});

const SnapshotSeedEnvelope = z.object({
  seed: z.union([z.string(), z.number()]),
});

/** Validates a parsed CLI save file and replays commits into an unwrapped session record. */
export function hydrateSessionRecord(options: {
  snapshot: unknown;
  llm: LlmClient;
  catalog: Catalog;
}): CliSession {
  const parsed = CliSaveEnvelope.parse(options.snapshot);
  const system = createDnd5eSystem({ catalog: options.catalog });
  const orchestrator = hydrateOrchestrator({
    system,
    llm: options.llm,
    snapshot: parsed.snapshot,
  });
  if (orchestrator.actorId !== 'hero') {
    throw new Error(`Invalid CLI save actorId: ${orchestrator.actorId}`);
  }
  const hero = orchestrator.engine.state.entities['hero'];
  if (!hero) throw new Error('Missing hero entity after replay');
  const sheet = readCharacter(hero);
  validateCharacterSpells(sheet, options.catalog);
  const { seed } = SnapshotSeedEnvelope.parse(parsed.snapshot);
  return {
    seed,
    actorId: 'hero',
    characterName: parsed.characterName,
    backstory: parsed.backstory,
    archetype: parsed.archetype,
    catalog: options.catalog,
    system,
    orchestrator,
  };
}
