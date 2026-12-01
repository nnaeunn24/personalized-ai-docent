# Docent 관리자 API와 Supabase 설정

관리자 React 화면은 `/admin`에서 FastAPI에 연결됩니다. `/admin/preview`는 독립된 로컬 미리보기입니다. FastAPI 호출과 화면별 데이터 변환은 [React API 모듈](../frontend/src/pages/admin/adminApi.js)에 있습니다.

## 최종 개인화 도슨트 적용

1. 기존 서비스 DB의 01~14 적용 상태를 확인하고 별도 테스트 프로젝트에 [15_hybrid_docents.sql](sql/15_hybrid_docents.sql)을 적용합니다. 기존 환경 업그레이드에는 초기화 SQL을 사용하지 않습니다.
2. 이 트랜잭션은 작품 출처·Unit 보강·관계·지식 버전·기본 해설 작업과 리비전 테이블을 추가하고 추천 질문 공개 RPC를 갱신합니다. 기존 전시·작품·Unit·질문 행을 수정하지 않습니다. 검수만 완료된 질문과 게시되지 않은 Unit에 의존하는 질문은 공개 목록에서 제외됩니다.
3. FastAPI에 테스트 프로젝트의 `SUPABASE_URL`, 공개 키, 서버 전용 `HYBRID_SUPABASE_SERVICE_KEY`를 설정합니다. 서버 키는 Vite 환경변수에 넣지 않습니다. 관리자 작품 화면에서 출처와 Unit을 정리하고 관계 후보를 검수한 뒤, 게시된 Unit과 승인 관계를 지식 버전으로 게시합니다.
4. `HYBRID_DOCENT_ENABLED=true`로 FastAPI를 재시작합니다. 첫 지식 버전이 없는 작품은 이전 생성 경로를 사용합니다. 지식 버전이 있는 작품의 게시 근거가 바뀌면 새 버전을 게시할 때까지 생성 대기 상태가 됩니다.
5. 관리자에서 필요한 조합을 생성·검수하고 같은 프로필을 관람자 앱에서 두 번 열어 재사용을 확인합니다. 자동 검증본 제공을 허용한 작품은 누락 조합을 관람자 요청으로 채울 수 있습니다. CONTEXT가 작품에 연결되는 경우와 기본본 대체를 확인합니다. 호출 횟수·시간·토큰은 API 로그에서 확인합니다.

운영 적용 전에 기존 DB를 백업하고 질문 공개 범위의 변화 및 신규 작품 전체 흐름을 확인합니다. 이전 생성 경로로 전환하려면 하이브리드 플래그를 끄고 API를 재시작합니다. 추가 테이블과 기본본 이력은 보존되며 추천 질문 공개 조건은 SQL에서 별도로 관리합니다.

### Vercel 서비스 배포

