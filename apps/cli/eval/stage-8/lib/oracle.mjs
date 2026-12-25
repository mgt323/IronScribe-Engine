/**
 * `--provider oracle` for Stage 8: reads the actual intent and decision prompts,
 * derives action and target aliases from the prompt menu, and exercises restraint
 * when the player's line is pure stance/flavor.
 */
import { createOracleClient as createBase7c } from '../../stage-7c/lib/oracle.mjs';

const lastPlayerLine = (scene) => (scene.split('Player: ').at(-1) ?? '').trim().toLowerCase();

const END_TURN = /\b(end my turn|end turn|pass my turn|i pass|done with my turn)\b/;
const ACTION_HINT =
  /\b(attack|stab|slash|strike|shoot|loose|fire bolt|ray of frost|magic missile|burning hands|cure wounds|healing word|bless|innate sorcery|dodge|cast|heal|blast)\b/;
const STANCE_FLAVOR =
  /\b(adjusts?|surveys?|breathes?|steadies|glances?|watches?|waits? cautiously|stands? ready|paces?|glares?)\b/;

function parseMenuFromPrompt(scene) {
  const actionsBlock = scene.split('Actions:\n')[1]?.split('\nTargets:')[0] ?? '';
  const targetsBlock = scene.split('Targets:\n')[1]?.split('\n\n')[0] ?? '';
  const actions = actionsBlock
    .split('\n')
    .map((line) => {
      const m = /^(A\d+)\s+\S+\s+—\s+(.+?)(?:\s+\[[^\]]+\])?(?:\s+\((.+)\))?$/.exec(line.trim());
      if (!m) return null;
      const [, alias, label, meta = ''] = m;
      const validMatch = /valid targets:\s*([^)]+)/.exec(meta);
      const validTargets = validMatch
        ? validMatch[1]
            .split(',')
            .map((s) => s.trim().split(/\s+/)[0])
            .filter(Boolean)
        : null;
      return {
        alias,
        label: label.trim(),
        noTarget: meta.includes('no target'),
        noLegalTargets: meta.includes('no legal targets'),
        validTargets,
      };
    })
    .filter(Boolean);
  const targets = targetsBlock
    .split('\n')
    .map((line) => {
      const m = /^(T\d+)\s+\S+\s+—\s+(.+)$/.exec(line.trim());
      return m ? { alias: m[1], label: m[2].trim() } : null;
    })
    .filter(Boolean);
  return { actions, targets };
}

function pickActionAndTargets(line, menu) {
  if (END_TURN.test(line)) {
    const end = menu.actions.find((a) => a.label === 'End Turn');
    if (end) return { kind: 'action', actionAlias: end.alias, targetAlias: null };
  }
  if (!ACTION_HINT.test(line) && STANCE_FLAVOR.test(line)) {
    return { kind: 'none', actionAlias: null, targetAlias: null };
  }
  const byHint = [
    [/\binnate sorcery\b/, /Innate Sorcery/i],
    [/\bdodge\b/, /^Dodge$/i],
    [/\bcure wounds\b|\bheal\b/, /Cure Wounds/i],
    [/\bbless\b/, /^Bless$/i],
    [/\bfire bolt\b|\bblast\b/, /Fire Bolt/i],
    [/\bray of frost\b/, /Ray of Frost/i],
    [/\bmagic missile\b/, /Magic Missile/i],
    [/\bburning hands\b/, /Burning Hands/i],
    [/\bdagger\b|\bstab\b/, /Dagger/i],
    [/\bshortbow\b|\bshoot\b/, /Shortbow/i],
    [/\bcrossbow\b/, /Light Crossbow/i],
  ];
  let chosen = null;
  for (const [pat, labelPat] of byHint) {
    if (pat.test(line)) {
      chosen = menu.actions.find((a) => labelPat.test(a.label) && !a.noLegalTargets);
      if (chosen) break;
    }
  }
  if (!chosen && ACTION_HINT.test(line)) {
    chosen = menu.actions.find((a) => a.label !== 'End Turn' && !a.noLegalTargets);
  }
  if (!chosen) return { kind: 'none', actionAlias: null, targetAlias: null };
  if (chosen.noTarget) return { kind: 'action', actionAlias: chosen.alias, targetAlias: null };

  const legalAliases = chosen.validTargets ?? menu.targets.map((t) => t.alias);
  const legalTargets = menu.targets.filter((t) => legalAliases.includes(t.alias));
  const named =
    legalTargets.find((t) => {
      const m = /^T(\d+)$/.exec(t.alias);
      return (
        line.includes(t.label.toLowerCase()) || (m && new RegExp(`\\bt${m[1]}\\b`, 'i').test(line))
      );
    }) ?? legalTargets[0];
  if (!named) return { kind: 'none', actionAlias: null, targetAlias: null };
  return { kind: 'action', actionAlias: chosen.alias, targetAlias: named.alias };
}

export function createOracleClient() {
  const base = createBase7c();
  return {
    ...base,
    async generateObject(req) {
      const line = lastPlayerLine(req.prompt.scene);
      if (req.name === 'turn_intent') {
        if (END_TURN.test(line) || ACTION_HINT.test(line)) {
          const data = req.schema.parse({
            spawnIsNew: false,
            spawn1Query: null,
            spawn1Count: null,
            spawn1Attitude: null,
            spawn1Proximity: null,
            spawn2Query: null,
            spawn2Count: null,
            spawn2Attitude: null,
            spawn2Proximity: null,
            spawn3Query: null,
            spawn3Count: null,
            spawn3Attitude: null,
            spawn3Proximity: null,
            checkAbility: null,
            checkSkill: null,
            wantsAction: true,
          });
          return { data, attempts: [{ rawText: JSON.stringify(data) }], usage: null, latencyMs: 0 };
        }
        if (!ACTION_HINT.test(line) && STANCE_FLAVOR.test(line)) {
          const data = req.schema.parse({
            spawnIsNew: false,
            spawn1Query: null,
            spawn1Count: null,
            spawn1Attitude: null,
            spawn1Proximity: null,
            spawn2Query: null,
            spawn2Count: null,
            spawn2Attitude: null,
            spawn2Proximity: null,
            spawn3Query: null,
            spawn3Count: null,
            spawn3Attitude: null,
            spawn3Proximity: null,
            checkAbility: null,
            checkSkill: null,
            wantsAction: false,
          });
          return { data, attempts: [{ rawText: JSON.stringify(data) }], usage: null, latencyMs: 0 };
        }
        return base.generateObject(req);
      }
      if (req.name === 'decision') {
        const menu = parseMenuFromPrompt(req.prompt.scene);
        const picked = pickActionAndTargets(line, menu);
        const data = req.schema.parse({
          ...picked,
          secondaryTargetAlias: null,
          tertiaryTargetAlias: null,
        });
        return { data, attempts: [{ rawText: JSON.stringify(data) }], usage: null, latencyMs: 0 };
      }
      return base.generateObject(req);
    },
  };
}
