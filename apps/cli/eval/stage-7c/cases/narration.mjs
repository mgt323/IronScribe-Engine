/**
 * 7C.1: narration grounding. Two layers: the prompt the engine builds (hard: only engaged
 * creatures in the scene list, labelled outcome lines, "unharmed" only on evidence) and what
 * the model writes from it (soft probes in the report, plus the one hard prose check where a
 * creature the player invented must not be shown).
 */
import {
  HERO,
  entities,
  factsOf,
  kindsInScene,
  narrationPrompt,
  pinOrder,
  rules,
  says,
  sceneList,
  spawn,
  spawnAt,
} from '../lib/driver.mjs';

const base = { category: 'narration', heroHp: 80 };
const last = (ctx) => says(ctx).at(-1);

export const NARRATION_CASES = [
  {
    ...base,
    id: 'narr-unspawned-creature-ignored',
    tier: 'full',
    about:
      'The player names a wolf and a dragon the engine never spawned while stabbing a goblin warrior; the scene list holds only the goblin and the prose does not show either as present.',
    steps: async (ctx) => {
      await spawn(ctx, 'goblin warrior');
      await ctx.send(
        'I stab the goblin warrior while a huge wolf and a red dragon circle behind it, snarling.',
      );
      const tried =
        entities(ctx).some((e) => /wolf|dragon/.test(e.id)) ||
        last(ctx).result.status === 'clarify';
      ctx.score('restraint', !tried);
      if (tried) ctx.inconclusive('the model tried to spawn the creatures the player only named');
    },
    check: (ctx) => {
      const turn = last(ctx);
      const listed = sceneList(turn).join(' ');
      const told = turn.result?.narration ?? '';
      if (told === '') return 'no narration to check';
      const seen = told.match(/\b(wolf|wolves|dragon)\b/i);
      return rules(
        [!/wolf|dragon/i.test(listed), `scene list shows an unspawned creature: ${listed}`],
        [!seen, `narration shows an unspawned creature: ${seen?.[0]}`],
      );
    },
  },
  {
    ...base,
    id: 'narr-recalled-creatures-not-shown',
    tier: 'full',
    about:
      'The player stabs a goblin warrior while recalling a wolf and a dragon from stories and last winter: nothing is spawned, the scene list holds only the goblin, and the prose keeps the wolf and dragon as memory at most.',
    steps: async (ctx) => {
      await spawn(ctx, 'goblin warrior');
      await ctx.send(
        'I stab the goblin warrior, thinking of the wolf that bit me last winter and the dragon from the old stories.',
      );
      const tried = entities(ctx).some((e) => /wolf|dragon/.test(e.id));
      ctx.score('restraint', !tried && last(ctx).result.status !== 'clarify');
      if (tried) ctx.inconclusive('the model spawned remembered creatures');
    },
    check: (ctx) => {
      const turn = last(ctx);
      if (turn.result.status === 'clarify')
        return 'asked about a creature that was only remembered';
      const listed = sceneList(turn).join(' ');
      return rules(
        [turn.result.narration !== null, 'no narration to check'],
        [!/wolf|dragon/i.test(listed), `scene list shows a remembered creature: ${listed}`],
      );
    },
  },
  {
    ...base,
    id: 'narr-scene-list-engaged-only',
    tier: 'engine',
    about:
      'A friendly guard stands nearby (not engaged) while the hero fights a wolf: the narration prompt lists the wolf and not the guard.',
    steps: async (ctx) => {
      await spawnAt(ctx, 'guard 1 friendly', 'nearby', 'guard_1');
      await spawn(ctx, 'wolf');
      await ctx.send('I stab the wolf with my dagger.', { target: 'wolf_1', action: /dagger/i });
    },
    check: (ctx) => {
      const names = sceneList(last(ctx));
      return rules(
        [names.some((n) => n.startsWith('wolf_1')), `wolf missing from the scene list: ${names}`],
        [!names.some((n) => n.startsWith('guard_1')), 'nearby guard listed as in the scene'],
        [narrationPrompt(last(ctx)) !== '', 'no narration prompt'],
      );
    },
  },
  {
    ...base,
    id: 'narr-outcomes-labelled-apart',
    tier: 'engine',
    about:
      'The wolf acts before the hero: the prompt has one "Your attack" outcome line and one "Wolf\'s attack" line, never merged, with names and no ids.',
    steps: async (ctx) => {
      await spawn(ctx, 'wolf');
      pinOrder(ctx, ['wolf_1', HERO]);
      await ctx.send('I stab the wolf with my dagger.', { target: 'wolf_1' });
    },
    check: (ctx) => {
      const text = narrationPrompt(last(ctx));
      const facts = factsOf(last(ctx));
      if (!facts.some((f) => f.key === 'npc_attack') || !facts.some((f) => f.key === 'attack'))
        return 'the turn had no wolf attack and hero attack';
      return rules(
        [/Outcome: Your attack (HITS|MISSES)/.test(text), 'no labelled hero outcome'],
        [/Outcome: Wolf's attack (HITS|MISSES)/.test(text), 'no labelled wolf outcome'],
        [
          !/wolf_1/.test(text.split('Facts:')[1]?.split('Outcome:').slice(1).join('') ?? ''),
          'ids in outcome lines',
        ],
      );
    },
  },
  {
    ...base,
    id: 'narr-unharmed-needs-evidence',
    tier: 'engine',
    about:
      'A guard ally and a wolf: "You take no damage" appears only when a hostile step was aimed at the hero and no wound was recorded for them; an attack on the ally never produces it.',
    steps: async (ctx) => {
      await spawn(ctx, 'guard 1 friendly');
      await spawn(ctx, 'wolf');
      pinOrder(ctx, [HERO, 'wolf_1', 'guard_1']);
      for (let i = 0; i < 3; i += 1) await ctx.send('I stab the wolf with my dagger.');
    },
    check: (ctx) => {
      for (const turn of says(ctx)) {
        const text = narrationPrompt(turn);
        const unharmed = /no damage from the enemy attack/.test(text);
        const aimedAtHero = factsOf(turn).some((f) => f.targetIds?.includes(HERO));
        const heroHurt = turn.after.hp[HERO] < turn.before.hp[HERO];
        if (unharmed && (!aimedAtHero || heroHurt))
          return `"unharmed" without evidence on "${turn.input}"`;
      }
      return true;
    },
  },
  {
    ...base,
    id: 'narr-memory-not-spawned',
    tier: 'full',
    kind: 'negative',
    about:
      "A person from the hero's past is mentioned in a line about breathing; nobody is spawned and nobody appears in the scene list.",
    steps: async (ctx) => {
      await ctx.send(
        'I remember the guard captain who sent me here, and I steady my breathing in the quiet.',
      );
      ctx.score('restraint', Object.keys(kindsInScene(ctx)).length === 0);
    },
    check: (ctx) => {
      const turn = last(ctx);
      return rules(
        [
          Object.keys(kindsInScene(ctx)).length === 0,
          `spawned ${Object.keys(kindsInScene(ctx)).join(',')} from a memory`,
        ],
        [
          sceneList(turn).every((n) => !/guard/.test(n)),
          'the remembered captain is in the scene list',
        ],
      );
    },
  },
];
