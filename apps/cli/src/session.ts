import { createEngine, createInitialState, type RuleSystem } from '@iron-scribe/engine-core';
import type { LlmClient } from '@iron-scribe/llm';
import {
  createOrchestrator,
  hydrateOrchestrator,
  type Orchestrator,
  type TurnResult,
} from '@iron-scribe/orchestrator';
import {
  Character as CharacterSheet,
  characterToEntity,
  createDnd5eSystem,
  readCharacter,
  validateCharacterSpells,
  type Catalog,
  type Character,
} from '@iron-scribe/system-dnd5e-2024';
import { z } from 'zod';

import { ARCHETYPES, type Archetype } from './archetypes.js';
import { formatCharacterSheet, formatSceneStatus } from './setup.js';
import {
  HELP,
  loadSessionJson,
  parseAct,
  parseRest,
  parseSpawn,
  printLog,
  saveSession,
} from './storage.js';

export interface LineWriter {
  write(text: string): void;
}

export interface CliSession {
  readonly seed: string | number;
  readonly actorId: 'hero';
  readonly characterName: string;
  readonly backstory: string | null;
  readonly archetype: Archetype;
  readonly catalog: Catalog;
  readonly system: RuleSystem;
  readonly orchestrator: Orchestrator;
}

const sessionStates = new WeakMap<CliSession, { current: CliSession; readonly llm: LlmClient }>();

function wrapSession(initial: CliSession, llm: LlmClient): CliSession {
  const holder = { current: initial, llm };
  const session: CliSession = {
    get seed() {
      return holder.current.seed;
    },
    get actorId() {
      return holder.current.actorId;
    },
    get characterName() {
      return holder.current.characterName;
    },
    get backstory() {
      return holder.current.backstory;
    },
    get archetype() {
      return holder.current.archetype;
    },
    get catalog() {
      return holder.current.catalog;
    },
    get system() {
      return holder.current.system;
    },
    get orchestrator() {
      return holder.current.orchestrator;
    },
  };
  sessionStates.set(session, holder);
  return session;
}

export function createCliSession(options: {
  seed: string | number;
  character: Character;
  characterName: string;
  backstory?: string;
  archetype?: Archetype;
  llm: LlmClient;
  catalog: Catalog;
}): CliSession {
  validateCharacterSpells(CharacterSheet.parse(options.character), options.catalog);
  const system = createDnd5eSystem({ catalog: options.catalog });
  const engine = createEngine({
    system,
    initialState: createInitialState({ seed: options.seed }),
  });
  engine.commit('character', [
    {
      type: 'entity.spawned',
      entity: characterToEntity(options.character, 'hero', { name: options.characterName }),
    },
  ]);
  return wrapSession(
    {
      seed: options.seed,
      actorId: 'hero',
      characterName: options.characterName,
      backstory: options.backstory ?? null,
      archetype: options.archetype ?? 'rogue',
      catalog: options.catalog,
      system,
      orchestrator: createOrchestrator({
        engine,
        system,
        llm: options.llm,
        actorId: 'hero',
      }),
    },
    options.llm,
  );
}

const CliSaveEnvelope = z.object({
  snapshot: z.unknown(),
  characterName: z.string(),
  backstory: z.string().nullable(),
  archetype: z.enum(ARCHETYPES),
});

const SnapshotSeedEnvelope = z.object({
  seed: z.union([z.string(), z.number()]),
});

