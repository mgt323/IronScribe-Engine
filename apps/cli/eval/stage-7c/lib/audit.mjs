/**
 * 7C invariant audit: the 7B rules (adjusted where reinforcements legitimately change the
 * turn order) plus proximity, joins, narration scene list, Hide state and the spawn cap.
 * Runs on every turn of every case. A violation is an engine or orchestrator bug, not a model miss.
 */
import { auditTurn as audit7b } from '../../stage-7b/lib/audit.mjs';
import { HERO, heroAct } from './driver.mjs';

const facts = (turn) => turn.result.facts;
const commitKinds = (turn) => turn.result.commits.map((c) => c.procedure?.kind).filter(Boolean);
const joined = (turn) =>
  commitKinds(turn).some((k) => k === 'joinEncounter' || k === 'engageNearby');
const isSubsequence = (small, big) => {
  let i = 0;
  for (const x of big) if (x === small[i]) i += 1;
  return i === small.length;
};

/** 7A checks the order against the pre-turn order; a creature joined this turn is not in it. */
function filterJoin(turn, list) {
  // Opening a fight pulls in nearby hostiles before initiative, so 7A's "living engaged before
  // the turn" is too narrow; `initiativeCovers` below checks the real rule.
  const drop = (v) =>
    /^order .* != living /.test(v) || (joined(turn) && /^actors .* break order/.test(v));
  return list.filter((v) => !drop(v));
}

/** Initiative covers every living creature that is engaged when the fight opens (nearby hostiles included). */
function initiativeCovers(turn) {
  const rolled = turn.result.commits.some((c) => c.procedure?.kind === 'initiative');
  const e = turn.after.encounter;
  if (!rolled || !e) return [];
  const want = Object.keys(turn.after.hp)
    .filter((id) => (turn.before.hp[id] ?? 1) > 0 && turn.after.prox[id] === 'engaged')
    .sort();
  const got = e.order.map((o) => o.entityId).sort();
  return JSON.stringify(want) === JSON.stringify(got)
    ? []
    : [`initiative order ${got.join(',')} != living engaged ${want.join(',')}`];
}

/** After a join, actors still follow the (new) order, wrapping at most into the next round. */
function joinOrder(turn) {
  const e = turn.after.encounter;
  if (!joined(turn) || !e) return [];
  const ids = e.order.map((o) => o.entityId);
  const acted = turn.result.commits.map((c) => c.request?.actorId).filter(Boolean);
  const seq = acted.filter((id, k) => id !== acted[k - 1]);
  return isSubsequence(seq, [...ids, ...ids, ...ids])
    ? []
    : [`actors ${seq.join(',')} break the order after a join (${ids.join(',')})`];
}

/** Only engaged creatures act, are targeted, or sit in the initiative order. */
function proximity(turn) {
  const bad = [];
  const { prox } = turn.after;
  for (const c of turn.result.commits) {
    const actor = c.request?.actorId;
    if (actor && actor !== HERO && prox[actor] !== 'engaged')
      bad.push(`${actor} acted while ${prox[actor]}`);
  }
  const aim = heroAct(turn);
  if (aim?.target && turn.before.prox[aim.target] !== 'engaged')
    bad.push(`hero targeted ${aim.target} while ${turn.before.prox[aim.target]}`);
  for (const t of turn.menu.targets)
    if (turn.before.prox[t.entityId] !== 'engaged')
      bad.push(`${t.entityId} on the target menu while ${turn.before.prox[t.entityId]}`);
  const e = turn.after.encounter;
  if (e) {
    for (const { entityId } of e.order)
      if (prox[entityId] !== 'engaged')
        bad.push(`${entityId} in the order while ${prox[entityId]}`);
    const inOrder = new Set(e.order.map((o) => o.entityId));
    for (const [id, p] of Object.entries(prox))
      if (p === 'engaged' && turn.after.hp[id] > 0 && !inOrder.has(id))
        bad.push(`engaged ${id} is missing from the order`);
  }
  return bad;
}

/** The narration prompt lists the engaged creatures: never a nearby or departed one. */
function sceneList(turn) {
  const text =
    turn.result.logEntry?.prompts
      .map((p) => p.scene)
      .find((s) => s.includes('Creatures in scene')) ?? '';
  const block =
    text
      .split('Creatures in scene:\n')[1]
      ?.split(/\n(?:Nearby \(in the distance, not engaged\):|Facts:)/)[0] ?? '';
  const bad = [];
  const listed = block
    .split('\n')
    .map((l) => /^(\S+) = /.exec(l)?.[1])
    .filter(Boolean);
  for (const id of listed)
    if (turn.after.prox[id] !== 'engaged')
      bad.push(`narration scene lists ${id} (${turn.after.prox[id]})`);
  for (const [id, p] of Object.entries(turn.after.prox))
    if (id !== HERO && p === 'engaged' && text && !listed.includes(id))
      bad.push(`narration scene omits engaged ${id}`);
  return bad;
}

