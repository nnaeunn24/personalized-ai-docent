import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';

const http = 'http://127.0.0.1:' + (process.env.SURVEY_WEB_PORT || '8177');
const mock = 'http://127.0.0.1:' + (process.env.SURVEY_MOCK_PORT || '8178') + '/rest/v1/rpc/';

async function session(context, consent = true) {
  const token = randomBytes(32).toString('hex');
  const send = async (action, extra = {}) => {
    const response = await fetch(http + '/api/session', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Study-Session': token },
      body: JSON.stringify({ action, ...extra }),
    });
    return [response.status, await response.json()];
  };
  assert.equal((await send('get'))[0], 404);
  assert.equal((await send('consent'))[0], 422);
  assert.equal((await send('consent', { agree: true }))[0], 200);
  for (const [field, value] of Object.entries({ why: 'relax', what: 'VISUAL', how: 'Basic' })) {
    assert.equal((await send('profile', { field, value }))[0], 200);
  }
  return [send, await send('prepare', { context, ai_agree: consent })];
}

test('end-to-end participant API and next live generation prompt revision', { skip: !process.env.SURVEY_HTTP_TEST }, async () => {
  const [fixed, [fixedStatus, fixedView]] = await session('   ');
  const [first, [status, view]] = await session('mock synthetic context');
  assert.equal(status, 200);
  assert.equal(fixedStatus, 200);
  assert.equal(fixedView.attempts, 0);
  assert.equal(view.phase, 'read_a');
  assert.equal(view.attempts, 1);
  assert.ok(view.text);
  assert.ok(!('source' in view || 'condition' in view || 'model' in view));
  await fetch(mock + 'mock_revision', { method: 'POST', headers: { apikey: 'local-mock' } });
  assert.deepEqual((await first('get'))[1], view);
  assert.deepEqual((await fixed('get'))[1], fixedView);
  const answers = Object.fromEntries(['PP1', 'PP2', 'PP3', 'PU1', 'CON1', 'SAT1'].map(x => [x, 5]));
  const rateA = (await fixed('read', { slot: 'a' }))[1];
  assert.equal(rateA.phase, 'rate_a');
  assert.equal(rateA.text, fixedView.text);
  assert.ok(!('source' in rateA || 'personalized' in rateA));
  assert.equal((await fixed('evaluate', { slot: 'a', answers }))[1].phase, 'read_b');
  const readingB = (await fixed('get'))[1];
  const rateB = (await fixed('read', { slot: 'b' }))[1];
  assert.equal(rateB.phase, 'rate_b');
  assert.equal(rateB.text, readingB.text);
  assert.ok(!('source' in rateB || 'personalized' in rateB));
  assert.equal((await fixed('get'))[1].text, readingB.text);
  assert.equal((await fixed('evaluate', { slot: 'b', answers }))[1].phase, 'compare');
  const blind = (await fixed('get'))[1];
  assert.equal(blind.docents.length, 2);
  assert.ok(blind.docents.every(card => !('personalized' in card) && card.text));
  assert.equal((await fixed('back'))[1].phase, 'rate_b');
  assert.deepEqual((await fixed('get'))[1].answers, answers);
  assert.equal((await fixed('evaluate', { slot: 'b', answers }))[1].phase, 'compare');
  assert.equal((await fixed('submit'))[0], 409);
  const reason = randomBytes(12).toString('hex');
  const shown = (await fixed('disclose', { choice: 'equal', reason }))[1];
  assert.equal(shown.phase, 'disclosure');
  assert.equal(shown.docents.filter(card => card.personalized).length, 1);
  assert.deepEqual(shown.docents.map(card => card.text), blind.docents.map(card => card.text));
  assert.equal((await fixed('back'))[0], 409);
  assert.equal((await fixed('draft', { slot: 'compare', choice: 'a' }))[0], 409);
  assert.equal((await fixed('submit'))[0], 409);
  assert.equal((await fixed('intention', { service_use_intention: 5 }))[1].service_use_intention, 5);
  assert.equal((await fixed('get'))[1].service_use_intention, 5);
  assert.equal((await fixed('submit', { service_use_intention: 5 }))[1].phase, 'complete');
  const [, [nextStatus, next]] = await session('mock synthetic context after version update');
  assert.equal(nextStatus, 200);
  assert.equal(next.attempts, 1);
  const [failed, [failureStatus, failure]] = await session('MOCK_FAIL');
  assert.equal(failureStatus, 200);
  assert.equal(failure.phase, 'preparing');
  assert.equal(failure.busy, false);
  assert.equal((await failed('claim', { context: 'changed', ai_agree: true }))[0], 409);
  assert.equal((await failed('claim', { context: 'MOCK_FAIL', ai_agree: true }))[1].attempts, 2);
  const response = await fetch(mock + 'study_export', {
    method: 'POST', headers: { apikey: 'local-mock' },
    body: JSON.stringify({ p_version: 'local-test', p_test: true }),
  });
  const data = await response.json();
  const versions = data.responses.flatMap(row => (row.stimuli || []).filter(item => item.source === 'live_generated'));
  const last = versions.slice(-2);
  assert.equal(last[1].base_prompt_version, last[0].base_prompt_version + 1);
  assert.equal(last[1].context_prompt_version, last[0].context_prompt_version + 1);
  assert.ok(last.every(item => item.generation_config.responseMimeType === 'application/json'));
  assert.ok(data.responses.every(row => !('secret_hash' in row || 'context_digest' in row || 'context' in row.profile)));
  const equal = data.responses.find(row => row.comparison?.choice === 'EQUAL' && row.comparison.reason === reason);
  assert.equal(equal.comparison.type, null);
  assert.equal(equal.comparison.artwork_id, null);
  assert.equal(equal.service_use_intention, 5);
  assert.ok(equal.disclosed_at);
});
