# UI 시안 맞춤 작업 인수인계 (2026-12-15)

shadcn 시안(OE·OD 포함)에 맞춰 앱 화면을 고치던 작업을 새 세션에서 이어가기 위한 문서입니다. 시안 원본·결정은 [PLAN](PLAN.md)과 [DECISIONS](DECISIONS.md)를 따릅니다.

## 1. 현재 상태

- 브랜치: `claude/project-thread-9n4je9` (작업 경로 `/Users/jong-yu/Projects/LLM Wiki`)
- **로컬 커밋만 있음. push·PR·배포 안 함.** 2026-12-11 `ce01eea`(CR 화면)부터 `aa86c15`까지 UI 커밋 약 40개가 `fix(ui)`/`feat(ui)`/`test(ui)`/`test(screen-catalog)` 접두로 쌓여 있습니다. 같은 브랜치에 다른 작업(`docs(knowledge)`, `feat(chat)`, `perf(ai)` 등)의 커밋도 섞여 있습니다.
  - 확인: `git log --oneline main..HEAD | grep -E "\((ui|screen-catalog)\)"`
  - 마지막 두 개: `7aca11f` 공통 요소 값을 숫자 비교로 시안에 맞춤, `aa86c15` TD-04 추출 할 일의 반복 표시·설명 문단 제거
- 작업 트리의 `core/`·`docs/` 수정 파일과 `llm-wiki-overview.md`는 **다른 세션 작업**입니다. 커밋하지 말고 `git stash`도 쓰지 않습니다.
- 마지막 전체 검사(7aca11f 시점): 형식(`tsc`) 0, `lint` 0, 빌드 0, 검토 화면 테스트(`tests/review-workspace/run.mjs`) 통과. aa86c15 뒤에는 tsc·lint·빌드와 R-07·R-02 다시 찍기만 확인했습니다.
- 앱을 다시 빌드해 사용자 Mac에 반영했는지는 별도로 확인하지 않았습니다. 보고할 때 "커밋만"인지 "빌드해서 보이는지"를 구분해 적습니다.

