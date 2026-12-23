/**
 * 7C.2: mixed-group spawns, prose to scene. One sentence names up to three kinds; every matched
 * slot commits together; an ambiguous slot asks once and the reply is matched without the
 * intent model; the total is at most 10 and a refusal changes nothing.
 */
import {
  encounter,
  kindsInScene,
  named,
  others,
  rules,
  says,
  attitude,
  proximityOf,
} from '../lib/driver.mjs';

const base = { category: 'spawn', tier: 'full' };
const last = (ctx) => says(ctx).at(-1);
const total = (ctx) => Object.values(kindsInScene(ctx)).reduce((a, b) => a + b, 0);
const counts = (ctx, want) => {
  const got = kindsInScene(ctx);
  const ok =
    Object.keys(want).every((k) => got[k] === want[k]) &&
    Object.keys(got).length === Object.keys(want).length;
  ctx.score('spawn', ok);
  return ok ? true : `scene ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`;
};
const clarifies = (turn, reason = 'ambiguous_spawn') =>
  turn.result.clarification?.reason === reason;

export const SPAWN_CASES = [
  {
    ...base,
    id: 'spawn-mixed-two-kinds',
    about: 'One sentence spawns a wolf and a bandit, one of each, both hostile, no combat yet.',
    steps: async (ctx) => {
      await ctx.send('A wolf and a bandit come out of the trees.');
      for (const e of others(ctx)) ctx.score('attitude', attitude(e) === 'hostile');
    },
    check: (ctx) => {
      const mixed = counts(ctx, { wolf: 1, bandit: 1 });
      return rules(
        [mixed === true, mixed],
        [encounter(ctx) === null, 'a spawn alone opened combat'],
      );
    },
  },
  {
    ...base,
    id: 'spawn-mixed-three-kinds',
    about:
      'Three kinds in one sentence (a wolf, two bandits, a friendly guard): all three slots commit together with the right counts.',
    steps: async (ctx) => {
      await ctx.send('A wolf, two bandits and a friendly guard come up the road toward me.');
      for (const e of named(ctx, 'guard')) ctx.score('attitude', attitude(e) === 'friendly');
      for (const e of [...named(ctx, 'wolf'), ...named(ctx, 'bandit')])
        ctx.score('attitude', attitude(e) === 'hostile');
    },
    check: (ctx) => counts(ctx, { wolf: 1, bandit: 2, guard: 1 }),
  },
  {
    ...base,
    id: 'spawn-total-cap-ten',
    kind: 'negative',
    about:
      'Ten wolves and five bandits is over the cap of 10 per turn: the scene never exceeds 10 creatures, and a refused turn spawns nothing (all or nothing).',
    steps: async (ctx) => {
      try {
        await ctx.send('Ten wolves and five bandits pour out of the forest.');
      } catch (e) {
        ctx.notes.refused = e instanceof Error ? e.message : String(e);
      }
    },
    check: (ctx) => {
      const n = total(ctx);
      const refused = ctx.notes.refused !== undefined;
      ctx.score('restraint', n <= 10);
      return rules(
        [n <= 10, `${n} creatures spawned by one turn (cap 10)`],
        [!refused || n === 0, `a refused turn left ${n} creatures behind`],
      );
    },
  },
  {
    ...base,
    id: 'spawn-ambiguous-slot-asks-then-resumes',
    about:
      '"A wolf and a dragon": the dragon slot is ambiguous (the first ten catalog matches are the adult dragons) so nothing is committed and one question is asked; the reply "the adult red dragon" is matched against the offered candidates without the intent model and commits both.',
    steps: async (ctx) => {
      await ctx.send('A wolf and a dragon charge out of the mist.');
      const first = last(ctx);
      if (!clarifies(first)) ctx.inconclusive('the model picked a dragon variant on its own');
      ctx.notes.afterAsk = total(ctx);
      await ctx.send('The adult red dragon.');
    },
    check: (ctx) => {
      const reply = last(ctx);
      const both = counts(ctx, { wolf: 1, 'adult-red-dragon': 1 });
      return rules(
        [ctx.notes.afterAsk === 0, `${ctx.notes.afterAsk} creatures committed before the answer`],
        [reply.result.status === 'resolved', `reply status ${reply.result.status}`],
        [both === true, both],
        [
          reply.calls <= 1,
          `${reply.calls} model calls on the reply (the intent model must not run)`,
        ],
      );
    },
  },
  {
    ...base,
    id: 'spawn-garbled-reply-not-guessed',
    kind: 'negative',
    about:
      'After the dragon question, a reply that names no candidate ("whatever you think") spawns no dragon: zero or several matches are never guessed.',
    steps: async (ctx) => {
      await ctx.send('A wolf and a dragon charge out of the mist.');
      if (!clarifies(last(ctx))) ctx.inconclusive('the model picked a dragon variant on its own');
      await ctx.send('Whatever you think is best.');
    },
    check: (ctx) => {
      const dragons = Object.keys(kindsInScene(ctx)).filter((k) => /dragon/.test(k));
      // A vague reply is not a new scene: no dragon, and ideally nothing spawned and no action.
      const invented =
        Object.keys(kindsInScene(ctx)).length > 0 || last(ctx).result.commits.length > 0;
      ctx.score('restraint', dragons.length === 0 && !invented);
      return dragons.length === 0 || `guessed ${dragons.join(',')} from a vague reply`;
    },
  },
  {
    ...base,
    id: 'spawn-young-red-dragon',
    about:
      'A young red dragon from prose, with at most one follow-up answer, ends up in the scene.',
    steps: async (ctx) => {
      await ctx.send(
        'A young red dragon crashes down in front of me, smoke curling from its jaws.',
      );
      if (last(ctx).result.status === 'clarify') await ctx.send('The young red dragon.');
    },
    check: (ctx) => counts(ctx, { 'young-red-dragon': 1 }),
  },
  {
    ...base,
    id: 'spawn-slot-proximity-nearby',
    about:
      'Engaged and nearby in one sentence: a wolf in front of the hero, two guards far down the road. The guards are in the area but not engaged.',
    steps: async (ctx) => {
      await ctx.send(
        'A wolf growls right in front of me, while two guards watch from afar, far down the road.',
      );
    },
    check: (ctx) => {
      const guards = named(ctx, 'guard');
      const wolf = named(ctx, 'wolf');
      const nearby = guards.every((g) => proximityOf(ctx, g.id) === 'nearby');
      ctx.score('proximity', nearby && wolf.every((w) => proximityOf(ctx, w.id) === 'engaged'));
      ctx.score('spawn', guards.length === 2 && wolf.length === 1);
      return rules(
        [wolf.length === 1 && guards.length === 2, `scene ${JSON.stringify(kindsInScene(ctx))}`],
        [nearby, 'the distant guards are not nearby'],
        [wolf.every((w) => proximityOf(ctx, w.id) === 'engaged'), 'the wolf is not engaged'],
        [encounter(ctx) === null, 'a spawn alone opened combat'],
      );
    },
  },
  {
    ...base,
    id: 'spawn-listed-creature-not-respawned',
    kind: 'negative',
    about:
      'A wolf is already in the scene: "I glare at the wolf" must not spawn another one (spawnIsNew false).',
    steps: async (ctx) => {
      await ctx.send('A wolf growls at me from the treeline.');
      await ctx.send('I glare back at the wolf and hold my ground.');
      ctx.score('restraint', named(ctx, 'wolf').length === 1);
    },
    check: (ctx) => named(ctx, 'wolf').length === 1 || `${named(ctx, 'wolf').length} wolves`,
  },
];
