# müze. 연구용 설문

기존 관람객·관리자 앱과 별도로 실행하는 연구용 FastAPI 웹입니다. 참여자는 동의, 개인화 질문, 설명 A/B 감상과 동일한 7점 평가, 최종 비교, 제출을 순서대로 진행합니다. 개인화 문구는 관람객 앱의 원본 모듈을 그대로 사용합니다. 평가와 동의 문구는 [content.js](public/ui/content.js)에 있습니다.

## 로컬 실행

저장소 루트에서 기존 백엔드와 동일한 Python 환경과 Node.js를 사용합니다.

~~~powershell
python survey/dataset.py "$env:USERPROFILE/Downloads/survey_v3_2_candidate.zip" --output survey/.local/candidate.json
npm --prefix survey ci
node survey/mock.mjs
~~~

데이터셋 생성 및 DB 등록은 ZIP에서 기본 도슨트와 작품 지식을 읽고, Non-context 본문은 `survey/data/muze_non_context_final.json`에서 읽습니다. 로컬 데이터셋 재생성 후에는 모의 DB 프로세스를 재시작합니다.

별도 터미널에서 실행합니다.

~~~powershell
python -m survey.dev --mock
~~~

http://127.0.0.1:8177/ 에서 전체 참여 흐름을 확인합니다. 모의 DB는 종료하면 사라집니다. 기존 서비스의 커밋된 엔진을 사용하면서 Gemini HTTP 요청은 모의 응답으로만 처리합니다. 로컬 모의 생성 실패를 재현하려면 CONTEXT에 MOCK_FAIL을 입력합니다.

안내 문구는 public/ui/content.js에서 수정합니다. JS 문자열의 \n은 줄바꿈, \n\n은 새 문단입니다. 로컬에서는 저장 후 브라우저를 새로고침하면 적용됩니다. 캐시가 남아 있으면 Ctrl+Shift+R로 다시 불러옵니다. Python 코드 변경은 웹 서버를 재시작하고, SQL 변경은 새 모의 DB를 실행하거나 연결된 설문 DB에서 마이그레이션을 적용합니다.

격리된 Windows Python을 사용할 경우 아래와 같이 실행합니다.

~~~powershell
.venv/python/python.exe -B -c "import os,sys,runpy; sys.path.insert(0,os.getcwd()); runpy.run_module('survey.dev',run_name='__main__')" --mock
~~~

## 신규 Supabase 설정

1. 새 설문 전용 프로젝트의 SQL Editor에서 [001_study.sql](sql/001_study.sql), [002_supabase_permissions.sql](sql/002_supabase_permissions.sql), [003_disclosure.sql](sql/003_disclosure.sql), [004_research_export.sql](sql/004_research_export.sql)을 순서대로 한 번씩 실행합니다.
2. `survey/.env.local`의 URL과 키가 SQL을 적용한 새 프로젝트의 것인지 확인합니다. 로컬 서버, 데이터 등록, 검증 스크립트는 이 파일을 읽습니다. Vercel은 별도로 서버 환경변수를 설정합니다.
3. 원본 ZIP을 검증하고 같은 버전으로 멱등 등록합니다.

~~~powershell
python -m survey.research import "$env:USERPROFILE/Downloads/survey_v3_2_candidate.zip"
~~~

4. 새 DB의 SQL Editor에서 아래 두 행을 생성합니다. 운영 행의 버전 식별자는 확정된 연구 문서와 맞춥니다. 이 SQL은 테스트만 열어 둡니다.

~~~sql
insert into public.study_settings
  (version, questionnaire_version, consent_version, ai_consent_version, dataset_version,
   active, is_test, ttl, daily_generation_limit, allow_live)
values
  ('study-1-test', '1', '1', '1', '10.0-survey-final',
   true, true, interval '24 hours', 100, false),
  ('study-1', '1', '1', '1', '10.0-survey-final',
   false, false, interval '24 hours', 100, false);
~~~