- **12-17 갱신:** 온톨로지 화면(OE-01~09, OD-01~10)은 같은 크기로 겹쳐 대조해 맞췄습니다(`35441af`~`449c273`, [D-185](DECISIONS.md#d-185--온톨로지-화면oeod-시안-맞춤에서-사용자가-정한-것-2026-12-17)). 아래 판정 현황의 OE·OD 칸은 12-15 기준이라 검수 페이지를 다시 올릴 때 고쳐야 합니다. 비교 그림은 `tests/screen-catalog/capture.mjs`에 `CATALOG_SIZE=1296x820`을 주어 찍고, 시안 짝은 `app/tests/design-compare/map.txt`를 봅니다.

- **12-19 갱신:** 시험 자료를 시안과 맞춘 뒤(`92d7f1a`) 문서·할 일·템플릿·문서 상세·채팅·서버 끊김·로그인 화면을 다시 대조해 모양·문구를 고쳤습니다([HISTORY 12-18~19](HISTORY.md)). 기능이 바뀌는 항목은 사용자에게 한 번에 물었고 답을 기다립니다. 답을 받으면 D-186으로 기록합니다.

## 2. 검수 페이지

- 링크: https://claude.ai/artifact/WdJ7RnqbxPcXJS1o5xStjD (slug `efea577e-9c5a-482e-8073-7386c19dbd14`, 최신판 `1797300814-3186`, 나만 보기)
- 시안 165상태를 앱 화면과 나란히 놓고 상태·메모를 붙인 페이지입니다. 다른 세션이 `data.json`을 고칠 수 있으니 올리기 전에 항상 최신 `data.json`을 다시 읽어 합칩니다.
- 사용자가 댓글을 달던 중 페이지를 다시 올려서 쓰던 댓글이 사라진 일이 있었습니다(12-15). **사용자가 검수가 끝났다고 말하기 전에는 페이지를 다시 올리지 않습니다.** 사용자에게 화면 번호와 한 줄을 채팅에 적어 달라고 했습니다.
- 저장된 댓글 4개(TD-10, TD-01, TD-04 두 개)는 모두 처리 후 닫았습니다.

### 판정 현황 (165상태)

| 상태 | 수 | 화면 |
|---|---|---|
| 같음 | 18 | TD-06 TD-07 TD-08 DL-01 DL-02 DL-03 DL-05 DL-09 DL-10 RG-01 CH-01 CH-02 AR-04 TP-02 TP-03 TP-04 FR-01 NF-03 |
| 일부 다름 | 78 | TD-01 TD-02 TD-04 TD-05 TD-10 CR-03 DL-04 DL-07 DL-08 DL-11 RG-05 DH-04 DH-06~DH-11 JB-01~JB-03 RC-02 OE-02 OE-06 OE-07 OD-01 CH-05 CH-08 CH-14 CH-16~CH-20 CH-22 CH-23 CH-29 CH-30 AR-01~AR-03 TP-05 TP-06 TP-08 TP-09 GD-03 RP-01~RP-05 ST-02~ST-05 LG-01 LG-04~LG-09 WT-01 WT-02 FR-02~FR-13 NF-01 NF-02 |
| 구성 크게 다름 | 47 | CR-01 DH-01 DH-02 DH-03 DH-05 DH-12~DH-15 OE-01 OE-03 OE-04 OE-05 OE-08 OE-09 OD-02~OD-10 CH-06 CH-07 CH-09~CH-13 CH-15 CH-21 CH-24~CH-28 CH-31 TP-01 TP-07 TP-10 ST-01 ST-06 ST-07 LG-10 LG-11 |
| 장면 없음(앱 캡처 장면을 아직 못 만듦) | 15 | TD-03 TD-09 CR-02 CR-04~CR-09 RC-01 CH-03 CH-04 LG-02 LG-03 WT-03 |
| 할 일(가이드 등) | 4 | DL-06 GD-01 GD-02 GD-04 |
| 캡처 문제 | 3 | RG-02 RG-03 RG-04 |

## 3. 남은 작업

1. **숫자 차이 34개**: 짝 지은 140개 중 숫자가 다른 화면입니다(마우스 올림 흔적을 빼면 34개, 빼기 전 원시 결과는 44개). 원시 목록: TD-01 DL-11 RG-05 DH-04 DH-06 DH-07 DH-09 DH-11 DH-13 DH-15 RC-02 OE-04 OE-07 OD-02 OD-03 OD-08 CH-05 CH-08 CH-10 CH-12 CH-14 CH-15 CH-16 CH-25 CH-26 CH-27 CH-30 AR-01 TP-06 TP-07 TP-09 GD-04 RP-02 ST-05 WT-01 WT-02 FR-02 FR-03 FR-04 FR-05 FR-09 FR-12 FR-13 NF-02.
   알려진 예: TD-01 거르기 상태, OD-03/OD-08 머리글 경로 대 본문 제목, CH-05/FR-03 메뉴 항목 크기, FR-04 다시 시도 단추 24 대 36, FR-12/FR-13 어두운·크림 변형, GD-04 링크 모양, WT-01/02 로고 14 대 16, DH-13 표시 모서리, ST-05 표시 높이, NF-02 제목.
2. **구성 차이 47개**(위 표의 "구성 크게 다름"): 숫자 이전에 화면 구성이 달라 다시 만들어야 하는 화면입니다. 온톨로지(OE·OD)와 문서 상세(DH)·채팅(CH) 비중이 큽니다.
3. **장면 없음 15개·캡처 문제 3개**: 앱 캡처 장면을 만들어야 판정할 수 있습니다.
4. **가이드 문서(GD-01/02/04, `docs/guide`)**: 사용자가 맨 마지막으로 미뤘습니다. 사용자가 시작하라고 할 때까지 손대지 않습니다.
5. 공통으로 남은 차이: 앱은 작업 트레이 "작업/끝남 N" 단추가 항상 보입니다(기능이라 유지). 시험 자료 차이로 할 일 수 등이 다를 수 있습니다.
6. 오래된 제안 시험 `tests/notification-approval-proposal/verify.mjs`는 예전 문구('AI 연결 필요', 'Codex 연결됨')를 기대해 고치지 않았습니다.

## 4. 숫자로 판정하는 방법

"같음"은 **숫자가 맞고 눈으로 본 구성도 같을 때만** 붙입니다. 한 곳을 고쳤다고 "맞춤"으로 바꾸지 않습니다. 순서는 공통 값(글꼴·크기·여백·색) → 화면별입니다.

도구는 `app/tests/design-compare/`에 있습니다.

| 파일 | 하는 일 |
|---|---|
| `map.txt` | 시안 상태 ID ↔ 앱 캡처 장면 ID 짝 (예: `TD-04=R-07`) |
| `ds-cap.mjs` | 시안 상태를 PNG로 찍음 → `$DESIGN_COMPARE_DIR/ds/design/<ID>.png` |
| `ds-el.mjs` | 시안 상태의 요소 값(크기·여백·글자·색)을 뽑음 → `$DESIGN_COMPARE_DIR/ds/el-<ID>.json` |
| `compare.py` | 시안과 앱 요소를 같은 종류+글자, 가장 가까운 위치(160px 안, 글자 없는 요소는 6px)로 짝 지어 높이·배경·글자색·테두리·모서리·여백·그림자와 글자 모양을 비교 → `$DESIGN_COMPARE_DIR/rj/num-<앱폴더>.json`. 600px 이상 큰 면의 높이는 창 크기 탓이라 건너뜀 |

준비와 실행(`app/`에서, `export PATH="$HOME/.nvm/versions/node/v24.22.1/bin:$PATH"` 먼저):

1. 작업 폴더를 정합니다: `export DESIGN_COMPARE_DIR=<임시 폴더>`.
2. 시안 원본 `~/Downloads/llmwiki-shadcn-source.zip`을 `$DESIGN_COMPARE_DIR/ds/src/`에 풀고 그 안 `llmwiki-shadcn`에서 `npm install && npm run build`로 `dist/`를 만듭니다.
3. 브라우저가 기본 위치에 없으면 `CHROMIUM_PATH`에 Playwright chromium 실행 파일을 지정합니다.
4. 시안 값 뽑기: `node tests/design-compare/ds-el.mjs TD-04 TD-01 …` (그림은 `ds-cap.mjs`).
5. 앱 캡처: `perl -e 'alarm 900; exec @ARGV' env CATALOG_ELEMENTS=1 node tests/screen-catalog/capture.mjs $DESIGN_COMPARE_DIR/<앱폴더> R-07 R-02 …` (zsh에서 변수로 ID 목록을 넘길 땐 `${=VAR}`).
6. 비교: `python3 tests/design-compare/compare.py <앱폴더>` → 결과 JSON의 `typo`(글자 모양 차이)·`el`(요소 차이)·`onlyDesign`·`onlyApp`을 봅니다. 둘 다 비어야 숫자 같음입니다. 마우스 올림 흔적(hover 색)은 직접 걸러냅니다.
7. 숫자가 같아도 그림을 나란히 보고 구성이 같은지 확인한 뒤에만 "같음"으로 바꿉니다(12-15에 숫자만 맞던 7개를 눈 확인으로 내렸습니다).

## 5. 작업 규칙

- 보고는 **한국어로만**, 쉬운 말로: 한 줄 요약 → 실제 예시 → 작은 표.
- 검수 중에는 검수 페이지를 다시 올리지 않습니다.
- "같음"은 숫자 + 구성 확인이 모두 맞을 때만 씁니다. 보고에 수치를 붙입니다.
- 화면을 10개 안팎으로 묶어 고치고 묶음마다 확인받습니다.
- 로컬 커밋만 합니다. push·PR은 사용자가 요청할 때만 합니다. 커밋 메시지 끝에 공동 작성자 줄을 붙이고 모델 이름은 넣지 않습니다.
- 공통 주의: 키트 밖 `button`에는 전역 최소 높이 36px(`--wiki-component-control-height`)가 걸리므로 작은 단추는 `min-height: 0`이 필요합니다. 토큰 원본은 `app/design/tokens.json`, 생성은 `node scripts/build-design-tokens.mjs`.
- 검사 명령(`app/`): `npx tsc -p config/typescript/tsconfig.renderer.json`, `npm run -s lint`, `npx electron-vite build --config config/electron.vite.config.ts`, 형식 `npx oxfmt --config config/oxfmt.json --write <파일>`, 검토 화면 `node tests/review-workspace/run.mjs`(끝나면 Captures 폴더 삭제).