function hydrateSessionRecord(options: {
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

/** Reconstructs a CLI session from a parsed save file without respawning the hero. */
export function hydrateCliSession(options: {
  snapshot: unknown;
  llm: LlmClient;
  catalog: Catalog;
}): CliSession {
  return wrapSession(hydrateSessionRecord(options), options.llm);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function printStatus(session: CliSession, writer: LineWriter): void {
  const { engine } = session.orchestrator;
  writer.write(
    formatSceneStatus(
      engine.state,
      session.actorId,
      session.catalog,
      engine.menu(session.actorId),
      session.orchestrator.pendingClarification,
    ),
  );
}

async function printTurn(
  session: CliSession,
  writer: LineWriter,
  run: (onChunk: (chunk: string) => void) => Promise<TurnResult>,
): Promise<void> {
  let streamed = false;
  const result = await run((chunk) => {
    streamed = true;
    writer.write(chunk);
  });
  if (streamed) writer.write('\n');
  else if (result.narration) writer.write(`${result.narration}\n`);
  for (const fact of result.facts) writer.write(`${fact.text}\n`);
  if (result.clarification) {
    writer.write(`${result.clarification.message}\n`);
    for (const candidate of result.clarification.candidates) {
      writer.write(`${candidate.id}\n`);
    }
  }
  if (result.narrationError) {
    writer.write(`[Narration interrupted: ${result.narrationError}]\n`);
  }
  if (result.status === 'none') writer.write('Nothing happens.\n');
}

/** Slash commands that change state go through the orchestrator. Returns true to quit. */
export async function handleCliLine(
  session: CliSession,
  line: string,
  writer: LineWriter,
): Promise<boolean> {
  const trimmed = line.trim();
  if (trimmed === '') return false;
  try {
    if (!trimmed.startsWith('/')) {
      await printTurn(session, writer, (onNarrationChunk) =>
        session.orchestrator.runTurn(trimmed, { onNarrationChunk }),
      );
      return false;
    }
    const [command, ...restParts] = trimmed.split(/\s+/);
    const rest = restParts.join(' ');
    switch (command) {
      case '/status':
      case '/scene':
        printStatus(session, writer);
        return false;
      case '/sheet':
        writer.write(
          formatCharacterSheet(
            session.orchestrator.engine.state,
            session.actorId,
            session.catalog,
            session.backstory,
            session.archetype,
          ),
        );
        return false;
      case '/act': {
        const request = parseAct(rest);
        await printTurn(session, writer, (onNarrationChunk) =>
          session.orchestrator.runAction(
            { actorId: session.actorId, ...request },
            { onNarrationChunk },
          ),
        );
        return false;
      }
      case '/spawn':
        await printTurn(session, writer, (onNarrationChunk) =>
          session.orchestrator.runSpawn(parseSpawn(rest), { onNarrationChunk }),
        );
        return false;
      case '/init': {
        const procedure = session.system.encounterStart?.(
          session.orchestrator.engine.state,
          session.actorId,
        ) ?? { kind: 'initiative', surprised: [] };
        await printTurn(session, writer, (onNarrationChunk) =>
          session.orchestrator.runProcedureTurn('initiative', procedure, { onNarrationChunk }),
        );
        return false;
      }
      case '/rest': {
        const procedure = parseRest(rest, session.actorId);
        await printTurn(session, writer, (onNarrationChunk) =>
          session.orchestrator.runProcedureTurn(trimmed, procedure, { onNarrationChunk }),
        );
        return false;
      }
      case '/end': {
        const end = session.orchestrator.engine
          .menu(session.actorId)
          .actions.find((action) => action.cost === 'endTurn');
        if (!end) {
          writer.write('Not your turn to end\n');
          return false;
        }
        await printTurn(session, writer, (onNarrationChunk) =>
          session.orchestrator.runAction(
            { actorId: session.actorId, actionAlias: end.alias, targetAlias: null },
            { onNarrationChunk },
          ),
        );
        return false;
      }
      case '/undo':
        session.orchestrator.undoTurn();
        writer.write('Undone.\n');
        printStatus(session, writer);
        return false;
      case '/redo':
        session.orchestrator.redoTurn();
        writer.write('Redone.\n');
        printStatus(session, writer);
        return false;
      case '/log':
        printLog(session, writer);
        return false;
      case '/save':
        if (!rest) throw new Error('Usage: /save <path>');
        saveSession(session, rest);
        writer.write(`Saved ${rest}\n`);
        return false;
      case '/load': {
        if (!rest) throw new Error('Usage: /load <path>');
        const holder = sessionStates.get(session);
        if (!holder) throw new Error('Session does not support /load');
        const loaded = hydrateSessionRecord({
          snapshot: loadSessionJson(rest),
          llm: holder.llm,
          catalog: session.catalog,
        });
        holder.current = loaded;
        writer.write(`Loaded ${rest}\n`);
        printStatus(session, writer);
        return false;
      }
      case '/help':
        writer.write(HELP);
        return false;
      case '/quit':
        return true;
      default:
        writer.write('Unknown command. Type /help.\n');
        return false;
    }
  } catch (error) {
    writer.write(`${messageOf(error)}\n`);
    return false;
  }
}
