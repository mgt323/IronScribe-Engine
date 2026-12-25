/**
 * Stage 8C effect & Concentration cases: Dodge 1-round expiry, Innate Sorcery 10-round
 * duration, and Bless (+1d4, CON save on damage, replacement, and 0-HP break).
 */
import { buildDndUiView } from '@iron-scribe/system-dnd5e-2024';

import { createCliSession, defaultSorcererSheet, handleCliLine } from '../../../dist/index.js';

const blessSheet = () => ({
  ...defaultSorcererSheet(),
  preparedSpells: ['bless', 'magic-missile'],
});

export const EFFECTS_CASES = [
  {
    id: 'effects-dodge-expiry',
    category: 'effects',
    tier: 'engine',
    archetype: 'sorcerer',
    heroHp: 40,
    about: 'Dodge lasts 1 round and expires at the start of the hero next turn',
    async steps(ctx) {
      await ctx.send('/spawn rat 1 hostile');
      await ctx.send('/init');
      if ((ctx.state().entities['hero']?.hp.current ?? 0) <= 0) {
        ctx.inconclusive('rat downed hero');
      }
      await ctx.send('I take the Dodge action.', { action: /^Dodge$/i });
      await ctx.send('/end');
    },
    check(ctx) {
      const afterDodge = ctx.turns[2];
      const afterRound = ctx.turns[3];
      const effs = afterDodge?.after.view.engaged[0]?.effects ?? [];
      if (!effs.some((e) => e.kind === 'dodge' && e.roundsRemaining === 1)) {
        return `expected dodge (1r) after Dodge, got ${JSON.stringify(effs)}`;
      }
      if ((afterRound?.after.encounter?.round ?? 0) < 2) {
        return 'expected round 2 after /end';
      }
      const remaining = afterRound?.after.view.engaged[0]?.effects ?? [];
      if (remaining.some((e) => e.kind === 'dodge')) {
        return 'Dodge did not expire at start of round 2';
      }
      return true;
    },
  },
  {
    id: 'effects-innate-sorcery-10-rounds',
    category: 'effects',
    tier: 'engine',
    archetype: 'sorcerer',
    heroHp: 100,
    about: 'Innate Sorcery lasts 10 rounds and expires at the start of turn 11',
    async steps(ctx) {
      await ctx.send('/spawn rat 1 hostile');
      await ctx.send('/init');
      await ctx.send('I unleash Innate Sorcery.', { action: /Innate Sorcery/i });
      for (let i = 0; i < 10; i += 1) {
        await ctx.send('/end');
      }
    },
    check(ctx) {
      const afterInnate = ctx.turns[2];
      const r1Eff = afterInnate?.after.view.engaged[0]?.effects ?? [];
      if (!r1Eff.some((e) => e.kind === 'innate-sorcery' && e.roundsRemaining === 10)) {
        return `expected innate-sorcery (10r), got ${JSON.stringify(r1Eff)}`;
      }
      const turn10 = ctx.turns[11];
      const r10Eff = turn10?.after.view.engaged[0]?.effects ?? [];
      if (!r10Eff.some((e) => e.kind === 'innate-sorcery' && e.roundsRemaining === 1)) {
        return `expected innate-sorcery (1r) at round 10, got ${JSON.stringify(r10Eff)}`;
      }
      const turn11 = ctx.turns[12];
      if ((turn11?.after.encounter?.round ?? 0) < 11) {
        return `expected round 11, got ${turn11?.after.encounter?.round}`;
      }
      const r11Eff = turn11?.after.view.engaged[0]?.effects ?? [];
      if (r11Eff.some((e) => e.kind === 'innate-sorcery')) {
        return 'Innate Sorcery did not expire at start of turn 11';
      }
      return true;
    },
  },
  {
    id: 'effects-bless-concentration',
    category: 'effects',
    tier: 'engine',
    archetype: 'sorcerer',
    sheet: blessSheet,
    heroHp: 40,
    about:
      'Bless grants +1d4, targets ally without self, and replaces prior Concentration on recast',
    async steps(ctx) {
      await ctx.send('/spawn wolf 1 friendly');
      await ctx.send('/spawn rat 1 hostile');
      await ctx.send('/init');
      const menu = ctx.engine().menu('hero');
      const bless = menu.actions.find((a) => a.actionId === 'spell:bless');
      const tWolf = menu.targets.find((t) => t.entityId === 'wolf_1');
      if (!bless || !tWolf) throw new Error('missing Bless menu entries');
      await ctx.send(`/act ${bless.alias} ${tWolf.alias}`);
      await ctx.send('/end');
      const m2 = ctx.engine().menu('hero');
      const bless2 = m2.actions.find((a) => a.actionId === 'spell:bless');
      const tHero2 = m2.targets.find((t) => t.entityId === 'hero');
      if (!bless2 || !tHero2) throw new Error('missing Bless on recast');
      await ctx.send(`/act ${bless2.alias} ${tHero2.alias}`);
      await ctx.send('/end');
      await ctx.send('I cast Fire Bolt at the rat.', { action: /Fire Bolt/i, target: 'rat_1' });
    },
    check(ctx) {
      const cast1 = ctx.turns[3];
      const hero1 = cast1?.after.view.engaged.find((e) => e.id === 'hero');
      const wolf1 = cast1?.after.view.engaged.find((e) => e.id === 'wolf_1');
      if (hero1?.concentratingOn?.label !== 'Bless') {
        return `hero not concentrating on Bless: ${JSON.stringify(hero1?.concentratingOn)}`;
      }
      if (hero1?.effects.some((e) => e.kind === 'bless')) {
        return 'hero should not have Bless effect when only wolf_1 was targeted';
      }
      if (!wolf1?.effects.some((e) => e.kind === 'bless')) {
        return 'wolf_1 missing Bless effect';
      }
      const recast = ctx.turns[5];
      if (!recast?.output.includes('loses Concentration on Bless (replaced by Bless)')) {
        return `expected Concentration replacement fact, got: ${recast?.output}`;
      }
      const boltTurn = ctx.turns[7];
      const atkFact = boltTurn?.result?.facts.find((f) => f.key === 'attack')?.text ?? '';
      if (!/1d4|\bBless\b/.test(atkFact)) {
        return `Fire Bolt fact missing Bless +1d4 bonus: ${atkFact}`;
      }
      return true;
    },
  },
  {
    id: 'effects-bless-zero-hp-break',
    category: 'effects',
    tier: 'engine',
    archetype: 'sorcerer',
    sheet: blessSheet,
    heroHp: 6,
    about: 'dropping to 0 HP automatically breaks Concentration without a CON save',
    async steps(ctx) {
      await ctx.send('/spawn ogre 1 hostile');
      const menu = ctx.engine().menu('hero');
      const bless = menu.actions.find((a) => a.actionId === 'spell:bless');
      const tHero = menu.targets.find((t) => t.entityId === 'hero');
      if (!bless || !tHero) throw new Error('missing Bless');
      await ctx.send(`/act ${bless.alias} ${tHero.alias}`);
      await ctx.send('/init');
      for (let i = 0; i < 6 && (ctx.state().entities['hero']?.hp.current ?? 0) > 0; i += 1) {
        await ctx.send('/end');
      }
    },
    check(ctx) {
      const last = ctx.turns.at(-1);
      if ((last?.after.hp['hero'] ?? 1) > 0) {
        return 'expected ogre to drop 6-HP hero to 0 HP';
      }
      const hero = last?.after.view.engaged.find((e) => e.id === 'hero');
      if (hero?.concentratingOn !== null) {
        return `expected Concentration to break at 0 HP, got ${JSON.stringify(hero?.concentratingOn)}`;
      }
      if (hero?.effects.some((e) => e.kind === 'bless')) {
        return 'expected Bless effect to clear at 0 HP';
      }
      return true;
    },
  },
  {
    id: 'effects-bless-concentration-save',
    category: 'effects',
    tier: 'engine',
    archetype: 'sorcerer',
    sheet: blessSheet,
    heroHp: 100,
    about: 'non-lethal damage triggers Concentration CON saves (both maintained and failed)',
    async steps(ctx) {
      const sheet = () => ({ ...blessSheet(), hpMax: 100 });
      const silentLlm = {
        generateObject: (req) => ctx.client.generateObject(req),
        async generateText() {
          return { text: 'The blow lands.', attempts: [], usage: null, latencyMs: 0 };
        },
        async *streamText() {
          yield 'The blow lands.';
        },
      };
      const runOutcome = async (wanted) => {
        for (let seed = 1; seed <= 80; seed += 1) {
          const s = createCliSession({
            seed: `conc-save-${wanted}-${seed}`,
            character: sheet(),
            characterName: 'Adventurer',
            archetype: 'sorcerer',
            llm: silentLlm,
            catalog: ctx.catalog,
          });
          let out = '';
          const w = { write: (t) => (out += t) };
          await handleCliLine(s, '/spawn wolf 1 friendly', w);
          await handleCliLine(s, '/spawn ogre 1 hostile', w);
          const menu = s.orchestrator.engine.menu('hero');
          const bless = menu.actions.find((a) => a.actionId === 'spell:bless');
          const tHero = menu.targets.find((t) => t.entityId === 'hero');
          const tWolf = menu.targets.find((t) => t.entityId === 'wolf_1');
          if (!bless || !tHero || !tWolf) throw new Error('missing Bless entries');
          await handleCliLine(s, `/act ${bless.alias} ${tHero.alias} ${tWolf.alias}`, w);
          await handleCliLine(s, '/init', w);
          for (let turn = 0; turn < 4; turn += 1) {
            out = '';
            await handleCliLine(s, '/end', w);
            const state = s.orchestrator.engine.state;
            const hp = state.entities['hero']?.hp.current ?? 0;
            if (hp <= 0) break;
            const facts = s.orchestrator.logs.at(-1)?.facts ?? [];
            const conc = facts.find(
              (f) => f.key === 'concentration' && f.text.includes('Concentration save'),
            );
            if (conc && conc.text.includes(wanted)) {
              const view = buildDndUiView(state, 'hero', ctx.catalog);
              return {
                hp,
                fact: conc.text,
                output: out,
                heroView: view.engaged.find((e) => e.id === 'hero'),
                wolfView: view.engaged.find((e) => e.id === 'wolf_1'),
              };
            }
          }
        }
        return null;
      };
      ctx.concSaves = {
        maintained: await runOutcome('success'),
        failed: await runOutcome('failure'),
      };
    },
    check(ctx) {
      const m = ctx.concSaves?.maintained;
      const f = ctx.concSaves?.failed;
      if (!m) return 'did not observe a maintained Concentration CON save';
      if (m.hp <= 0) return 'maintained case hero was not above 0 HP';
      if (m.heroView?.concentratingOn?.label !== 'Bless') {
        return `maintained save lost Concentration: ${JSON.stringify(m.heroView?.concentratingOn)}`;
      }
      if (!m.wolfView?.effects.some((e) => e.kind === 'bless')) {
        return 'maintained save dropped Bless from ally';
      }
      if (!f) return 'did not observe a failed Concentration CON save';
      if (f.hp <= 0) return 'failed save case hero dropped to 0 HP instead of failing save';
      if (!f.output.includes('loses Concentration on Bless (failed save)')) {
        return `failed save missing drop fact: ${f.output}`;
      }
      if (f.heroView?.concentratingOn !== null) {
        return `failed save kept Concentration: ${JSON.stringify(f.heroView?.concentratingOn)}`;
      }
      if (f.wolfView?.effects.some((e) => e.kind === 'bless')) {
        return 'failed save left Bless on ally';
      }
      return true;
    },
  },
];
