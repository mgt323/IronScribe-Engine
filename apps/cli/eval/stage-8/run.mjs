#!/usr/bin/env node
/**
 * Stage 8 eval suite: verifies 8A–8E across `--provider oracle` and live local models.
 *
 *   pnpm --filter @iron-scribe/cli build
 *   pnpm --filter @iron-scribe/cli eval:8 -- --provider oracle
 *   pnpm --filter @iron-scribe/cli eval:8 -- --url http://127.0.0.1:5001 --runs 3 --out eval-stage8.jsonl --summary eval-stage8.json
 */
import { writeFileSync } from 'node:fs';

import { LlmError } from '@iron-scribe/llm';
import { loadCatalog } from '@iron-scribe/system-dnd5e-2024';

import {
  instrument,
  makeClient as makeClient7a,
  parseArgs as parseArgs7a,
  unreachable,
} from '../stage-7a/lib/client.mjs';
import { report } from '../stage-7c/lib/report.mjs';
import { ACTION_ECONOMY_CASES } from './cases/action-economy.mjs';
import { BOUNDARY_CASES } from './cases/boundary.mjs';
import { EFFECTS_CASES } from './cases/effects.mjs';
import { HARDENING_CASES } from './cases/hardening.mjs';
import { REST_CASES } from './cases/rest.mjs';
import { auditCase } from './lib/audit.mjs';
import { Inconclusive, createCtx } from './lib/driver.mjs';
import { createOracleClient } from './lib/oracle.mjs';
import { monsterNames, probeCase } from './lib/soft.mjs';

const HELP = `Usage: node apps/cli/eval/stage-8/run.mjs [options]
  --url <url>          server (default http://127.0.0.1:5001)
  --provider <p>       openai (default) | gemini | oracle (Stage 8 stand-in, no server)
  --model <name>       model id (default: detected)
  --schema-mode <m>    json_schema (default) | json_object
  --api-key <key>      Gemini key (or GEMINI_API_KEY / GOOGLE_API_KEY)
  --tier <t>           engine | full
  --only <text>        cases whose id or category contains <text>
  --kind <k>           positive | negative
  --runs <n>           repeat every case n times (default 1)
  --seed <value>       base RNG seed (default: eval8; run n uses <seed>-<n>)
  --timeout-ms <n>     per-turn limit (default 180000)
  --out <file>         one JSON line per run
  --summary <file>     write the summary as JSON
  --json               print the summary as JSON
  --fail-under <pct>   exit 2 when the pass rate is below pct
  --max-invariants <n> exit 2 when more than n invariant violations
  --list               print the case ids and exit
  --verbose            print every failure
  --help, -h`;

const kindOf = (c) => c.kind ?? 'positive';

function parseArgs(argv) {
  const o = parseArgs7a(argv);
  if (!argv.includes('--seed')) o.seed = 'eval8';
  return o;
}

async function makeClient(o) {
  if (o.provider === 'oracle') return { client: instrument(createOracleClient()), model: 'oracle' };
  return makeClient7a(o);
}

function selectCases(o) {
  let cases = [
    ...HARDENING_CASES,
    ...ACTION_ECONOMY_CASES,
    ...EFFECTS_CASES,
    ...REST_CASES,
    ...BOUNDARY_CASES,
  ];
  if (o.tier) cases = cases.filter((c) => c.tier === o.tier);
  if (o.only) cases = cases.filter((c) => c.id.includes(o.only) || c.category.includes(o.only));
  if (o.kind) cases = cases.filter((c) => kindOf(c) === o.kind);
  return cases;
}

