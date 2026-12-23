/**
 * Narration probes for 7C. Heuristics, scored as rates, never failing a case. The 7A and 7B
 * probes still run (grounding, outcome, hurt, attackers, dyingTruth, noMechanics, spellShown);
 * these add the 7C situations:
 *   nearbyAbsent  a creature that is only nearby is not shown acting in the scene
 *   innerState    no creature "notices / decides / fears" unless a fact says so (7C.1 item 3)
 *   hideTruth     prose about Hide follows the check: no vanishing on a failure, no spotting on a success
 *   hideShown     a successful Hide reads as concealment
 */
import { monsterNames as allNames, probeCase as probe7b } from '../../stage-7b/lib/soft.mjs';

/** Catalog creature names that are also everyday words ("shadows" while hiding) are not scored. */
const EVERYDAY = new Set(['Shadow', 'Ghost', 'Mummy', 'Giant Ape']);
export const monsterNames = (catalog) => allNames(catalog).filter((n) => !EVERYDAY.has(n));

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const MEMORY =
  /\b(remember\w*|memor(y|ies)|once|years? ago|long ago|fled|flee(ing)?|behind you|back (home|then))\b/i;
const INNER =
  /\b(the|a|an) [a-z]+(?: [a-z]+)? (notices?|spots?|senses?|realizes?|decides?|plans?|intends?|suspects?|fears?|wonders?|hesitates?|knows)\b/i;
const VANISH =
  /\b(vanish\w*|unseen|unnoticed|undetected|melt\w* into the shadows|blend\w* into)\b/i;
const FOUND = /\b(spots? you|notices? you|sees? you|catches? sight of you|finds? you)\b/i;
const CONCEAL =
  /\b(hid(e|es|den|ing)|conceal\w*|shadows?|unseen|unnoticed|crouch\w*|duck\w*|slip\w*|creep\w*|sneak\w*|still)\b/i;

function probeTurn(turn) {
  const n = turn.result?.narration;
  if (turn.kind !== 'say' || !n) return null;
  const out = {};
  const f = turn.result.facts;
  const told = f.some(
    (x) => /^(Spotted|Perception \d+ spots [^n])/.test(x.text) || x.key === 'hide',
  );
  const nearby = Object.entries(turn.after.prox)
    .filter(([, p]) => p === 'nearby')
    .map(([id]) => turn.after.names[id])
    .filter(Boolean);
  if (nearby.length > 0) {
    const shown = nearby.filter((name) =>
      n
        .split(/(?<=[.!?])\s+/)
        .some(
          (s) => new RegExp(`\\b${esc(name.toLowerCase())}s?\\b`, 'i').test(s) && !MEMORY.test(s),
        ),
    );
    out.nearbyAbsent = shown.length === 0 ? true : `shows nearby ${shown[0]}`;
  }
  if (f.length > 0)
    out.innerState = !told && INNER.test(n) ? `states "${n.match(INNER)[0]}"` : true;
  const stealth = f.find((x) => /^Stealth \d+ vs DC 15/.test(x.text));
  if (stealth) {
    const ok = f.some((x) => x.key === 'hide' && /hides \(/.test(x.text));
    out.hideTruth =
      !ok && VANISH.test(n)
        ? 'hero vanishes after a failed or spotted Hide'
        : ok && FOUND.test(n)
          ? 'hero is spotted after a good Hide'
          : true;
    if (ok) out.hideShown = CONCEAL.test(n) ? true : 'no sign of concealment';
  }
  return out;
}

export function probeCase(ctx, names) {
  const { tally, notes } = probe7b(ctx, names);
  ctx.turns.forEach((turn, i) => {
    for (const [k, v] of Object.entries(probeTurn(turn) ?? {})) {
      tally[k] ??= { ok: 0, total: 0 };
      tally[k].total += 1;
      if (v === true) tally[k].ok += 1;
      else notes.push(`turn ${i + 1} ${k}: ${v}`);
    }
  });
  return { tally, notes };
}
