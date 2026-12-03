import { intro, questions } from './profile.js';
import { consent, ratings, scale, compare, disclosure } from './content.js';

const screen = document.querySelector('#screen');
const tokenKey = 'muze.study.session.v1';
let token = localStorage.getItem(tokenKey);
if (!/^[a-f0-9]{64}$/.test(token || '')) token = null;
let state = {};
let showConsent = false;
let profileStep;
let studyAgree = false;
const profileChoices = {};
let context = '';
let notice = '';
let pending = false;
let saveQueue = Promise.resolve();
let refreshTimer;

function element(tag, value = '', className = '') {
  const node = document.createElement(tag);
  node.textContent = value;
  if (className) node.className = className;
  return node;
}

function add(tag, value, className) {
  const node = element(tag, value, className);
  screen.append(node);
  return node;
}

const labelFor = slot => `설명 ${slot.toUpperCase()}`;
const messages = {
  study_unconfigured: '설문 연결이 아직 준비되지 않았습니다.',
  study_closed: '현재 참여를 받고 있지 않습니다.',
  storage_unavailable: '저장 연결이 원활하지 않습니다. 잠시 후 다시 시도해 주세요.',
  live_disabled: '현재 개인적 이야기 없이 참여할 수 있습니다.',
  generation_limit: '오늘의 도슨트 생성 한도에 도달했습니다. 나중에 다시 시도해 주세요.',
  context_changed: '처음 생성에 사용한 내용을 동일하게 입력해 주세요.',
  evaluations_locked: '해설 유형을 공개한 뒤에는 이전 평가를 수정할 수 없습니다.',
};

