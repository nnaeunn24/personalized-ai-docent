import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { mockDatabase } from '../mock.mjs';

const candidate = JSON.parse(await readFile(new URL('../.local/candidate.json', import.meta.url)));
const db = await mockDatabase(candidate);
after(() => db.close());
const hash = () => createHash('sha256').update(randomBytes(32)).digest('hex');
const profile = { why: 'discover', what: 'VISUAL', how: 'Basic' };
const answers = Object.fromEntries(['PP1', 'PP2', 'PP3', 'PU1', 'CON1', 'SAT1'].map(x => [x, 4]));

async function action(id, name, data = {}, testMode = false) {
  const { rows } = await db.query(
    'select public.study_action($1,$2,$3,$4) as result', [id, name, JSON.stringify(data), testMode],
  );
  return rows[0].result;
}

async function start(id, testMode) {
  await action(id, 'consent', {}, testMode);
  await action(id, 'profile', profile, testMode);
}

test('all 64 Non-context combinations return the exact V10.0 text', async () => {
  const final = JSON.parse(await readFile(new URL('../data/muze_non_context_final.json', import.meta.url)));
  const why = { DISCOVERY: 'discover', RELAXATION: 'relax', REFLECTION: 'reflect', SOCIAL: 'together' };
  const how = { BASIC: 'Basic', ADVANCED: 'Advanced' };
  assert.equal(final.length, 64);
  const seen = new Set();
  for (const row of final) {
    const id = hash();
    await action(id, 'consent', {}, true);
    await action(id, 'profile', { why: why[row.why], what: row.what, how: how[row.how] }, true);
    // Pin the artwork in this lookup test. Allocation has separate coverage.
    await db.query('update public.study_sessions set condition=$1 where secret_hash=$2',
      [row.artwork_id === 'bedroom' ? 2 : 6, id]);
    const { session } = await action(id, 'prepare', {}, true);
    const item = session.stimuli[0];
    assert.equal(item.source, 'precomputed');
    assert.equal(item.dataset_version, '10.0-survey-final');
    assert.equal(item.id, row.docent_id);
    assert.equal(item.artwork_id, row.artwork_id);
    assert.equal(item.text, row.text, row.docent_id);
    assert.equal((await action(id, 'get', {}, true)).session.stimuli[0].text, row.text);
    seen.add(item.id);
  }
  assert.equal(seen.size, 64);
});

