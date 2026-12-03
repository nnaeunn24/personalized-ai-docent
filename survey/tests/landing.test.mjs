import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';

const origin = 'http://127.0.0.1:' + (process.env.SURVEY_WEB_PORT || '8177');
const key = 'muze.study.session.v1';
const action = (token, name, data = {}) => fetch(origin + '/api/session', {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Study-Session': token },
  body: JSON.stringify({ action: name, ...data }),
}).then(response => response.json());

function element(tag) {
  return {
    tag, children: [], textContent: '', dataset: {}, clientWidth: 400,
    style: { setProperty() {} }, classList: { add() {}, remove() {} },
    getAttribute(name) { return this[name]; },
    setPointerCapture() {},
    getBoundingClientRect() { return {}; },
    append(...children) { this.children.push(...children); },
    prepend(child) { this.children.unshift(child); },
    replaceChildren() { this.children = []; },
    setAttribute(name, value) { this[name] = value; },
    focus() {},
    querySelector(selector) { return this.querySelectorAll(selector)[0]; },
    querySelectorAll(selector) {
      return this.children.filter(child => typeof child === 'object').flatMap(child => [
        ...(child.tag === selector || '.' + child.className === selector ? [child] : []),
        ...child.querySelectorAll(selector),
      ]);
    },
  };
}

async function boot(storage, intercept = (_action, request) => request()) {
  const screen = element('main');
  const calls = [];
  const context = vm.createContext({
    crypto, setTimeout, clearTimeout, window: { scrollTo() {}, matchMedia: () => ({ matches: true }) },
    document: { createElement: element, querySelector: () => screen },
    localStorage: { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) },
    fetch: (url, options) => {
      const { action } = JSON.parse(options.body);
      calls.push(action);
      return intercept(action, () => fetch(origin + url, options));
    },
  });
  async function source(url) {
    const response = await fetch(url);
    assert.equal(response.status, 200);
    return new vm.SourceTextModule(await response.text(), { context, identifier: url });
  }
  const entry = await source(origin + '/ui/survey.js');
  await entry.link((path, owner) => source(new URL(path, owner.identifier).href));
  await entry.evaluate();
  return {
    screen, calls,
    async waitFor(selector) {
      for (let i = 0; i < 500; i++) {
        const match = screen.querySelector(selector);
        if (match) return match;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      assert.fail('Missing ' + selector);
    },
  };
}

test('home carousel advances on touch, mouse and keyboard while ignoring vertical pans', {
  skip: !process.env.SURVEY_HTTP_TEST || !vm.SourceTextModule,
}, async () => {
  const page = await boot(new Map());
  const carousel = await page.waitFor('.landing-posters');
  const center = () => carousel.querySelectorAll('img').find(card => card.dataset.center === 'true').src;
  function drag(pointerType, x, y) {
    const start = { isPrimary: true, pointerId: 1, button: 0, pointerType, clientX: 150, clientY: 150 };
    const finish = { ...start, clientX: x, clientY: y };
    carousel.onpointerdown(start);
    carousel.onpointermove(finish);
    carousel.onpointerup(finish);
  }
  assert.match(center(), /landing-photo.jpg$/);
  drag('touch', 55, 152);
  assert.match(center(), /landing-secondary.jpg$/);
  drag('touch', 149, 250);
  assert.match(center(), /landing-secondary.jpg$/);
  drag('mouse', 250, 150);
  assert.match(center(), /landing-photo.jpg$/);
  carousel.onkeydown({ key: 'ArrowLeft', preventDefault() {} });
  assert.match(center(), /landing-secondary.jpg$/);
  assert.deepEqual(page.calls, []);
});

test('final submit retries before commit and recovers a lost success response', {
  skip: !process.env.SURVEY_HTTP_TEST || !vm.SourceTextModule,
}, async () => {
  const token = [...crypto.getRandomValues(new Uint8Array(32))]
    .map(value => value.toString(16).padStart(2, '0')).join('');
  assert.equal((await action(token, 'consent', { agree: true })).test, true);
  for (const [field, value] of Object.entries({ why: 'relax', what: 'VISUAL', how: 'Basic' })) {
    assert.equal((await action(token, 'profile', { field, value })).profile[field], value);
  }
  assert.equal((await action(token, 'prepare')).phase, 'read_a');
  const answers = Object.fromEntries(['PP1', 'PP2', 'PP3', 'PU1', 'CON1', 'SAT1'].map(key => [key, 5]));
  for (const slot of ['a', 'b']) {
    assert.equal((await action(token, 'read', { slot })).phase, 'rate_' + slot);
    await action(token, 'evaluate', { slot, answers });
  }
  assert.equal((await action(token, 'disclose', { choice: 'equal', reason: 'Synthetic transport recovery' })).phase, 'disclosure');
  await action(token, 'intention', { service_use_intention: 6 });

  let submits = 0;
  const page = await boot(new Map([[key, token]]), async (name, request) => {
    if (name !== 'submit') return request();
    if (++submits === 2) assert.equal((await request()).status, 200);
    throw new TypeError('Simulated lost connection');
  });
  const submit = await page.waitFor('.primary');
  await submit.onclick();
  assert.equal((await action(token, 'get')).phase, 'disclosure');
  assert.equal(submit.disabled, false);
  assert.ok(page.screen.querySelectorAll('.notice').some(node => node.role === 'alert'));
  await submit.onclick();
  assert.match(page.screen.querySelector('h1').textContent, /설문에 참여해 주셔서 감사합니다/);
  assert.equal((await action(token, 'get')).phase, 'complete');
  assert.equal((await action(token, 'submit', { service_use_intention: 1 })).phase, 'complete');
  assert.equal(submits, 2);
});

