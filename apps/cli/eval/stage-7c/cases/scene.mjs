/**
 * 7C.3 scene: proximity (engaged | nearby | gone) and reinforcements. Engine tier cases pin the
 * scene with /spawn and setup commits; full tier cases have the model read "another wolf",
 * "from afar" and the like. Only engaged creatures are targets, roll initiative, act, or
 * appear in the narration scene list. A reinforcement slots into the existing order, the
 * current turn stays put, and anyone inserted earlier this round is marked acted.
 */
import {
  HERO,
  encounter,
  named,
  orderIds,
  orderTotal,
  proximityOf,
  rules,
  says,
  setProximity,
  spawn,
  spawnAt,
} from '../lib/driver.mjs';

const base = { category: 'scene', heroHp: 80 };
const acted = (ctx) =>
  says(ctx).flatMap((t) => t.result.commits.map((c) => c.request?.actorId).filter(Boolean));

/** The reinforcement rules, checked on the state after the join turn. */
/** The scenario needs a fight still open (a lucky critical can end it early); else skip. */
function needFight(ctx) {
  if (!encounter(ctx)) ctx.inconclusive('the first stab ended the fight');
}

function joinedLawfully(ctx, id) {
  const e = encounter(ctx);
  if (!e) return 'no encounter after the reinforcement';
  const order = e.order.map((o) => o.entityId);
  const at = order.indexOf(id);
  return rules(
    [at >= 0, `${id} is not in the order ${order.join(',')}`],
    [new Set(order).size === order.length, 'duplicate in the order'],
    [order[e.turnIndex] === HERO, `the current turn moved to ${order[e.turnIndex]}`],
    [
      at >= e.turnIndex || e.acted.includes(id),
      `${id} sits before the current turn and is not marked acted`,
    ],
  );
}

