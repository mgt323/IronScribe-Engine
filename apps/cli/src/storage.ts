import { readFileSync, writeFileSync } from 'node:fs';

import type { Procedure, SpawnRequest } from '@iron-scribe/engine-core';

import type { CliSession, LineWriter } from './session.js';

interface ActionRequestInput {
  readonly actionAlias: string;
  readonly targetAlias: string | null;
  readonly targetAliases?: readonly string[];
}

const ATTITUDES = ['hostile', 'neutral', 'friendly'] as const;
type Attitude = (typeof ATTITUDES)[number];

function isAttitude(value: string): value is Attitude {
  return (ATTITUDES as readonly string[]).includes(value);
}

export function parseSpawn(rest: string): SpawnRequest {
  const tokens = rest
    .trim()
    .split(/\s+/)
    .filter((token) => token !== '');
  if (tokens.length === 0) {
    throw new Error('Usage: /spawn <query> [count] [hostile|neutral|friendly]');
  }
  let attitude: Attitude | undefined;
  const attitudeToken = tokens[tokens.length - 1];
  if (attitudeToken && isAttitude(attitudeToken)) {
    attitude = attitudeToken;
    tokens.pop();
  }
  const countToken = tokens[tokens.length - 1];
  let count = 1;
  if (countToken && /^\d+$/.test(countToken)) {
    count = Number(tokens.pop());
  }
  const query = tokens.join(' ');
  if (!query) throw new Error('Usage: /spawn <query> [count] [hostile|neutral|friendly]');
  return attitude === undefined ? { query, count } : { query, count, attitude };
}

const REST_SHORT_USAGE = 'Usage: /rest short [n]';
const REST_LONG_USAGE = 'Usage: /rest long';
const REST_USAGE = `${REST_SHORT_USAGE}\n${REST_LONG_USAGE}`;

function parseHitDiceToken(token: string): number {
  if (!/^\d+$/.test(token)) throw new Error(REST_SHORT_USAGE);
  const value = Number(token);
  if (!Number.isSafeInteger(value)) throw new Error(REST_SHORT_USAGE);
  return value;
}

/** `/rest short [n]` (omitted n is 0) or `/rest long`. */
export function parseRest(rest: string, actorId: string): Procedure {
  const tokens = rest
    .trim()
    .split(/\s+/)
    .filter((token) => token !== '');
  const kind = tokens[0];
  if (kind === 'short') {
    if (tokens.length > 2) throw new Error(REST_SHORT_USAGE);
    const hitDiceToSpend = tokens[1] === undefined ? 0 : parseHitDiceToken(tokens[1]);
    return { kind: 'shortRest', actorId, hitDiceToSpend };
  }
  if (kind === 'long') {
    if (tokens.length !== 1) throw new Error(REST_LONG_USAGE);
    return { kind: 'longRest', actorId };
  }
  throw new Error(REST_USAGE);
}

const ACT_USAGE = 'Usage: /act A# [T#] [T#] [T#]';

export function parseAct(rest: string): ActionRequestInput {
  const tokens = rest
    .trim()
    .split(/\s+/)
    .filter((token) => token !== '');
  const actionAlias = tokens[0];
  const targets = tokens.slice(1);
  if (!actionAlias || !/^A\d+$/.test(actionAlias) || targets.length > 3) throw new Error(ACT_USAGE);
  if (!targets.every((alias) => /^T\d+$/.test(alias))) throw new Error(ACT_USAGE);
  const targetAlias = targets[0] ?? null;
  return {
    actionAlias,
    targetAlias,
    ...(targets.length > 1 ? { targetAliases: targets } : {}),
  };
}

export const HELP = `Commands:
  /status, /scene     who is here, and the legal A# / T# menu
  /sheet              your Level 1 character sheet
  /act A# [T#] [T#] [T#]  take a menu action (area spells take up to 3 targets)
  /spawn <query> [count] [hostile|neutral|friendly]
  /init               roll initiative
  /rest short [n]     short rest, spending n Hit Dice (default 0)
  /rest long          long rest
  /end                pass remaining actions
  /undo, /redo        one player step, including its NPC response
  /log                prompts, facts, narration, RNG
  /save <path>        versioned session JSON (refused during clarification; no API key)
  /load <path>        load a saved session (fresh undo boundary)
  /help, /quit
`;

export function saveSession(session: CliSession, path: string): void {
  if (session.orchestrator.pendingClarification !== null) {
    throw new Error('Cannot save while a spawn clarification is pending.');
  }
  const body = {
    snapshot: session.orchestrator.exportSession(session.seed),
    characterName: session.characterName,
    backstory: session.backstory,
    archetype: session.archetype,
  };
  writeFileSync(path, `${JSON.stringify(body, null, 2)}\n`);
}

export function loadSessionJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8')) as unknown;
}

export function printLog(session: CliSession, writer: LineWriter): void {
  const { logs } = session.orchestrator;
  if (logs.length === 0) {
    writer.write('No turns yet.\n');
    return;
  }
  for (const entry of logs) {
    writer.write(`#${String(entry.turnIndex)} ${entry.status} ${entry.input}\n`);
    for (const fact of entry.facts) writer.write(`  ${fact.text}\n`);
    if (entry.narration) writer.write(`  ${entry.narration}\n`);
    if (entry.narrationError) writer.write(`  [Narration interrupted: ${entry.narrationError}]\n`);
    writer.write(`  rng ${String(entry.rngBefore.seed)} -> ${String(entry.rngAfter.seed)}\n`);
  }
}