test('first visit, in-progress reload and completed reload', { skip: !process.env.SURVEY_HTTP_TEST || !vm.SourceTextModule }, async () => {
  const store = new Map();
  let page = await boot(store);
  (await page.waitFor('.landing-start')).onclick();
  assert.deepEqual(page.calls, []);
  assert.equal(page.screen.querySelector('h1').textContent, '연구 참여 안내');
  const token = store.get(key);
  await action(token, 'consent', { agree: true });
  for (const [field, value] of Object.entries({ why: 'relax', what: 'VISUAL', how: 'Basic' })) {
    await action(token, 'profile', { field, value });
  }
  const assigned = await action(token, 'prepare');
  assert.equal(assigned.phase, 'read_a');
  page = await boot(store);
  await page.waitFor('.paragraphs');
  assert.equal(store.get(key), token);
  assert.deepEqual(await action(token, 'get'), assigned);
  const answers = Object.fromEntries(['PP1', 'PP2', 'PP3', 'PU1', 'CON1', 'SAT1'].map(x => [x, 4]));
  for (const slot of ['a', 'b']) {
    await action(token, 'read', { slot });
    await action(token, 'evaluate', { slot, answers });
  }
  assert.equal((await action(token, 'disclose', { choice: 'equal' })).phase, 'disclosure');
  page = await boot(store);
  await page.waitFor('.docent-card');
  assert.equal(page.screen.querySelectorAll('.docent-card').length, 1);
  assert.equal(page.screen.querySelector('.docent-card-personalized'), undefined);
  assert.equal((await action(token, 'submit', { service_use_intention: 4 })).phase, 'complete');
  page = await boot(store);
  const next = await page.waitFor('.landing-start');
  assert.equal(store.has(key), false);
  next.onclick();
  assert.notEqual(store.get(key), token);
  assert.equal((await action(store.get(key), 'get')).detail, 'session_missing');
  assert.equal((await action(token, 'get')).phase, 'complete');
});

test('optional context starts only with text, and skip bypasses generation', {
  skip: !process.env.SURVEY_HTTP_TEST || !vm.SourceTextModule,
}, async () => {
  const token = [...crypto.getRandomValues(new Uint8Array(32))].map(value => value.toString(16).padStart(2, '0')).join('');
  await action(token, 'consent', { agree: true });
  for (const [field, value] of Object.entries({ why: 'relax', what: 'VISUAL', how: 'Basic' })) {
    await action(token, 'profile', { field, value });
  }
  const page = await boot(new Map([[key, token]]));
  const input = await page.waitFor('textarea');
  const start = page.screen.querySelector('.primary');
  const skip = page.screen.querySelector('.secondary');
  assert.equal(skip.textContent, '건너뛰기');
  assert.equal(start.disabled, true);
  assert.equal(page.screen.querySelector('.consent'), undefined);
  input.value = '   ';
  input.oninput();
  assert.equal(start.disabled, true);
  input.value = '작성한 내용';
  input.oninput();
  assert.equal(start.disabled, false);
  const before = Date.now();
  const loading = skip.onclick();
  assert.ok(page.screen.querySelector('.loading'));
  await loading;
  assert.ok(Date.now() - before >= 990);
  const state = await action(token, 'get');
  assert.equal(state.phase, 'read_a');
  assert.equal(state.attempts, 0);
  assert.equal(state.has_context, false);
});

test('disclosure shows only the assigned personalized docent', {
  skip: !process.env.SURVEY_HTTP_TEST || !vm.SourceTextModule,
}, async () => {
  const token = '1'.repeat(64);
  for (const firstPersonalized of [false, true]) {
    const work = { image: '/assets/bedroom.jpg', name: '테스트 작품' };
    const page = await boot(new Map([[key, token]]), () => ({
      ok: true,
      json: async () => ({
        phase: 'disclosure', profile: {}, drafts: {},
        docents: [
          { work, text: 'A 첫 문단\nA 마지막 문단', personalized: firstPersonalized },
          { work, text: 'B 첫 문단\nB 마지막 문단', personalized: !firstPersonalized },
        ],
      }),
    }));
    await page.waitFor('.docent-card');
    const personalized = firstPersonalized ? 'A' : 'B';
    assert.ok(page.screen.querySelectorAll('p').some(node =>
      node.textContent === `지금까지 감상하신 두 가지 작품 설명 중 설명 ${personalized}는 관람객의 응답을 바탕으로 제작된 개인화 도슨트였습니다.`));
    const cards = page.screen.querySelectorAll('.docent-card');
    assert.deepEqual(cards.map(card => card.querySelector('summary').querySelector('strong').textContent),
      [`설명 ${personalized}`]);
    assert.equal(cards[0].querySelector('.paragraphs').querySelectorAll('p')[0].textContent, `${personalized} 첫 문단`);
    assert.ok(cards.every(card => !card.open));
  }
});