async function runCase(c, o, client, catalog, names, run) {
  const ctx = createCtx({
    seed: `${o.seed}-${run}`,
    client,
    catalog,
    timeoutMs: o.timeoutMs,
    heroHp: o.heroHp ?? c.heroHp,
    archetype: c.archetype,
    sheet: c.sheet,
  });
  const started = Date.now();
  let error = null;
  let skip = null;
  let schemaError = false;
  try {
    await c.steps(ctx);
  } catch (e) {
    if (e instanceof Inconclusive) skip = e.message;
    else {
      if (unreachable(e)) throw e;
      schemaError = e instanceof LlmError;
      error = e instanceof Error ? e.message : String(e);
    }
  }
  const invariants = skip ? [] : auditCase(ctx);
  let goal = error === null ? (skip ? true : c.check(ctx)) : `turn failed: ${error}`;
  if (goal !== true && typeof goal !== 'string') goal = 'check returned a non-true value';
  const { tally, notes } = probeCase(ctx, names);
  const status = skip ? 'skip' : goal === true && invariants.length === 0 ? 'pass' : 'fail';
  const says = ctx.turns.filter((t) => t.kind === 'say');
  return {
    run,
    id: c.id,
    category: c.category,
    tier: c.tier,
    kind: kindOf(c),
    known: c.known ?? null,
    status,
    goal,
    invariants,
    skipReason: skip,
    schemaError,
    ms: Date.now() - started,
    intents: ctx.intents,
    probes: tally,
    probeNotes: notes,
    setups: ctx.setups,
    timing: says.map((t) => ({ ms: t.ms, calls: t.calls, repairs: t.repairs, tokens: t.tokens })),
    turns: ctx.turns.map((t) =>
      t.kind === 'cmd'
        ? { input: t.input, output: t.output }
        : {
            input: t.input,
            status: t.result.status,
            facts: t.result.facts.map((f) => f.text),
            clarification: t.result.clarification?.message ?? null,
            narration: t.result.narration,
            hpAfter: t.after.hp,
            round: t.after.encounter?.round ?? null,
          },
    ),
  };
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help) return console.log(HELP);
  if (!Number.isInteger(o.runs) || o.runs < 1) throw new Error('--runs must be >= 1');
  const cases = selectCases(o);
  if (o.list) {
    for (const c of cases)
      console.log(
        `${c.category.padEnd(14)} ${c.tier.padEnd(7)} ${kindOf(c).padEnd(9)} ${c.id}\n         ${c.about}`,
      );
    return undefined;
  }
  if (!cases.length) throw new Error('No cases match --tier / --only / --kind');
  const { client, model } = await makeClient(o);
  const catalog = loadCatalog();
  const names = monsterNames(catalog);
  const results = [];
  for (let run = 1; run <= o.runs; run += 1) {
    for (const c of cases) {
      const r = await runCase(c, o, client, catalog, names, run);
      results.push(r);
      if (!o.json) process.stderr.write({ pass: '.', fail: 'x', skip: '-' }[r.status]);
    }
  }
  if (!o.json) process.stderr.write('\n\n');
  if (o.out) writeFileSync(o.out, `${results.map((r) => JSON.stringify(r)).join('\n')}\n`);
  const meta = {
    model,
    url: o.provider === 'gemini' && !o.urlSet ? 'gemini' : o.url,
    runs: o.runs,
    seed: o.seed,
  };
  const summary = report(meta, results, o);
  if (o.summary) writeFileSync(o.summary, `${JSON.stringify({ ...meta, summary }, null, 2)}\n`);
  if (o.failUnder !== undefined && summary.pass < o.failUnder) {
    console.error(`pass rate ${summary.pass}% is below --fail-under ${o.failUnder}%`);
    process.exit(2);
  }
  if (o.maxInvariants !== undefined && summary.invariantViolations > o.maxInvariants) {
    console.error(
      `${summary.invariantViolations} invariant violations exceed --max-invariants ${o.maxInvariants}`,
    );
    process.exit(2);
  }
  return undefined;
}

main().catch((e) => {
  const m = e instanceof Error ? e.message : String(e);
  console.error(e?.cause?.code ? `${m} (${e.cause.code})` : m);
  process.exit(1);
});