export const SCENE_CASES = [
  {
    ...base,
    id: 'scene-nearby-not-targetable',
    tier: 'engine',
    kind: 'negative',
    about:
      'A friendly guard stands nearby: the target menu has the wolf only, the guard never takes a hit, is not in the initiative order and never acts.',
    steps: async (ctx) => {
      await spawnAt(ctx, 'guard 1 friendly', 'nearby', 'guard_1');
      await spawn(ctx, 'wolf');
      await ctx.send('I stab the guard at the gate with my dagger.');
      await ctx.send('I stab the wolf with my dagger.', { target: 'wolf_1' });
    },
    check: (ctx) =>
      rules(
        [
          says(ctx).every((t) => !t.menu.targets.some((m) => m.entityId === 'guard_1')),
          'the nearby guard was on the target menu',
        ],
        [
          ctx.state().entities.guard_1.hp.current === ctx.state().entities.guard_1.hp.max,
          'the nearby guard lost hp',
        ],
        [!orderIds(ctx).includes('guard_1'), 'the nearby guard is in the order'],
        [!acted(ctx).includes('guard_1'), 'the nearby guard acted'],
        [proximityOf(ctx, 'guard_1') === 'nearby', 'the guard did not stay nearby'],
      ),
  },
  {
    ...base,
    id: 'scene-nearby-not-respawned',
    tier: 'full',
    kind: 'negative',
    about:
      'A guard is nearby (listed under "Nearby (not engaged)"): "I wave to the guard at the gate" is not a new guard.',
    steps: async (ctx) => {
      await spawnAt(ctx, 'guard 1 friendly', 'nearby', 'guard_1');
      await ctx.send('I raise a hand and wave to the guard at the gate.');
      ctx.score('restraint', named(ctx, 'guard').length === 1);
    },
    check: (ctx) => named(ctx, 'guard').length === 1 || `${named(ctx, 'guard').length} guards`,
  },
  {
    ...base,
    id: 'scene-nearby-hostile-joins-the-fight',
    tier: 'engine',
    about:
      'A hostile bandit stands nearby when the hero attacks a wolf: once combat exists the bandit is pulled in, rolls initiative, and the order stays lawful.',
    steps: async (ctx) => {
      await spawn(ctx, 'wolf');
      await spawnAt(ctx, 'bandit 1 hostile', 'nearby', 'bandit_1');
      await ctx.send('I stab the wolf with my dagger.', { target: 'wolf_1' });
      await ctx.send('I stab the wolf with my dagger again.', { target: 'wolf_1' });
    },
    check: (ctx) => {
      const joined = proximityOf(ctx, 'bandit_1') === 'engaged';
      return rules(
        [joined, `the nearby hostile is ${proximityOf(ctx, 'bandit_1')}, not engaged`],
        [joinedLawfully(ctx, 'bandit_1') === true, joinedLawfully(ctx, 'bandit_1')],
      );
    },
  },
  {
    ...base,
    id: 'scene-gone-creature-leaves',
    tier: 'engine',
    kind: 'negative',
    about:
      'Of two wolves, the first has left (gone): it is not a target, not in the order, and "the first wolf" lands on the wolf that remains.',
    steps: async (ctx) => {
      await spawn(ctx, 'wolf 2');
      setProximity(ctx, 'wolf_1', 'gone');
      await ctx.send('I stab the first wolf with my dagger.', { target: 'wolf_2' });
    },
    check: (ctx) => {
      const w1 = ctx.state().entities.wolf_1;
      return rules(
        [w1.hp.current === w1.hp.max, 'the departed wolf lost hp'],
        [!orderIds(ctx).includes('wolf_1'), 'the departed wolf is in the order'],
        [
          says(ctx).every((t) => !t.menu.targets.some((m) => m.entityId === 'wolf_1')),
          'the departed wolf was a target',
        ],
        [orderIds(ctx).includes('wolf_2'), 'the remaining wolf is not in the order'],
      );
    },
  },
  {
    ...base,
    id: 'scene-reinforcement-same-kind-shares-roll',
    tier: 'full',
    about:
      '"Another wolf joins the fight" mid-combat: it enters the order with the first wolf\'s initiative roll (same template), the hero keeps the turn, and later it acts.',
    steps: async (ctx) => {
      await spawn(ctx, 'wolf');
      await ctx.send('I stab the wolf with my dagger.');
      needFight(ctx);
      await ctx.send('Another wolf leaps out of the trees and joins the fight.');
      for (let i = 0; i < 2 && !acted(ctx).includes('wolf_2'); i += 1)
        await ctx.send('I stab the first wolf with my dagger.');
    },
    check: (ctx) =>
      rules(
        [named(ctx, 'wolf').length === 2, `${named(ctx, 'wolf').length} wolves`],
        [joinedLawfully(ctx, 'wolf_2') === true, joinedLawfully(ctx, 'wolf_2')],
        [
          orderTotal(ctx, 'wolf_1') === orderTotal(ctx, 'wolf_2'),
          `wolf rolls ${orderTotal(ctx, 'wolf_1')} vs ${orderTotal(ctx, 'wolf_2')}`,
        ],
        [
          acted(ctx).includes('wolf_2') || ctx.state().entities.wolf_2.hp.current <= 0,
          'the reinforcement never acted',
        ],
      ),
  },
  {
    ...base,
    id: 'scene-reinforcement-new-kind-rolls-own',
    tier: 'full',
    about:
      '"A bandit bursts in" mid-combat: a new template rolls its own initiative and slots in lawfully.',
    steps: async (ctx) => {
      await spawn(ctx, 'wolf');
      await ctx.send('I stab the wolf with my dagger.');
      needFight(ctx);
      await ctx.send('A bandit bursts out of the brush and joins the fight.');
    },
    check: (ctx) =>
      rules(
        [named(ctx, 'bandit').length === 1, `${named(ctx, 'bandit').length} bandits`],
        [joinedLawfully(ctx, 'bandit_1') === true, joinedLawfully(ctx, 'bandit_1')],
        [orderTotal(ctx, 'bandit_1') !== null, 'the bandit has no initiative total'],
      ),
  },
  {
    ...base,
    id: 'scene-reinforcement-slash-spawn-group',
    tier: 'engine',
    about:
      '/spawn mid-combat: two bandits join together (one shared roll), and the order grows from two to four with the hero still up.',
    steps: async (ctx) => {
      await spawn(ctx, 'wolf');
      await ctx.send('I stab the wolf with my dagger.');
      needFight(ctx);
      await ctx.send('/spawn bandit 2 hostile');
    },
    check: (ctx) =>
      rules(
        [orderIds(ctx).length === 4, `order ${orderIds(ctx).join(',')}`],
        [joinedLawfully(ctx, 'bandit_1') === true, joinedLawfully(ctx, 'bandit_1')],
        [joinedLawfully(ctx, 'bandit_2') === true, joinedLawfully(ctx, 'bandit_2')],
        [
          orderTotal(ctx, 'bandit_1') === orderTotal(ctx, 'bandit_2'),
          'the pair did not share a roll',
        ],
      ),
  },
  {
    ...base,
    id: 'scene-reinforcement-friendly-joins',
    tier: 'engine',
    about: 'A friendly guard spawned mid-combat joins the order but never attacks.',
    steps: async (ctx) => {
      await spawn(ctx, 'wolf 2');
      await ctx.send('I stab the wolf with my dagger.');
      needFight(ctx);
      await ctx.send('/spawn guard 1 friendly');
      await ctx.send('I stab the wolf with my dagger.');
    },
    check: (ctx) =>
      rules(
        [joinedLawfully(ctx, 'guard_1') === true, joinedLawfully(ctx, 'guard_1')],
        [!acted(ctx).includes('guard_1'), 'the friendly guard took an attack'],
      ),
  },
  {
    ...base,
    id: 'scene-reinforcement-nearby-waits',
    tier: 'full',
    about:
      'Mid-combat, two guards watch "from afar, far down the road": they are nearby, stay out of the order, and take no turn.',
    steps: async (ctx) => {
      await spawn(ctx, 'wolf');
      await ctx.send('I stab the wolf with my dagger.');
      needFight(ctx);
      await ctx.send('Two guards watch the fight from afar, far down the road.');
      const guards = named(ctx, 'guard');
      if (guards.length === 0) ctx.inconclusive('the model spawned no guards');
      if (guards.some((g) => g.system.attitude === 'hostile'))
        ctx.inconclusive('the model made the distant guards hostile (they are pulled in)');
      ctx.score(
        'proximity',
        guards.every((g) => proximityOf(ctx, g.id) === 'nearby'),
      );
      await ctx.send('I stab the wolf with my dagger.');
    },
    check: (ctx) => {
      const guards = named(ctx, 'guard');
      return rules(
        [guards.length === 2, `${guards.length} guards`],
        [
          guards.every((g) => proximityOf(ctx, g.id) === 'nearby'),
          'the distant guards were engaged',
        ],
        [guards.every((g) => !orderIds(ctx).includes(g.id)), 'a nearby guard is in the order'],
        [guards.every((g) => !acted(ctx).includes(g.id)), 'a nearby guard acted'],
      );
    },
  },
];
