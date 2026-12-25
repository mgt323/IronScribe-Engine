/**
 * Stage 8 case driver: fresh CLI session per case, dynamic engine lookup (supports /load),
 * custom sheets, setup commits, and pre/post menu + UI view capture.
 */
import { buildDndUiView, readEncounter } from '@iron-scribe/system-dnd5e-2024';

import {
  createCliSession,
  defaultAdventurerSheet,
  defaultSorcererSheet,
  handleCliLine,
} from '../../../dist/index.js';
import { Inconclusive } from '../../stage-7a/lib/driver.mjs';

export { Inconclusive };
export const HERO = 'hero';

export function snapshot(session, catalog) {
  const engine = session.orchestrator.engine;
  const entities = Object.entries(engine.state.entities);
  return {
    hp: Object.fromEntries(entities.map(([id, e]) => [id, e.hp.current])),
    maxHp: Object.fromEntries(entities.map(([id, e]) => [id, e.hp.max])),
    prox: Object.fromEntries(entities.map(([id, e]) => [id, e.proximity])),
    engaged: entities.filter(([, e]) => e.proximity === 'engaged').map(([, e]) => e.name),
    names: Object.fromEntries(entities.map(([id, e]) => [id, e.name])),
    encounter: readEncounter(engine.state),
    view: buildDndUiView(engine.state, HERO, catalog),
    menu: engine.menu(HERO),
    rng: engine.state.rng,
    commitsLen: engine.commits.length,
    logsLen: session.orchestrator.logs.length,
    pending: session.orchestrator.pendingClarification,
  };
}

const SHEETS = { rogue: defaultAdventurerSheet, sorcerer: defaultSorcererSheet };

export function createCtx({
  seed,
  client,
  catalog,
  timeoutMs,
  heroHp,
  archetype = 'sorcerer',
  sheet,
}) {
  const baseSheet = sheet ? sheet() : SHEETS[archetype]();
  const character = heroHp ? { ...baseSheet, hpMax: heroHp } : baseSheet;
  const session = createCliSession({
    seed,
    character,
    characterName: 'Adventurer',
    archetype,
    llm: client,
    catalog,
  });

  const ctx = {
    session,
    catalog,
    archetype,
    turns: [],
    setups: [],
    intents: [],
    client,
    engine: () => session.orchestrator.engine,
    state: () => session.orchestrator.engine.state,
    inconclusive: (why) => {
      throw new Inconclusive(why);
    },
    score: (field, ok) => ctx.intents.push({ turn: ctx.turns.length - 1, field, ok: !!ok }),
  };

  ctx.send = async (line, expect) => {
    const at = Date.now();
    const before = snapshot(session, catalog);
    if (line.startsWith('/')) {
      let output = '';
      await handleCliLine(session, line, { write: (t) => (output += t) });
      const turn = {
        input: line,
        kind: 'cmd',
        output,
        before,
        after: snapshot(session, catalog),
        ms: 0,
      };
      ctx.turns.push(turn);
      return turn;
    }
    const s0 = { ...client.stats };
    const result = await session.orchestrator.runTurn(line, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    const turn = {
      input: line,
      kind: 'say',
      result,
      menu: before.menu,
      before,
      after: snapshot(session, catalog),
      ms: Date.now() - at,
      calls: client.stats.calls - s0.calls,
      repairs: client.stats.repairs - s0.repairs,
      tokens: client.stats.tokens - s0.tokens,
    };
    ctx.turns.push(turn);
    if (expect) scoreExpect(ctx, turn, expect);
    return turn;
  };

  ctx.setup = (label, events) => {
    session.orchestrator.engine.commit(`setup: ${label}`, events);
    ctx.setups.push(label);
  };

  return ctx;
}

/** The hero's resolved request (action label, target id, and all target ids), or null. */
export function heroAct(turn) {
  const req = turn.result?.commits.map((c) => c.request).find((r) => r?.actorId === HERO);
  if (!req) return null;
  const action = turn.menu.actions.find((a) => a.alias === req.actionAlias);
  const target = turn.menu.targets.find((t) => t.alias === req.targetAlias);
  const aliases = req.targetAliases?.length
    ? req.targetAliases
    : req.targetAlias
      ? [req.targetAlias]
      : [];
  const targets = aliases
    .map((alias) => turn.menu.targets.find((t) => t.alias === alias)?.entityId)
    .filter(Boolean);
  return {
    action: action?.label ?? null,
    actionId: action?.actionId ?? null,
    cost: action?.cost ?? null,
    target: target?.entityId ?? null,
    targets,
  };
}

function scoreExpect(ctx, turn, expect) {
  const act = heroAct(turn);
  if (expect.restraint) ctx.score('restraint', act === null && turn.result.status === 'none');
  if (expect.action !== undefined) ctx.score('action', expect.action.test(act?.action ?? ''));
  if (expect.target !== undefined) ctx.score('target', act?.target === expect.target);
}
