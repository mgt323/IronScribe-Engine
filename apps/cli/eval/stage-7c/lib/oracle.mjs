/**
 * `--provider oracle` for 7C: the 7B oracle plus the 7C intent fields (nearby proximity,
 * reinforcements, stealth and search checks, memory-only mentions, a bare "dragon" kept
 * ambiguous). It reads the same prompts a real model gets, so a failure with it is the
 * engine or the harness, never the model. It gives the live model a ceiling.
 */
import { createOracleClient as createBase } from '../../stage-7b/lib/oracle.mjs';

const REINFORCE = /\b(another|arrives?|arrive|reinforcements?|joins? the (fight|battle))\b/;
const NEARBY =
  /\b(at the gate|in the distance|far off|nearby|down the (road|lane)|watching from|from afar)\b/;
const STEALTH = /\b(hide|hiding|sneak|creep|slip (behind|into)|duck (behind|into))\b/;
const SEARCH = /\b(search|scan the|look carefully|peer)\b/;
const MEMORY = /\b(remember|recall|years ago|long ago|back home)\b/;
const STRIKE = /\b(stab|attack|shoot|swing|finish|strike|loose|cast|hurl|unleash|blast)\b/;

const lastLine = (scene) => scene.split('Player: ').at(-1).toLowerCase();

/** Blank both rosters so an "another wolf" is read as new even though a wolf is listed. */
function blankRosters(scene) {
  return scene.replace(
    /Present:\n[\s\S]*?\n\nReport/,
    'Present:\n(none)\nNearby (not engaged):\n(none)\n\nReport',
  );
}

function adjustIntent(data, line) {
  const out = { ...data };
  if (MEMORY.test(line) && !STRIKE.test(line) && !REINFORCE.test(line)) {
    out.spawnIsNew = false;
    for (let n = 1; n <= 3; n += 1) {
      out[`spawn${n}Query`] = out[`spawn${n}Count`] = out[`spawn${n}Attitude`] = null;
    }
  }
  for (let n = 1; n <= 3; n += 1) {
    if (out[`spawn${n}Query`] === null) {
      out[`spawn${n}Proximity`] = null;
      continue;
    }
    if (out[`spawn${n}Query`] === 'young red dragon' && !/young red|red dragon/.test(line))
      out[`spawn${n}Query`] = 'dragon';
    out[`spawn${n}Proximity`] = 'engaged';
  }
  // A slot is nearby when the clause that names it (up to the next slot's word) says so.
  const words = [1, 2, 3]
    .map((n) => out[`spawn${n}Query`])
    .map((q) => (q ? line.search(new RegExp(`\\b${q.split(' ').at(-1)}`)) : -1));
  [1, 2, 3].forEach((n, i) => {
    if (out[`spawn${n}Query`] === null) return;
    const start = Math.max(0, words[i]);
    const next = words.filter((w) => w > start).sort((a, b) => a - b)[0] ?? line.length;
    if (NEARBY.test(line.slice(start, next))) out[`spawn${n}Proximity`] = 'nearby';
  });
  if (STEALTH.test(line)) {
    out.checkAbility = 'dex';
    out.checkSkill = 'stealth';
  } else if (SEARCH.test(line)) {
    out.checkAbility = 'wis';
    out.checkSkill = 'perception';
  }
  return out;
}

export function createOracleClient() {
  const base = createBase();
  return {
    ...base,
    async generateObject(req) {
      if (req.name !== 'turn_intent') return base.generateObject(req);
      const line = lastLine(req.prompt.scene);
      const scene =
        REINFORCE.test(line) && !STRIKE.test(line)
          ? blankRosters(req.prompt.scene)
          : req.prompt.scene;
      const answer = await base.generateObject({ ...req, prompt: { ...req.prompt, scene } });
      const data = req.schema.parse(adjustIntent(answer.data, line));
      return { ...answer, data, attempts: [{ rawText: JSON.stringify(data) }] };
    },
  };
}
