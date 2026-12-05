// 임시 데이터 장치로 띄우는 장면 목록. entry는 기존 시험의 renderer 진입 파일입니다.

const workflow = `/documents?workflowId=${'1'.repeat(32)}`;
const wait = (page, ms) => page.waitForTimeout(ms);
const action = (page, name) => page.getByRole('button', { name, exact: true }).first();

/** tests/notifications 임시 데이터의 상태를 바꾼 뒤 주소를 새로 엽니다. */
async function notifications(page, base, route, steps = []) {
  const call = (method, argument) =>
    page.evaluate(({ method, argument }) => window.__notifications[method](argument), { method, argument });
  await call('reset');
  for (const [method, argument] of steps) await call(method, argument);
  await page.goto('about:blank');
  await page.goto(`${base}#${route}`);
  await wait(page, 1500);
  return call;
}
const editor = (page, number = 2) =>
  page.getByRole('textbox', { name: `${number}페이지 등록할 내용`, exact: true });

export const harnessScenarios = [
  {
    entry: 'tests/notifications/registration-renderer.tsx',
    route: workflow,
    scenarios: [
      { id: 'D-80', group: '문서', screen: '내용 확인', state: '원본과 등록할 내용 나란히(PDF 170쪽 중 30쪽 확인)',
        act: (page, { base }) => notifications(page, base, workflow) },
      { id: 'D-81', group: '문서', screen: '내용 확인', state: '등록할 내용 수정 중(자동 저장)',
        act: async (page, { base }) => { await notifications(page, base, workflow); await editor(page).fill('2쪽: 냉각수 온도 경고 기준은 110℃이다.'); } },
      { id: 'D-82', group: '문서', screen: '내용 확인', state: '위치 선택 팝오버', kind: 'overlay',
        act: async (page, { base }) => { await notifications(page, base, workflow); await action(page, '2페이지').click(); } },
      { id: 'D-83', group: '문서', screen: '내용 확인', state: '다른 PC에서 등록 실행 중',
        act: (page, { base }) => notifications(page, base, workflow, [['otherPc']]) },
      { id: 'D-84', group: '문서', screen: '내용 확인', state: '등록 완료 뒤 다시 연 내용 확인',
        act: (page, { base }) => notifications(page, base, workflow, [['complete']]) },
      { id: 'D-85', group: '문서', screen: '내용 확인', state: '문자가 없는 쪽 · 입력 요청',
        act: async (page, { base }) => { await notifications(page, base, workflow, [['missingText']]); await action(page, '이 내용으로 등록 계속').click(); } },
      { id: 'D-86', group: '문서', screen: '내용 확인', state: '원본에서 빈 페이지로 표시',
        act: async (page, { base }) => { await notifications(page, base, workflow, [['missingText']]); await page.getByRole('checkbox', { name: '원본에서 빈 페이지입니다' }).first().check(); } },
      { id: 'D-87', group: '문서', screen: '내용 확인', state: '다른 변경과 충돌 · 입력 보존',
        act: async (page, { base }) => { const call = await notifications(page, base, workflow); await editor(page).fill('충돌해도 지우지 않을 입력'); await call('otherEdit'); await action(page, '이 내용으로 등록 계속').click(); } },
      { id: 'D-88', group: '문서', screen: '내용 확인', state: '저장 결과 확인 필요(응답 유실)',
        act: async (page, { base }) => { const call = await notifications(page, base, workflow); await editor(page).fill('응답이 끊긴 입력'); await call('lose', 'correct'); await action(page, '이 내용으로 등록 계속').click(); } },
      { id: 'D-89', group: '문서', screen: '내용 확인', state: '전체 초안과 구간 초안이 함께 남음',
        act: (page, { base }) => notifications(page, base, workflow, [['partialWholeDocument'], ['legacyUnitDraft', true]]) },
      { id: 'D-8A', group: '문서', screen: '내용 확인', state: '그림 일부만 변환(PPTX 슬라이드)',
        act: (page, { base }) => notifications(page, base, workflow, [['partialWholeDocument']]) },
      { id: 'D-8B', group: '문서', screen: '내용 확인', state: '변환 실패 · 표시할 변환 내용 없음',
        act: (page, { base }) => notifications(page, base, workflow, [['conversionFailed']]) },
      { id: 'D-8C', group: '문서', screen: '내용 확인', state: '이후 분석 중단(원인 기록 없음)',
        act: (page, { base }) => notifications(page, base, workflow, [['partialWholeDocument'], ['laterAnalysisFailed']]) },
      { id: 'D-8D', group: '문서', screen: '내용 확인', state: '그림 문자 AI 복구 버튼',
        act: (page, { base }) => notifications(page, base, workflow, [['pptxLowConfidence']]) },
      { id: 'D-8E', group: '문서', screen: '내용 확인', state: '그림 문자 AI 복구 중',
        act: async (page, { base }) => { await notifications(page, base, workflow, [['pptxLowConfidence'], ['ocrMode', 'delayed']]); await action(page, 'AI로 그림 문자 복구').click(); } },
      { id: 'D-8F', group: '문서', screen: '내용 확인', state: '원본 미리보기 실패',
        act: async (page, { base }) => { await notifications(page, base, workflow, [['fail', 'page']]); } },
      { id: 'D-8G', group: '문서', screen: '내용 확인', state: '원본이 바뀌어 다시 확인 필요',
        act: (page, { base }) => notifications(page, base, workflow, [['obsolete', 'source_changed']]) },
      { id: 'D-8H', group: '문서', screen: '내용 확인', state: '권한 없음',
        act: (page, { base }) => notifications(page, base, workflow, [['deny']]) },
      { id: 'D-8I', group: '문서', screen: '내용 확인', state: '문서 전체 한 구간(Markdown 원본)',
        act: (page, { base }) => notifications(page, base, workflow, [['wholeDocument']]) },
      { id: 'D-8J', group: '문서', screen: '내용 확인', state: '불러오기 실패',
        act: (page, { base }) => notifications(page, base, workflow, [['fail', 'read']]) },
      { id: 'D-8K', group: '문서', screen: '내용 확인', state: '그림 문자 복구 결과를 적용하지 않음(요청하지 않은 슬라이드가 섞임)',
        // 복구 중에는 편집이 잠기므로, 응답에 확인 대상이 아닌 슬라이드가 섞인 경우로 거절 안내를 띄웁니다.
        act: async (page, { base }) => {
          await notifications(page, base, workflow, [['pptxLowConfidence']]);
          await page.evaluate(() => { const bridge = window.wiki.notifications; const original = bridge.recoverImages; bridge.recoverImages = async (request) => { const result = await original(request); if (result.ok) result.data.units.push({ unit_id: 'slide-12', content: '12슬라이드 문자', warnings: [] }); return result; }; });
          await action(page, 'AI로 그림 문자 복구').click(); await wait(page, 1500);
        } },
      { id: 'N-10', group: '알림', screen: '알림', state: '내용 확인 필요 알림이 있는 목록',
        act: (page, { base }) => notifications(page, base, '/notifications') },
      { id: 'N-11', group: '알림', screen: '알림', state: '긴 문서 이름',
        act: (page, { base }) => notifications(page, base, '/notifications', [['longTitle']]) },
      { id: 'N-12', group: '알림', screen: '알림', state: '목록 갱신 실패(이전 기록 표시)',
        act: async (page, { base }) => { const call = await notifications(page, base, '/notifications'); await call('fail', 'list'); await page.getByRole('button', { name: '새로고침' }).first().click(); } },
    ],
  },
  {
    entry: 'tests/screen-catalog/task-renderer.tsx',
    route: '/documents',
    scenarios: [
      { id: 'D-3C', group: '문서', screen: '등록 진행 상세', state: '세 단계 모두 완료(등록 완료)', route: '/documents?view=complete' },
      { id: 'D-3D', group: '문서', screen: '등록 진행 상세', state: '문자 변환 73/170쪽 진행 막대', route: '/documents?view=converting' },
      { id: 'D-3E', group: '문서', screen: '등록 진행 상세', state: '문자 변환 실패(변환 프로그램 중단)', route: '/documents?view=failed' },
      { id: 'D-3F', group: '문서', screen: '등록 진행 상세', state: '저장 결과 확인 필요', route: '/documents?view=unconfirmed' },
      { id: 'D-3G', group: '문서', screen: '등록 진행 상세', state: '문서 저장 · 관계 추출 일부 남음', route: '/documents?view=partial' },
      { id: 'D-3H', group: '문서', screen: '등록 진행 상세', state: '내용 확인 필요(낮은 인식 신뢰도)', route: '/documents?view=review' },
      { id: 'D-3I', group: '문서', screen: '등록 진행 상세', state: 'PPTX 슬라이드 원본', route: '/documents?view=presentation' },
      { id: 'D-3J', group: '문서', screen: '등록 진행 상세', state: '아주 긴 문서 이름', route: '/documents?view=long' },
      { id: 'D-3K', group: '문서', screen: '등록 진행 상세', state: '진행 정보 다시 조회 실패', route: '/documents?loading=1&error=1' },
      { id: 'D-3L', group: '문서', screen: '등록 진행 상세', state: '서버 응답 오류 안내가 붙은 상세', route: '/documents?view=partial&error=1' },
    ],
  },
  {
    entry: 'tests/diagnostic-review/renderer.tsx',
    mode: 'development',
    route: '/',
    scenarios: [
      { id: 'D-71', group: '문서', screen: '관계 추출 결과 비교', state: '추가·사라진 관계 비교', settle: 1500,
        act: async (page) => { await wait(page, 800); await page.evaluate(() => window.__diagnosticChecks.showWorkspace(true)); } },
      { id: 'D-72', group: '문서', screen: '관계 추출 결과 비교', state: '사라진 관계 판단 입력', settle: 1200,
        act: async (page) => { await wait(page, 800); await page.evaluate(() => window.__diagnosticChecks.showWorkspace(true)); await wait(page, 1200); await page.getByRole('button', { name: /판단 입력/ }).first().click(); } },
      { id: 'D-73', group: '문서', screen: '관계 추출 결과 비교', state: '진단 결과 펼침', settle: 1200,
        act: async (page) => { await wait(page, 800); await page.evaluate(() => window.__diagnosticChecks.showWorkspace(true)); await wait(page, 1200); await page.getByText('진단 결과', { exact: true }).first().click(); } },
      { id: 'D-74', group: '문서', screen: '관계 추출 결과 비교', state: '입력이 바뀌어 반영 중지', settle: 1500,
        act: async (page) => { await wait(page, 800); await page.evaluate(() => window.__diagnosticChecks.switch('stale')); await page.evaluate(() => window.__diagnosticChecks.showWorkspace(true)); } },
      { id: 'D-75', group: '문서', screen: '관계 추출 결과 비교', state: '사라진 관계 없음 · 검사 후 반영', settle: 1500,
        act: async (page) => { await wait(page, 800); await page.evaluate(() => window.__diagnosticChecks.switch('v1')); await page.evaluate(() => window.__diagnosticChecks.showWorkspace(true)); } },
    ],
  },
  {
    entry: 'tests/job-navigation/renderer.tsx',
    query: '?visual=1',
    route: '/',
    scenarios: [
      { id: 'S-0B', group: 'AI 세션', screen: '분석 작업 상세', state: '현재 작업 · 저장 결과 · 기존 지식 대조', settle: 2000 },
      { id: 'S-0C', group: 'AI 세션', screen: '분석 작업 상세', state: '실행 준비 결과 확인', settle: 1500,
        act: async (page) => { await wait(page, 1500); await page.getByRole('button', { name: '실행 가능 여부 확인' }).first().click(); } },
      { id: 'S-0E', group: 'AI 세션', screen: '분석 작업 상세', state: '분석 처리 기록 접음', settle: 1200,
        act: async (page) => { await wait(page, 1500); await page.getByText('분석 처리 기록', { exact: true }).first().click(); } },
      { id: 'S-0G', group: 'AI 세션', screen: '분석 작업 상세', state: '작업 취소 확인(실행 대기 작업)', settle: 1200,
        // 화면용 임시 작업은 완료 상태라 읽기 응답만 '실행 대기'로 바꿔 다시 읽습니다.
        act: async (page) => {
          await wait(page, 1500);
          await page.evaluate(() => { const bridge = window.wiki.analysis; const original = bridge.read; bridge.read = async (request) => { const result = await original(request); if (result.ok) { result.data.job.state = 'awaiting_cli'; result.data.job.result_summary = { status: 'not_started', saved_count: 0, required_count: result.data.job.result_summary.required_count, results: [] }; result.data.receipts = []; } return result; }; });
          await page.getByRole('button', { name: '새로고침', exact: true }).first().click(); await wait(page, 1200);
          await page.getByRole('button', { name: '작업 취소 검토' }).first().click();
        } },
    ],
  },
  {
    entry: 'tests/ai-sessions/renderer.tsx',
    query: '?visual=1',
    route: '/',
    scenarios: [
      { id: 'S-0F', group: 'AI 세션', screen: 'AI 세션', state: '기존 지식 대조 결과와 계정 잔여 한도', settle: 2000 },
    ],
  },
];