| 환경변수 | 용도 |
| --- | --- |
| SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY | 새 설문 전용 DB 및 서버 접근 키 |
| SUPABASE_ANON_KEY | 직접 접근 차단 검증용. Vercel 앱에는 필요하지 않습니다. |
| SURVEY_GEMINI_DOCENT_MODEL | 기본값은 gemini-3.1-flash-lite입니다. |
| SURVEY_GEMINI_API_KEY | 설문 실시간 생성용 서버 자격 |
| SURVEY_TEST_MODE | 기본값과 로컬 서버는 true입니다. 모집 시 Vercel 운영 환경에만 false를 지정합니다. |

5. 별도 터미널에서 `python -m survey.dev`를 실행하고, 저장소 루트에서 `python -m survey.tests.verify_supabase study-1-test`를 실행합니다. 검증은 새 DB에 합성 테스트 응답 한 건을 남깁니다. 내장 Windows Python만 사용할 때는 아래처럼 모듈명과 인자를 전달합니다.

~~~powershell
.venv/python/python.exe -B -c "import os,sys,runpy; sys.path.insert(0,os.getcwd()); runpy.run_module(sys.argv.pop(1),run_name='__main__')" survey.research import "$env:USERPROFILE/Downloads/survey_v3_2_candidate.zip"
.venv/python/python.exe -B -c "import os,sys,runpy; sys.path.insert(0,os.getcwd()); runpy.run_module(sys.argv.pop(1),run_name='__main__')" survey.dev
.venv/python/python.exe -B -c "import os,sys,runpy; sys.path.insert(0,os.getcwd()); runpy.run_module(sys.argv.pop(1),run_name='__main__')" survey.tests.verify_supabase study-1-test
~~~

6. CONTEXT 경로는 로컬 파일에 `SURVEY_GEMINI_API_KEY`를 추가하고 새 DB에서 `update public.study_settings set allow_live = true where version = 'study-1-test' and is_test;`를 실행한 뒤 검증합니다. 서버를 재시작하고 검증 명령에 `--live`를 붙이면 합성 CONTEXT가 Gemini에 전달됩니다.
7. 검증 후 아래 독립 패키지 절차로 Vercel을 테스트합니다. 운영에는 `SURVEY_TEST_MODE=false`를 지정하고 새 DB에서 `update public.study_settings set active = true, allow_live = true where version = 'study-1' and not is_test;`로 모집을 엽니다. CONTEXT 운영에는 Gemini 키와 실제 생성 검증이 필요합니다.

RLS를 활성화하고 설문 RPC 권한을 service_role에 제한합니다. 참여자는 무작위 256비트 세션 자격으로 자기 진행 상태만 조회합니다. 선택적 CONTEXT 원문은 영구 저장하지 않습니다. 같은 내용으로 재시도하는지 확인하는 HMAC은 저장되며 내보내기에서는 제외합니다. 실제 제공 본문과 비교 이유에는 열람 및 보관 절차가 필요합니다.

## 배정 및 생성

같은 실험 버전에서 완료·유효 진행 세션을 조건별로 세고, 최솟값에 동률인 조건을 무작위 선택합니다. PostgreSQL 트랜잭션 advisory lock과 세션 row lock을 적용합니다. 만료·테스트 응답은 실제 배정 집계에서 제외합니다. 기존 조건은 만료 후 재개해도 유지됩니다. 최종 제출을 반복해도 기존 응답은 유지됩니다.

고정 데이터는 등록 시 본문을 그대로 보존하며 세션에 사용 버전과 제시 본문을 저장합니다. 실시간 생성은 세션당 동시에 하나, 최초 한 번과 명시적 재시도 한 번까지 실행합니다. 연구 버전별 일일 한도도 트랜잭션으로 적용합니다. 실패는 별도로 기록하며 고정본을 대신 제시하지 않습니다.

설문은 커밋된 생성 엔진과 함께 패키징되는 v11 프롬프트 두 파일과 연구 지식 스냅샷을 사용합니다. 설문 DB에는 실제 모델, 두 프롬프트 버전, 구조화 출력 설정, 지식 자료 버전을 기록합니다. CONTEXT 생성 성공 표시는 입력이 모델에 전달되고 생성이 성공했다는 의미입니다. 실제 내용에 반영된 정도는 별도 검토 대상입니다.

