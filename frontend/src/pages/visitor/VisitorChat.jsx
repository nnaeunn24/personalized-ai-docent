import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { askArtworkQuestion, visitorUrl } from './visitorApi';
import { artworkImage } from './visitorImages';
import chatSubmit from './chat-submit.svg';
import VisitorHeader from './VisitorHeader';
import LoadingDots from './LoadingDots';

const inMemoryHistory = new Map();
const minimumAnswerWait = 1000;

function waitForAnswer(started, signal) {
  const remaining = minimumAnswerWait - (performance.now() - started);
  if (remaining <= 0 || signal.aborted) return;
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, remaining);
    function cancel() {
      window.clearTimeout(timer);
      resolve();
    }
    signal.addEventListener('abort', cancel, { once: true });
  });
}

function readHistory(key) {
  if (inMemoryHistory.has(key)) return inMemoryHistory.get(key);
  try {
    const saved = JSON.parse(sessionStorage.getItem(key));
    if (Array.isArray(saved)) return saved;
  } catch {
    // Session storage may be unavailable.
  }
  return [];
}

export default function VisitorChat({ data, profile, nextArtwork, suggestedQuestions, suggestionsReady }) {
  const { id: artworkId, name, exhibition } = data;
  const location = useLocation();
  const navigate = useNavigate();
  const selectedQuestionId = location.state?.questionId;
  const focusComposer = location.state?.focusComposer;
  const storageKey = 'docent.visitor.chat.' + JSON.stringify([exhibition.id, artworkId]);
  const [turns, setTurns] = useState(() => readHistory(storageKey));
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const activeRequest = useRef(null);
  const viewport = useRef(null);
  const composer = useRef(null);
  const composing = useRef(false);
  const entryQuestion = suggestedQuestions.find(({ question_id }) => question_id === selectedQuestionId);
  const answerPending = pending || Boolean(entryQuestion?.answer);
  const visibleTurns = !pending && entryQuestion?.answer
    ? [...turns.filter(({ answer }) => answer !== null), { question: entryQuestion.question, answer: null }]
    : turns;
  const failedQuestion = turns.at(-1)?.answer === null ? turns.at(-1).question : '';
  const savedAnswerSeen = (id) => turns.some((turn) => turn.questionId === id && turn.how === profile.how);
  const sendSelectedQuestion = useEffectEvent((id) => {
    showSavedAnswer(id, true);
    navigate(location.pathname + location.search, { replace: true, state: null });
  });

  useEffect(() => () => activeRequest.current?.abort(), []);
  useEffect(() => {
    if (focusComposer) composer.current?.focus();
    if (!suggestionsReady || typeof selectedQuestionId !== 'string') return;
    const timer = window.setTimeout(() => sendSelectedQuestion(selectedQuestionId), 0);
    return () => window.clearTimeout(timer);
  }, [focusComposer, selectedQuestionId, suggestionsReady]);
  useEffect(() => {
    if (turns.length || answerPending) viewport.current.scrollTop = viewport.current.scrollHeight;
  }, [turns, answerPending, error]);

  function saveTurns(updated) {
    inMemoryHistory.set(storageKey, updated);
    setTurns(updated);
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(updated));
    } catch {
      // Keep the conversation in memory when storage is unavailable.
    }
  }

  function showSavedAnswer(questionId, fromDocent = false) {
    if (activeRequest.current || (!fromDocent && savedAnswerSeen(questionId))) return;
    const saved = suggestedQuestions.find((item) => item.question_id === questionId);
    if (!saved?.answer) return;
    void send(saved.question, false, { answer: saved.answer, questionId, how: profile.how });
  }

  async function send(question, retry = false, saved = null) {
    if (!question || activeRequest.current) return;
    const controller = new AbortController();
    const started = performance.now();
    activeRequest.current = controller;
    const previous = retry ? turns.slice(0, -1) : turns.filter(({ answer }) => answer !== null);
    const waiting = [...previous, { question, answer: null }];
    if (saved) setTurns(waiting);
    else saveTurns(waiting);
    if (!retry && !saved) setDraft('');
    setError('');
    setPending(true);
    try {
      const history = previous.slice(-6).map(({ question, answer }) => ({ question, answer }));
      const result = saved ?? await askArtworkQuestion(exhibition.id, artworkId, question, history, controller.signal);
      await waitForAnswer(started, controller.signal);
      if (controller.signal.aborted) return;
      saveTurns([...previous, saved ? { question, ...saved } : { question, answer: result.answer }]);
      if (!saved && import.meta.env.DEV) {
        console.debug('[Visitor questions]', {
          artworkId, answerStatus: result.answer_status,
          retrievedUnitIds: result.retrieved_unit_ids, usedUnitIds: result.used_unit_ids,
        });
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        if (failure.name === 'TimeoutError') setError('답변 생성 시간이 초과되었어요.');
        else if (failure instanceof TypeError) setError('도슨트 서버에 연결할 수 없어요.');
        else setError(failure.message);
      }
    } finally {
      activeRequest.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  const remainingQuestions = suggestedQuestions.filter(({ question_id }) => !savedAnswerSeen(question_id));
  const suggestions = remainingQuestions.length > 0 && <section
    className="visitor-chat-suggestions visitor-question-options" aria-label="추천 질문">
    {remainingQuestions.map(({ question, question_id }) => <button className="visitor-question-option" type="button" key={question_id}
      disabled={answerPending} onClick={() => showSavedAnswer(question_id)}>
      {question}<span aria-hidden="true">↗</span>
    </button>)}
  </section>;
  return <div className="visitor-chat" aria-label={name + ' 질문하기'}>
    <VisitorHeader back={visitorUrl(exhibition.id, artworkId)} backLabel="작품 감상으로 돌아가기"
      title={exhibition.name} lined />
    <div className="visitor-chat-viewport" ref={viewport}>
      <div className="visitor-chat-artwork">
        <div className="visitor-poster visitor-chat-thumbnail">
          {artworkImage(data) && <img src={artworkImage(data)} alt="" />}
        </div>
        <div><h1>{name}</h1><p>{[data.year, data.artist].filter(Boolean).join(' · ')}</p></div>
      </div>
      <div className="visitor-chat-messages" role="log" aria-label="작품 대화 내역">
        {visibleTurns.map(({ question, answer }, index) => <div className="visitor-chat-turn" key={index}>
          <p className="visitor-chat-bubble visitor-chat-question" aria-label={'관람객: ' + question}>{question}</p>
          {answer && <p className="visitor-chat-bubble visitor-chat-answer" aria-label={'AI 도슨트: ' + answer}>{answer}</p>}
          {!answer && answerPending && index === visibleTurns.length - 1 &&
            <div className="visitor-chat-bubble visitor-chat-answer visitor-chat-pending" role="status" aria-label="답변을 만드는 중이에요">
              <LoadingDots />
            </div>}
        </div>)}
        {!answerPending && failedQuestion && <div className="visitor-chat-error">
          <p role="alert">{error || '이 질문의 답변을 받지 못했어요.'}</p>
          <button className="visitor-button" type="button" onClick={() => send(failedQuestion, true)}>다시 시도</button>
        </div>}
      </div>
      {!!turns.length && !answerPending && suggestions}
      {nextArtwork && !!turns.length && !answerPending && !failedQuestion && <div className="visitor-chat-navigation">
        <Link className="visitor-button" to={visitorUrl(exhibition.id, nextArtwork.id)}>다음 작품</Link>
      </div>}
    </div>
    {!turns.length && !selectedQuestionId && suggestions}
    <form className="visitor-chat-composer" onSubmit={(event) => {
      event.preventDefault();
      if (!composing.current && !answerPending) send(draft.trim());
    }}>
      <input ref={composer} aria-label={name + '에 대한 질문'} placeholder="텍스트를 입력하세요" autoComplete="off"
        maxLength={1000} value={draft} onChange={(event) => setDraft(event.target.value)}
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={() => { composing.current = false; }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (composing.current || event.nativeEvent.isComposing || event.keyCode === 229)) {
            event.preventDefault();
          }
        }} />
      <button type="submit" aria-label="질문 전송" disabled={answerPending || !draft.trim()}><img src={chatSubmit} alt="" /></button>
    </form>
  </div>;
}