- 서비스 프로젝트는 `muze-docent`와 `muze-docent-api`입니다. CLI로 배포할 때는 각 프로젝트의 Root Directory를 `.`으로 두고 각각 `frontend`, `backend`에서 실행합니다. Git 연동 배포 시 각 폴더를 Root Directory로 지정합니다. 프런트엔드의 `VITE_ADMIN_API_URL`과 `VITE_VISITOR_API_URL`에 동일한 API origin을 설정합니다.
- API 프로젝트에는 서비스 전용 `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `HYBRID_SUPABASE_SERVICE_KEY`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `VISITOR_IMAGE_BUCKET`을 서버 환경에 설정합니다. `APP_ENV=production`과 `VISITOR_DOCENT_DEBUG=false`를 사용하고 `CORS_ORIGINS`에 프런트엔드 origin의 JSON 배열을 설정합니다.
- 서비스 DB에 [17_artwork_visibility.sql](sql/17_artwork_visibility.sql)과 [18_unit_restructure.sql](sql/18_unit_restructure.sql)을 순서대로 적용하고 [읽기 전용 릴리스 확인 SQL](sql/verify_service_release.sql)을 실행합니다. 17번은 기존 작품의 공개 동작을 유지하고 새 작품을 비공개로 시작합니다. 18번은 분리·병합 결과를 검수 대기 Unit으로 저장하며 원본을 유지합니다. 원본 게시본을 교체할 때는 검수 화면에서 게시 해제를 관리합니다.
- [16_visitor_ai_budget.sql](sql/16_visitor_ai_budget.sql)을 적용한 DB에서 백엔드의 `VISITOR_AI_BUDGET_ENABLED=true`를 설정합니다. 기본 한도는 UTC 기준 전체 방문자 합계 분당 18단위, 일일 300단위입니다. 저장된 기본본 조회는 0, 신규 기본본은 2, 적응은 1, V2 생성은 3, 자유 질문은 2, 음성은 4단위입니다. 한도에 도달하면 429와 `Retry-After`를 반환하며 CONTEXT 적응에만 한도가 걸리면 기본본을 제공합니다.
- Supabase Auth URL Configuration에 프런트엔드 공개 origin의 `/admin/reset-password`를 추가합니다. 기존 로컬 리디렉션은 로컬 테스트가 끝날 때까지 유지합니다. 배포에서 관리자 로그인·비밀번호 복구, 관람자 직접 URL 진입, 승인본 재사용, 적응 대체 및 TTS를 확인합니다.

## 데이터 모델

| 테이블 | 용도 |
| --- | --- |
| `admin_users` | Supabase Auth 사용자 UUID와 관리자 표시 이름을 연결하는 허용 목록 |
| `exhibitions` | 전시명, 소개, 공개 여부, 서버 생성 전시 코드, 선택적 대표 이미지 경로 |
| `artworks` | 소속 전시, 작가 및 작품 정보, 원본 Description, 출처, 언어, 선택적 이미지 경로 |
| `content_units` | 소속 작품, 단위 번호, 본문, WHAT 카테고리, 검수 상태, 추출·분류 방식과 모델 |

관리자 화면 요구에 맞춰 단일 워크스페이스를 전제로 합니다. 등록된 관리자는 같은 전시 목록을 공유합니다. 작품은 전시 하나에 속하고, Unit은 작품 하나에 속합니다. 전시나 작품을 삭제하면 해당 하위 레코드도 삭제됩니다.

Unit은 `pending`으로 생성됩니다. 명시적으로 검수하면 `reviewed`가 되고, 작품별 게시 요청이 검수 완료 Unit을 `published`로 바꿉니다. 본문이나 카테고리를 변경하면 DB 트리거가 검수 대기로 돌립니다. 수동 등록은 추출·분류 방식이 `manual`이고 모델은 비어 있습니다. `automatic`에는 모델명이 필요합니다. 카테고리를 편집하면 분류 방식은 `manual`로 기록하고 추출 정보는 유지합니다. 전시 공개 여부와 Unit 게시 상태는 독립적입니다.

## Supabase 설정 순서

1. 대시보드에서 작업 대상 프로젝트와 프로젝트 URL을 확인합니다. 기존 DB 백업을 확보하고 복구 방법을 확인합니다. 가능하면 별도 테스트 프로젝트에서 설정 순서를 먼저 점검합니다. [Supabase 백업 문서](https://supabase.com/docs/guides/platform/backups)
2. 비어 있는 서비스 전용 DB에는 [01_create_schema.sql](sql/01_create_schema.sql)을 실행한 뒤 03~18을 순서대로 적용합니다. 기존 서비스 DB에는 적용 이력을 확인하고 누락된 추가 마이그레이션만 적용합니다. 00과 02는 삭제·초기화 스크립트입니다.
3. 대시보드에서 Authentication의 Email/Password 로그인을 활성화하고 관리자 계정을 생성합니다. 관리자 전용 프로젝트라면 공개 가입을 비활성화합니다. Auth 사용자의 UUID를 복사하고, 확인된 사용자를 아래 SQL로 관리자 허용 목록에 등록합니다. 기존 Auth 계정을 유지하거나 사용할 계정을 새로 만드는 것은 별도 결정입니다. 제공된 삭제 SQL은 `auth.users`나 Storage의 객체를 건드리지 않습니다. [Supabase 이메일·비밀번호 인증](https://supabase.com/docs/guides/auth/passwords)
4. 프로젝트의 Connect 또는 Settings → API Keys에서 Project URL과 **publishable key**를 확인합니다. Data API가 활성화되어 있고 `public`이 노출 스키마에 포함되어 있어야 합니다. FastAPI는 모든 관리자 요청에서 Supabase Auth의 사용자 정보와 `admin_users`를 검사합니다. 같은 사용자 토큰으로 Data API에 접근하고 RLS가 권한을 한 번 더 확인합니다. publishable key를 우선 사용합니다. `backend/.env`에 서버 전용 `SUPABASE_SECRET_KEY`만 설정된 경우에도 관리자 Data API 요청에는 검증된 사용자 JWT를 함께 전달합니다. [Supabase API 키](https://supabase.com/docs/guides/api/api-keys) · [Supabase Data API 보호](https://supabase.com/docs/guides/api/securing-your-api)
5. 아래 환경변수와 실행 명령으로 로컬 API를 실행합니다. `/health`는 FastAPI 프로세스만 확인합니다. 실제 연결은 `/docs`에서 로그인한 뒤 받은 access token으로 `GET /api/admin/me`와 목록을 요청해 확인합니다. 관리자에 등록하지 않은 정상 Auth 사용자는 403, 토큰이 없는 요청은 401을 받아야 합니다.

관리자 한 명을 등록하거나 기존 표시 이름을 수정하는 예입니다. 실제 Auth UUID와 표시 이름으로 바꿔서 사용합니다.

```sql
insert into public.admin_users (user_id, display_name)
values ('AUTH_USER_UUID', '관리자 표시 이름')
on conflict (user_id) do update set display_name = excluded.display_name;
```

## 로컬 실행

Python 3.11 이상을 준비합니다. 프로젝트 루트에서 다음 명령을 실행합니다.

```powershell
Set-Location backend
Copy-Item .env.example .env
py -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