async function api(action, payload = {}) {
  const response = await fetch('/api/session', {
    method: 'POST',
    keepalive: action === 'draft' || action === 'intention',
    headers: { 'Content-Type': 'application/json', 'X-Study-Session': token },
    body: JSON.stringify({ action, ...payload }),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.detail || 'request_failed');
  return body;
}

function onError(error) {
  notice = messages[error.message] || '처리할 수 없었습니다. 입력을 확인하거나 다시 시도해 주세요.';
  const previous = screen.querySelector('.notice');
  const message = previous || element('p', '', 'notice');
  message.setAttribute('role', 'alert');
  message.textContent = notice;
  if (!previous) screen.prepend(message);
}

async function run(action, payload) {
  if (pending) return;
  const prepare = action === 'prepare' || action === 'claim';
  const loadingUntil = action === 'prepare' && !payload?.context ? Date.now() + 1000 : 0;
  pending = true;
  notice = '';
  screen.setAttribute('aria-busy', 'true');
  for (const button of screen.querySelectorAll('button')) button.disabled = true;
  document.querySelector('.survey-back').disabled = true;
  if (prepare) {
    clearTimeout(refreshTimer);
    renderLoading();
  }
  try {
    await saveQueue;
    state = await api(action, payload);
    if (loadingUntil > Date.now()) {
      await new Promise(resolve => setTimeout(resolve, loadingUntil - Date.now()));
    }
    if (action === 'consent') showConsent = false;
    if (action === 'profile') profileStep++;
    if (state.phase !== 'preparing' && state.phase !== 'profile') {
      context = '';
    }
  } catch (error) {
    if (action === 'submit') {
      try {
        const saved = await api('get');
        if (saved.phase === 'complete') {
          state = saved;
          pending = false;
          render();
          window.scrollTo(0, 0);
          screen.querySelector('h1')?.focus({ preventScroll: true });
          return;
        }
      } catch { /* Keep the current answer ready for retry. */ }
    }
    if (prepare) {
      try { state = await api('get'); } catch { /* Keep the last known stage. */ }
    }
    pending = false;
    document.querySelector('.survey-back').disabled = false;
    screen.setAttribute('aria-busy', 'false');
    if (prepare) render();
    else for (const button of screen.querySelectorAll('button')) button.disabled = false;
    onError(error);
    return;
  }
  pending = false;
  render();
  window.scrollTo(0, 0);
  screen.querySelector('h1')?.focus({ preventScroll: true });
}

function draft(values) {
  saveQueue = saveQueue.then(() => api('draft', values)).catch(onError);
}

function actionButtons(next, previous, label = '다음') {
  if (previous) {
    const back = document.querySelector('.survey-back');
    back.onclick = previous;
    back.hidden = false;
  }
  const row = add('div', '', 'actions');
  const primary = element('button', label, 'primary');
  primary.onclick = next;
  row.append(primary);
  return primary;
}

function consentParagraphs() {
  return consent.paragraphs.flatMap(text => text.replace(/\r\n?/g, '\n').split(/\n{2,}/))
    .map(text => element('p', text, 'consent-copy'));
}

function radio(group, value, label, checked, handler, className) {
  const control = element('label', '', className);
  const input = document.createElement('input');
  input.type = 'radio';
  input.name = group;
  input.value = value;
  input.checked = checked;
  input.onchange = handler;
  control.append(input, element('span', label));
  return control;
}

function checkbox(text, checked, handler) {
  const control = add('label', '', 'consent');
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = checked;
  input.onchange = handler;
  control.append(input, element('span', text));
  return input;
}

function textarea(label, value, max, handler) {
  const field = add('textarea', '');
  field.setAttribute('aria-label', label);
  field.value = value;
  field.maxLength = max;
  field.oninput = () => handler(field.value);
  return field;
}

function renderLoading() {
  screen.replaceChildren();
  const loading = add('div', '', 'loading');
  const header = element('header', '', 'loading-header');
  const back = element('button', '', 'loading-back');
  back.type = 'button';
  back.setAttribute('aria-label', '연구 참여 안내 보기');
  const arrow = element('img');
  arrow.src = '/assets/loading-back.svg';
  arrow.alt = '';
  back.append(arrow);
  header.append(back);
  const copy = element('div', '', 'loading-copy');
  copy.setAttribute('role', 'status');
  const dots = element('img', '', 'dots');
  dots.src = '/assets/loading-dots.svg';
  dots.alt = '';
  const message = element('div');
  message.append(element('h1', '나에게 맞는 도슨트를 준비하고 있어요'),
    element('p', '선택한 답변을 바탕으로'),
    element('p', '작품마다 나에게 맞는 이야기를 들려드릴게요'));
  copy.append(dots, message);
  const guide = element('dialog');
  const title = element('h2', consent.title, 'survey-copy');
  title.id = 'loading-guide-title';
  guide.setAttribute('aria-labelledby', title.id);
  const close = element('button', '닫기');
  close.onclick = () => guide.close();
  guide.append(title, ...consentParagraphs(), close);
  back.onclick = () => guide.showModal();
  loading.append(header, copy, guide);
}

function renderProfile() {
  const unanswered = questions.findIndex(q => !state.profile[q.key]);
  profileStep ??= unanswered < 0 ? questions.length - 1 : unanswered;
  const question = questions[profileStep];
  const heading = add('h1');
  heading.append(question.title[0], element('br'), question.title[1]);
  const back = () => {
    if (profileStep > 0) profileStep--;
    else showConsent = true;
    render();
    window.scrollTo(0, 0);
  };
  if (question.options) {
    add('p', intro, 'hint');
    let selected = profileChoices[question.key] ?? state.profile[question.key];
    const choices = add('div', '', 'choices');
    for (const [value, label] of question.options) {
      choices.append(radio(question.key, value, label, selected === value, () => {
        selected = profileChoices[question.key] = value;
        next.disabled = false;
      }, 'choice'));
    }
    const next = actionButtons(() => run('profile', { field: question.key, value: selected }), back);
    next.disabled = !selected;
    return;
  }
  if (state.allow_live) {
    add('p', consent.contextHint, 'hint consent-copy');
    textarea(question.title.join(' '), context, 1000, value => {
      context = value;
      next.disabled = !context.trim();
    });
    add('p', consent.aiNotice, 'hint survey-copy');
  } else {
    add('p', '현재 개인적인 이야기 없이 참여할 수 있어요.', 'hint');
  }
  const next = actionButtons(() => {
    const text = context.trim();
    if (state.allow_live && text) run('prepare', { context: text, ai_agree: true });
  }, back, '감상 시작');
  next.disabled = !state.allow_live || !context.trim();
  const skip = element('button', '건너뛰기', 'secondary');
  skip.type = 'button';
  skip.onclick = () => run('prepare', { context: '' });
  screen.querySelector('.actions').prepend(skip);
}

function artwork(work, slot) {
  const figure = element('figure');
  const image = document.createElement('img');
  image.src = work.image;
  image.alt = work.name;
  const caption = element('figcaption');
  if (slot) caption.append(element('strong', labelFor(slot) + ' · '));
  caption.append(element('span', `${work.name} · ${work.artist} · ${work.year}`),
    element('div', work.museum, 'credit'));
  figure.append(image, caption);
  return figure;
}

function docentParagraphs(text) {
  const body = element('div', '', 'paragraphs');
  for (const line of text.split(/\r\n|[\r\n]/).filter(p => p.trim())) body.append(element('p', line));
  return body;
}

function backStep() { run('back'); }

function renderReading() {
  add('h1', labelFor(state.slot));
  screen.append(artwork(state.work));
  screen.append(docentParagraphs(state.text));
  actionButtons(() => run('read', { slot: state.slot }), state.slot === 'b' ? backStep : null, '평가하기');
}

function ratingQuestion(id, question, selected, change) {
  const fieldset = add('fieldset');
  fieldset.append(element('legend', question, 'survey-copy'));
  const options = element('div', '', 'rating');
  for (let value = 1; value <= 7; value++) {
    options.append(radio(id, value, String(value), selected === value, () => change(value)));
  }
  const guide = element('div', '', 'scale');
  guide.append(...scale.map(text => element('span', text, 'survey-copy')));
  fieldset.append(options, guide);
}

function renderRating() {
  const slot = state.phase.at(-1);
  add('h1', `${labelFor(slot)} 감상 평가`);
  add('div', '', 'docent-cards').append(docentCard(state, slot));
  const answers = Object.fromEntries(ratings.flatMap(([id]) => {
    const value = state.drafts[slot]?.[id] ?? state.answers?.[id];
    return value ? [[id, value]] : [];
  }));
  for (const [id, question] of ratings) {
    ratingQuestion(id, question, answers[id], value => {
      answers[id] = value;
      next.disabled = Object.keys(answers).length !== ratings.length;
      draft({ slot, answers: { ...answers } });
    });
  }
  const next = actionButtons(() => run('evaluate', { slot, answers }), backStep);
  next.disabled = Object.keys(answers).length !== ratings.length;
}

function renderDocentCards() {
  const cards = add('div', '', 'docent-cards');
  state.docents.forEach((docent, i) => cards.append(docentCard(docent, 'ab'[i], true)));
}

function docentCard(docent, slot, showArtwork = false) {
  const details = element('details', '', 'docent-card');
  const summary = element('summary');
  const image = element('img');
  image.src = docent.work.image;
  image.alt = '';
  const label = element('span', '', 'docent-card-label');
  if (showArtwork) {
    label.append(element('span', labelFor(slot), 'hint'), element('strong', docent.work.name));
  } else {
    label.append(element('strong', labelFor(slot)));
  }
  const chevron = element('span', '', 'docent-card-chevron');
  chevron.setAttribute('aria-hidden', 'true');
  summary.append(image, label, chevron);
  const panel = element('div', '', 'docent-card-panel');
  panel.append(docentParagraphs(docent.text));
  details.append(summary, panel);
  return details;
}

function renderComparison() {
  renderDocentCards();
  add('p', compare.question, 'survey-copy');
  const saved = state.drafts.compare || {};
  let choice = saved.choice;
  const choices = add('div', '', 'choices');
  for (const [value, label] of compare.choices) {
    choices.append(radio('comparison', value, label, value === choice, () => {
      choice = value;
      next.disabled = false;
      reasonLabel.textContent = question();
      reason.setAttribute('aria-label', question());
      persist();
    }, 'choice'));
  }
  const question = () => choice === 'equal' ? compare.equalReason : compare.reason;
  const reasonLabel = add('p', question(), 'hint comparison-reason survey-copy');
  const reason = textarea(question(), saved.reason || '', 1500, () => {});
  reason.placeholder = '선택 입력';
  const persist = () => draft({ slot: 'compare', choice, reason: reason.value });
  reason.onchange = persist;
  const next = actionButtons(() => run('disclose', { choice, reason: reason.value }), () => {
    persist();
    backStep();
  });
  next.disabled = !choice;
}

function renderDisclosure() {
  const index = state.docents.findIndex(docent => docent.personalized);
  const slot = 'ab'[index];
  add('p', disclosure.intro(slot.toUpperCase()), 'survey-copy');
  add('div', '', 'docent-cards').append(docentCard(state.docents[index], slot));
  if (disclosure.service) add('p', disclosure.service, 'survey-copy');
  let selected = state.service_use_intention;
  ratingQuestion('service_use_intention', disclosure.question, selected, value => {
    selected = value;
    submit.disabled = false;
    saveQueue = saveQueue.then(() => api('intention', { service_use_intention: value })).catch(onError);
  });
  const submit = actionButtons(() => run('submit', { service_use_intention: selected }), null, '최종 제출');
  submit.disabled = !selected;
}

function landingCarousel() {
  const posters = element('div', '', 'landing-posters');
  posters.tabIndex = 0;
  posters.setAttribute('role', 'group');
  posters.setAttribute('aria-label', '사진 슬라이드. 좌우 방향키로 사진을 넘길 수 있습니다.');
  const track = element('div', '', 'landing-track');
  track.setAttribute('aria-hidden', 'true');
  const cards = Array.from({ length: 5 }, () => {
    const card = element('img', '', 'landing-poster');
    card.alt = '';
    card.draggable = false;
    track.append(card);
    return card;
  });
  const photos = ['/assets/landing-photo.jpg', '/assets/landing-secondary.jpg'];
  let active = 0;
  let moving = false;
  let pointer;

  function paint(direction = 0) {
    cards.forEach((card, index) => {
      const slot = index - 2;
      const position = slot - direction;
      const photo = photos[Math.abs(slot + active) % photos.length];
      if (card.getAttribute('src') !== photo) card.src = photo;
      card.style.setProperty('--slot', position);
      card.dataset.center = String(position === 0);
    });
  }

  function advance(direction) {
    if (moving) return;
    moving = true;
    track.style.setProperty('--drag', '0px');
    if (direction) paint(direction);
    const settle = () => {
      active = (active + direction + photos.length) % photos.length;
      track.classList.add('landing-track-reset');
      paint();
      // Commit the recycled offscreen positions before allowing another transition.
      track.getBoundingClientRect();
      track.classList.remove('landing-track-reset');
      moving = false;
    };
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) settle();
    else setTimeout(settle, 300);
  }

  posters.onpointerdown = event => {
    if (moving || pointer || !event.isPrimary || event.button !== 0) return;
    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY, horizontal: false };
  };
  posters.onpointermove = event => {
    if (pointer?.id !== event.pointerId) return;
    const dx = event.clientX - pointer.x;
    const dy = event.clientY - pointer.y;
    if (!pointer.horizontal) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      if (Math.abs(dy) > Math.abs(dx)) {
        pointer = null;
        return;
      }
      pointer.horizontal = true;
      posters.setPointerCapture(event.pointerId);
      track.classList.add('landing-track-dragging');
    }
    const limit = posters.clientWidth * .68;
    track.style.setProperty('--drag', Math.max(-limit, Math.min(limit, dx)) + 'px');
  };
  const end = (event, canceled = false) => {
    if (pointer?.id !== event.pointerId) return;
    const { x, horizontal } = pointer;
    pointer = null;
    if (!horizontal) return;
    track.classList.remove('landing-track-dragging');
    const dx = event.clientX - x;
    advance(!canceled && Math.abs(dx) >= Math.min(64, posters.clientWidth * .15) ? -Math.sign(dx) : 0);
  };
  posters.onpointerup = event => end(event);
  posters.onpointercancel = event => end(event, true);
  posters.onlostpointercapture = event => end(event, true);
  posters.onpointerleave = event => { if (!pointer?.horizontal) end(event, true); };
  posters.onkeydown = event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    if (!pointer) advance(event.key === 'ArrowRight' ? 1 : -1);
  };
  paint();
  posters.append(track, element('div', '', 'landing-pocket'));
  return posters;
}

