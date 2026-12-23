/**
 * Stage 7C case driver. Builds on the 7B driver (fresh session per case, engine "setup"
 * commits, readers) and adds what 7C needs: a snapshot with proximity, Hide state and
 * conditions, spawn / scene / Hide helpers, and scoring beyond action and target
 * (spawn kinds, proximity, restraint, the stealth check).
 */
import {
  createCliSession,
  defaultAdventurerSheet,
  defaultSorcererSheet,
  handleCliLine,
} from '../../../dist/index.js';
import { HERO, Inconclusive, snapshot as base } from '../../stage-7b/lib/driver.mjs';

export * from '../../stage-7b/lib/driver.mjs';

/** The 7B snapshot plus proximity, Hide and condition state of every entity. */
export function snapshot(engine) {
  const entities = Object.entries(engine.state.entities);
  return {
    ...base(engine),
    prox: Object.fromEntries(entities.map(([id, e]) => [id, e.proximity])),
    hidden: Object.fromEntries(entities.map(([id, e]) => [id, e.system?.hiddenStealthDc ?? null])),
    conds: Object.fromEntries(entities.map(([id, e]) => [id, e.system?.conditions?.ids ?? []])),
    count: entities.length,
    names: Object.fromEntries(entities.map(([id, e]) => [id, e.name])),
  };
}

const SHEETS = { rogue: defaultAdventurerSheet, sorcerer: defaultSorcererSheet };

export function createCtx({ seed, client, catalog, timeoutMs, heroHp, archetype = 'rogue' }) {
  const session = createCliSession({
    seed,
    character: { ...SHEETS[archetype](), ...(heroHp ? { hpMax: heroHp } : {}) },
    characterName: 'Adventurer',
    archetype,
    llm: client,
    catalog,
  });
  const engine = session.orchestrator.engine;
  const ctx = {
    session,
    engine,
    archetype,
    turns: [],
    setups: [],
    intents: [],
    notes: {},
    state: () => engine.state,
    inconclusive: (why) => {
      throw new Inconclusive(why);
    },
    /** Record a goal-level model-behavior observation (a rate in the report). */
    score: (field, ok) => ctx.intents.push({ turn: ctx.turns.length - 1, field, ok: !!ok }),
  };

  ctx.send = async (line, expect) => {
    const at = Date.now();
    const before = snapshot(engine);
    if (line.startsWith('/')) {
      let output = '';
      await handleCliLine(session, line, { write: (t) => (output += t) });
      const turn = { input: line, kind: 'cmd', output, before, after: snapshot(engine), ms: 0 };
      ctx.turns.push(turn);
      return turn;
    }
    const menu = engine.menu(HERO);
    const s0 = { ...client.stats };
    const result = await session.orchestrator.runTurn(line, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    const turn = {
      input: line,
      kind: 'say',
      result,
      menu,
      before,
      after: snapshot(engine),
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
    engine.commit(`setup: ${label}`, events);
    ctx.setups.push(label);
  };
  return ctx;
}

/** The hero's resolved request (action label and target ids), or null when the hero did not act. */
export function heroAct(turn) {
  const req = turn.result?.commits.map((c) => c.request).find((r) => r?.actorId === HERO);
  if (!req) return null;
  const action = turn.menu.actions.find((a) => a.alias === req.actionAlias);
  const target = turn.menu.targets.find((t) => t.alias === req.targetAlias);
  return { action: action?.label ?? null, target: target?.entityId ?? null };
}

/** expect: { action: RegExp, target: id, none: true (the hero must not act) } */
function scoreExpect(ctx, turn, expect) {
  const act = heroAct(turn);
  if (expect.none) ctx.score('refusal', act === null);
  if (expect.action !== undefined) ctx.score('action', expect.action.test(act?.action ?? ''));
  if (expect.target !== undefined) ctx.score('target', act?.target === expect.target);
}

// --- 7C setup helpers ----------------------------------------------------------

export const set = (id, key, value) => ({ type: 'entity.systemDataSet', entityId: id, key, value });
export const setProximity = (ctx, id, proximity) =>
  ctx.setup(`${id} ${proximity}`, [{ type: 'entity.presenceSet', entityId: id, proximity }]);
export const setSystem = (ctx, id, key, value) =>
  ctx.setup(`${id}.${key} = ${JSON.stringify(value)}`, [set(id, key, value)]);

/** `/spawn` (real rules), then move the new creature(s) out of the fight. Only before combat. */
export async function spawnAt(ctx, args, proximity, ...ids) {
  await ctx.send(`/spawn ${args}`);
  for (const id of ids) setProximity(ctx, id, proximity);
}

// --- 7C readers ----------------------------------------------------------------

export const hero = (ctx) => ctx.state().entities[HERO];
export const conds = (e) => e?.system?.conditions?.ids ?? [];
export const heroHidden = (ctx) => (hero(ctx).system.hiddenStealthDc ?? null) !== null;
export const heroInvisible = (ctx) => conds(hero(ctx)).includes('invisible');
export const orderIds = (ctx) => ctx.state().system.encounter?.order.map((o) => o.entityId) ?? [];
export const orderTotal = (ctx, id) =>
  ctx.state().system.encounter?.order.find((o) => o.entityId === id)?.total ?? null;
export const proximityOf = (ctx, id) => ctx.state().entities[id]?.proximity ?? null;
export const named = (ctx, kind) =>
  Object.values(ctx.state().entities).filter(
    (e) => e.id !== HERO && e.id.replace(/_\d+$/, '').replace(/_/g, '-') === kind,
  );
export const kindsInScene = (ctx) => {
  const out = {};
  for (const e of Object.values(ctx.state().entities))
    if (e.id !== HERO) {
      const k = e.id.replace(/_\d+$/, '').replace(/_/g, '-');
      out[k] = (out[k] ?? 0) + 1;
    }
  return out;
};
/** The narration prompt of a turn (the engine-built grounding the model saw), or ''. */
export const narrationPrompt = (turn) =>
  turn.result?.logEntry?.prompts
    .map((p) => p.scene)
    .find((s) => s.includes('Creatures in scene')) ?? '';
/** The names listed under "Creatures in scene" in a turn's narration prompt. */
export function sceneList(turn) {
  const text = narrationPrompt(turn);
  const block =
    text
      .split('Creatures in scene:\n')[1]
      ?.split(/\n(?:Nearby \(in the distance, not engaged\):|Facts:)/)[0] ?? '';
  return block
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && l !== '(none)');
}
export const stealthFacts = (ctx) =>
  ctx.turns
    .filter((t) => t.kind === 'say')
    .flatMap((t) => t.result.facts)
    .filter((f) => /^Stealth \d+ vs DC/.test(f.text));