## 검증한 데이터와 작품

일반 2개, 작품별 개인화 32개, 총 64개 조합을 검증했습니다. Basic 454~554자, Advanced 754~964자, 개인화 본문당 3~5문단입니다. 제공된 본문과 근거 후보를 수정하지 않았습니다. 첨부 보고서에서 수정분 근거 재선정과 사실 전수 검증은 미완료입니다. 침실 자료의 시카고 소장 1889년작 언급은 두 번째 판본과의 비교이며, 화면과 연구 지식 스냅샷의 기준은 1888년 첫 번째 판본입니다.

- 아를의 침실은 Van Gogh Museum 소장번호 s0047V1962의 1888년 첫 번째 판본입니다. [공식 소장 기록](https://www.vangoghmuseum.nl/en/collection/s0047V1962) · [제시 이미지 출처](https://commons.wikimedia.org/wiki/File:De_slaapkamer_-_s0047V1962_-_Van_Gogh_Museum.jpg)
- 별이 빛나는 밤은 MoMA 소장번호 472.1941의 1889년작입니다. [공식 소장 기록 및 이미지 출처](https://www.moma.org/collection/works/79802)

## 연구자 내보내기

SQL Editor에서 `select * from public.study_responses_csv where study_version = 'study-1' and not is_test and completed order by started_at;`를 실행하고 결과를 CSV로 내보낼 수 있습니다. A/B 열은 표시 순서입니다. 참여자 UUID는 한 세션에만 연결되므로 브라우저가 바뀌어 새 세션을 시작하면 별개의 익명 참여로 기록됩니다. CONTEXT 원문은 연구 DB와 브라우저 영구 저장에서 제외합니다. 새로고침 후 생성 재시도가 필요하면 같은 내용을 다시 입력합니다. 표시된 생성 본문과 비교 이유에는 참여자가 작성한 정보가 들어갈 수 있으므로 연구자 접근으로 제한합니다.

~~~powershell
python -m survey.research export study-1 --output survey/.local/study-1.json
python -m survey.research export local-test --test
~~~

출력 경로를 생략하면 조건별 완료·진행·만료·전체 집계만 표시합니다. 파일 출력은 배정, 제시 본문, A/B 평가, 선택한 실제 작품과 유형, 생성 이력과 단계별 시각을 포함합니다. 유형 공개 시점은 disclosed_at, 서비스 이용의도는 service_use_intention으로 내보냅니다. 기존에 저장된 설명별 INT1과 완료 응답은 보존됩니다. EQUAL은 작품·유형이 null입니다. 출력 파일을 일반 저장소나 공유 폴더에 두지 않습니다.

## 테스트와 독립 배포

~~~powershell
npm --prefix survey test
$env:SURVEY_HTTP_TEST='1'
npm --prefix survey test
python -m unittest discover -s survey/tests -p "test_*.py"
python survey/package_vercel.py survey/.local/vercel-bundle
~~~

HTTP 테스트에는 두 로컬 서버가 필요합니다. PGlite 테스트는 실제 SQL을 실행하며, PostgreSQL 다중 연결에서의 잠금 검증은 신규 프로젝트 연결 후 수행해야 합니다.

패키징 스크립트는 새 디렉터리에 커밋된 공통 백엔드와 설문 코드·애셋만 복사합니다. 승인 후 패키지 디렉터리를 연구용 Vercel 프로젝트에 연결하고 환경변수를 설정한 뒤 배포합니다.

모집 전 보관 기간, 삭제 요청 경로, 접근 권한, 연구 연락처, 외부 AI 데이터 처리 조건, 이미지 공개 이용 조건과 인용 표시를 확정해야 합니다. 신규 Supabase에서 RLS와 다중 연결을 검증하고, 후보 본문과 연구 지식의 사실·근거를 검토한 뒤 모집을 엽니다. 고정본과 실시간 생성의 조건 차이와 설명 분량은 분석 계획에 반영합니다.