function renderLanding() {
  const landing = add('section', '', 'landing');
  const header = element('header', '', 'landing-header');
  const search = element('img');
  search.src = '/assets/landing-search.svg';
  search.alt = '';
  header.append(search);
  const posters = landingCarousel();
  const details = element('div', '', 'landing-details');
  const start = element('button', '설문 참여하기', 'landing-start');
  start.type = 'button';
  start.onclick = () => {
    if (token) {
      load(true);
      return;
    }
    token = Array.from(crypto.getRandomValues(new Uint8Array(32)), x => x.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(tokenKey, token);
    showConsent = true;
    render();
    window.scrollTo(0, 0);
    screen.querySelector('h1')?.focus({ preventScroll: true });
  };
  details.append(element('h1', 'müze. 도슨트 설문'), element('p', '성균관대학교 캡스톤설계프로젝트'), start);
  landing.append(header, posters, details);
}

function render() {
  clearTimeout(refreshTimer);
  const back = document.querySelector('.survey-back');
  back.hidden = true;
  back.disabled = false;
  back.onclick = null;
  screen.replaceChildren();
  screen.dataset.phase = state.phase || '';
  screen.setAttribute('aria-busy', String(pending || Boolean(state.busy)));
  if (!state.phase && !showConsent) {
    renderLanding();
  } else if (showConsent && (!state.phase || state.phase === 'profile')) {
    add('h1', consent.title, 'survey-copy');
    screen.append(...consentParagraphs());
    const agree = checkbox(consent.agree, studyAgree, () => {
      studyAgree = agree.checked;
      start.disabled = !studyAgree;
    });
    const start = actionButtons(() => run('consent', { agree: agree.checked }), !state.phase ? () => {
      if (localStorage.getItem(tokenKey) === token) localStorage.removeItem(tokenKey);
      token = null;
      showConsent = false;
      render();
    } : null, '참여 시작');
    start.disabled = !studyAgree;
  } else if (state.phase === 'preparing' && state.busy) {
    renderLoading();
    refreshTimer = setTimeout(load, 1400);
  } else {
    const steps = { profile: (profileStep ?? Math.max(0, questions.findIndex(q => !state.profile[q.key]))) + 1,
      preparing: 5, read_a: 6, rate_a: 7, read_b: 8, rate_b: 9, compare: 10, disclosure: 11, complete: 12 };
    const line = add('div', '', 'progress');
    const progress = document.createElement('progress');
    progress.max = 12;
    progress.value = steps[state.phase];
    progress.setAttribute('aria-label', '설문 진행률');
    line.append(progress);
    if (state.test) add('p', '로컬 테스트용 · 연구 응답에 포함되지 않습니다.', 'notice');
    if (state.phase === 'profile') renderProfile();
    if (state.phase === 'preparing') {
      add('h1', '도슨트를 준비하지 못했어요.');
      if (state.attempts >= 2) add('p', '이 세션의 재시도 횟수를 모두 사용했습니다.');
      else {
        add('p', '처음 입력한 내용을 그대로 사용해 다시 시도할 수 있어요.');
        textarea('처음 입력한 내용', context, 1000, value => {
          context = value;
          retry.disabled = !context.trim();
        });
        add('p', consent.aiNotice, 'hint survey-copy');
        const retry = actionButtons(() => {
          if (context.trim()) run('claim', { context: context.trim(), ai_agree: true });
        }, null, '다시 시도');
        retry.disabled = !context.trim();
      }
    }
    if (state.phase.startsWith('read_')) renderReading();
    if (state.phase.startsWith('rate_')) renderRating();
    if (state.phase === 'compare') renderComparison();
    if (state.phase === 'disclosure') renderDisclosure();
    if (state.phase === 'complete') {
      add('h1', '설문에 참여해 주셔서 감사합니다.');
      const photo = add('img', '', 'completion-photo');
      photo.src = '/assets/survey-thanks.jpg';
      photo.alt = '감사합니다 문구 아래에서 출연진이 고개 숙여 인사하는 모습';
      photo.width = 736;
      photo.height = 552;
      add('p', '여러분의 소중한 응답은\n더 나은 작품 감상 경험을 위한 연구에 활용됩니다.', 'survey-copy');
    }
  }
  const heading = screen.querySelector('h1');
  if (heading) heading.tabIndex = -1;
}

async function load(initial = false) {
  if (!token) {
    render();
    return;
  }
  const storedToken = token;
  function resetToLanding() {
    if (localStorage.getItem(tokenKey) === storedToken) localStorage.removeItem(tokenKey);
    token = null;
    state = {};
    showConsent = false;
  }
  try {
    state = await api('get');
    if (initial && state.phase === 'profile') studyAgree = true;
    if (initial && state.phase === 'complete') resetToLanding();
  }
  catch (error) {
    if (initial && error.message === 'session_missing') {
      resetToLanding();
    } else if (error.message !== 'session_missing') {
      render();
      onError(error);
      if (state.busy) refreshTimer = setTimeout(load, 3000);
      return;
    }
  }
  render();
}

load(true);