test('balanced allocation, expiry, resume and immutable response mapping', async () => {
  await db.query('select public.study_import($1)', [JSON.stringify(candidate)]);
  await assert.rejects(db.query('select public.study_import($1)', [JSON.stringify({
    ...candidate, docents: candidate.docents.map((item, i) => i ? item : { ...item, text: 'altered' }),
  })]), /immutable/);
  const ids = Array.from({ length: 8 }, hash);
  await Promise.all(ids.map(id => start(id, false)));
  const responses = await Promise.all(ids.map(id => action(id, 'prepare')));
  const conditions = responses.map(row => row.session.condition);
  assert.deepEqual([...conditions].sort(), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal((await action(ids[0], 'get', {}, true)).error, 'session_missing');
  for (const [i, { session }] of responses.entries()) {
    const { stimuli } = session;
    assert.equal(stimuli.length, 2);
    assert.deepEqual(stimuli.map(x => x.source).sort(), ['baseline', 'precomputed']);
    assert.equal(stimuli[0].source === 'baseline', conditions[i] % 2 === 1);
    assert.equal(stimuli[0].artwork_id === stimuli[1].artwork_id, [1, 2, 5, 6].includes(conditions[i]));
    for (const item of stimuli) assert.equal(item.text, candidate.docents.find(d => d.id === item.id).text);
  }
  await db.query("update public.study_sessions set activity_at=now()-interval '2 days' where secret_hash=$1", [ids[0]]);
  const before = (await db.query("select public.study_export('mock-balance',false) as data")).rows[0].data;
  assert.equal(before.conditions.find(c => c.condition === conditions[0]).expired, 1);
  const next = hash();
  await start(next, false);
  assert.equal((await action(next, 'prepare')).session.condition, conditions[0]);
  assert.equal((await action(ids[0], 'get')).session.condition, conditions[0]);

  await action(next, 'read', { slot: 'a' });
  assert.equal((await action(next, 'evaluate', { slot: 'a', answers: {} })).error, 'bad_rating');
  await action(next, 'draft', { slot: 'a', values: { PP1: 7 } });
  assert.equal((await action(next, 'get')).session.drafts.a.PP1, 7);
  await action(next, 'evaluate', { slot: 'a', answers });
  await action(next, 'read', { slot: 'b' });
  await action(next, 'evaluate', { slot: 'b', answers });
  await action(next, 'disclose', { choice: 'a', reason: 'submitted' });
  const first = (await action(next, 'submit', { service_use_intention: 4 })).session;
  const second = (await action(next, 'submit', { service_use_intention: 7 })).session;
  assert.deepEqual(first.comparison, second.comparison);
  assert.equal(first.comparison.source, first.stimuli[0].source);
  assert.equal(first.comparison.artwork_id, first.stimuli[0].artwork_id);
  assert.deepEqual(first.evaluations, { a: answers, b: answers });
  assert.equal(second.service_use_intention, 4);
  const csv = (await db.query('select * from public.study_responses_csv where session_id=$1', [first.id])).rows[0];
  assert.ok(csv.participant_id);
  assert.notEqual(csv.participant_id, csv.session_id);
  assert.equal(csv.research_consent, true);
  assert.equal(csv.completed, true);
  assert.equal(csv.a_docent_text, first.stimuli[0].text);
  assert.equal(csv.b_docent_text, first.stimuli[1].text);
  assert.equal(csv.a_pp1, answers.PP1);
  assert.equal(csv.b_sat1, answers.SAT1);
  assert.equal(csv.comparison_reason, 'submitted');
  assert.equal(csv.service_use_intention, 4);
  assert.ok(!('secret_hash' in csv || 'context_digest' in csv));
  const totals = (await db.query("select public.study_export('mock-balance',false) as data")).rows[0].data;
  assert.equal(totals.conditions.find(c => c.condition === conditions[0]).completed, 1);
  for (const [index, id] of ids.entries()) {
    for (const slot of ['a', 'b']) {
      await action(id, 'read', { slot });
      await action(id, 'evaluate', { slot, answers });
    }
    const { session } = await action(id, 'disclose', { choice: 'equal' });
    assert.ok(session.disclosed_at);
    const personalized = session.stimuli.findIndex(entry => entry.source !== 'baseline');
    assert.equal(personalized, conditions[index] % 2 === 1 ? 1 : 0);
    assert.deepEqual(session.stimuli.map(item => item.text), responses[index].session.stimuli.map(item => item.text));
  }
});

test('generation claim is exclusive and context cannot be changed during retry', async () => {
  const id = hash();
  await start(id, true);
  const context = { has_context: true, context_digest: 'digest' };
  const [first, duplicate] = await Promise.all([action(id, 'prepare', context, true), action(id, 'prepare', context, true)]);
  assert.ok(first.claim);
  assert.equal(duplicate.claim, null);
  await action(id, 'finish', { lease: first.claim.lease, outcome: 'generation_failed' }, true);
  assert.equal((await action(id, 'claim', { context_digest: 'other' }, true)).error, 'context_changed');
  const retry = await action(id, 'claim', context, true);
  assert.equal(retry.session.attempts, 2);
  await action(id, 'finish', { lease: retry.claim.lease, outcome: 'generation_failed' }, true);
  assert.equal((await action(id, 'claim', context, true)).claim, null);
  const excluded = (await db.query("select public.study_export('local-test',false) as data")).rows[0].data;
  assert.equal(excluded.responses.length, 0);
});

test('anonymous and authenticated callers have no study storage or RPC access', async () => {
  for (const role of ['anon', 'authenticated']) {
    const result = (await db.query(
      "select has_table_privilege($1,'public.study_sessions','SELECT') as rows, " +
      "has_table_privilege($1,'public.study_responses_csv','SELECT') as csv, " +
      "has_function_privilege($1,'public.study_action_v1(text,text,jsonb,boolean)','EXECUTE') as legacy, " +
      "has_function_privilege($1,'public.study_action(text,text,jsonb,boolean)','EXECUTE') as rpc",
      [role],
    )).rows[0];
    assert.deepEqual(result, { rows: false, csv: false, legacy: false, rpc: false });
  }
});