`backend/.env`의 값을 설정합니다.

| 변수 | 값 |
| --- | --- |
| `SUPABASE_URL` | Project URL |
| `SUPABASE_PUBLISHABLE_KEY` | 프로젝트의 publishable key (우선 사용) |
| `SUPABASE_SECRET_KEY` | publishable key가 없을 때 사용하는 서버 전용 키 |
| `CORS_ORIGINS` | React 주소를 담은 JSON 배열. 기본값은 `localhost:5173`, `127.0.0.1:5173`의 HTTP 주소입니다. |

프론트엔드 환경변수는 `frontend/.env.example`을 `frontend/.env`로 복사한 뒤 설정합니다. `VITE_ADMIN_API_URL`에는 기본적으로 `http://127.0.0.1:8000`을 사용합니다. `VITE_` 변수는 브라우저에 노출됩니다. 설정 변경 후 Vite를 다시 시작합니다.

## 관리자 화면 확인

`frontend`에서 `npm.cmd run dev`를 실행하고 `http://localhost:5173/admin`을 엽니다. 관리자 계정으로 로그인한 뒤 전시와 작품을 등록합니다. 작품 정보에서 이미지와 출처를 관리하고 **저장 후 Unit 추출**을 실행할 수 있습니다. **Content Unit** 검수에서 수동 추가, 수정, 분리, 병합, 검수, 게시를 관리합니다.

## 관리자 비밀번호 재설정

1. Supabase Dashboard에서 **Authentication → URL Configuration**을 엽니다.
2. **Site URL**에 프론트엔드 기본 주소를 설정합니다. 로컬에서만 사용한다면 `http://localhost:5173`입니다. 배포 서비스가 있다면 배포 프론트엔드 주소를 Site URL로 유지합니다.
3. **Redirect URLs**에 `http://localhost:5173/admin/reset-password`를 추가합니다. 브라우저에서 `127.0.0.1`도 사용하면 `http://127.0.0.1:5173/admin/reset-password`도 추가합니다. 배포 환경에는 실제 프론트엔드 도메인의 같은 경로를 추가합니다. FastAPI의 `CORS_ORIGINS`에는 경로 없이 각각의 프론트엔드 origin을 넣습니다.
4. **Authentication → Email Templates → Reset Password**에서 기본 복구 링크인 `{{ .ConfirmationURL }}`을 사용합니다. 기존 링크의 주소는 바뀌지 않으므로 설정을 저장한 뒤 관리자 로그인 화면의 **비밀번호 찾기**에서 새 메일을 요청합니다.
5. 메일 링크를 열고 새 비밀번호를 저장합니다. 변경이 완료되면 관리자 로그인 화면에서 새 비밀번호로 로그인합니다.

