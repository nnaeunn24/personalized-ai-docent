import { useEffect, useState } from 'react';
import { questions } from '../visitor/visitorProfile';

const [why, what, how] = questions;
const combinations = why.options.flatMap(([w]) => what.options.flatMap(([t]) =>
  how.options.map(([h]) => ({ why: w, what: t, how: h }))));
const keyFor = (profile) => [profile.why, profile.what, profile.how].join('/');
const blankSource = { title: '', url: '', locator: '', excerpt: '' };
const claims = {
  fact: '사실', observation: '화면 관찰', artist_record: '작가 기록', artist_intention: '작가 의도',
  technical_analysis: '기술 분석', interpretation: '해석',
};
const scopes = { current: '현재 상태', creation: '제작 당시', edition: '해당 판본', general: '일반' };

function UnitMetadata({ unit, metadata, sources, save, disabled }) {
  const [value, setValue] = useState({
    categories: metadata?.categories || [], claim_type: claims[metadata?.claim_type] ? metadata.claim_type : 'fact',
    scope: metadata?.scope || 'general', anchor: metadata?.anchor || '', source_id: metadata?.source_id || null,
    source_quote: metadata?.source_quote || '',
  });
  const field = (key, next) => setValue((old) => ({ ...old, [key]: next }));
  return <form className="admin-stack" onSubmit={(event) => { event.preventDefault(); save(value); }}>
    <p>{unit.content}</p>
    <fieldset><legend>추가 WHAT 분류</legend>
      {what.options.filter(([key]) => key !== unit.category).map(([key]) => <label key={key}>
        <input type="checkbox" checked={value.categories.includes(key)} onChange={(event) => field(
          'categories', event.target.checked ? [...value.categories, key] : value.categories.filter((item) => item !== key),
        )} />{key}
      </label>)}
    </fieldset>
    <label>주장 유형 <select value={value.claim_type} onChange={(event) => field('claim_type', event.target.value)}>
      {Object.entries(claims).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select></label>
    <label>시점·판본 <select value={value.scope} onChange={(event) => field('scope', event.target.value)}>
      {Object.entries(scopes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select></label>
    <label>화면 단서 <input maxLength={250} value={value.anchor}
      onChange={(event) => field('anchor', event.target.value)} /></label>
    <label>출처 <select value={value.source_id || ''} onChange={(event) => field('source_id', event.target.value || null)}>
      <option value="">기존 원문 또는 미확인</option>
      {sources.map((source) => <option key={source.id} value={source.id}>{source.title}</option>)}
    </select></label>
    <label>원문 인용 <textarea maxLength={2000} value={value.source_quote}
      onChange={(event) => field('source_quote', event.target.value)} /></label>
    <button className="admin-button secondary" disabled={disabled}>Unit 지식 저장</button>
  </form>;
}

export default function HybridKnowledge({ artworkId, call, tab }) {
  const [data, setData] = useState(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [source, setSource] = useState(blankSource);
  const [sourceId, setSourceId] = useState(null);
  const [selectedUnit, setSelectedUnit] = useState('');
  const [selected, setSelected] = useState(keyFor(combinations[0]));
  const [approval, setApproval] = useState(false);
  const [revisions, setRevisions] = useState({});

  useEffect(() => {
    let active = true;
    call('hybrid', artworkId).then((result) => {
      if (!active) return;
      setData(result);
      setApproval(result.approved_only);
    }).catch((error) => { if (active) setMessage(error.message); });
    return () => { active = false; };
  }, [artworkId, call]);

  async function run(operation) {
    setBusy(true);
    setMessage('');
    try {
      await operation();
      setData(await call('hybrid', artworkId));
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  function action(path, method, body) {
    return call('hybrid', artworkId, path, method, body);
  }

  function generate(list, regenerate = false) {
    return run(async () => {
      const failures = [];
      for (const [index, profile] of list.entries()) {
        const key = keyFor(profile);
        setMessage(`생성 확인 중 (${index + 1}/${list.length}) ${key}`);
        try {
          const row = await action('/generate' + (regenerate ? '?regenerate=true' : ''), 'POST', profile);
          setRevisions((old) => ({ ...old, [key]: row }));
        } catch (error) {
          failures.push(`${key} · ${error.message}`);
          if (error.status === 429 || error.status === 503) break;
        }
      }
      setMessage(failures.length ? failures.join('\n') : '생성 확인이 완료되었습니다.');
    });
  }

  if (!data) return <div className="admin-card" role={message ? 'alert' : 'status'}>
    {message || '작품 지식을 불러오는 중입니다…'}
  </div>;
  const unit = data.units.find(({ id }) => id === selectedUnit);
  const metadata = data.metadata.find(({ unit_id }) => unit_id === selectedUnit);
  const currentRevisions = data.revisions.filter(({ policy }) => policy === data.current_policy);
  const matching = currentRevisions.filter(({ profile }) => profile === selected);
  const cachedPreview = revisions[selected];
  const preview = (cachedPreview?.policy === data.current_policy ? cachedPreview : null)
    || matching.find(({ review }) => review === 'admin_approved') || matching[0]
    || data.revisions.find(({ profile, review }) => profile === selected && review === 'admin_approved')
    || data.revisions.find(({ profile }) => profile === selected);
  const previousPrompt = preview && preview.policy !== data.current_policy;
  const chosenProfile = combinations.find((profile) => keyFor(profile) === selected);

  return <section className="admin-card admin-stack">
    <h2>{tab === 'docents' ? '개인화 도슨트' : '작품 지식과 관계'}</h2>
    <p>{data.ready ? '현재 작품 지식이 게시되었습니다.' : '게시된 지식이 없거나 자료가 변경되었습니다.'}</p>
    {message && <p role="status" style={{ whiteSpace: 'pre-wrap' }}>{message}</p>}
    <fieldset disabled={busy}>
      {tab === 'knowledge' ? <>
        <h3>출처</h3>
        <form className="admin-stack" onSubmit={(event) => {
          event.preventDefault();
          run(async () => {
            await action(sourceId ? '/sources/' + sourceId : '/sources', sourceId ? 'PUT' : 'POST', source);
            setSource(blankSource);
            setSourceId(null);
          });
        }}>
          {Object.entries({ title: '출처명', url: '출처 URL', locator: '페이지 또는 행', excerpt: '출처 원문' })
            .map(([key, label]) => <label key={key}>{label} {key === 'excerpt'
              ? <textarea required maxLength={30000} value={source[key]} onChange={(event) =>
                setSource({ ...source, [key]: event.target.value })} />
              : <input required={key === 'title'} value={source[key]} onChange={(event) =>
                setSource({ ...source, [key]: event.target.value })} />}</label>)}
          <button className="admin-button">{sourceId ? '출처 수정 저장' : '출처 추가'}</button>
          {sourceId && <button type="button" className="admin-button secondary" onClick={() => {
            setSource(blankSource); setSourceId(null);
          }}>수정 취소</button>}
        </form>
        <ul>{data.sources.map((item) => <li key={item.id}>
          {item.title} {item.locator} <button className="admin-button secondary" onClick={() =>
            run(async () => setMessage(`추가 Unit ${await action('/sources/' + item.id + '/extract', 'POST')}개`))}>
            Unit 추출</button>
          <button className="admin-button secondary" onClick={() => {
            setSource({ title: item.title, url: item.url, locator: item.locator, excerpt: item.excerpt });
            setSourceId(item.id);
          }}>출처 수정</button>
        </li>)}</ul>
        <h3>Content Unit 지식</h3>
        <button className="admin-button secondary" onClick={() => run(async () => {
          const result = await action('/annotations/generate', 'POST');
          setMessage(`자동 분류 후보 ${result.saved}개를 저장했습니다.`);
        })}>미분류 초안 보강 (최대 12개)</button>
        <label>Unit 선택 <select value={selectedUnit} onChange={(event) => setSelectedUnit(event.target.value)}>
          <option value="">선택</option>
          {data.units.map((item) => <option key={item.id} value={item.id}>
            #{item.number} {item.status} · {item.content.slice(0, 45)}
          </option>)}
        </select></label>
        {unit && <UnitMetadata key={JSON.stringify([unit.id, metadata])} unit={unit} metadata={metadata}
          sources={data.sources} disabled={busy} save={(value) => run(() => action('/units/' + unit.id, 'PUT', value))} />}
        <h3>Semantic Relation</h3>
        <button className="admin-button secondary" onClick={() => run(() => action('/relations/generate', 'POST'))}>
          검수된 Unit으로 관계 후보 생성</button>
        <ul>{data.relations.map((item) => <li key={item.id}>
          <details><summary>{item.kind} · {item.explanation} · {item.approved ? '승인됨' : '검수 대기'}</summary>
            <p>{item.source_content} → {item.target_content}</p><blockquote>{item.evidence}</blockquote>
            <button className="admin-button secondary" onClick={() => run(() =>
              action('/relations/' + item.id, 'PATCH', { approved_only: !item.approved }))}>
              {item.approved ? '승인 해제' : '승인'}</button>
            <button className="admin-button secondary" onClick={() => run(() =>
              action('/relations/' + item.id, 'DELETE'))}>관계 삭제</button>
          </details>
        </li>)}</ul>
        <label><input type="checkbox" checked={approval} onChange={(event) => setApproval(event.target.checked)} />
          관람자에게 관리자 승인본만 제공</label>
        <button className="admin-button" onClick={() => run(async () => {
          await action('/publish', 'POST', { approved_only: approval });
          setRevisions({});
        })}>게시된 Unit과 승인 관계를 지식 버전으로 게시</button>
      </> : <>
        <label>프로필 <select value={selected} onChange={(event) => setSelected(event.target.value)}>
          {combinations.map((profile) => {
            const key = keyFor(profile);
            const row = currentRevisions.find((item) => item.profile === key && item.review === 'admin_approved')
              || currentRevisions.find((item) => item.profile === key);
            const job = data.jobs.find((item) => item.profile === key);
            const state = row?.review === 'admin_approved' ? '관리자 승인' : row ? '자동 검증'
              : job?.state === 'running' ? '생성 중' : job?.state === 'failed' ? '생성 실패' : '미생성';
            return <option key={key} value={key}>{key} · {state}</option>;
          })}
        </select></label>
        <p>활성 프롬프트로 저장된 조합 {new Set(currentRevisions.map(({ profile }) => profile)).size}/32</p>
        <button className="admin-button" disabled={!data.ready} onClick={() => generate([chosenProfile])}>선택 조합 생성</button>
        <button className="admin-button secondary" disabled={!data.ready || !preview}
          onClick={() => generate([chosenProfile], true)}>선택 조합 재생성</button>
        <button className="admin-button secondary" disabled={!data.ready} onClick={() => {
          if (window.confirm('누락 조합을 생성합니다. 최대 32개 조합에 대해 모델을 호출할 수 있습니다.')) generate(combinations);
        }}>전체 조합 채우기</button>
        {preview && <article className="admin-stack">
          <h3>프로필 미리보기</h3><p>{preview.review === 'admin_approved' ? '관리자 승인' : '자동 검증'}</p>
          {previousPrompt && <p>이전 프롬프트로 생성된 해설입니다.</p>}
          <p style={{ whiteSpace: 'pre-wrap' }}>{preview.result.text}</p>
          <details><summary>문단별 근거</summary>
            {preview.result.evidence.flatMap((part, index) => part.evidence.map((citation) =>
              <blockquote key={`${index}-${citation.unit_id}-${citation.quote}`}>{citation.quote}</blockquote>))}
          </details>
          {['admin_approved', 'rejected'].map((review) => <button className="admin-button secondary" key={review}
            disabled={!data.ready || previousPrompt} onClick={() => run(async () => {
              await action('/revisions/' + preview.id, 'PATCH', { review });
              setRevisions({});
            })}>{review === 'admin_approved' ? '관리자 승인' : '반려'}</button>)}
        </article>}
      </>}
    </fieldset>
  </section>;
}