/** Hide: Invisible-from-Hide and the stored total move together, and an attack ends it. */
function hide(turn) {
  const bad = [];
  const dc = turn.after.hidden[HERO];
  if (dc !== null && !turn.after.conds[HERO].includes('invisible'))
    bad.push('hero has a Hide total but is not Invisible');
  if (dc !== null && dc < 15) bad.push(`hidden with Stealth ${dc}, below DC 15`);
  for (const f of facts(turn)) {
    const m = /^Stealth (\d+|null) vs DC (\d+), (success|failure)$/.exec(f.text);
    if (m && m[1] !== 'null' && Number(m[1]) >= Number(m[2]) !== (m[3] === 'success'))
      bad.push(`stealth fact contradicts itself: "${f.text}"`);
    const h = /^.* hides \(Stealth (\d+)\)$/.exec(f.text);
    if (
      f.key === 'hide' &&
      h &&
      f.text.startsWith('Adventurer') &&
      !facts(turn).some((x) => x.key === 'attack') &&
      dc !== Number(h[1])
    )
      bad.push(`hide fact says ${h[1]}, state says ${dc}`);
    if (
      f.key === 'hide' &&
      /^Spotted by/.test(f.text) &&
      !facts(turn).some((x) => /hides/.test(x.text)) &&
      turn.before.hidden[HERO] === null &&
      dc !== null
    )
      bad.push('spotted but the hero is hidden');
  }
  if (
    facts(turn).some((f) => f.key === 'attack') &&
    turn.result.commits.some((c) => c.request?.actorId === HERO) &&
    dc !== null
  )
    bad.push('hero made an attack roll and is still hidden');
  return bad;
}

/** 7C.1: the Outcome lines of the narration prompt agree with the facts, never contradict them. */
function outcomes(turn) {
  const text =
    turn.result.logEntry?.prompts
      .map((p) => p.scene)
      .find((s) => s.includes('Creatures in scene')) ?? '';
  if (!text) return [];
  const bad = [];
  const f = facts(turn);
  const lines = text.split('\n').filter((l) => l.startsWith('Outcome: '));
  const yours = lines.filter((l) => /^Outcome: Your attack (HITS|MISSES)/.test(l)).length;
  const theirs = lines.filter((l) => /^Outcome: .+'s attack (HITS|MISSES)/.test(l)).length;
  if (yours !== f.filter((x) => x.key === 'attack').length)
    bad.push(
      `${yours} "Your attack" lines for ${f.filter((x) => x.key === 'attack').length} hero attacks`,
    );
  if (theirs !== f.filter((x) => x.key === 'npc_attack').length)
    bad.push(
      `${theirs} NPC attack lines for ${f.filter((x) => x.key === 'npc_attack').length} NPC attacks`,
    );
  if (lines.some((l) => /no damage from the enemy attack/.test(l))) {
    const aimed = f.some((x) => x.targetIds?.includes(HERO));
    if (!aimed) bad.push('"You take no damage" with no hostile step aimed at the hero');
    if (turn.after.hp[HERO] < turn.before.hp[HERO])
      bad.push('"You take no damage" but the hero lost hp');
  }
  if (
    lines.some((l) => /Nobody is wounded/.test(l)) &&
    f.some((x) => x.key === 'hp' || (x.key === 'damage' && !/^0\b/.test(x.text)))
  )
    bad.push('"Nobody is wounded" beside a damage fact');
  for (const l of lines)
    if (/\b[a-z]+(?:_[a-z]+)*_\d+\b/.test(l)) bad.push(`outcome line shows an id: ${l}`);
  return bad;
}

/** A turn spawns at most 10 creatures (the three slots together). */
function spawnCap(turn) {
  const grew = turn.after.count - turn.before.count;
  return grew > 10 ? [`${grew} creatures spawned in one turn (cap 10)`] : [];
}

export function auditTurn(turn, state) {
  if (turn.kind !== 'say') return [];
  return [
    ...filterJoin(turn, audit7b(turn, state)),
    ...joinOrder(turn),
    ...initiativeCovers(turn),
    ...proximity(turn),
    ...sceneList(turn),
    ...hide(turn),
    ...outcomes(turn),
    ...spawnCap(turn),
  ];
}

/** Whole case: every turn, then rules that span turns. */
export function auditCase(ctx) {
  const out = [];
  ctx.turns.forEach((turn, i) => {
    for (const v of auditTurn(turn, ctx.state())) out.push(`turn ${i + 1}: ${v}`);
  });
  const says = ctx.turns.filter((t) => t.kind === 'say');
  let dead = false;
  for (const t of says) {
    if (dead && !t.after.death?.dead) out.push('hero left the dead state');
    dead ||= !!t.after.death?.dead;
  }
  const last = says.at(-1);
  if (last) {
    const { encounter: e, hostiles } = last.after;
    const heroOut = (last.after.hp[HERO] ?? 1) <= 0;
    if (e && !hostiles && !heroOut) out.push('encounter still active with no living hostile');
  }
  return out;
}