[Supabase Redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls) · [Supabase 비밀번호 재설정](https://supabase.com/docs/guides/auth/passwords)

메일 발송을 요청한 브라우저의 같은 주소에서 링크를 열어 주세요. `localhost`와 `127.0.0.1`은 별도의 브라우저 주소입니다. 예전에 발송된 링크가 만료되었거나 다른 브라우저에서 열려 복구할 수 없으면 같은 주소에서 새 메일을 요청하세요.

## Gemini Content Unit 추출

1. Supabase SQL Editor에서 [03 추출용 마이그레이션](sql/03_artwork_unit_extraction.sql)이 적용된 상태에서 [04 추출 결과 검증 마이그레이션](sql/04_verify_artwork_unit_extraction.sql)을 한 번 실행합니다. 처음 설치한다면 03 → 04 순서로 실행합니다. 기존 작품과 Unit을 초기화하지 않습니다.
2. `backend/.env`에 `GEMINI_API_KEY`를 설정합니다. `GEMINI_MODEL` 기본값은 `gemini-3.5-flash-lite`입니다. `GEMINI_CLASSIFICATION_MODEL`을 비워 두면 같은 모델을 사용합니다. 설정 후 FastAPI를 다시 시작합니다.
3. 관리자 화면에서 작품 정보와 Description을 입력하고 **작품 등록**을 누릅니다. 이미 등록한 작품에서 다시 추출하려면 **저장 및 Unit 추출**을 누릅니다. 작품이 먼저 저장되고 Description이 Gemini로 전달됩니다. 검증된 결과를 검수 대기로 저장하면 작품별 Content Unit 검수로 이동합니다. 실패하면 작품 상세에서 **추출 재시도**를 사용할 수 있습니다.

작품에 저장된 Description 내용이 동일하면 완료된 추출을 다시 저장하지 않습니다. Description이 바뀐 경우 기존 Unit과 본문이 같은 항목은 건너뛰고 새 항목만 추가합니다. 검수·게시 상태는 기존 Unit에 그대로 남습니다. 저장된 Unit이 한 개도 확인되지 않는 이전 추출 기록은 재시도할 수 있습니다.

[Gemini 3.5 Flash-Lite 모델 문서](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite)

## 관리자 AI Settings

Supabase SQL Editor에서 기존 03과 04가 적용된 상태로 [05_admin_ai_settings.sql](sql/05_admin_ai_settings.sql)을 한 번 실행합니다. 이 마이그레이션은 프롬프트 버전, 활성 설정, 테스트·추출 기록과 근거 필드를 추가합니다. 기존 Unit과 검수 상태는 유지됩니다.

- 관리자 **AI Settings**에서 추출·분류 프롬프트를 각각 편집하고 새 버전으로 저장합니다. 이전 버전은 편집기에 불러와 테스트하거나 활성 버전으로 복원할 수 있습니다.
- 활성 버전이 누락된 경우 [14_recover_extraction_prompts.sql](sql/14_recover_extraction_prompts.sql)을 적용한 뒤 **AI Settings**에서 해당 카드의 기존 버전을 활성화합니다. 버전 기록이 없는 종류는 **프로젝트 기본 프롬프트 설정**으로 05번의 초기 원문을 v1으로 등록할 수 있습니다.
- 기존 작품의 Description을 불러오거나 직접 입력하고 **테스트 실행**을 누릅니다. 현재 편집기 내용을 사용하며 테스트 기록만 저장합니다. 이전 결과와 새 결과를 비교 목록에서 선택할 수 있습니다.
- 작품 정보의 **저장**은 기존 작품을 재추출하지 않습니다. 기존 작품의 **저장 및 Unit 추출**을 눌렀을 때만 활성 프롬프트로 재추출합니다. 새 Unit은 검수 대기로 추가되며 기존 Unit과 본문이 같으면 기존 행을 유지합니다.
- Gemini 설정은 기존 `GEMINI_MODEL`과 `GEMINI_CLASSIFICATION_MODEL`을 사용합니다. 추출 결과와 분류 결과를 별도로 기록하고 사용한 프롬프트와 모델을 함께 보관합니다.

## 관람객 공개 조회 및 개인화 도슨트

1. 대상 Supabase의 SQL Editor에서 [06_public_visitor_catalog.sql](sql/06_public_visitor_catalog.sql), [07_visitor_catalog_images.sql](sql/07_visitor_catalog_images.sql), [08_exhibition_artwork_order.sql](sql/08_exhibition_artwork_order.sql)을 순서대로 적용합니다. 이미 적용된 파일은 건너뜁니다. FastAPI의 공개 조회에는 `SUPABASE_PUBLISHABLE_KEY`를 사용합니다.
2. 백엔드와 프론트엔드를 실행합니다. 관람객과 관리자 API가 같은 FastAPI 서버에 있으면 기존 `VITE_ADMIN_API_URL`을 사용합니다. 관람객 API 주소가 별도라면 `VITE_VISITOR_API_URL`을 프론트엔드 환경에 설정하고 Vite를 재시작합니다.
3. 관리자 전시 상세에서 **전시 작품**의 화살표로 작품 순서를 조정하고 **순서 저장**을 누릅니다. 지정하지 않은 작품은 등록 순서대로 뒤에 표시됩니다. 전시를 공개하고 작품의 Unit을 검수 완료한 뒤 게시합니다.
4. 작품 정보의 **관람객 공개**를 설정한 뒤 로그인하지 않은 브라우저에서 `http://localhost:5173/visitor`를 엽니다. 전시 상세에서 작품을 직접 선택하거나 **전시 관람하기**로 첫 작품부터 시작할 수 있습니다. 프로필이 없는 경우 사전 질문을 거쳐 선택한 작품으로 이동합니다. **다음 작품**은 저장된 전시 순서를 따릅니다.
5. 전시를 다시 비공개로 바꿉니다. 관람객 화면을 새로고침하면 목록에서 전시가 사라지고 기존 상세 URL은 이용할 수 없다고 표시됩니다. 화면은 포커스 복귀와 15초 간격으로도 공개 상태를 확인합니다.

도슨트 생성 요청은 선택한 작품의 게시 Unit을 다시 조회합니다. 핵심 후보가 있고 중복 제거 후 후보가 둘 이상이면 Gemini에 근거 구성을 요청합니다. WHAT이 같은 Unit을 핵심으로 삼고, 그 핵심을 관찰·기법·배경 등으로 직접 설명하는 다른 카테고리의 Unit을 최대 2개 고릅니다. 백엔드는 후보 ID, 카테고리, 핵심과 보조의 연결, 전체 개수를 검증합니다. 근거 구성에 실패하면 단어 겹침 기준으로 선택합니다. 전체 상한은 `VISITOR_DOCENT_UNIT_LIMIT`으로 설정하며 기본값은 6입니다. 핵심 근거가 없으면 다른 게시 Unit을 최대 2개 전달하고, 요청 주제를 직접 설명할 자료가 제한적임을 밝히도록 지시합니다.

게시 Unit이 없거나 작품 ID가 `VISITOR_DOCENT_REVIEW_ARTWORK_IDS`에 포함되면 생성 없이 빈 응답을 반환합니다. 기본 검토 목록에는 작품 정보와 게시 Unit의 출처가 상충하는 〈인테리어〉가 포함됩니다. 검토 완료 후 JSON 배열 설정에서 해당 ID를 제외할 수 있습니다. [해설 작성 프롬프트](app/docent.py)는 선택된 근거를 받아 관찰, 설명, 선택 주제로 이어지는 도슨트를 생성합니다. 근거 구성까지 실행하면 Gemini 요청은 총 두 건입니다. `GEMINI_DOCENT_MODEL`이 비어 있으면 `GEMINI_MODEL`을 사용합니다.

개발 환경에서 `APP_ENV=development`와 `VISITOR_DOCENT_DEBUG=true`를 함께 설정하면 응답과 Vite 개발 서버 콘솔에 설문, 모델, 생성 텍스트, 선택 방식, 핵심·보조 후보와 연결 유형, 제외 사유, Gemini가 사용했다고 보고한 Unit ID, 문장 수 추정치, 글자 수, 근거 부족 여부가 표시됩니다. 서버는 보고된 ID가 해당 역할의 후보인지 검증합니다. 근거 부족은 핵심 근거 부재 또는 모델 판정으로 표시합니다. 기본 설정은 `APP_ENV=production`, `VISITOR_DOCENT_DEBUG=false`이며 운영과 테스트 환경에서는 디버그 값을 켜도 노출되지 않습니다.

`VISITOR_DOCENT_STRATEGY_ENABLED`의 기본값은 `true`입니다. 선택이 끝난 Core·Supporting Unit을 고정한 상태에서 필수 개념과 설명 전략을 계획해 해설 요청에 추가합니다. 브라우저는 CONTEXT 선택 코드만 보관합니다. 서버는 그 코드를 정해진 감상 관점으로 변환하므로 기존 클라이언트의 자유 입력도 Gemini에 그대로 전달되지 않습니다. CONTEXT와 연결할 작품 근거가 없거나 계획에 실패하면 확인 가능한 근거로 설명합니다.

전략 플래그와 디버그 설정을 함께 켜면 `debug.strategy_details`에 적용 상태, 필수 개념과 Core ID, 설명 전략과 Unit 참조, 그리고 생성 본문을 대조한 모델 평가가 표시됩니다. 서버는 계획의 인용 구절이 참조한 Unit 원문에 포함되는지 확인합니다. 평가는 개념별 반영 여부, 관찰 행동 실행 여부, 행동의 작품 근거 유무를 구분합니다. `assessment: null`은 평가를 받지 못했다는 뜻이고, 평가 내부의 `observation_action: null`은 필수 관찰 행동이 없었다는 뜻입니다. 전략 계획에는 Gemini 요청 1건이 추가되며, 본문 평가는 디버그에서만 1건을 추가합니다. 평가에 실패해도 응답을 자동 수정 생성하지 않습니다.

비교 실험 JSON의 문장별 근거를 점검하려면 `backend`에서 `python -m app.evaluate_docent ../docent-stability-comparison.json ../docent-sentence-audit.json`을 실행합니다. 이 명령은 기록된 답변과 선택 Unit을 동일 Gemini 모델에 보내 의미를 대조하고, 부분 근거·근거 없음·감상 안내와 미사용 Core를 구분합니다. 사용량 제한 등으로 일부 평가가 실패하면 같은 명령에 `--resume`을 붙여 입력이 동일한 성공 결과를 재사용할 수 있습니다. 모델의 평가는 별도 검토 자료이며 관람객 요청에서는 실행되지 않습니다.

### 전시·작품 이미지 저장소 설정

1. `SUPABASE_URL`이 가리키는 Supabase 프로젝트에서 **Storage → Buckets**를 엽니다. 기존 카탈로그 이미지가 있다면 그 버킷을 사용합니다. 새로 만드는 경우 `docent-catalog` 등의 이름으로 버킷을 생성하고 **Public bucket**을 켭니다. 허용 MIME 유형은 `image/jpeg`, `image/png`, `image/webp`이며 최대 파일 크기는 8 MB입니다.
2. **SQL Editor**에서 [07_visitor_catalog_images.sql](sql/07_visitor_catalog_images.sql)과 [09_admin_catalog_image_upload.sql](sql/09_admin_catalog_image_upload.sql)이 적용되었는지 확인합니다. 기존에 적용한 파일은 건너뛰고 [13_catalog_image_webp.sql](sql/13_catalog_image_webp.sql)을 실행합니다. 기존 작품 순서가 설정된 프로젝트에서는 07번을 다시 실행하면 08번의 공개 전시 조회 함수가 덮어써지므로 적용 상태를 먼저 확인합니다.
3. 각 팀원이 로컬 `backend/.env`에 `VISITOR_IMAGE_BUCKET=docent-catalog`를 추가합니다. 예시 값 대신 실제 버킷 이름을 사용하고, 같은 프로젝트의 기존 `SUPABASE_URL`과 `SUPABASE_PUBLISHABLE_KEY`를 그대로 사용합니다. 업로드는 로그인한 관리자의 권한으로 실행되므로 별도의 서비스 키가 필요하지 않습니다.
4. 로컬 백엔드를 재시작합니다. [관리자 화면](http://localhost:5173/admin)에서 전시 대표 이미지 또는 작품 이미지를 선택하고 저장합니다. 저장 성공 안내 후 Storage의 `docent-catalog/` 폴더와 DB의 `exhibitions.cover_object_key` 또는 `artworks.image_object_key`를 확인할 수 있습니다. 공개 전시와 작품은 [관람객 화면](http://localhost:5173/visitor)에서도 같은 파일을 불러옵니다.

DB에는 버킷 안의 객체 경로를 저장합니다. 버킷 이름을 공유 설정에서 바꾸면 기존 경로도 그 버킷에서 찾으므로, 기존 파일이 있는 팀 프로젝트는 버킷 이름을 유지하세요. Public 버킷의 파일은 URL을 아는 사람이 읽을 수 있습니다.

## 후속 질문과 저장 답변

기존 Supabase 프로젝트에 [10_followup_questions.sql](sql/10_followup_questions.sql)을 한 번 적용합니다. 이 마이그레이션은 기존 작품, Unit 및 프롬프트를 보존하며, AI Settings의 05 마이그레이션이 적용되어 있어야 합니다.

[11_visitor_reviewed_followups.sql](sql/11_visitor_reviewed_followups.sql)을 적용하면 공개 전시에서 검수 완료 질문도 조회할 수 있습니다. 두 HOW 답변과 유효한 검수 완료 또는 게시 Unit이 필요하며, 재검수 대상은 제외됩니다. 관리자 페이지의 게시 동작은 그대로 사용할 수 있습니다.

[12_exhibition_workspace.sql](sql/12_exhibition_workspace.sql)은 작품별 검수·게시, 필수 Unit 지정, 전시 목록의 소개 조회를 추가합니다. 11번까지 적용한 프로젝트에서 이 파일을 실행하면 기존 전시와 작품, Unit과 후속 질문이 유지됩니다.

1. 로컬 API와 프론트엔드를 실행한 뒤 `/admin`에 로그인합니다. 작품의 마지막 검수 대기 Unit을 검수하면 서버가 백그라운드에서 질문과 두 HOW 답변을 생성합니다. 작품 상세의 **Follow-up Questions**에서 새로고침하거나 **질문 및 답변 생성**으로 수동 실행할 수 있습니다.
2. 질문과 근거 Unit, Basic/Advanced 답변을 검수합니다. 질문을 게시하기 전에 연결된 Unit을 게시합니다. 답변이 모두 있고 근거 Unit이 유효한 질문만 검수 및 게시할 수 있습니다. 질문을 편집하거나 근거 Unit을 편집·삭제하면 다시 검수합니다.
3. 공개 전시의 `/visitor`에서 설문을 진행한 뒤 작품 화면이나 채팅의 추천 질문을 선택합니다. 기존 WHAT 순위를 적용한 질문 중 최대 3개를 보여 주고, 선택한 HOW 답변은 저장된 데이터에서 즉시 표시합니다. 브라우저 Network에서 `GET …/suggested-questions?how=…`는 목록을 읽으며, 추천 질문 클릭 자체는 요청을 보내지 않습니다. 직접 입력한 질문만 기존 `POST …/questions`를 호출합니다.
4. **AI Settings**에서 후속 질문 프롬프트의 버전을 편집·복원하고 실제 작품의 검수된 Unit을 선택해 테스트할 수 있습니다. 테스트 결과는 화면에 표시되며 작품 질문 풀에 저장되지 않습니다.

질문 풀은 `followup_questions`에 저장합니다. 관리 API는 `/api/admin/artworks/{artwork_id}/followups` 아래의 조회·편집·생성·검수·삭제, `/api/admin/followups`의 대시보드 집계 조회, `/api/admin/ai/followup-tests`의 프롬프트 테스트를 제공합니다. 이전 추천 질문 API는 호출할 때마다 생성했으며 별도의 저장 풀은 없었습니다.
