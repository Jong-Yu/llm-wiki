// 연결된 뒤의 화면·상태 목록. 실행 순서가 곧 자료 변화 순서이므로 묶음 순서를 바꾸지 않습니다.
import { join } from 'node:path';
import { chmod, copyFile, mkdir, writeFile } from 'node:fs/promises';

const doc = (path, extra = '') => `/document?path=${encodeURIComponent(path)}${extra}`;
const map = (path, extra = '') => `/ontology?path=${encodeURIComponent(path)}${extra}`;
const SENSOR = '설계/온도-센서-인터페이스.md';
const BATTERY = '설계/배터리-관리-시스템.md';
const MODE = '설계/운전-모드-전환.md';
const GLOSSARY = '참고/용어집.md';
const MEMO = '회의록/주간-회의-메모.md';

/** 실제 도움말 진입으로 출발 화면과 선택 가능한 사진을 확인합니다. */
async function openReport(page){
  await page.getByRole('button',{name:'도움말',exact:true}).click();
  await page.getByRole('menuitem',{name:'오류 보고…'}).click();
  await page.locator('[data-report-info=screen]').waitFor();
}

/** 응답하지 않아 로딩 화면을 유지합니다. */
const hang = { mode: 'hang' };
const RECENT_ACCOUNTS = { 'connection:get-state': { mode: 'transform', fn: "if (!value || !value.ok) return value; const server = (value.data.rememberedAccount && value.data.rememberedAccount.serverUrl) || 'http://127.0.0.1:8787'; return { ok: true, data: { status: 'disconnected', recentAccounts: [{ name: '디자인 검토', serverUrl: server, lastLoginAt: new Date(Date.now() - 7200000).toISOString() }, { name: '품질 검토', serverUrl: server, lastLoginAt: new Date(Date.now() - 86400000).toISOString() }] } };" } };
const loginRecent = async (page) => {
  await page.locator('[data-recent-account="디자인 검토"] button').first().click();
  await page.mouse.move(0, 0);
};
/** 공통 오류 응답(코드·메시지)으로 바꿉니다. */
const fail = (message, code = 'network_unavailable') => ({
  mode: 'replace',
  fn: `return { ok: false, error: { code: ${JSON.stringify(code)}, message: ${JSON.stringify(message)} } };`,
});
/** 특정 업무(operation)만 바꾸고 나머지는 실제 서버로 보냅니다. */
const onOperation = (operation, body) => ({
  mode: 'replace',
  fn: `const op = args[0] && args[0].operation; if (op === ${JSON.stringify(operation)}) { ${body} } return next();`,
});
// 대기 중인 응답을 붙잡아 두지 않으면 회수되어 ‘reply was never sent’ 오류로 끝나므로 보관합니다.
const opHang = (operation) => onOperation(operation, 'return hold();');
const opFail = (operation, message) =>
  onOperation(
    operation,
    `return { ok: false, error: { code: 'network_unavailable', message: ${JSON.stringify(message)} } };`,
  );
/** AI 실행 환경의 연결 상태만 바꿉니다. */
const aiState = (status, message, extra = '') => ({
  'runtime:execute': {
    mode: 'transform',
    fn: `if (value && value.ok) { value.data.cliConnection = { provider: value.data.activeProvider, status: ${JSON.stringify(status)}, message: ${JSON.stringify(message)}, code: null, verifiedAt: null ${extra} }; } return value;`,
  },
});
const AI_REQUIRED = aiState('login_required', 'Codex 로그인이 필요합니다.');
// 로그인 만료를 명확하게 확인한 경우와 로그인/실행 실패를 구분할 수 없는 경우를 각각 검증합니다.
const LOGIN_EXPIRED = {
  mode: 'transform',
  fn: "if (value?.ok && value.data?.local?.errorCode === 'ai_login_or_execution_failed') value.data.local.errorCode = 'ai_login_required'; return value;",
};
const AI_VERIFIED = {
  'runtime:execute': {
    mode: 'transform',
    fn: `if (value && value.ok) { value.data.cliConnection = { provider: value.data.activeProvider, status: 'connected', message: '연결됨', code: null, verifiedAt: new Date().toISOString() }; } return value;`,
  },
};

const READ_ONLY = {
  'connection:get-state': {
    mode: 'transform',
    fn: "if (value && value.ok && value.data.status === 'connected') value.data.workspaces = value.data.workspaces.map((w) => ({ ...w, permissions: ['read'] })); return value;",
  },
};
const NO_SELECTION = {
  'connection:get-state': {
    mode: 'transform',
    fn: "if (value && value.ok && value.data.status === 'connected') value.data.selection = null; return value;",
  },
};

/** 저장된 인용문으로 문장별 위치가 있는 응답을 구성해 인용 칩과 파일 답변을 검사합니다. */
function citedAnswer(value, args, file, alternatives) {
  if (!value?.ok || args[0].operation !== 'conversation') return value;
  const events = value.data.data.record.events;
  for (const event of events) {
    if (event.role !== 'assistant' || !event.citations?.length) continue;
    const points = [];
    const uses = [];
    for (const [index, item] of event.citations.entries()) {
      const excerpt = item.quote?.split('\n').map((line) => line.trim()).find((line) => line && !/^[#|]/u.test(line));
      if (!excerpt || excerpt.length > 160 || points.some((point) => point.excerpt === excerpt)) continue;
      points.push({ citation: index + 1, excerpt });
      if (points.length === 3) break;
    }
    if (!points.length) continue;
    let content = file ? '[[파일: md]]\n# 센서 경고 정리\n\n' : '';
    content += '## 확인한 내용\n\n센서 경고에 관해 문서에서 확인한 내용입니다.\n';
    for (const point of points) {
      content += '\n- ' + point.excerpt + ' ';
      uses.push({ ...point, at: content.length, match: 'verified' });
      content += '[' + point.citation + ']';
    }
    event.content = content;
    event.citation_uses = uses;
  }
  const latest = events.at(-1);
  if (alternatives && latest?.role === 'assistant' && latest.reply_to) {
    events.splice(-1, 0, {
      ...latest, id: 'd'.repeat(32), content: '먼저 확인한 센서 경고 조건입니다.', citation_uses: [],
    });
  }
  return value;
}
const cite = (file, alternatives = false) => ({
  'workspace:execute': { mode: 'transform', fn: 'return (' + citedAnswer.toString() + ')(value, args, ' + file + ', ' + alternatives + ');' },
});
const FILE_ANSWER = cite(true);
/** 다른 업무 응답의 허용 범위를 기억해 두고 저장 결과(산출물) 하나를 임시 데이터로 돌려줍니다. */
const SAVED_RESULT = {
  'workspace:execute': {
    mode: 'replace',
    fn: "const op = args[0] && args[0].operation; if (op !== 'savedResult') { return next().then((value) => { if (value && value.ok) globalThis.__catalogAccess = { connectionId: value.data.connectionId, access: value.data.access }; return value; }); } const a = globalThis.__catalogAccess; return { ok: true, data: { connectionId: a.connectionId, operation: 'savedResult', access: a.access, traceId: 'c'.repeat(32), data: { revision: 'a'.repeat(64), record: { id: args[0].input.record_id, tenant: a.access.tenant, user_id: a.access.userId, created_at: '2026-11-26T10:00:00Z', requests: {}, kind: 'saved-results', data: { title: '센서 점검 요약', content: '# 센서 점검 요약\\n\\n- 냉각수 온도 경고 기준: 110℃\\n- 측정 주기: 100 ms\\n- 경고 해제 임계값: 문서에서 확인되지 않음\\n', basis: { documents: [{ document: '설계/온도-센서-인터페이스.md', source_revision: 'b'.repeat(64) }] }, conversation_id: null, answer_provenance: null } } } } };",
  },
};

/** 실제 격리 저장소의 현재/이전 판본을 근거로 써서 변경 표시까지 검증합니다. */
function savedWithBasis(key) {
  return ({ sensor }) => {
    if (!/^[0-9a-f]{64}$/.test(sensor[key])) throw new Error('근거 판본 없음');
    const source = SAVED_RESULT['workspace:execute'].fn.replace("'b'.repeat(64)", JSON.stringify(sensor[key]));
    return { 'workspace:execute': {mode: 'replace', fn: key === 'current' ? source.replace('110℃', '105℃') : source} };
  };
}

/** 산출물 개인 초안 저장을 임시 데이터로 받습니다. editBody는 두 번째 단계(edit) 응답을 정합니다. */
const ARTIFACT_DRAFTS = (editBody) => ({
  ...SAVED_RESULT,
  'result-drafts:execute': {
    mode: 'replace',
    fn: `const request = args[0]; const op = request.operation; const a = globalThis.__catalogAccess; const s = globalThis.__catalogState;
      const draft = (revision, content) => ({ revision, record: { id: 'e'.repeat(32), tenant: a.access.tenant, user_id: a.access.userId, created_at: '2026-11-27T01:00:00Z', requests: s.requests ?? {}, events: s.events ?? [], kind: 'result-drafts', data: { source_result_id: s.source, source_result_revision: 'a'.repeat(64) } }, ...(content ? { draft: content } : {}) });
      // 초안 응답의 범위는 분야·관점 없이 정해진 항목만 허용합니다.
      const scope = { userId: a.access.userId, tenant: a.access.tenant, profileId: a.access.profileId, policyRevision: a.access.policyRevision, ...(a.access.accessRevision ? { accessRevision: a.access.accessRevision } : {}) };
      const reply = (data) => ({ ok: true, data: { connectionId: a.connectionId, operation: op, access: scope, traceId: 'd'.repeat(32), data } });
      if (op === 'create') { s.source = request.input.saved_result_id; s.requests = { [request.input.request_id]: '1'.repeat(64) }; return reply(draft('1'.repeat(64))); }
      if (op === 'read') return reply(s.latest ? draft('2'.repeat(64), s.latest) : draft('1'.repeat(64), { title: '센서 점검 요약', content: '# 센서 점검 요약\\n\\n- 냉각수 온도 경고 기준: 110℃\\n- 측정 주기: 100 ms\\n- 경고 해제 임계값: 문서에서 확인되지 않음\\n' }));
      if (op === 'edit') { ${editBody} }
      if (op === 'receipt' && s.events && request.input.request_id === s.events[0].id)
        return reply({ ...draft('2'.repeat(64)), request_id: request.input.request_id, request_confirmed: true });
      return next();`,
  },
});
/** 설정의 계정 사용량 패널에 보일 한도 값입니다(가짜 AI는 한도를 주지 않습니다). */
const USAGE = {
  mode: 'transform',
  fn: "const usage = { provider: 'codex', status: 'available', accountLabel: 'Codex 개인 계정', checkedAt: new Date().toISOString(), stale: false, windows: [{ name: '5시간', usedPercent: 38, remainingPercent: 62, windowMinutes: 300, resetsAt: new Date(Date.now() + 2 * 3600e3).toISOString() }, { name: '주간', usedPercent: 71, remainingPercent: 29, windowMinutes: 10080, resetsAt: new Date(Date.now() + 3 * 86400e3).toISOString() }], message: null }; if (value && value.ok) { value.data.usage = usage; return value; } return { ok: true, data: { activities: [], usage } };",
};
const AI_LIMITS={ ...AI_VERIFIED, 'ai-sessions:read': USAGE };

/** 실행하지 않는 설치본 두 개를 임시 폴더에 만들고 실제 main의 위치·권한 검사를 통과시킵니다. */
async function openExtraPaths(page){
  const row=page.locator('#runtime-path-python');
  if(!await row.isVisible())await page.locator('[data-runtime-diagnostics] summary').filter({hasText:'추가 경로'}).click();
  await row.waitFor();
}
async function pickPython(page,context){
  await openExtraPaths(page);
  await page.locator('#runtime-path-python').click();
  const field=page.getByRole('textbox',{name:'Python 직접 경로 입력'});
  await field.waitFor();
  await page.waitForFunction(()=>document.activeElement?.matches('[role=radio],input'));
  await field.fill('relative-path');
  await field.press('Enter');
  await page.getByText('이 PC의 전체 경로를 입력해 주세요.').waitFor();
  if(await field.inputValue()!=='relative-path')throw new Error('입력한 경로가 사라졌습니다.');
  await field.press('Escape');
  await page.waitForFunction(()=>document.activeElement?.id==='runtime-path-python');
  await page.keyboard.press('Enter');
  await field.waitFor();
  if(await field.inputValue())throw new Error('취소한 위치가 남았습니다.');
  for(const version of ['3.12.1','3.13.2']){
    const prefix=join(context.root,'versions',version);
    const file=join(prefix,'bin/python3');
    await mkdir(join(prefix,'bin'),{recursive:true});
    await writeFile(file,'fixture');
    await chmod(file,0o700);
    await context.queue([file]);
    if(version==='3.12.1')await page.getByRole('button',{name:'찾아보기',exact:true}).click();
    else{
      await page.getByRole('textbox',{name:'Python 직접 경로 입력'}).fill(file);
      await page.getByRole('button',{name:'점검',exact:true}).click();
    }
    await page.getByRole('radio',{name:file,checked:true,exact:true}).waitFor();
  }
  await page.getByRole('button',{name:'이 프로그램 쓰기'}).scrollIntoViewIfNeeded();
  await page.mouse.move(0,0);
}
/** 관계 판단 저장(review·policy)만 바꿉니다. */
const reviewSave = (body) => ({
  'workspace:execute': { mode: 'replace', fn: `const op = args[0] && args[0].operation; if (op === 'review' || op === 'policy') { ${body} } return next();` },
});

/** 등록 진행·실행 기록의 ‘원본 보기’(링크 또는 단추)입니다. */
const sourceLink = (page) => page.getByRole('tab', {name: '원본', exact: true}).or(page.getByRole('link', { name: '원본 보기' })).or(page.getByRole('button', { name: '원본 보기' })).first();
const text = (page, value) => page.getByText(value, { exact: true }).first();
const button = (page, name) => page.getByRole('button', { name, exact: true }).first();
const wait = (page, ms) => page.waitForTimeout(ms);

/** AI 채팅에서 질문을 보냅니다. 가짜 AI는 #키워드로 응답 방식을 고릅니다. */
async function ask(page, question) {
  const box = page.getByLabel(/^(질문|답변)$/).first();
  await box.fill(question);
  await box.press('Enter');
}

/** 새 대화를 열어 이전 대화 상태가 남지 않게 합니다. */
async function freshChat(page) {
  const list = page.getByRole('button', { name: '대화 목록 열기' });
  if (await list.count()) await list.first().click();
  await page.getByRole('button', { name: '새 대화' }).first().click();
  await wait(page, 500);
  if (await list.count()) await page.keyboard.press('Escape');
}

/** 문서 등록 화면에서 파일을 골라 등록합니다. 파일 선택 창은 캡처 실행기가 대신합니다. */
async function registerFile(page, context, name) {
  await context.open('/register');
  await context.queue([join(context.files, name)]);
  await chooseFiles(page).click();
  await page.getByRole('listitem', { name }).waitFor({ timeout: 8000 });
  await page.getByRole('button', { name: /^\d+개 등록$/ }).click({ timeout: 20000 });
  await page.waitForURL(/taskId=/, { timeout: 20000 });
  return page.url();
}

/** 검색 순위와 무관하게 여러 이웃과 연결된 같은 개념을 열어 확장·상세를 비교합니다. */
async function addWarningManager(page) {
  const box = page.getByPlaceholder('개념이나 문서 이름으로 찾기');
  await box.fill('경고 관리자');
  await box.press('Enter');
  await page.getByRole('button', {name:'경고 관리자 지도에 추가', exact:true}).first().click();
  await page.locator('[aria-label="온톨로지 연결 지도"] strong').filter({hasText:/^경고 관리자$/u}).first().waitFor();
}

/** 세 파일을 한꺼번에 선택합니다. 이름 충돌·실제 여러 건 등록·마지막 파일의 오류를 구분합니다. */
async function pickBatch(page,context,prefix){
  const paths=[];
  for(const [file,name] of [['센서-점검-기준.pdf','냉각-기준.pdf'],['센서-점검-기준.docx','경고-조건.docx'],['시험-결과.xlsx','부품-단가표.xlsx']]){
    const source=join(context.files,file);
    const target=prefix===''&&file.endsWith('pdf')?source:join(context.files,prefix+name);
    if(target!==source)await copyFile(source,target);
    paths.push(target);
  }
  await context.queue([paths]);
  await chooseFiles(page).click();
  await page.getByRole('button',{name:'3개 등록',exact:true}).waitFor();
  await page.mouse.move(0,0);
}

/** 등록 화면의 파일 고르기 칸(여러 파일)입니다. */
const chooseFiles = (page) => page.getByRole('button', { name: /파일 고르기/ });
/** 등록 화면에서 ‘글 붙여넣기’로 넘어갑니다. */
const openPaste = (page) => page.getByRole('link', { name: '글 붙여넣기' }).click();

/** 텍스트 붙여넣기로 등록 폼을 채웁니다. */
async function fillPaste(page, title, body) {
  await openPaste(page);
  await page.getByLabel('문서 제목').fill(title);
  await page.getByLabel('본문').fill(body);
}

/** 문서별 관계 검토에서 한 관계의 원문 대조 결과를 기록합니다. */
async function judge(page) {
  await wait(page, 2000);
  await page.getByText('차량 제어기 → 사용 → 경고 관리자').first().click();
  await wait(page, 1500);
  await page.getByLabel('판단 이유', { exact: true }).fill('원문 14행 문장과 일치합니다.');
  await button(page, '판단 저장').click();
}

/** 답변 하나가 끝날 때까지 기다립니다. */
async function waitAnswer(page) {
  await page.getByRole('log', { name: '질문과 답변' }).getByRole('article').filter({ hasText: '답변' }).last().waitFor({ timeout: 60000 });
}

/** 저장된 결과물(임시 데이터)을 엽니다. 허용 범위를 먼저 기억하도록 다른 화면을 한 번 엽니다. */
async function openArtifact(page, context, id, extra = '') {
  await context.open('/review');
  await wait(page, 2000);
  await context.open('/artifact?artifactId=' + id + extra);
  await wait(page, 2000);
}

/** 산출물 본문을 고쳐 개인 초안 저장을 누릅니다. */
async function saveArtifact(page) {
  await page.locator('textarea').first().fill('# 센서 점검 요약\n\n- 냉각수 온도 경고 기준: 110℃\n- 측정 주기: 100 ms\n- 경고 해제 임계값: 105℃(현장 확인)\n');
  await button(page, '개인 초안 저장').click();
  await wait(page, 1500);
}

export const scenarios = [
  // ── 진입: 저장된 로그인 확인 ──────────────────────────────────────────
  {
    id: 'A-09', group: '로그인', screen: '로그인', state: '저장한 로그인 상태 확인 중', data: 'altered',
    rules: { 'connection:get-state': hang, 'connection:restore-saved': hang }, route: '/documents',
  },

  // ── 각 화면의 기본 상태(합성 자료만 있는 처음 상태) ──────────────────────
  { id: 'D-01', group: '문서', screen: '문서 목록', state: '기본 · 자료 있음', route: '/documents', settle: 2500 },
  { id: 'D-20', group: '문서', screen: '문서 등록', state: '파일 업로드 탭', route: '/register' },
  { id: 'D-40', group: '문서', screen: '문서 상세', state: '읽기 · 관계 일부 검토', route: doc(SENSOR), settle: 2000 },
  { id: 'T-01', group: '템플릿', screen: '템플릿 목록', state: '첫 템플릿 등록 안내', data: 'altered', route: '/templates', settle: 1500,
    rules: { 'templates:list': { mode: 'transform', fn: "if (value?.ok) value.data.items = []; return value;" } } },
  { id: 'O-01', group: '온톨로지', screen: '개념 탐색', state: '첫 화면 · 최근 변경 문서', route: '/ontology', settle: 2500 },
  { id: 'R-01', group: '검토함', screen: '검토함', state: '기본 · 항목 미선택', route: '/review', settle: 2500 },
  { id: 'C-01', group: 'AI 채팅', screen: 'AI 채팅', state: '첫 화면', route: '/chat', settle: 2000 },
  { id: 'S-01', group: 'AI 세션', screen: 'AI 세션', state: '돌고 있는 작업 없음', route: '/sessions', settle: 2000 },
  { id: 'S-10', group: 'AI 세션', screen: '지난 기록', state: '기록 없음', route: '/sessions/history', settle: 2000 },
  { id: 'N-01', group: '알림', screen: '알림', state: '보관된 알림 없음', route: '/notifications', settle: 2000 },
  { id: 'G-01', group: '설정', screen: '설정', state: '서버·계정', route: '/settings', settle: 2000 },
  { id: 'G-24', group: '공통', screen: '사용자 가이드', state: '로그인 후', route: '/guide', settle: 1500 },
  { id: 'G-40', group: '공통', screen: '오류 보고', state: '빈 입력(도움말 메뉴로 엶)', route: '/documents', settle: 1500,
    // 시안 RP-01: 도움말 메뉴로 열어야 ‘지금 화면’·‘화면 사진’ 같은 함께 보낼 정보가 붙습니다.
    act: async (page) => { await wait(page, 1500); await page.getByRole('button', { name: '도움말', exact: true }).click(); await page.getByText('오류 보고…').click(); } },
  { id: 'G-30', group: '공통', screen: '휴지통', state: '항목 있음', route: '/documents?tab=trash', settle: 1500 },
  { id: 'G-50', group: '공통', screen: '없는 주소', state: '찾을 수 없음', route: '/nowhere' },

  // ── 앱 틀(사이드바·상단·상태줄) ──────────────────────────────────────
  { id: 'G-02', group: '앱 틀', screen: '사이드바', state: '접힘', route: '/documents',
    act: async (page) => { await button(page, '메뉴 접기').click(); await page.mouse.move(900, 500); } },
  { id: 'G-03', group: '앱 틀', screen: '사이드바', state: '접힌 메뉴에 마우스 올림(임시 펼침)', route: '/documents', kind: 'overlay',
    act: async (page) => { await button(page, '메뉴 접기').click(); await page.mouse.move(900, 500); await wait(page, 300); await page.mouse.move(30, 300); await wait(page, 700); } },
  { id: 'G-04', group: '앱 틀', screen: '작업 공간 전환', state: '목록 열림', route: '/documents', kind: 'overlay',
    act: async (page) => { await page.getByRole('button', { name: /SDV 플랫폼/ }).first().click(); } },
  { id: 'G-05', group: '앱 틀', screen: '작업 공간 전환', state: '작성 중 전환 확인 창', route: '/report', kind: 'overlay',
    act: async (page) => { await page.getByLabel('무엇이 잘못됐나요?').fill('작성 중인 내용'); await page.getByRole('button', { name: /SDV 플랫폼/ }).first().click(); await page.getByRole('option', { name: /제품 연구/ }).click(); await page.getByRole('alertdialog').waitFor(); },
    after: async (page) => { await page.getByRole('alertdialog').getByRole('button', { name: '취소' }).click(); } },
  { id: 'G-06', group: '앱 틀', screen: '공통 안내', state: '서버 연결 끊김 배너', data: 'altered', route: '/documents',
    rules: { 'connection:get-state': { mode: 'transform', fn: 'if (value && value.ok && value.data.status === "connected") value.data.serverUnreachable = true; return value;' } } },
  { id: 'G-07', group: '앱 틀', screen: '사이드바', state: '새 버전 업데이트 버튼', data: 'altered', route: '/documents', settle: 1500,
    rules: { 'update:status': { mode: 'replace', fn: "return { ok: true, data: { state: 'ready', version: '0.6.7' } };" } } },
  { id: 'G-08', group: '앱 틀', screen: '화면 확대', state: '160% 확대 · 문서 목록(본문 폭 800px)', route: '/documents', zoom: 1.6, settle: 1500,
    note: '앱 창의 최소 폭은 960px이라 좁은 배치는 화면 확대(⌘+)로만 나타납니다.' },
  { id: 'G-09', group: '앱 틀', screen: '화면 확대', state: '160% 확대 · 접힌 메뉴에 마우스 올림(펼쳐지지 않음)', route: '/documents', zoom: 1.6, kind: 'overlay',
    act: async (page) => { await page.mouse.move(20, 300); await wait(page, 800); },
    note: '좁은 배치에서는 펼침 버튼이 숨고 마우스 펼침도 꺼져 메뉴 이름을 볼 방법이 없습니다.' },
  { id: 'G-10', group: '앱 틀', screen: '화면 확대', state: '200% 확대 · 화면 메뉴(⋯) 열림', route: doc(SENSOR), zoom: 2, kind: 'overlay', settle: 1500,
    act: async (page) => { await wait(page, 1200); await button(page, '화면 메뉴').click(); } },
  { id: 'G-11', group: '앱 틀', screen: '화면 확대', state: '300% 확대 · 문서 목록(본문 폭 약 430px)', route: '/documents', zoom: 3, settle: 1500 },

  // ── 문서 목록 ──────────────────────────────────────────────────────
  { id: 'D-02', group: '문서', screen: '문서 목록', state: '불러오는 중', data: 'altered', route: '/documents', rules: { 'documents:list': hang }, settle: 600 },
  { id: 'D-03', group: '문서', screen: '문서 목록', state: '불러오기 실패', data: 'altered', route: '/documents', rules: { 'documents:list': fail('서버에 연결할 수 없습니다.') } },
  { id: 'D-04', group: '문서', screen: '문서 목록', state: '일부 결과만 확인', data: 'altered', route: '/documents', settle: 1500,
    rules: { 'documents:list': { mode: 'transform', fn: "if (value && value.ok) { value.data.complete = false; value.data.truncated = true; value.data.skipped = [{ document: '정책/보안.md', code: 'read_failed' }]; } return value;" } } },
  { id: 'D-05', group: '문서', screen: '문서 목록', state: '검색 결과', route: '/documents', settle: 1500,
    act: async (page) => { const box = page.getByRole('searchbox', { name: '문서 검색' }).or(page.getByLabel('문서 검색')); await box.first().fill('센서'); await box.first().press('Enter'); } },
  { id: 'D-06', group: '문서', screen: '문서 목록', state: '검색 결과 없음', route: '/documents', settle: 1500,
    act: async (page) => { const box = page.getByLabel('문서 검색').first(); await box.fill('브레이크'); await box.press('Enter'); } },
  { id: 'D-07', group: '문서', screen: '문서 목록', state: '상태 필터 · 관계 재추출 필요', route: '/documents', settle: 1200,
    act: async (page) => { await page.getByRole('combobox', { name: '문서 상태 필터' }).click(); await page.getByRole('option', { name: '관계 다시 추출 필요' }).click(); } },
  { id: 'D-08', group: '문서', screen: '문서 목록', state: '필터 결과 없음', route: '/documents', settle: 1200,
    act: async (page) => { await page.getByRole('combobox', { name: '문서 상태 필터' }).click(); await page.getByRole('option', { name: '진행 중' }).click(); } },
  { id: 'D-09', group: '문서', screen: '문서 목록', state: '삭제 확인 창', route: '/documents', kind: 'overlay', settle: 800,
    act: async (page) => { await wait(page, 1200); await page.getByRole('button', { name: '경고 처리 절차 더보기' }).click(); await page.getByRole('menuitem', { name: '휴지통으로 이동' }).click(); } },
  { id: 'D-10', group: '문서', screen: '문서 목록', state: 'AI 연결 필요 안내', data: 'altered', route: '/documents', rules: AI_REQUIRED, settle: 1800 },

  // ── 문서 등록 ──────────────────────────────────────────────────────
  { id: 'D-21', group: '문서', screen: '문서 등록', state: '텍스트 붙여넣기 탭', route: '/register', act: async (page) => { await openPaste(page); } },
  { id: 'D-22', group: '문서', screen: '문서 등록', state: '텍스트 입력됨', route: '/register',
    act: async (page) => { await fillPaste(page, '정비 체크리스트', '# 정비 체크리스트\n\n1. 경고 코드를 확인한다.\n2. 냉각수 온도를 측정한다.\n'); } },
  { id: 'D-23', group: '문서', screen: '문서 등록', state: '파일 선택됨', route: '/register',
    act: async (page, context) => { await context.queue([join(context.files, '센서-점검-기준.pdf')]); await chooseFiles(page).click(); await page.getByRole('listitem', { name: '센서-점검-기준.pdf' }).waitFor(); } },
  { id: 'D-19', group: '문서', screen: '등록 진행 상세', state: '텍스트 등록 · Wiki 저장 결과 확인 필요(같은 제목 문서가 다른 폴더에 있음)', route: '/register', settle: 6000,
    act: async (page) => { await fillPaste(page, '경고 처리 절차', '# 경고 처리 절차\n\n새 판입니다.\n'); await page.getByRole('button', { name: '문서 등록', exact: true }).last().click(); } },
  { id: 'D-25', group: '문서', screen: '문서 등록', state: '등록 처리 중', data: 'altered', route: '/register', rules: { 'sources:register': hang },
    act: async (page) => { await fillPaste(page, '정비 체크리스트', '# 정비 체크리스트\n\n내용\n'); await page.getByRole('button', { name: '문서 등록', exact: true }).last().click(); } },
  { id: 'D-26', group: '문서', screen: '문서 등록', state: '원본 저장 실패', data: 'altered', route: '/register', rules: { 'sources:register': fail('서버에 연결할 수 없습니다.') }, settle: 1500,
    act: async (page) => { await fillPaste(page, '정비 체크리스트', '# 정비 체크리스트\n\n내용\n'); await page.getByRole('button', { name: '문서 등록', exact: true }).last().click(); } },
  { id: 'D-27', group: '문서', screen: '문서 등록', state: 'AI 연결 필요 안내', data: 'altered', route: '/register', rules: AI_REQUIRED, settle: 1800 },

  // ── 실제 등록 흐름: 진행 상세의 시간별 상태 ─────────────────────────────
  { id: 'D-30', group: '문서', screen: '등록 진행 상세', state: '문자 변환 중', required: true, settle: 0,
    act: async (page, context) => { context.tasks.pdf = await registerFile(page, context, '센서-점검-기준.pdf'); await text(page, '문자 변환 중').waitFor({ timeout: 15000 }).catch(() => undefined); } },
  { id: 'D-31', group: '문서', screen: '등록 진행 상세', state: 'Wiki 생성 중', settle: 0,
    act: async (page) => { await text(page, 'Wiki 생성 중').waitFor({ timeout: 30000 }); } },
  { id: 'D-32', group: '문서', screen: '등록 진행 상세', state: '관계 추출 중', settle: 0,
    act: async (page) => { await text(page, '관계 추출 중').waitFor({ timeout: 30000 }); } },
  { id: 'D-33', group: '문서', screen: '등록 진행 상세', state: '관계 추출 중 (시작 약 1분 뒤)', settle: 0,
    act: async (page) => { await wait(page, 60000); }, },
  { id: 'D-3A', group: '문서', screen: '등록 진행 상세', state: '다시 열어도 같은 단계', settle: 1500,
    act: async (page, context) => { await context.open(context.tasks.pdf.split('#')[1]); } },
  { id: 'D-34', group: '문서', screen: '등록 진행 상세', state: '실행 기록', settle: 1200,
    act: async (page) => { await page.getByRole('link', { name: '처리 기록', exact: true }).click(); } },
  { id: 'D-3P', group: '문서', screen: '문서 상세', state: '등록 진행 탭(시안 DH-13)', settle: 2000,
    act: async (page, context) => { await context.open(context.tasks.pdf.split('#')[1]); await page.getByRole('tab', { name: '본문', exact: true }).click(); await page.waitForURL(/#\/document\?/); await page.getByRole('tab',{name:'본문', exact:true,selected:true}).waitFor(); await page.getByRole('tab', { name: /^등록 진행/,selected:false }).click(); await page.getByRole('tab',{name:/^등록 진행/,selected:true}).waitFor(); } },
  { id: 'D-35', group: '문서', screen: '등록 진행 상세', state: '스캔 PDF 등록 직후', required: true, settle: 1500,
    act: async (page, context) => { context.tasks.scan = await registerFile(page, context, '주행-시험-스캔.pdf'); } },
  // 스캔 파일의 문자 변환을 시작하면 파일 교체 대상에서 빠지므로 등록 직후 확인합니다.
  { id: 'D-16', group: '문서', screen: '문서 등록', state: '파일 교체 모드', settle: 1500,
    act: async (page, context) => { await context.open(context.tasks.scan.split('#')[1]); await wait(page, 1500); await page.getByRole('button', { name: '파일 교체' }).click(); } },
  { id: 'D-36', group: '문서', screen: '등록 진행 상세', state: '그림 파일 등록 직후', required: true, settle: 1500,
    act: async (page, context) => { context.tasks.image = await registerFile(page, context, '계기판-경고.png'); } },
  { id: 'D-37', group: '문서', screen: '등록 진행 상세', state: '엑셀 등록 직후', required: true, settle: 1500,
    act: async (page, context) => { context.tasks.xlsx = await registerFile(page, context, '시험-결과.xlsx'); } },
  { id: 'D-38', group: '문서', screen: '등록 진행 상세', state: 'PPTX 등록 직후', required: true, settle: 1500,
    act: async (page, context) => { context.tasks.pptx = await registerFile(page, context, '주간-진행-보고.pptx'); } },
  { id: 'D-3B', group: '문서', screen: '등록 진행 상세', state: '흐린 메모 그림 · 문자 변환 중단(목록은 내용 확인 필요)', required: true, settle: 1500,
    act: async (page, context) => {
      context.tasks.memo = await registerFile(page, context, '현장-점검-메모.png');
      const review = page.getByRole('button', { name: /등록할 내용 확인|내용 직접 입력/ }).or(page.getByRole('link', { name: /등록할 내용 확인|내용 직접 입력/ })).first();
      for (let round = 0; round < 8 && !(await review.isVisible()); round += 1) {
        if (await page.getByRole('button',{name:'문자 변환 시작'}).isVisible()) break;
        await wait(page, 15000);
        await context.open(context.tasks.memo.split('#')[1]);
        await wait(page, 1500);
      }
    } },
  { id: 'D-80', group: '문서', screen: '내용 확인', state: '원본과 등록할 내용 나란히', settle: 2500,
    act: async (page, context) => { await context.open(context.tasks.scan.split('#')[1]);
      const start=button(page,'문자 변환 시작');
      const review=page.getByRole('button',{name:/등록할 내용 확인|내용 직접 입력/}).or(page.getByRole('link',{name:/등록할 내용 확인|내용 직접 입력/})).first();
      await start.or(review).first().waitFor({timeout:30000});
      if(await start.isVisible())await start.click();
      await review.click({timeout:60000}); await page.locator('#registration-content').waitFor({ timeout: 20000 }); } },
  { id: 'D-81', group: '문서', screen: '내용 확인', state: '등록할 내용 수정 중', settle: 1500,
    act: async (page) => { const area = page.locator('#registration-content'); await area.click(); await area.press('ControlOrMeta+End'); await area.pressSequentially('\n(확인) 냉각수 온도 경고 3회 발생'); } },
  { id: 'D-82', group: '문서', screen: '내용 확인', state: '위치 선택 팝오버', kind: 'overlay', settle: 800,
    act: async (page) => { await page.locator('button[aria-expanded]').filter({ hasText: /페이지|이미지|구간|슬라이드|문서 전체/ }).first().click(); } },
  // 시안 CR-03: 빈 쪽으로 표시한 모습을 찍고 되돌려 다음 장면(D-83)에 영향이 없게 합니다.
  { id: 'D-84', group: '문서', screen: '내용 확인', state: '빈 쪽으로 표시', settle: 800,
    act: async (page) => { await page.keyboard.press('Escape'); await page.locator('#registration-blank').click(); },
    after: async (page) => { await page.locator('#registration-blank').click(); } },
  { id: 'D-83', group: '문서', screen: '내용 확인', state: '이 내용으로 등록 계속 누른 뒤', settle: 4000,
    act: async (page) => { await page.keyboard.press('Escape'); await page.getByRole('button',{name:'상태 다시 확인',exact:true}).click();await page.getByRole('button', { name: /등록 계속/ }).first().click({timeout:30000}); } },
  { id: 'D-24', group: '문서', screen: '문서 등록', state: '이름이 겹칩니다 확인', route: '/register', settle: 1500,
    act: async (page) => { await fillPaste(page, '센서 점검 기준', '# 센서 점검 기준\n\n새 판입니다.\n'); await page.getByRole('button', { name: '문서 등록', exact: true }).last().click(); } },
  { id: 'D-39', group: '문서', screen: '등록 진행 상세', state: '진행 정보 불러오는 중', data: 'altered', settle: 600,
    rules: { 'document-tasks:read': hang }, act: async (page, context) => { await context.open(context.tasks.pdf.split('#')[1]); } },
  { id: 'D-58', group: '문서', screen: '등록 진행 상세', state: '앱 내부 호출 실패(오류 원문 노출)', data: 'altered', settle: 1200,
    rules: { 'document-tasks:read': { mode: 'replace', fn: "throw new Error('reply was never sent');" } },
    act: async (page, context) => { await context.open(context.tasks.pdf.split('#')[1]); } },
  { id: 'D-29', group: '문서', screen: '등록 진행 상세', state: '잘못된 진행 주소', route: '/documents?taskId=zzz' },
  { id: 'D-28', group: '문서', screen: '등록 진행 상세', state: '여러 문서 처리 후 목록', route: '/documents', required: true, pause: 30000, settle: 1500 },

  // ── 문서 상세 ──────────────────────────────────────────────────────
  { id: 'D-41', group: '문서', screen: '문서 상세', state: '문서 정보 펼침', route: doc(SENSOR), kind: 'overlay', settle: 600,
    act: async (page) => { await wait(page, 1500); await page.getByRole('button', { name: '문서 정보' }).first().click(); } },
  { id: 'D-42', group: '문서', screen: '문서 상세', state: '버전 목록 펼침', route: doc(BATTERY), kind: 'overlay', settle: 800,
    act: async (page) => { await wait(page, 1500); await page.getByRole('button', { name: '문서 정보' }).first().click(); await page.getByRole('list', { name: '버전' }).waitFor(); } },
  { id: 'D-43', group: '문서', screen: '문서 상세', state: '이전 버전 비교', route: doc(BATTERY), settle: 1500,
    act: async (page) => { await wait(page, 1500); await page.getByRole('button', { name: '문서 정보' }).first().click(); await page.getByRole('list', { name: '버전' }).getByRole('button', { name: /비교$/ }).first().click(); } },
  { id: 'D-47', group: '문서', screen: '문서 상세', state: '빈 본문', route: doc(MEMO), settle: 1500, note: '빈 본문 문서(주간 회의 메모)는 D-46에서 채우므로 그 앞에서 찍습니다' },
  { id: 'D-4R', group: '문서', screen: '문서 상세', state: '관계 탭(시안 DH-15)', route: doc(SENSOR, '&view=relations'), settle: 2000 },
  { id: 'D-44', group: '문서', screen: '문서 상세', state: '본문 편집', route: doc(SENSOR), settle: 1000,
    act: async (page) => { await wait(page, 1500); await button(page, '본문 편집').click(); } },
  { id: 'D-45', group: '문서', screen: '문서 상세', state: '편집 · 변경 내용 확인', route: doc(SENSOR), settle: 1200,
    act: async (page) => { await wait(page, 1500); await button(page, '본문 편집').click(); const area = page.getByLabel('Markdown 본문'); await area.press('End'); await area.pressSequentially('\n경고 해제 지연은 3초이다.'); await button(page, '변경 확인').click(); } },
  { id: 'D-46', group: '문서', screen: '문서 상세', state: '저장 완료', route: doc(MEMO), settle: 1500,
    act: async (page) => { await wait(page, 1500); await button(page, '본문 편집').click(); const area = page.getByLabel('Markdown 본문'); await area.fill('# 주간 회의 메모\n\n- 센서 경고 기준 검토\n'); await button(page, '변경 확인').click(); await button(page, '저장').click(); } },
  { id: 'D-48', group: '문서', screen: '문서 상세', state: '표·코드가 있는 긴 문서', route: doc(GLOSSARY), settle: 1500 },
  { id: 'D-49', group: '문서', screen: '문서 상세', state: '문서를 찾을 수 없음', route: doc('설계/온도-센서-인터페이스-이전.md'), settle: 1500 },
  { id: 'D-50', group: '문서', screen: '문서 상세', state: '본문 불러오는 중', data: 'altered', route: doc(SENSOR), rules: { 'documents:content': hang }, settle: 600,
    act: async (page) => {
      const loading = page.getByRole('status', { name: '본문을 불러오고 있습니다' });
      await loading.getByRole('heading', { name: '온도 센서 인터페이스' }).waitFor();
      await loading.getByText(/· [\d,.]+ KB/).waitFor();
      await loading.getByText(/· 버전 \d+/).waitFor();
    } },
  { id: 'D-51', group: '문서', screen: '문서 상세', state: '읽을 문서 미선택', route: '/document' },
  { id: 'D-52', group: '문서', screen: '문서 상세', state: '관계 재추출 필요 문서', route: doc(MODE), settle: 1500 },
  { id: 'D-53', group: '문서', screen: '문서 상세', state: '원본에서 만든 문서', route: doc('센서-점검-기준.md'), settle: 2000 },
  { id: 'D-54', group: '문서', screen: '문서 상세', state: '관계 재추출 실행 후', route: doc(GLOSSARY), settle: 8000,
    act: async (page) => { await wait(page, 1500); await page.getByRole('button',{name:/^관계 (다시 )?추출$/}).click(); } },
  { id: 'D-55', group: '문서', screen: '문서 상세', state: '버전 복원 완료(확인 창 없이 바로 복원)', route: doc(BATTERY), settle: 1200,
    act: async (page) => { await wait(page, 1500); await page.getByRole('button', { name: '문서 정보' }).first().click(); await page.getByRole('list', { name: '버전' }).getByRole('button', { name: /비교$/ }).first().click(); await wait(page, 800); await page.locator('button[data-version-restore]').click(); } },

  // ── 원본 상세·관계 추출 결과 비교 ───────────────────────────────────
  { id: 'D-60', group: '문서', screen: '등록 원본 상세', state: 'PDF 원본', settle: 2500,
    act: async (page, context) => { await context.open(context.tasks.pdf.split('#')[1] + '&view=history'); await wait(page, 1500); await sourceLink(page).click(); } },
  { id: 'D-61', group: '문서', screen: '등록 원본 상세', state: '잘못된 원본 주소', route: '/source?sourceId=zzz', settle: 1500 },
  { id: 'D-62', group: '문서', screen: '등록 원본 상세', state: '불러오는 중', data: 'altered', route: '/source?sourceId=' + 'a'.repeat(32), rules: { 'sources:versions': hang }, settle: 600 },
  { id: 'D-70', group: '문서', screen: '관계 추출 결과 비교', state: '비교할 결과 없음', route: '/analysis-proposals?document=' + encodeURIComponent(SENSOR), settle: 2000 },

  // ── 휴지통 ─────────────────────────────────────────────────────────
  { id: 'G-31', group: '공통', screen: '휴지통', state: '항목 고름(한 번에 복원 준비)', route: '/documents?tab=trash', kind: 'overlay', settle: 600,
    act: async (page) => { await wait(page, 1500); await page.getByRole('checkbox', { name: / 고르기$/ }).first().click(); } },
  { id: 'G-32', group: '공통', screen: '휴지통', state: '불러오는 중', data: 'altered', route: '/documents?tab=trash', rules: { 'workspace:execute': opHang('documentTrash') }, settle: 600 },
  { id: 'G-33', group: '공통', screen: '휴지통', state: '불러오기 실패', data: 'altered', route: '/documents?tab=trash', rules: { 'workspace:execute': opFail('documentTrash', '서버에 연결할 수 없습니다.') }, settle: 1200 },

  // ── 템플릿 ─────────────────────────────────────────────────────────
  { id: 'T-02', group: '템플릿', screen: '템플릿 등록', state: '빈 입력', route: '/templates?mode=register', settle: 1200 },
  { id: 'T-03', group: '템플릿', screen: '템플릿 등록', state: '파일·지침 입력됨', route: '/templates?mode=register', settle: 1200,
    act: async (page, context) => { await page.getByLabel('이름', { exact: true }).fill('주간 보고 양식'); await context.queue([join(context.files, '주간보고.docx')]); await page.getByRole('button', { name: /고르기/ }).click(); await page.getByLabel('지침').fill('각 항목은 한 문장으로 요약하세요.'); } },
  { id: 'T-04', group: '템플릿', screen: '템플릿 상세', state: '등록 직후', required: true, route: '/templates?mode=register', settle: 2000,
    act: async (page, context) => { await page.getByLabel('이름', { exact: true }).fill('주간 보고 양식'); await context.queue([join(context.files, '주간보고.docx')]); await page.getByRole('button', { name: /고르기/ }).click(); await page.getByLabel('지침').fill('각 항목은 한 문장으로 요약하세요.'); for (const [index, question] of ['이번 주 센서 관련 변경을 주간 보고로', '지난주 회의록으로 주간 보고 만들어 줘'].entries()) { await button(page, '예시 질문 더하기').click(); await page.getByLabel(`예시 질문 ${index + 1}`, { exact: true }).fill(question); } await button(page, '저장').click(); await page.waitForURL(/templateId=/, { timeout: 20000 }); await wait(page, 1000); context.templateUrl = page.url().split('#')[1]; },
    after: async (page) => {
      // 새로고침 없이 같은 등록 화면으로 돌아가야 보관된 편집 기준까지 검사할 수 있습니다.
      await page.evaluate(() => { location.hash = '/templates?mode=register'; });
      const name = page.getByRole('textbox', { name: '이름', exact: true });
      await name.waitFor();
      if (await name.inputValue() || await page.getByRole('textbox', { name: '지침', exact: true }).inputValue() ||
          await page.getByRole('textbox', { name: /예시 질문/ }).count() ||
          !await page.getByRole('button', { name: /고르기/ }).isVisible() ||
          !await button(page, '저장').isDisabled())
        throw new Error('다음 등록은 이전 템플릿의 편집 기준과 입력 없이 시작해야 합니다.');
    } },
  { id:'T-05',group:'템플릿',screen:'템플릿 상세',state:'빈칸이 있는 양식',route:'/templates',settle:1000,
    act: async (page) => {
      await page.getByRole('region', { name: '별표 · 자주 씀' }).getByRole('button', { name: '주간 보고 양식', exact: true }).click();
      const blanks = page.getByRole('region', { name: '양식 빈칸' });
      await blanks.getByRole('heading', { name: /빈칸 7/ }).waitFor();
      await page.getByRole('region', { name: '양식에서 읽은 내용' }).locator('mark').filter({ hasText: '결재자' }).waitFor();
      await blanks.getByRole('button', { name: /결재자/ }).waitFor();
    } },
  { id: 'T-08', group: '템플릿', screen: '템플릿 편집', state: '편집 중',
    route: '/templates',
    act: async (page) => {
      await page.getByRole('region', { name: '별표 · 자주 씀' }).getByRole('button', { name: '주간 보고 양식', exact: true }).click();
      await button(page, '편집').click();
      await page.getByText(/주간보고.docx · 빈칸 7/).waitFor();
      await page.getByRole('textbox', { name: '지침' }).fill('각 항목은 두 문장 이내로 요약하세요.\n근거 문서 이름을 괄호에 씁니다.\n결재자는 담당자가 직접 입력합니다.');
    } },
  { id: 'T-09', group: '템플릿', screen: '템플릿 목록', state: '항목 있음', route: '/templates', settle: 1500 },
  { id: 'T-10', group: '템플릿', screen: '템플릿 목록', state: '검색 결과 없음', route: '/templates', settle: 1200,
    act: async (page) => { const box = page.getByPlaceholder(/템플릿 이름/); await box.fill('없는양식'); await box.press('Enter'); } },
  { id: 'T-11', group: '템플릿', screen: '템플릿 목록', state: '불러오는 중', data: 'altered', route: '/templates', rules: { 'templates:list': hang }, settle: 600 },
  { id: 'T-12', group: '템플릿', screen: '템플릿 목록', state: '불러오기 실패', data: 'altered', route: '/templates', rules: { 'templates:list': fail('서버에 연결할 수 없습니다.') }, settle: 1200 },
  { id: 'T-13', group: '템플릿', screen: '템플릿 상세', state: '잘못된 템플릿 주소', route: '/templates?templateId=zzz', settle: 1200 },

  // ── 온톨로지: 검색형 탐색 ─────────────────────────────────────────────
  { id: 'O-02', group: '온톨로지', screen: '개념 탐색', state: '검색 결과', route: '/ontology', settle: 1800,
    act: async (page) => { const box = page.getByPlaceholder('개념이나 문서 이름으로 찾기'); await box.fill('온도'); await box.press('Enter'); } },
  { id: 'O-02A', group: '온톨로지', screen: '개념 탐색', state: '여러 개념 고름', route: '/ontology', settle: 1200,
    act: async (page) => { const box = page.getByPlaceholder('개념이나 문서 이름으로 찾기'); await box.fill('온도'); await box.press('Enter'); await wait(page, 1800); const boxes = page.getByRole('checkbox', { name: /함께 보기로 고르기/ }); await boxes.nth(0).click(); await boxes.nth(2).click(); } },
  { id: 'O-02B', group: '온톨로지', screen: '개념 탐색', state: '여러 개념 함께 지도', route: '/ontology', settle: 3000,
    act: async (page) => { const box = page.getByPlaceholder('개념이나 문서 이름으로 찾기'); await box.fill('온도'); await box.press('Enter'); await wait(page, 1800); const boxes = page.getByRole('checkbox', { name: /함께 보기로 고르기/ }); await boxes.nth(0).click(); await boxes.nth(2).click(); await page.getByRole('button', { name: '함께 지도로 보기' }).click(); } },
  { id: 'O-02C', group: '온톨로지', screen: '구조 보기', state: '유형별 개념 표', route: '/ontology', settle: 2500,
    act: async (page) => { await wait(page, 1500); await page.getByRole('radio', { name: '구조' }).or(page.getByRole('button', { name: '구조', exact: true })).first().click(); } },
  { id: 'O-03', group: '온톨로지', screen: '개념 탐색', state: '검색 결과 없음', route: '/ontology', settle: 1800,
    act: async (page) => { const box = page.getByPlaceholder('개념이나 문서 이름으로 찾기'); await box.fill('브레이크'); await box.press('Enter'); } },
  { id: 'O-04', group: '온톨로지', screen: '개념 지도', state: '개념 하나 추가', route: '/ontology', settle: 2500,
    act: async (page) => { await addWarningManager(page); } },
  { id: 'O-05', group: '온톨로지', screen: '개념 지도', state: '한 단계 더 넓힘', route: '/ontology', settle: 2500,
    act: async (page) => {
      await addWarningManager(page);
      await page.getByRole('button', { name: '한 단계 넓히기' }).click();
      await page.locator('button[data-distance="2"]').filter({hasText:'CAN 버스'}).waitFor();
    },
    after: async (page) => {
      const second = page.locator('button[data-distance="2"]').filter({hasText:'CAN 버스'});
      await second.press('Enter');
      await page.getByRole('complementary',{name:'개념 정보'}).filter({hasText:'CAN 버스'}).waitFor();
      await page.getByRole('button', {name:'한 단계 줄이기'}).click();
      await second.waitFor({state:'hidden'});
      await page.getByRole('complementary',{name:'개념 정보'}).filter({hasText:'CAN 버스'}).waitFor({state:'hidden'});
    } },
  { id: 'O-06', group: '온톨로지', screen: '개념 지도', state: '문서의 개념 목록(버전 복원 뒤)', route: '/ontology', settle: 2000,
    act: async (page) => { const box = page.getByPlaceholder('개념이나 문서 이름으로 찾기'); await box.fill('배터리'); await box.press('Enter'); await page.getByText(/배터리 관리 시스템/u).first().click(); } },
  { id: 'O-07', group: '온톨로지', screen: '개념 탐색', state: '검색 응답이 오지 않을 때', data: 'altered', route: '/ontology', rules: { 'workspace:execute': opHang('ontologySearch') }, settle: 600 },
  { id: 'O-08', group: '온톨로지', screen: '개념 탐색', state: '불러오기 실패', data: 'altered', route: '/ontology', rules: { 'workspace:execute': opFail('ontologySearch', '서버에 연결할 수 없습니다.') }, settle: 1500 },

  // ── 온톨로지: 문서별 지도와 작업 화면 ───────────────────────────────
  { id: 'O-10', group: '온톨로지', screen: '문서별 지도', state: '기본(관계선 판단 창)', route: map(SENSOR), settle: 3000,
    act: async (page) => { await page.locator('button[data-slot="edge-pill"]').filter({ hasText: '측정' }).first().click(); await wait(page, 800); } },
  { id: 'O-10B', group: '온톨로지', screen: '문서별 지도', state: '관계선에서 바로 승인 · 되돌리기 알림', route: map(SENSOR), settle: 3000,
    act: async (page) => { await page.locator('button[data-slot="edge-pill"]').filter({ hasText: '측정' }).first().click(); await wait(page, 800); await page.getByRole('button', { name: '승인', exact: true }).first().click(); await page.locator('[data-sonner-toast]').first().waitFor(); await wait(page, 400); } },
  { id: 'O-10C', group: '온톨로지', screen: '문서별 지도', state: '바로 승인 · 저장 결과 확인 중', data: 'altered', route: map(SENSOR), settle: 3000,
    rules: {
      'workspace:execute': { mode: 'replace', fn: "const op = args[0] && args[0].operation; if (op === 'review') { globalThis.__quickLost = true; throw new Error('response lost'); } return next();" },
      'knowledge:read': { mode: 'replace', fn: "if (globalThis.__quickLost) return new Promise(() => {}); return next();" },
    },
    act: async (page) => { await page.locator('button[data-slot="edge-pill"]').filter({ hasText: '측정' }).first().click(); await wait(page, 800); await page.getByRole('button', { name: '승인', exact: true }).first().click(); await wait(page, 1500); } },
  { id: 'O-10D', group: '온톨로지', screen: '문서별 지도', state: '바로 승인 · 다른 판단과 충돌', data: 'altered', route: map(SENSOR), settle: 3000,
    rules: reviewSave("return { ok: false, error: { code: 'conflict', message: '다른 사용자가 먼저 이 관계를 판단했습니다.', status: 409 } };"),
    act: async (page) => { await page.locator('button[data-slot="edge-pill"]').filter({ hasText: '측정' }).first().click(); await wait(page, 800); await page.getByRole('button', { name: '승인', exact: true }).first().click(); await wait(page, 1500); } },
  { id: 'O-10A', group: '온톨로지', screen: '문서별 지도', state: '관계선 판단 칸', route: map(SENSOR), settle: 1500,
    act: async (page) => { await wait(page, 2500); await page.getByRole('button', { name: /측정/ }).first().click(); } },
  { id: 'O-19', group: '온톨로지', screen: '문서별 지도', state: '개념 선택 · 상세 패널', route: map(SENSOR), settle: 1800,
    act: async (page) => { await wait(page, 2000); await page.getByRole('region', { name: '그래프' }).getByRole('button').filter({ hasText: 'CAN 버스' }).first().click(); } },
  { id: 'O-12', group: '온톨로지', screen: '문서별 지도', state: '새 관계 패널(근거 문장 고르기)', route: map(SENSOR, '&view=relation-new'), settle: 2500,
    act: async (page) => { for (const name of ['온도 센서', '경고 관리자']) { await page.locator(`button[aria-pressed][title^="${name} ·"]`).first().click(); await wait(page, 600); } } },
  { id: 'O-13', group: '온톨로지', screen: '문서별 관계 검토', state: '주장 목록', route: map(SENSOR, '&view=reviews'), settle: 2500 },
  { id: 'O-14', group: '온톨로지', screen: '관계 검토', state: '검토 입력', route: map(SENSOR, '&view=reviews'), settle: 2500,
    act: async (page) => { await wait(page, 2000); await page.getByText('차량 제어기 → 사용 → 경고 관리자').first().click(); } },
  { id: 'O-15', group: '온톨로지', screen: '관계 정리(Clean Up)', state: '미리보기', route: map(SENSOR, '&view=cleanup'), settle: 3000 },
  { id: 'O-16', group: '온톨로지', screen: '문서별 지도', state: '관계 미추출 문서', route: map('운영/경고-처리-절차.md'), settle: 2500 },
  { id: 'O-17', group: '온톨로지', screen: '문서별 지도', state: '불러오기 실패', data: 'altered', route: map(SENSOR), rules: { 'knowledge:read': fail('서버에 연결할 수 없습니다.') }, settle: 1500 },
  { id: 'O-18', group: '온톨로지', screen: '문서별 지도', state: '불러오는 중', data: 'altered', route: map(SENSOR), rules: { 'knowledge:read': hang }, settle: 600 },

  // ── 검토함 ─────────────────────────────────────────────────────────
  { id: 'R-02', group: '검토함', screen: '검토함', state: '항목 선택 · 판단 입력', route: '/review', settle: 2000,
    act: async (page) => { await wait(page, 1500); await page.locator('[data-review-title]').filter({ hasText: '→ 사용 →' }).first().click(); } },
  { id: 'R-0B', group: '검토함', screen: '검토함', state: '내용 확인 구간 미리보기', route: '/review', settle: 1800,
    act: async (page) => { await page.getByRole('radio', { name: /^내용 확인/ }).click(); await page.locator('[data-review-kind="content_check"] button').first().click(); await page.getByRole('link', {name:'내용 확인 열기'}).waitFor(); } },
  { id: 'R-0C', group: '검토함', screen: '검토함', state: '판단 저장 결과 확인 중', data:'altered', route:'/review', settle: 900,
    rules: { 'workspace:execute': opHang('review') },
    act: async (page) => { await page.locator('[data-review-title]').filter({hasText:'→ 사용 →'}).first().click(); await page.getByRole('radio',{name:'승인',exact:true}).click(); await page.getByRole('button',{name:'판단 저장 · 다음'}).click(); await page.getByText('판단 저장 결과를 서버에서 확인하고 있습니다').waitFor({timeout:6000}); } },
  { id: 'R-07', group: '검토함', screen: '검토함', state: '관계 추출 상태 확인 항목 선택', route: '/review', settle: 1500,
    act: async (page) => { await page.getByRole('radio', { name: /^추출 상태/ }).click(); await page.getByText(/^(관계 추출 전|원문이 바뀌어 관계를 다시 추출해야 함|추출 결과 확인 (가능|필요))$/).first().click(); } },
  { id: 'R-03', group: '검토함', screen: '검토함', state: '판단 · 수정 선택', route: '/review', settle: 1500,
    act: async (page) => { await wait(page, 1500); await page.locator('[data-review-title]').filter({ hasText: '→ 사용 →' }).first().click(); await wait(page, 1200); await page.getByRole('radio', { name: '수정' }).click(); } },
  { id: 'R-04', group: '검토함', screen: '검토함', state: '추출 상태로 거름', route: '/review', settle: 1500,
    act: async (page) => { await wait(page, 1200); await page.getByRole('radio', { name: /^추출 상태/ }).click(); } },
  { id: 'R-0A', group: '검토함', screen: '검토함', state: '문서로 거름', route: '/review?document=' + encodeURIComponent('설계/온도-센서-인터페이스.md'), settle: 2000 },
  { id: 'R-05', group: '검토함', screen: '검토함', state: '불러오는 중', data: 'altered', route: '/review', rules: { 'workspace:execute': opHang('todo') }, settle: 600 },
  { id: 'R-06', group: '검토함', screen: '검토함', state: '불러오기 실패', data: 'altered', route: '/review', rules: { 'workspace:execute': opFail('todo', '서버에 연결할 수 없습니다.') }, settle: 1500 },

  // ── AI 채팅 ────────────────────────────────────────────────────────
  { id: 'C-02', group: 'AI 채팅', screen: 'AI 채팅', state: '질문 입력 중', route: '/chat', settle: 600,
    act: async (page) => { await page.getByLabel('질문', { exact: true }).fill('센서 경고가 발생하는 조건을 정리해줘'); } },
  { id: 'C-02A', group: 'AI 채팅', screen: 'AI 채팅', state: '@문서 고르기', route: '/chat', kind: 'overlay', settle: 500,
    act: async (page) => { await freshChat(page); const input=page.getByLabel('질문',{exact:true}); await input.fill('@배터리'); await page.getByRole('option',{name:/배터리[- ]관리[- ]시스템/u}).first().click(); await input.fill('경고 조건을 알려줘 @온도'); await page.getByRole('option',{name:/온도[- ]센서.*버전/u}).first().waitFor(); } },
  { id: 'C-02B', group: 'AI 채팅', screen: 'AI 채팅', state: '찾을 범위 고르기', route: '/chat', kind: 'overlay', settle: 500,
    act: async (page) => { await freshChat(page); const input=page.getByLabel('질문', {exact:true}); await input.fill('경고 조건 @센서'); await page.getByRole('option').first().click(); await page.getByRole('button',{name:/찾을 범위/}).click(); },
    after:async(page)=>{await page.keyboard.press('Escape'); const chosen=page.getByRole('button',{name:/범위에서 빼기/}); for(let left=await chosen.count();left>0;left--)await chosen.first().click(); await page.getByLabel('질문',{exact:true}).fill('');} },
  { id: 'C-03', group: 'AI 채팅', screen: 'AI 채팅', state: '+ 옵션 메뉴', route: '/chat', kind: 'overlay', settle: 600,
    act: async (page) => { await button(page, '옵션 열기').click(); } },
  { id: 'C-04', group: 'AI 채팅', screen: 'AI 채팅', state: '템플릿 선택 메뉴', route: '/chat', kind: 'overlay', settle: 800,
    act: async (page) => { await button(page, '옵션 열기').click(); await page.getByRole('menuitem', { name: /템플릿/ }).click(); } },
  { id: 'C-05', group: 'AI 채팅', screen: 'AI 채팅', state: '자료 붙여넣기 창', route: '/chat', kind: 'overlay', settle: 600,
    act: async (page) => { await button(page, '옵션 열기').click(); await page.getByRole('menuitem', { name: /자료 붙여넣기/ }).click(); } },
  { id: 'C-07', group: 'AI 채팅', screen: 'AI 채팅', state: '붙여넣은 자료와 템플릿 · 웹 검색 켬', route: '/chat', settle: 800,
    act: async (page) => {
      await freshChat(page);
      await button(page,'옵션 열기').click();await page.getByRole('menuitem',{name:/템플릿/}).click();
      await page.getByRole('radio',{name:/주간 보고 양식/}).first().click();
      await page.getByRole('button',{name:/질문하기$/}).click();
      await button(page, '옵션 열기').click(); await page.getByRole('menuitem', { name: /자료 붙여넣기/ }).click();
      await page.getByLabel('자료 이름',{exact:true}).fill('협력사 회의록');
      await page.getByLabel('내용', { exact: true }).fill('회의록: 새 SDV 플랫폼은 무선 업데이트를 지원한다.\n'.repeat(8));
      await button(page, '질문에 붙이기').click(); await button(page, '웹 검색').click();
      await page.getByLabel('질문', { exact: true }).fill('센서 경고가 발생하는 조건을 정리해줘');
    } },
  { id: 'C-08', group: 'AI 채팅', screen: 'AI 채팅', state: '답변 작성 중', route: '/chat', settle: 2500,
    act: async (page) => { await freshChat(page); await ask(page, '센서 경고 조건을 정리해줘 #느림'); } },
  { id: 'C-09', group: 'AI 채팅', screen: 'AI 채팅', state: '응답 중단 후', settle: 1500,
    act: async (page) => { await button(page, '응답 중단').click(); } },
  { id: 'C-10', group: 'AI 채팅', screen: 'AI 채팅', state: '근거 있는 답변', route: '/chat', settle: 1000,
    act: async (page) => { await freshChat(page); await ask(page, '온도 센서 경고 조건을 알려줘'); await page.getByRole('log', { name: '질문과 답변' }).getByRole('article').filter({ hasText: '답변' }).last().waitFor({ timeout: 60000 }); } },
  { id: 'C-10B', group: 'AI 채팅', screen: 'AI 채팅', state: '문장에 연결된 인용 구절 미리보기', data: 'altered', kind: 'overlay', route: '/chat', settle: 300, rules: cite(false),
    act: async (page) => {
      await page.getByRole('button', { name: /이 문장의 구절 보기/ }).first().hover();
      await page.locator('[data-chat-citation-preview]').waitFor();
    },
    after: async (page) => { await page.mouse.move(1, 1); await wait(page, 600); } },
  { id: 'C-11', group: 'AI 채팅', screen: 'AI 채팅', state: '답변 아래 문서별 근거 카드', settle: 700,
    act: async (page) => { await page.locator('[data-chat-sources][aria-expanded=false]').first().click(); } },
  { id: 'C-11A', group: 'AI 채팅', screen: 'AI 채팅', state: '선택한 근거의 인용 원문', kind:'overlay', settle: 700,
    act: async (page) => { const closed=page.locator('[data-chat-sources][aria-expanded=false]').first(); if(await closed.isVisible())await closed.click(); await page.getByRole('button', { name: /근거 1 확인/ }).first().click(); } },
  { id: 'C-23', group: 'AI 채팅', screen: '문서 상세', state: '답변 근거에서 연 문서(근거 위치 표시)', settle: 2000,
    act: async (page) => { await page.getByRole('link', { name: /현재 문서 열기/ }).first().click(); await page.locator('[data-evidence-target=true]').first().waitFor(); },
    after: async (page) => { await page.getByRole('button', { name: /AI 채팅 · 뒤로가기$/ }).click(); await wait(page, 1200); } },
  { id: 'C-10C', group: 'AI 채팅', screen: 'AI 채팅', state: '같은 질문에 저장한 답변 2개 넘기기', route: '/chat', data:'altered', settle:500, rules: cite(false, true),
    act: async (page) => {
      const versions = page.getByRole('group', {name:'같은 질문의 답변'});
      await versions.getByRole('button',{name:'이전 답변'}).click();
      await page.getByText('먼저 확인한 센서 경고 조건입니다.').waitFor();
      await versions.getByRole('button',{name:'다음 답변'}).click();
      await versions.getByText('2 / 2').waitFor();
    } },
  { id: 'C-13', group: 'AI 채팅', screen: 'AI 채팅', state: '대화 목록 패널', route: '/chat', kind: 'overlay', settle: 1000,
    act: async (page) => { await wait(page, 1500); await button(page, '대화 목록 열기').click(); } },
  { id: 'C-14', group: 'AI 채팅', screen: 'AI 채팅', state: '추가 질문 대기', route: '/chat', settle: 1000,
    act: async (page) => { await freshChat(page); await ask(page, '보고서 형식을 골라줘 #추가질문'); await page.locator('[data-chat-awaiting-input]').waitFor({ timeout: 60000 }); } },
  { id: 'C-15', group: 'AI 채팅', screen: 'AI 채팅', state: '답변 실패(실행 비정상 종료)', route: '/chat', settle: 1000,
    act: async (page) => { await freshChat(page); await ask(page, '센서 상태 #비정상종료'); await page.locator('[data-chat-run-failure]').waitFor({ timeout: 60000 }); await page.getByText('AI 실행 실패', {exact:true}).click(); } },
  { id: 'C-40', group: 'AI 채팅', screen: 'AI 채팅', state: '대화 목록 상태 점(실패 · 새 답)', route: '/chat', kind: 'overlay', settle: 1500,
    act: async (page) => { await freshChat(page); await wait(page, 1500); await button(page, '대화 목록 열기').click(); } },
  { id: 'C-16', group: 'AI 채팅', screen: 'AI 채팅', state: '도구 실행 차단', route: '/chat', settle: 1000,
    act: async (page) => { await freshChat(page); await ask(page, '센서 상태 #도구호출'); await page.locator('[data-chat-run-failure]').waitFor({ timeout: 60000 }); } },
  { id: 'C-17', group: 'AI 채팅', screen: 'AI 채팅', state: 'AI 로그인 실패', route: '/chat', settle: 1000,
    act: async (page) => { await freshChat(page); await ask(page, '센서 상태 #로그인실패'); await page.locator('[data-chat-run-failure]').waitFor({ timeout: 60000 }); } },
  { id: 'C-18', group: 'AI 채팅', screen: 'AI 채팅', state: '근거 없는 답변', route: '/chat', settle: 1000,
    act: async (page) => { await freshChat(page); await ask(page, '자동차 보험료 정책이 뭐야?'); await page.getByRole('log', { name: '질문과 답변' }).getByRole('article').filter({ hasText: '답변' }).last().waitFor({ timeout: 60000 }); } },
  { id: 'C-17B', group: 'AI 채팅', screen: 'AI 채팅', state: '인증 만료가 확인된 질문', data:'altered', route:'/chat', settle:500,
    rules: {'question-runs:read':LOGIN_EXPIRED, 'question-runs:read-local':LOGIN_EXPIRED, 'question-runs:start':LOGIN_EXPIRED},
    act:async(page)=> { await freshChat(page); await ask(page, '센서 상태 #로그인실패'); await page.getByText('AI 로그인이 풀렸습니다',{exact:true}).waitFor({timeout:30000}); }},
  { id: 'C-19', group: 'AI 채팅', screen: 'AI 채팅', state: 'AI 연결 전', data: 'altered', route: '/chat', rules: AI_REQUIRED, settle: 1800 },
  { id: 'C-19B', group: 'AI 채팅', screen: 'AI 채팅', state: '연결 전 빈 대화', data:'altered', route:'/chat', rules:AI_REQUIRED,settle:400,
    act:async(page)=>{ await freshChat(page); await page.getByText('AI를 연결하면 질문할 수 있습니다',{exact:true}).waitFor({timeout:12000}); await page.getByText('AI를 연결하면 질문할 수 있습니다',{exact:true}).click(); }},
  { id: 'C-20', group: 'AI 채팅', screen: 'AI 채팅', state: '열 수 없는 대화 주소', route: '/chat?conversationId=' + 'b'.repeat(32), settle: 2000 },
  { id: 'C-21', group: 'AI 채팅', screen: 'AI 채팅', state: '템플릿 질문이 검토 판단 확인 필요로 멈춤', route: '/chat', settle: 1500,
    act: async (page) => { await freshChat(page); await button(page, '옵션 열기').click(); await page.getByRole('menuitem', { name: /템플릿/ }).click(); await page.getByRole('radio', { name: /주간 보고 양식/ }).first().click(); await page.getByRole('button', { name: /질문하기$/ }).click(); await ask(page, '이번 주 센서 점검 결과를 정리해줘 #템플릿'); await wait(page, 15000); } },
  { id: 'C-22', group: 'AI 채팅', screen: 'AI 채팅', state: '대화 불러오는 중', data: 'altered', route: '/chat', rules: { 'recovery:execute': hang }, settle: 600 },
  { id: 'C-30', group: 'AI 채팅', screen: '산출물', state: '결과물 없음', route: '/artifact', settle: 1500 },

  // ── AI 세션 ────────────────────────────────────────────────────────
  { id: 'S-02', group: 'AI 세션', screen: 'AI 세션', state: '돌고 있는 작업', route: '/chat', settle: 2500,
    act: async (page, context) => { await freshChat(page); await ask(page, '배터리 관리 기준을 정리해줘 #느림'); await wait(page, 2500); await context.open('/sessions'); await wait(page, 1500); } },
  { id: 'S-03', group: 'AI 세션', screen: 'AI 세션', state: '작업 더보기 메뉴', kind: 'overlay', settle: 600,
    act: async (page) => { await page.getByRole('button', { name: /^더보기 · / }).first().click(); } },
  { id: 'S-04', group: 'AI 세션', screen: '지난 기록', state: '기록 있음', route: '/sessions/history', settle: 2000 },
  { id: 'S-05', group: 'AI 세션', screen: '지난 기록', state: '종류 필터 · AI 질문', route: '/sessions/history', settle: 1500,
    act: async (page) => { await page.getByRole('combobox').first().selectOption('question'); } },
  { id: 'S-06', group: 'AI 세션', screen: 'AI 세션', state: '불러오는 중', data: 'altered', route: '/sessions', rules: { 'ai-sessions:read': hang }, settle: 600 },
  { id: 'S-07', group: 'AI 세션', screen: 'AI 세션', state: '불러오기 실패', data: 'altered', route: '/sessions', rules: { 'ai-sessions:read': fail('서버에 연결할 수 없습니다.') }, settle: 1500 },
  { id: 'S-08', group: 'AI 세션', screen: '분석 작업', state: '잘못된 작업 주소', route: '/jobs?jobId=zzz', settle: 1500 },

  // ── 알림 ───────────────────────────────────────────────────────────
  { id: 'N-02', group: '알림', screen: '알림', state: '등록 후 목록', route: '/notifications', settle: 2500 },
  { id: 'N-04', group: '알림', screen: '알림', state: '불러오는 중', data: 'altered', route: '/notifications', rules: { 'notifications:list': hang }, settle: 600 },
  { id: 'N-05', group: '알림', screen: '알림', state: '불러오기 실패', data: 'altered', route: '/notifications', rules: { 'notifications:list': fail('서버에 연결할 수 없습니다.') }, settle: 1500 },

  // ── 설정 ───────────────────────────────────────────────────────────
  { id: 'G-12', group: '설정', screen: '설정', state: 'AI 실행 · 호출 확인됨', data: 'altered', route: '/settings', rules: AI_LIMITS, settle: 1800 },
  { id: 'G-13', group: '설정', screen: '설정', state: 'AI 실행 · 로그인만 확인', route: '/settings?section=ai', settle: 1800 },
  { id: 'G-14', group: '설정', screen: '설정', state: 'AI 실행 · 로그인 필요', data: 'altered', route: '/settings?section=ai', rules: AI_REQUIRED, settle: 1800 },
  { id: 'G-15', group: '설정', screen: '설정', state: 'AI 실행 · 로그인 대기', data: 'altered', route: '/settings?section=ai', rules: aiState('waiting_login', '브라우저에서 로그인을 마쳐 주세요.'), settle: 1800 },
  { id: 'G-16', group: '설정', screen: '설정', state: 'AI 실행 · 연결 오류와 문제 상세', data: 'altered', route: '/settings?section=ai', rules: { 'runtime:execute': { mode: 'transform', fn: "if (value && value.ok) { value.data.cliConnection = { provider: value.data.activeProvider, status: 'error', message: 'Codex 호출에 실패했습니다.', code: 'cli_exit_nonzero', verifiedAt: null }; } return value;" } }, settle: 1800,
    act: async (page) => { await wait(page, 1500); await text(page, '문제 상세').click().catch(() => undefined); } },
  { id: 'G-17', group: '설정', screen: '설정', state: 'AI 실행 · 프로그램 위치·문서 처리 진단 펼침', route: '/settings?section=diagnostics', settle: 500,
    act: async (page) => {
      await page.getByRole('button', { name: 'PDF 변환 구성 보기' }).click();
      await page.getByText(/본문은 pypdf로 읽고/).waitFor();
      await page.getByRole('button', { name: 'PDF 변환 구성 접기' }).click();
      await page.getByRole('button', { name: '오피스 변환 구성 보기' }).click();
      await page.getByText(/Word와 Excel은 Python으로/).waitFor();
      if (!await page.locator('#runtime-path-python').isVisible()) {
        await page.locator('[data-runtime-diagnostics] summary').filter({ hasText: '추가 경로' }).click();
      }
      for (const id of ['root', 'python']) await page.locator('#runtime-path-' + id).waitFor();
    } },
  { id:'G-17B',group:'설정',screen:'설정',state:'진단 정보 복사 완료',route:'/settings?section=diagnostics',data:'altered',rules:AI_LIMITS,settle:300,
    act:async(page)=>{
      // 테스트가 사용자 클립보드를 덮지 않도록 브라우저 복사 요청만 받습니다.
      await page.evaluate(()=>Object.defineProperty(navigator.clipboard,'writeText',{value:async (text)=>{if(!text)throw new Error('빈 진단');},configurable:true}));
      await page.getByRole('button',{name:'진단 정보 복사'}).click();
      await page.getByText('진단 정보를 복사했습니다.').waitFor();
    } },
  { id:'G-27B',group:'설정',screen:'설정',state:'Python 후보 선택',route:'/settings?section=diagnostics',data:'fixture',rules:AI_LIMITS,settle:600,
    act: pickPython,
    after:async(page)=>{await page.getByRole('button',{name:'취소',exact:true}).click();await page.locator('#runtime-path-python').waitFor();} },
  { id:'G-25B',group:'설정',screen:'설정',state:'위치 저장 후 적용 대기',route:'/settings?section=diagnostics',data:'fixture',rules:AI_LIMITS,settle:700,
    act:async(page,context)=>{
      await pickPython(page,context);
      await page.getByRole('button',{name:'이 프로그램 쓰기'}).click();
      await page.getByRole('button',{name:'되돌리기',exact:true}).waitFor();
      await page.getByText(/위치 점검 통과 · .*앱을 다시 시작/).waitFor();
    },
    after:async(page)=>{
      await page.getByRole('button',{name:'되돌리기',exact:true}).click();
      await page.locator('#runtime-path-python').waitFor();
      const result=await page.evaluate(()=>window.wiki.runtime.execute({operation:'read'}));
      if(!result.ok||result.data.changedPaths.length)throw new Error('변경한 위치 되돌리기 실패');
    } },
  { id: 'G-18', group: '설정', screen: '설정', state: '화면 테마', route: '/settings?section=appearance', settle: 1200 },
  { id: 'G-19', group: '설정', screen: '설정', state: '연결 정보 읽는 중', data: 'altered', route: '/settings?section=ai', rules: { 'runtime:execute': hang }, settle: 800 },
  { id: 'G-20', group: '설정', screen: '테마', state: '다크 테마 · 문서 목록', route: '/settings', settle: 1500,
    act: async (page, context) => { await text(page, '다크').click(); await context.open('/documents'); await wait(page, 1500); } },
  { id: 'G-21', group: '설정', screen: '테마', state: '다크 테마 · 문서 상세', route: doc(SENSOR), settle: 2000 },
  { id: 'G-22', group: '설정', screen: '테마', state: '다크 테마 · AI 채팅', route: '/chat', settle: 2000 },
  { id: 'G-23', group: '설정', screen: '테마', state: '크림 테마 · 문서 목록', route: '/settings', settle: 1500,
    act: async (page, context) => { await text(page, '크림').click(); await context.open('/documents'); await wait(page, 1500); },
    after: async (page, context) => { await context.open('/settings'); await text(page, '화이트').click().catch(() => text(page, '라이트').click()); } },

  // ── 오류 보고 ──────────────────────────────────────────────────────
  { id: 'G-41', group: '공통', screen: '오류 보고', state: '입력됨', route: '/documents', act: async (page) => { await openReport(page); await page.getByLabel('무엇이 잘못됐나요?').fill('문서 목록에서 검색 후 필터를 바꾸면 결과가 비어 보입니다.'); } },
  { id: 'G-42', group: '공통', screen: '오류 보고', state: '보고 중', data: 'altered', route: '/documents', rules: { 'voc:submit': hang },
    act: async (page) => { await openReport(page); await page.getByLabel('무엇이 잘못됐나요?').fill('문서 목록 오류'); await button(page, '보고하기').click(); } },
  { id: 'G-43', group: '공통', screen: '오류 보고', state: '보고 실패', data: 'altered', route: '/documents', rules: { 'voc:submit': fail('서버에 연결할 수 없습니다.') }, settle: 1200,
    act: async (page) => { await openReport(page); await page.getByLabel('무엇이 잘못됐나요?').fill('문서 목록 오류'); await button(page, '보고하기').click(); } },
  { id: 'G-44', group: '공통', screen: '오류 보고', state: '보고 완료', route: '/documents', settle: 1500,
    act: async (page) => { await openReport(page); await page.getByLabel('무엇이 잘못됐나요?').fill('문서 목록 오류'); await button(page, '보고하기').click(); } },
  { id: 'G-51', group: '공통', screen: '오류 보고', state: '화면 사진 찍어 둠(기본 꺼짐)', route: '/documents', settle: 1500,
    act: async (page) => { await wait(page, 1200); await page.getByRole('button', { name: '도움말' }).click(); await page.getByRole('menuitem', { name: '오류 보고…' }).click(); await wait(page, 1500); } },
  { id: 'G-52', group: '공통', screen: '오류 보고', state: '화면 사진과 함께 보고 완료', route: '/documents', settle: 1500,
    act: async (page) => { await wait(page, 1200); await page.getByRole('button', { name: '도움말' }).click(); await page.getByRole('menuitem', { name: '오류 보고…' }).click(); await wait(page, 1500); await page.getByRole('textbox', { name: '무엇이 잘못됐나요?' }).fill('문서 목록 오류'); await page.locator('[data-report-info="screenshot"] button[role="checkbox"]').click(); await button(page, '보고하기').click(); await wait(page, 1500); } },
  { id: 'G-45', group: '공통', screen: '사용자 가이드', state: '화면 크게 보기', route: '/guide', kind: 'overlay', settle: 1200,
    act: async (page) => { await wait(page, 1500); await page.frameLocator('iframe').first().getByText('화면 크게 보기', { exact: true }).first().click(); } },

  // ── 관리자 영역(D-176): 이 계정에 관리자 표시를 주고 실제 서버로 공간·사람을 바꿉니다. ──
  { id: 'M-01', group: '관리자', screen: '관리자', state: '관리자 메뉴 · 공간 목록', settle: 1500,
    act: async (page, context) => {
      await context.admin('admin', '디자인 검토');
      await context.admin('request', '새 동료', '배터리 문서를 봐야 합니다');
      await page.evaluate(async () => { await window.wiki.connection.refreshAccess(); });
      await context.open('/admin');
      await page.getByRole('table', { name: '공간 목록' }).waitFor();
    } },
  { id: 'M-02', group: '관리자', screen: '관리자', state: '사용자 목록', route: '/admin?tab=users', settle: 1500 },
  { id: 'M-03', group: '관리자', screen: '관리자', state: '배정 대기 · 요청 1건', route: '/admin?tab=waiting', settle: 1500 },
  { id: 'M-04', group: '관리자', screen: '관리자', state: '공간 상세 · 사람과 권한', route: '/admin?workspace=sdv-platform', settle: 1800 },
  { id: 'M-05', group: '관리자', screen: '관리자', state: '배정 대기에서 공간에 넣기 · 권한 고르기', route: '/admin?tab=waiting', settle: 800,
    act: async (page) => {
      await page.getByRole('button', { name: '공간에 넣기' }).first().click();
      await page.getByRole('combobox', { name: '넣을 공간' }).click();
      await page.getByRole('option', { name: 'SDV 플랫폼' }).click();
      await page.getByRole('checkbox', { name: '위키 편집' }).click();
    } },
  // 캡처 뒤 Escape가 창을 닫으므로 창이 필요한 다음 장면은 창을 다시 열어 이어 갑니다.
  { id: 'M-06', group: '관리자', screen: '관리자', state: '넣은 뒤 배정 대기 목록', route: '/admin?tab=waiting', settle: 1500,
    act: async (page) => {
      await page.getByRole('button', { name: '공간에 넣기' }).first().click();
      await page.getByRole('combobox', { name: '넣을 공간' }).click();
      await page.getByRole('option', { name: 'SDV 플랫폼' }).click();
      await page.getByRole('checkbox', { name: '위키 편집' }).click();
      await page.getByRole('button', { name: '넣기', exact: true }).click();
      await page.getByText('배정을 기다리는 사람이 없습니다').or(page.getByRole('table', { name: '배정 대기 목록' })).first().waitFor();
    } },
  { id: 'M-07', group: '관리자', screen: '관리자', state: '새 공간 만들기', route: '/admin?new=workspace', settle: 600,
    act: async (page) => {
      await page.getByLabel('공간 이름').fill('배터리 팀');
      await page.getByLabel('공간 ID').fill('battery-team');
    } },
  { id: 'M-08', group: '관리자', screen: '관리자', state: '만든 공간 상세 · 사람 없음', route: '/admin?new=workspace', settle: 1500,
    act: async (page) => {
      await page.getByLabel('공간 이름').fill('배터리 팀');
      await page.getByLabel('공간 ID').fill('battery-team');
      await page.getByRole('button', { name: '공간 만들기' }).click();
      await page.getByRole('heading', { name: '배터리 팀' }).first().waitFor();
      await page.getByText('아직 이 공간에 사람이 없습니다').waitFor();
    } },
  { id: 'M-09', group: '관리자', screen: '관리자', state: '사람 상세 · 소속 공간', route: '/admin?tab=users', settle: 1500,
    act: async (page) => {
      await page.getByRole('button', { name: '새 동료', exact: true }).click();
      await page.getByRole('table', { name: '소속 공간' }).waitFor();
    } },
  { id: 'M-10', group: '관리자', screen: '관리자', state: '변경 기록', route: '/admin?tab=history', settle: 1800 },
  { id: 'M-11', group: '관리자', screen: '관리자', state: '다른 관리자가 먼저 바꿈(충돌)', route: '/admin?workspace=battery-team', settle: 800,
    act: async (page, context) => {
      await page.getByRole('button', { name: '이름 바꾸기' }).click();
      await page.getByLabel('새 이름').fill('배터리 개발팀');
      await context.admin('admin', '다른 관리자');
      await page.getByRole('button', { name: '저장', exact: true }).click();
      await page.getByText('다른 관리자가 먼저 바꿨습니다').waitFor();
    } },
  { id: 'M-12', group: '관리자', screen: '관리자', state: '공간 상세에서 권한 바꾸기 창', route: '/admin?workspace=sdv-platform', settle: 600,
    act: async (page) => {
      await page.getByRole('button', { name: '새 동료 권한 바꾸기' }).click();
      await page.getByRole('button', { name: '공간에서 빼기' }).waitFor();
    } },
  // ── 권한·작업 공간 선택이 다른 경우 ──────────────────────────────────
  { id: 'P-01', group: '권한', screen: '문서 상세', state: '읽기 전용 권한', data: 'altered', route: doc(SENSOR), rules: READ_ONLY, settle: 2000 },
  { id: 'P-02', group: '권한', screen: '문서 등록', state: '등록 권한 없음', data: 'altered', route: '/register', rules: READ_ONLY, settle: 1500 },
  { id: 'P-03', group: '권한', screen: '템플릿 목록', state: '등록 권한 없음', data: 'altered', route: '/templates', rules: READ_ONLY, settle: 1500 },
  { id: 'P-04', group: '권한', screen: '관계 정리(Clean Up)', state: '조회만 가능', data: 'altered', route: map(SENSOR, '&view=cleanup'), rules: READ_ONLY, settle: 2500 },
  { id: 'P-08', group: '권한', screen: '문서별 지도', state: '조회만 가능', data: 'altered', route: map(SENSOR), rules: READ_ONLY, settle: 2500 },
  { id: 'P-05', group: '권한', screen: '검토함', state: '항목 선택 · 검토 권한 없음', data: 'altered', route: '/review', rules: READ_ONLY, settle: 2000,
    act: async (page) => { await wait(page, 1500); await page.locator('[data-review-title]').filter({ hasText: '→ 사용 →' }).first().click(); } },
  { id: 'P-06', group: '권한', screen: '문서 목록', state: '작업 공간 미선택', data: 'altered', route: '/documents', rules: NO_SELECTION, settle: 2000 },
  { id: 'P-07', group: '권한', screen: 'AI 채팅', state: '작업 공간 미선택', data: 'altered', route: '/chat', rules: NO_SELECTION, settle: 1400,
    act: async (page) => {
      // 격리한 시험 계정에 마지막으로 사용한 작업 공간 한 곳을 기록합니다.
      await page.evaluate(async () => {
        const state = await window.wiki.connection.getState();
        if (!state.ok || state.data.status !== 'connected') throw new Error('작업 공간 목록을 읽지 못했습니다.');
        const last = state.data.workspaces.find((item) => item.id === 'sdv-platform')?.id;
        if (!last) throw new Error('시험용 작업 공간이 없습니다.');
        localStorage.setItem('wiki.workspaceUsage.' + state.data.userId, JSON.stringify({
          last, at: { [last]: new Date(Date.now() - 90 * 60_000).toISOString() }, auto: false,
        }));
      });
      await page.reload();
      await page.getByText('이어서', { exact: true }).waitFor();
    } },

  // ── 응답을 바꾸거나 조작을 더해 만드는 나머지 상태 ───────────────────────
  { id: 'A-10', group: '로그인', screen: '로그인', state: '로그인 상태를 불러오지 못함', data: 'altered', route: '/documents',
    rules: { 'connection:get-state': fail('연결 상태를 읽지 못했습니다.'), 'connection:restore-saved': fail('연결 상태를 읽지 못했습니다.') } },
  { id: 'A-11', group: '로그인', screen: '배정 대기', state: '로그아웃 툴팁', data: 'altered', route: '/documents', kind: 'overlay',
    rules: { 'connection:get-state': { mode: 'transform', fn: "if (value && value.ok && value.data.status === 'connected') { value.data.workspaces = []; value.data.selection = null; } return value;" } },
    act: async (page) => { await page.getByRole('button', { name: '로그아웃' }).hover(); await wait(page, 300); } },
  { id: 'G-46', group: '앱 틀', screen: '작업 공간 전환', state: '전환 실패', data: 'altered', route: '/documents',
    rules: { 'connection:select-workspace': fail('작업 공간을 바꾸지 못했습니다.') },
    act: async (page) => { await page.getByRole('button', { name: /SDV 플랫폼/ }).first().click(); await page.getByRole('option', { name: /제품 연구/ }).click(); await wait(page, 800); },
    after: async (page) => { await page.getByText(/온도 센서 인터페이스/).first().waitFor(); } },
  { id: 'G-47', group: '앱 틀', screen: '사이드바', state: '업데이트 설치 중', data: 'altered', route: '/documents', settle: 1500,
    rules: { 'update:status': { mode: 'replace', fn: "return { ok: true, data: { state: 'ready', version: '0.6.7' } };" }, 'update:install': hang },
    act: async (page) => { await wait(page, 1200); await page.getByRole('button', { name: /다시 시작$/ }).click(); } },
  { id: 'G-25', group: '설정', screen: '설정', state: 'AI 실행 · 재시작 필요', data: 'altered', route: '/settings?section=diagnostics', settle: 1800,
    rules: { 'runtime:execute': { mode: 'transform', fn: 'if (value && value.ok) { value.data.restartRequired = true; value.data.saved = true; } return value;' } } },
  { id: 'D-11', group: '문서', screen: '문서 목록', state: '다음 페이지가 있는 목록', data: 'altered', route: '/documents', settle: 1800,
    rules: { 'documents:list': { mode: 'transform', fn: "if (value && value.ok && !args[0].cursor) value.data.nextCursor = 'catalog-next'; return value;" } } },
  { id: 'D-12', group: '문서', screen: '문서 목록', state: '원본 행 휴지통 이동 확인', route: '/documents', kind: 'overlay', settle: 800,
    act: async (page) => { await wait(page, 1500); await page.getByRole('button', { name: /시험-결과.* 더보기$/ }).first().click(); await page.getByRole('menuitem', { name: '휴지통으로 이동' }).click(); } },
  { id: 'D-14', group: '문서', screen: '문서 등록', state: '파일 선택 실패', data: 'altered', route: '/register', settle: 1200,
    rules: { 'sources:choose-file': fail('파일을 읽지 못했습니다.', 'file_read_failed') },
    act: async (page) => { await chooseFiles(page).click(); } },
  { id: 'D-15', group: '문서', screen: '문서 등록', state: '등록 결과 확인 필요(응답 끊김)', data: 'altered', route: '/register', settle: 1500,
    rules: { 'sources:register': { mode: 'replace', fn: "throw new Error('response lost');" } },
    act: async (page) => { await fillPaste(page, '정비 체크리스트', '# 정비 체크리스트\n\n내용\n'); await page.getByRole('button', { name: '문서 등록', exact: true }).last().click(); } },
  { id: 'D-63', group: '문서', screen: '등록 원본 상세', state: '생성된 문서 없음(Wiki 생성 전 원본)', settle: 2000,
    act: async (page, context) => { await context.open(context.tasks.scan.split('#')[1]); await wait(page, 1500); await sourceLink(page).click(); } },
  { id: 'D-57', group: '문서', screen: '문서 상세', state: '빈 본문 저장 경고', route: doc(GLOSSARY), settle: 1200,
    act: async (page) => { await wait(page, 1500); await button(page, '본문 편집').click(); await page.getByLabel('Markdown 본문').fill(''); await button(page, '변경 확인').click(); } },
  { id: 'D-59', group: '문서', screen: '문서 상세', state: '다른 사람이 먼저 수정(충돌)', data: 'altered', route: doc(GLOSSARY), settle: 1500,
    rules: { 'workspace:execute': onOperation('saveDocument', "return { ok: false, error: { code: 'conflict', message: '다른 사람이 먼저 본문을 수정했습니다.', retry: 'reconcile' } };") },
    act: async (page) => { await wait(page, 1500); await button(page, '본문 편집').click(); const area = page.getByLabel('Markdown 본문'); await area.press('ControlOrMeta+End'); await area.pressSequentially('\n추가 용어: 무선 업데이트'); await button(page, '변경 확인').click(); await button(page, '저장').click(); } },
  { id: 'D-56', group: '문서', screen: '문서 상세', state: '관계 원문 위치로 연 문서(근거 위치 강조)', route: map(SENSOR, '&view=reviews'), settle: 2000,
    act: async (page) => { await wait(page, 2000); await page.getByText('차량 제어기 → 사용 → 경고 관리자').first().click(); await wait(page, 1500); await page.getByRole('link', { name: /원문 위치/ }).first().click(); } },
  { id: 'G-34', group: '공통', screen: '휴지통', state: '일부 항목만 확인', data: 'altered', route: '/documents?tab=trash', settle: 1500,
    rules: { 'workspace:execute': { mode: 'transform', fn: "if (value && value.ok && args[0].operation === 'documentTrash') { value.data.data.truncated = true; } return value;" } } },
  { id: 'T-15', group: '템플릿', screen: '템플릿 편집', state: '다른 변경과 충돌', data: 'altered', settle: 1500,
    rules: { 'templates:save': fail('다른 변경이 먼저 저장되었습니다.', 'conflict') },
    act: async (page, context) => { await context.open(context.templateUrl); await wait(page, 1200); await button(page, '편집').click(); await page.getByRole('textbox', { name: '지침' }).fill('각 항목은 표로 정리하세요.'); await button(page, '저장').click(); } },
  // D-186에서 보관 메뉴를 뺐습니다. 다른 기기에서 보관한 뒤 도착한 목록으로 확인합니다.
  { id: 'T-14', group: '템플릿', screen: '템플릿 목록', state: '다른 기기에서 보관한 템플릿이 목록에서 빠짐', data:'altered', route:'/templates',settle:1000,
    rules: { 'templates:list':{mode:'transform', fn:"if(value?.ok)value.data.items=value.data.items.filter(item=>item.name!=='주간 보고 양식');return value;"} },
    act:async(page)=>{await page.getByRole('searchbox').or(page.getByPlaceholder(/찾기|검색/)).first().waitFor();await page.getByText('주간 보고 양식',{exact:true}).waitFor({state:'detached'});} },
  { id: 'O-09', group: '온톨로지', screen: '개념 지도', state: '개념 선택 · 상세 패널', route: '/ontology', settle: 1800,
    act: async (page) => {
      await addWarningManager(page); await wait(page, 2000);
      // 개념 상자는 한 번 누름을 더블클릭과 구분하려고 늦게 처리하므로 키보드(Enter)로 상세를 엽니다.
      const node = page.locator('[aria-label="온톨로지 연결 지도"] button[aria-pressed]').filter({ has: page.locator('strong', { hasText: /^경고 관리자$/ }) }).first();
      await node.focus(); await page.keyboard.press('Enter'); await wait(page, 1500);
    } },
  { id: 'O-0A', group: '온톨로지', screen: '개념 지도', state: '한 단계 넓힘', route: '/ontology', kind: 'overlay', settle: 1000,
    act: async (page) => { await addWarningManager(page); await wait(page, 1800); /* 시안 OE-03: 보기 메뉴 대신 떠 있는 ‘중심’ 칸에서 한 단계 넓힙니다. */ await page.getByRole('button', { name: '한 단계 넓히기' }).click(); } },
  { id: 'O-1A', group: '온톨로지', screen: '원문 근거 정정', state: '정정 입력', settle: 2000,
    act: async (page, context) => { await context.open(map(SENSOR, '&view=reviews')); await wait(page, 2000); await page.getByText('차량 제어기 → 사용 → 경고 관리자').first().click(); await wait(page, 1500); const url = page.url().split('#')[1].replace('mode=review', 'mode=edit'); await context.open(url);
      const lines = page.locator('[aria-label="정정 기준 원문 본문"]');
      const first = lines.getByRole('button', {pressed: true}).first();
      const line = Number.parseInt(await first.getAttribute('aria-label'),10);
      await lines.getByRole('button',{name:new RegExp('^'+(line+1)+'행 ')}).click({modifiers:['Shift']});
      await page.getByText(/원래 .*까지 넓힘/u).waitFor();
    } },
  { id: 'O-1B', group: '온톨로지', screen: '문서별 지도', state: '새 관계 저장 완료', route: map(SENSOR, '&view=relation-new'), settle: 2000,
    act: async (page) => {
      await wait(page, 2500);
      const panel = page.getByRole('region', { name: '새 관계' }); const pick = async (index, label) => { const field = panel.locator('input[role="combobox"]').nth(index); await field.fill(label); await wait(page, 800); await page.getByRole('option', { name: new RegExp(label) }).first().click(); };
      await pick(0, '경고 관리자'); await panel.locator('select').first().selectOption('related_to'); await pick(0, 'CAN 버스');
      await panel.getByRole('button', { name: '직접 쓰기' }).click().catch(() => undefined); await panel.locator('textarea').first().fill('경고 신호가 CAN 버스로 전달됨');
      await button(page, '관계 저장').click(); } },
  { id: 'R-09', group: '검토함', screen: '검토함', state: '목록을 새로 확인해 주세요', data: 'altered', route: '/review', settle: 2000,
    rules: { 'workspace:execute': { mode: 'transform', fn: "if (value && value.ok && args[0].operation === 'reviewQueue') { value.data.data.requires_refresh = true; } return value;" } } },
  { id: 'S-09', group: 'AI 세션', screen: 'AI 세션', state: '문서에서 들어왔지만 걸린 작업 없음', route: '/sessions?document=' + encodeURIComponent('센서-점검-기준.md'), settle: 2000 },
  { id: 'S-0A', group: 'AI 세션', screen: '분석 작업 상세', state: 'AI 세션에서 연 문서 분석(실제 기록)', route: '/sessions', settle: 2500,
    act: async (page, context) => { await wait(page, 1500); const href = await page.evaluate(() => [...document.querySelectorAll('a')].map((a) => a.getAttribute('href') ?? '').find((h) => h.includes('jobId'))); if (!href) throw new Error('분석 작업 링크 없음'); await context.open(href.replace(/^#/, '')); } },
  // ── 12-15 시안 대조용으로 새로 만든 장면 ──────────────────────────────
  { id: 'G-60', group: '공통', screen: '앱 틀', state: '진행 중 작업 트레이', route: '/chat', kind: 'overlay', settle: 800,
    act: async (page, context) => { await freshChat(page); await ask(page, '배터리 관리 기준을 정리해줘 #느림'); await wait(page, 1500); await context.open('/documents'); await wait(page, 1500); await page.getByRole('button', { name: /^작업 트레이/ }).click(); },
    // 뒤 장면(C-24 모델 메뉴)이 답변 중이라 막히지 않게 느린 질문을 멈춥니다.
    after: async (page, context) => { await page.keyboard.press('Escape'); await context.open('/chat'); await wait(page, 1000); await button(page, '응답 중단').click(); await wait(page, 2000); } },
  { id: 'G-61', group: '공통', screen: '앱 틀', state: 'AI 단추 메뉴', route: '/documents', kind: 'overlay', settle: 800,
    act: async (page) => { await wait(page, 1500); await page.locator('[data-slot=ai-status-trigger]').click(); } },
  { id: 'G-62', group: '공통', screen: '앱 틀', state: '도움말 메뉴', route: '/documents', kind: 'overlay', settle: 800,
    act: async (page) => { await wait(page, 1500); await button(page, '도움말').click(); } },
  { id: 'S-0B', group: 'AI 세션', screen: '분석 작업 상세', state: '불러오는 중', data: 'altered', route: '/jobs?jobId=' + 'a'.repeat(32), rules: { 'analysis:read': hang }, settle: 800 },
  { id: 'C-24', group: 'AI 채팅', screen: 'AI 채팅', state: '모델 선택 메뉴(Claude)', data: 'altered', route: '/chat', kind: 'overlay', settle: 800,
    rules: { 'runtime:execute': { mode: 'transform', fn: "if (value && value.ok) { value.data.activeProvider = 'claude'; value.data.cliConnection = {provider:'claude',status:'connected',message:'연결됨',code:null,verifiedAt:new Date().toISOString()}; } return value;" } },
    act: async (page) => { await freshChat(page); await page.getByRole('button', { name: /답할 AI 고르기/ }).click(); } },

  { id: 'T-16', group: '템플릿', screen: '템플릿 상세', state: '보관된 템플릿', data:'altered', settle: 1500,
    rules:{'templates:read':{mode:'transform',fn:"if(value?.ok)value.data.template.archived=true;return value;"}},
    act: async (page, context) => { await context.open(context.templateUrl); await page.getByText(/보관된 템플릿입니다/).waitFor(); } },
  { id: 'C-25', group: 'AI 채팅', screen: 'AI 채팅', state: '파일로 만든 답변 카드', data: 'altered', route: '/chat', settle: 2500, rules: FILE_ANSWER,
    act: async (page, context) => { await freshChat(page); await ask(page, '센서 경고 조건을 정리해줘'); await waitAnswer(page); await wait(page, 1500); await context.open('/chat'); } },
  { id: 'C-26', group: 'AI 채팅', screen: 'AI 채팅', state: '답변 내려받기 형식 메뉴', data: 'altered', route: '/chat', kind: 'overlay', settle: 1000, rules: FILE_ANSWER,
    act: async (page) => { await wait(page, 2500); await page.getByRole('button', { name: /다른 형식으로|내려받기/ }).last().click(); } },
  { id: 'C-27', group: 'AI 채팅', screen: 'AI 채팅', state: '서버 연결 끊김', data: 'altered', route: '/chat', settle: 2000,
    rules: { 'connection:get-state': { mode: 'transform', fn: 'if (value && value.ok && value.data.status === "connected") value.data.serverUnreachable = true; return value;' } } },
  { id: 'C-28', group: 'AI 채팅', screen: 'AI 채팅', state: '긴 질문 접힘·더 보기', route: '/chat', settle: 1500,
    act: async (page) => { await freshChat(page); await ask(page, Array.from({ length: 12 }, (_, index) => `${index + 1}. 센서 경고 조건 ${index + 1}번 항목을 확인해 주세요.`).join('\n')); await page.getByRole('log', { name: '질문과 답변' }).getByRole('article').filter({ hasText: '답변' }).last().waitFor({ timeout: 60000 }); } },
  { id: 'C-31', group: 'AI 채팅', screen: '산출물', state: '저장된 결과물 보기', data: 'fixture', settle: 2500, rules: savedWithBasis('current'),
    act: async (page, context) => { await context.open('/review'); await wait(page, 2000); await context.open('/artifact?artifactId=' + 'c'.repeat(32)); } },
  { id: 'C-31B', group: 'AI 채팅', screen: '산출물', state: '저장 뒤 근거가 바뀜', data: 'fixture', settle: 500, rules: savedWithBasis('previous'),
    act: async (page, context) => {
      await context.open('/review'); await wait(page, 2000); await context.open('/artifact?artifactId=' + 'c'.repeat(32));
      await page.getByText(/버전 2 → 3/).first().waitFor();
      await page.locator('mark').filter({ hasText: '110℃' }).first().waitFor();
    } },
  { id: 'C-32', group: 'AI 채팅', screen: '산출물', state: '본문 편집', data: 'fixture', settle: 2000, rules: SAVED_RESULT,
    act: async (page, context) => { await context.open('/review'); await wait(page, 2000); await context.open('/artifact?artifactId=' + 'c'.repeat(32) + '&mode=edit'); } },
  { id: 'C-33', group: 'AI 채팅', screen: '산출물', state: '결과물을 읽지 못함', data: 'altered', route: '/artifact?artifactId=' + 'd'.repeat(32), settle: 2000,
    rules: { 'workspace:execute': opFail('savedResult', '저장 결과를 읽지 못했습니다.') } },

  { id: 'G-26', group: '설정', screen: '설정', state: '계정 사용량 패널', data: 'altered', route: '/settings?section=ai', settle: 2000,
    rules: { ...AI_VERIFIED, 'ai-sessions:read': USAGE },
    act: async (page) => { await wait(page, 1500); await page.locator('#account-usage').scrollIntoViewIfNeeded(); } },

  // ── 남은 상태(2026-11-27): 로그인 경고·상태줄·목록 갱신·등록 범위·관계 판단 저장·검토함 조회 안내·채팅·산출물·세션·설정 ──
  { id: 'A-12', group: '로그인', screen: '로그인', state: '저장한 로그인에 경고가 있음', data: 'altered', route: '/documents', settle: 1500,
    rules: { 'connection:get-state': { mode: 'transform', fn: "if (!value || !value.ok) return value; return { ok: true, data: { status: 'disconnected', ...(value.data.rememberedAccount ? { rememberedAccount: value.data.rememberedAccount } : {}), warning: '계정 기억 파일을 읽지 못해 자동 로그인을 차단했습니다.' } };" } } },
  // 시안 LG-01: 이 PC에 로그인한 기록이 있으면 최근 계정을 먼저 보입니다.
  { id: 'A-13', group: '로그인', screen: '로그인', state: '최근 계정 고르기(기록 있음)', data: 'altered', route: '/documents', settle: 1500,
    rules: RECENT_ACCOUNTS },
  { id: 'A-13B', group: '로그인', screen: '로그인', state: '최근 계정 로그인 중', data: 'altered', route: '/documents',
    rules: { ...RECENT_ACCOUNTS, 'connection:authenticate': hang }, act: loginRecent },
  { id: 'A-13C', group: '로그인', screen: '로그인', state: '최근 계정 로그인 실패', data: 'altered', route: '/documents',
    rules: { ...RECENT_ACCOUNTS, 'connection:authenticate': fail('계정 정보를 확인하고 다시 로그인해 주세요.', 'unauthorized') }, act: loginRecent },
  { id: 'A-15', group: '로그인', screen: '로그인', state: '최근 계정에서 다른 계정으로 로그인', data: 'altered', route: '/documents', settle: 1000,
    rules: { 'connection:get-state': { mode: 'transform', fn: "if (!value || !value.ok) return value; const server = (value.data.rememberedAccount && value.data.rememberedAccount.serverUrl) || 'http://127.0.0.1:8787'; return { ok: true, data: { status: 'disconnected', recentAccounts: [{ name: '디자인 검토', serverUrl: server }] } };" } },
    act: async (page) => { await wait(page, 1200); await button(page, '다른 계정으로 로그인').click(); } },
  { id: 'A-15B', group: '로그인', screen: '로그인', state: '최근 계정이 있을 때 직접 로그인 실패', data: 'altered', route: '/documents', settle: 700,
    rules: { ...RECENT_ACCOUNTS, 'connection:authenticate': fail('계정 정보를 확인하고 다시 로그인해 주세요.', 'unauthorized') },
    act: async (page, context) => {
      await button(page, '다른 계정으로 로그인').click();
      await page.getByRole('textbox', { name: '계정 이름' }).fill('다른 사용자');
      await page.getByRole('textbox', { name: '서버 주소' }).fill(context.serverUrl);
      await button(page, '로그인').click();
      await page.getByRole('textbox', { name: '계정 이름' }).and(page.locator('[aria-invalid="true"]')).waitFor();
      await button(page, '최근 계정').waitFor();
    } },
  { id: 'G-63', group: '공통', screen: '사용자 가이드', state: '따라 하기', route: '/guide?mode=do', settle: 1500 },
  { id: 'G-48', group: '앱 틀', screen: '상태줄', state: '연결 확인 중', data: 'altered', route: '/documents', settle: 1200,
    // 시안 FR-10: 목록을 연 뒤 다시 확인하는 동안의 모습입니다. 그 뒤의 상태 조회만 멈춥니다.
    act: async (page, context) => { await wait(page, 1500); await context.rules({ 'connection:get-state': hang }); await page.evaluate(() => window.dispatchEvent(new Event('focus'))); } },
  { id: 'G-49', group: '앱 틀', screen: '상태줄', state: '연결 상태 확인 실패', data: 'altered', route: '/documents', settle: 1200,
    act: async (page, context) => { await wait(page, 1500); await context.rules({ 'connection:get-state': fail('연결 상태를 읽지 못했습니다.', 'connection_state_failed') }); await page.evaluate(() => window.dispatchEvent(new Event('focus'))); } },
  { id: 'G-4A', group: '앱 틀', screen: '상태줄', state: '서버 연결 끊김', data: 'altered', route: '/documents', settle: 1200,
    // 시안 FR-11: 연결 설정은 그대로이고 서버에 닿지 못하는 상태입니다.
    act: async (page, context) => { await wait(page, 1500); await context.rules({ 'connection:get-state': { mode: 'replace', fn: "return next().then((value) => value && value.ok && value.data.status === 'connected' ? { ...value, data: { ...value.data, serverUnreachable: true } } : value);" } }); await page.evaluate(() => window.dispatchEvent(new Event('focus'))); } },
  { id: 'D-13', group: '문서', screen: '문서 목록', state: '목록 갱신 중(이전 목록 유지)', data: 'altered', route: '/documents', settle: 500,
    act: async (page, context) => { await wait(page, 1800); await context.rules({ 'documents:list': hang }); const box = page.getByLabel('문서 검색').first(); await box.fill(''); await box.press('Enter'); } },
  { id: 'D-17', group: '문서', screen: '문서 목록', state: '목록 갱신 실패(이전 목록 유지)', data: 'altered', route: '/documents', settle: 1500,
    act: async (page, context) => { await wait(page, 1800); await context.rules({ 'documents:list': fail('서버에 연결할 수 없습니다.') }); const box = page.getByLabel('문서 검색').first(); await box.fill(''); await box.press('Enter'); } },
  { id: 'D-18', group: '문서', screen: '문서 등록', state: '작업 공간 확인 중', data: 'altered', route: '/register', settle: 600,
    act: async (page, context) => { await wait(page, 1500); await context.rules({ 'connection:get-state': hang }); await page.evaluate(() => window.dispatchEvent(new Event('wiki-connection-changed'))); } },
  { id: 'D-1A', group: '문서', screen: '문서 등록', state: '작업 범위를 다시 확인해 주세요', data: 'altered', route: '/register', settle: 1500,
    rules: { 'sources:register': fail('작업 공간 권한이 바뀌어 원본을 저장하지 않았습니다.', 'scope_changed_before_write') },
    act: async (page) => { await fillPaste(page, '정비 체크리스트', '# 정비 체크리스트\n\n내용\n'); await page.getByRole('button', { name: '문서 등록', exact: true }).last().click(); } },
  { id: 'O-1C', group: '온톨로지', screen: '관계 검토', state: '판단 저장 여부를 확인하지 못함', data: 'altered', route: map(SENSOR, '&view=reviews'), settle: 1500,
    rules: reviewSave("throw new Error('response lost');"), act: judge },
  { id: 'O-1E', group: '온톨로지', screen: '문서별 관계 검토', state: '판단 끝', data: 'altered', route: map(SENSOR, '&view=reviews'), settle: 2500,
    rules: { 'knowledge:read': { mode: 'transform', fn: "if (value && value.ok && value.data.document === '설계/온도-센서-인터페이스.md') { for (const list of [value.data.claims, value.data.currentClaims]) for (const c of list || []) c.decision = c.decision === 'unreviewed' ? 'accept' : c.decision; } return value;" } } },
  { id: 'O-1D', group: '온톨로지', screen: '관계 검토', state: '다른 판단과 충돌', data: 'altered', route: map(SENSOR, '&view=reviews'), settle: 1500,
    rules: reviewSave("return { ok: false, error: { code: 'conflict', message: '다른 사용자가 먼저 이 관계를 판단했습니다.', status: 409 } };"), act: judge },
  { id: 'R-08', group: '검토함', screen: '검토함', state: '조회 안내 · 일부 대상 확인 못함', data: 'altered', route: '/review', settle: 2500,
    // 화면은 '범위 완료'와 '건너뛴 대상'이 서로 맞는지 검사하므로 두 값을 함께 바꿉니다.
    rules: { 'workspace:execute': { mode: 'transform', fn: "if (value && value.ok && args[0].operation === 'reviewQueue') { const d = value.data.data; d.skipped = [{ kind: 'document', reference: '정책/보안-점검.md', code: 'read_failed' }]; d.scope_complete = false; d.complete = false; } return value;" } } },
  { id: 'C-36', group: 'AI 채팅', screen: 'AI 채팅', state: '질문 작성 중 대화가 갱신됨', data: 'altered', route: '/chat', settle: 2000,
    act: async (page, context) => {
      await freshChat(page); await ask(page, '온도 센서 측정 주기를 알려줘'); await waitAnswer(page); await wait(page, 2500);
      await page.getByLabel(/^(질문|답변)$/).first().fill('경고 해제 기준도 함께 정리해줘'); await wait(page, 1500);
      // 다른 기기가 같은 대화를 바꾼 것처럼 대화 판본만 바꿔 돌려줍니다.
      await context.rules({ 'workspace:execute': { mode: 'transform', fn: "if (value && value.ok && args[0].operation === 'conversation') value.data.data.revision = 'f'.repeat(64); return value;" } });
      await context.open('/chat'); await wait(page, 2500);
    } },
  { id: 'C-37', group: 'AI 채팅', screen: 'AI 채팅', state: '보관된 초안을 읽지 못함', data: 'altered', route: '/chat', settle: 2000,
    rules: { 'recovery:execute': fail('보호 저장소를 읽지 못했습니다.', 'recovery_unavailable') } },
  { id: 'C-39', group: 'AI 채팅', screen: '산출물', state: '결과물 생성 중(실행 중인 질문)', settle: 2000,
    rules: { 'question-runs:start': { mode: 'transform', fn: 'globalThis.__catalogRunId = args[0].questionRunId; return value;' } },
    act: async (page, context) => { await context.open('/chat'); await freshChat(page); await ask(page, '배터리 점검 보고서를 만들어줘 #느림'); await wait(page, 3000); const id = await context.application.evaluate(() => globalThis.__catalogRunId); if (!id) throw new Error('실행 ID 없음'); await context.open('/artifact?questionRunId=' + id); } },
  { id: 'C-3A', group: 'AI 채팅', screen: '산출물', state: '이전 저장 결과를 확인해야 함(응답 끊김 뒤 다시 엶)', data: 'fixture', settle: 2000,
    rules: ARTIFACT_DRAFTS("throw new Error('response lost');"),
    act: async (page, context) => { const id = 'b2'.repeat(16); await openArtifact(page, context, id, '&mode=edit'); await saveArtifact(page); await context.open('/artifact?artifactId=' + id); } },
  { id: 'C-3B', group: 'AI 채팅', screen: '산출물', state: '다른 변경과 충돌 · 최신 서버 초안 비교', data: 'fixture', settle: 1500,
    rules: ARTIFACT_DRAFTS("s.latest = { title: '센서 점검 요약', content: '# 센서 점검 요약\\n\\n- 냉각수 온도 경고 기준: 112℃(다른 기기에서 수정)\\n- 측정 주기: 100 ms\\n' }; return { ok: false, error: { code: 'conflict', message: '다른 기기에서 이 초안을 먼저 저장했습니다.', status: 409 } };"),
    act: async (page, context) => { await openArtifact(page, context, 'a1'.repeat(16), '&mode=edit'); await saveArtifact(page); await button(page, '최신 초안 읽기').click(); } },
  { id: 'C-3D', group: 'AI 채팅', screen: '산출물', state: '저장 응답 유실 뒤 다른 기기에서 수정한 초안 비교', data: 'fixture',
    rules: ARTIFACT_DRAFTS(`
      const { request_id, title, content } = request.input;
      const other = 'f'.repeat(32);
      s.latest = { title, content: '다른 기기에서 수정한 본문' };
      s.requests[request_id] = '3'.repeat(64);
      s.requests[other] = '4'.repeat(64);
      s.events = [{ id: request_id, operation: 'edit', title, content }, { id: other, operation: 'edit', ...s.latest }];
      throw new Error('저장 응답 유실');
    `),
    act: async (page, context) => {
      await openArtifact(page, context, 'a3'.repeat(16), '&mode=edit');
      await saveArtifact(page);
      await button(page, '저장 결과 확인').click();
      const comparison = page.getByLabel('최신 초안 비교');
      await comparison.getByText('다른 기기에서 수정한 본문').first().waitFor();
      if (!(await page.locator('textarea').first().inputValue()).includes('105℃(현장 확인)') ||
          !await button(page, '개인 초안 저장').isDisabled() ||
          !await button(page, '최신 초안으로 병합 편집 시작').isEnabled())
        throw new Error('저장 확인 뒤 내 입력과 충돌 상태를 보존해야 합니다.');
    } },
  { id: 'C-3E', group: 'AI 채팅', screen: '산출물', state: '전송 한도 초과 뒤 본문을 줄여 개인 초안 저장', data: 'fixture',
    rules: ARTIFACT_DRAFTS(`
      const { request_id, expected_revision, title, content } = request.input;
      if (!s.rejected) {
        s.rejected = request_id;
        return { ok: false, error: { code: 'request_too_large', message: '초안 요청이 전송 한도를 초과했습니다.' } };
      }
      if (request_id === s.rejected || expected_revision !== '1'.repeat(64) || content !== '짧은 본문')
        throw new Error('원래 초안 판본과 수정한 본문으로 새 요청을 보내야 합니다.');
      s.latest = { title, content };
      s.requests[request_id] = '3'.repeat(64);
      s.events = [{ id: request_id, operation: 'edit', title, content }];
      return reply(draft('2'.repeat(64)));
    `),
    act: async (page, context) => {
      await openArtifact(page, context, 'a4'.repeat(16), '&mode=edit');
      await saveArtifact(page);
      await page.getByText('초안 요청이 전송 한도를 초과했습니다.').waitFor();
      const body = page.getByLabel('결과물 Markdown 본문');
      if (!(await body.inputValue()).includes('105℃(현장 확인)')) throw new Error('거절된 본문을 보존해야 합니다.');
      await body.fill('짧은 본문');
      const save = button(page, '개인 초안 저장');
      if (!await save.isEnabled()) throw new Error('전송 전 거절된 초안은 수정 후 다시 저장할 수 있어야 합니다.');
      await save.click();
      await page.getByText('개인 편집 초안을 저장했습니다.').waitFor();
    } },
  { id: 'C-3C', group: 'AI 채팅', screen: '산출물', state: '파일을 내려받지 못함', data: 'fixture', settle: 1500,
    rules: { ...SAVED_RESULT, 'file-exports:markdown': fail('저장할 위치에 파일을 쓰지 못했습니다.', 'export_failed') },
    act: async (page, context) => { await openArtifact(page, context, 'c'.repeat(32)); await button(page, '내려받기').click(); } },
  // '더 불러오기'는 원본·문서에서 들어온 '이 대상의 작업' 목록에만 있습니다. 시험 환경의 등록은 분석 작업이
  // 시작 전에 머물러 목록이 비므로, 현재 사용자 범위의 끝난 작업 두 건을 임시 데이터로 넣습니다.
  { id: 'S-11', group: 'AI 세션', screen: 'AI 세션', state: '이 원본의 작업 · 더 불러오기', data: 'fixture', settle: 1500,
    act: async (page, context) => {
      await context.open('/sessions'); await wait(page, 1500);
      const state = await page.evaluate(() => window.wiki.connection.getState());
      const scope = state.data; const tenant = scope.selection.tenant; const profile = scope.selection.profile ?? 'default';
      const job = (id, reported, created) => ({ actor: { user_id: scope.userId, tenant, profile_id: profile, domain: null, viewpoint: null, policy_revision: scope.policyRevision }, job_id: id, tenant, user_id: scope.userId, request_id: id, created_at: created, source_ref: { source_id: 'b'.repeat(32), source_version: 'c'.repeat(32), source_sha256: 'd'.repeat(64), size_bytes: 2048, registration_revision: 'e'.repeat(64) }, targets: [{ document: '센서-점검-기준.md', source_revision: null, state_revision: null }], outputs: ['wiki'], state: 'awaiting_cli', run_id: null, reported_status: reported, job_revision: '7'.repeat(64), events: [], lease_status: 'none', lease_expires_at: null, basis_status: 'current', blockers: [], input_readiness: 'ready', result_summary: { status: 'not_started', saved_count: 0, required_count: 1, results: [] } });
      const items = [job('1'.repeat(32), 'stopped', '2026-11-26T09:10:00Z'), job('2'.repeat(32), 'failed', '2026-11-25T15:40:00Z')];
      await context.rules({ 'analysis:list': { mode: 'transform', fn: `if (value && value.ok) { value.data.items = ${JSON.stringify(items)}; value.data.complete = false; value.data.nextCursor = args[0].cursor ? null : 'catalog-next'; } return value;` } });
      await context.open('/sessions?sourceId=' + 'b'.repeat(32)); await wait(page, 2500);
      await button(page, '더 불러오기').scrollIntoViewIfNeeded();
    } },
  { id: 'G-27', group: '설정', screen: '설정', state: 'AI 실행 · 문서 처리 프로그램 선택 필요', data: 'altered', route: '/settings?section=diagnostics', settle: 1800,
    rules: { 'runtime:execute': { mode: 'transform', fn: "if (value && value.ok) { value.data.cliConnection = { provider: value.data.activeProvider, status: 'connected', message: '연결됨', code: null, verifiedAt: new Date().toISOString() }; value.data.settings.root = ''; } return value;" } } },
  { id:'C-38B', group:'AI 채팅', screen:'AI 채팅', state:'이전 답변을 남기고 후속 질문의 저장 결과 확인 중', data:'altered',route:'/chat',settle:250,
    act:async(page,context)=>{
      await freshChat(page);
      await ask(page,'온도 센서 경고 조건을 알려줘');
      await page.locator('[data-chat-sources]').first().waitFor({timeout:60000});
      await context.rules({'workspace:execute':onOperation('appendTurn',"return next().then(()=>{throw new Error('response lost')});")});
      // 첫 답을 그린 뒤 완료 처리가 끝나야 후속 질문을 보낼 수 있습니다.
      await page.getByLabel('질문',{exact:true}).first().fill('그 조건 중 정비 모드에 적용되는 부분도 정리해줘');
      await button(page,'질문 보내기').click();
      await button(page,'다시 확인').waitFor({timeout:15000});
      await context.rules({'workspace:execute':onOperation('personalReceipt','return new Promise(resolve=>setTimeout(resolve,5000)).then(()=>next());')});
      await button(page,'다시 확인').click();
      await page.getByRole('button',{name:'확인하는 중'}).waitFor({timeout:5000});
    },
    after:async(page,context)=>{await context.rules({});await page.locator('[data-chat-save-status]').waitFor({state:'hidden',timeout:12000});}},
  // 저장 미확인은 같은 작업 공간의 다음 질문을 막으므로 채팅 장면 맨 뒤에 두고 끝나면 ‘다시 확인’으로 풉니다.
  { id: 'C-38', group: 'AI 채팅', screen: 'AI 채팅', state: '저장 결과 확인 필요(응답 끊김)', data: 'altered', route: '/chat', settle: 2000,
    act: async (page, context) => { await freshChat(page); await context.rules({ 'workspace:execute': onOperation('createConversation', "throw new Error('response lost');") }); await ask(page, '정비 주기 기준을 정리해줘'); await wait(page, 2500); },
    after: async (page, context) => { await context.rules({}); await button(page, '다시 확인').click().catch(() => undefined); await wait(page, 2500); } },

  { id:'D-10B',group:'문서',screen:'문서 목록',state:'원본 행에서 AI 연결 필요',route:'/documents',data:'altered',rules:AI_REQUIRED,
    act:async(page)=>{await page.getByText('AI 연결 필요',{exact:true}).first().waitFor();} },
  { id:'D-3W',group:'문서',screen:'등록 진행',state:'Word 구조 읽기와 관계 추출',settle:700,
    act:async(page,context)=>{
      await copyFile(join(context.files,'센서-점검-기준.docx'),join(context.files,'경고-검사-기준.docx'));
      await registerFile(page,context,'경고-검사-기준.docx');
      await page.locator('[data-stage="convert"][data-state="complete"]').waitFor({timeout:40000});
      await page.locator('[data-stage="ontology"]:is([data-state="failed"],[data-state="stopped"],[data-state="complete"])').waitFor({timeout:75000});
    } },
  { id:'D-23B',group:'문서',screen:'문서 등록',state:'파일 3개와 판본 선택',route:'/register',settle:500,
    act:async(page,context)=>{await pickBatch(page,context,'');await page.getByRole('button',{name:/버전 .* 올리기/}).first().waitFor();} },
  { id:'D-25B',group:'문서',screen:'문서 등록',state:'여러 파일 등록 중',route:'/register',data:'altered',settle:0,
    rules:{'sources:register':{mode:'replace',fn:"const count=globalThis.__catalogState.count=(globalThis.__catalogState.count??0)+1; if(count<3) return next(); return hold();"}},
    act:async(page,context)=>{await pickBatch(page,context,'검사-');await button(page,'3개 등록').click();await page.getByText(/올립니다 · 2 \/ 3/).first().waitFor({timeout:30000});} },
  { id:'D-26B',group:'문서',screen:'문서 등록',state:'마지막 파일만 저장 실패',route:'/register',data:'altered',settle:300,
    rules:{'sources:register':{mode:'replace',fn:"const count=globalThis.__catalogState.count=(globalThis.__catalogState.count??0)+1; if(count<3) return next(); return {ok:false,error:{code:'storage_failed',message:'서버에 저장하지 못했습니다.'}};"}},
    act:async(page,context)=>{await pickBatch(page,context,'시험-');await button(page,'3개 등록').click();await page.getByRole('button',{name:'이 파일만 다시'}).first().waitFor({timeout:30000});} },

  // ── 빈 작업 공간: 모든 목록의 빈 상태 ────────────────────────────────
  { id: 'E-00', group: '빈 상태', screen: '작업 공간 전환', state: '전환 중', data: 'altered', required: true, route: '/documents', settle: 300,
    rules: { 'connection:select-workspace': hang },
    act: async (page) => { await page.getByRole('button', { name: /SDV 플랫폼/ }).first().click(); await page.getByRole('option', { name: /제품 연구/ }).click(); },
    after: async (page, context) => {
      await context.application.evaluate(() => { globalThis.__catalogRules = {}; });
      await context.open('/documents');
      await page.getByRole('button', { name: /SDV 플랫폼/ }).first().click();
      await page.getByRole('option', { name: /제품 연구/ }).click();
      await page.getByRole('button', { name: /제품 연구/ }).first().waitFor();
    } },
  { id: 'E-01', group: '빈 상태', screen: '문서 목록', state: '첫 문서 등록 안내', route: '/documents', settle: 2500 },
  { id: 'E-02', group: '빈 상태', screen: '온톨로지', state: '문서 없음', route: '/ontology', settle: 2500 },
  { id: 'E-03', group: '빈 상태', screen: '검토함', state: '검토할 항목 없음', route: '/review', settle: 2500 },
  { id: 'E-04', group: '빈 상태', screen: '휴지통', state: '비어 있음', route: '/documents?tab=trash', settle: 2000 },
  { id: 'E-05', group: '빈 상태', screen: '템플릿 목록', state: '비어 있음', route: '/templates', settle: 2000 },
  { id: 'E-06', group: '빈 상태', screen: 'AI 채팅', state: '대화 목록 비어 있음', route: '/chat?panel=history', size: { width:1060, height:760 }, settle: 1200,
    act: async(page)=>{ await page.locator('[data-slot="history-backdrop"]').waitFor(); await page.getByText('아직 대화가 없습니다').waitFor(); },
    after: async(page)=>{ await page.keyboard.press('Escape'); await page.locator('[data-slot="history-backdrop"]').waitFor({state:'hidden'}); } },
  // E-07(읽지 않은 알림 없음)은 할 일·소식을 한 목록으로 합친 TD-05에서 ‘읽지 않음’ 거르기가 없어져 뺐습니다.
  { id: 'E-08', group: '빈 상태', screen: '문서별 지도', state: '검토할 문서 없음', route: map('없는.md', '&view=reviews'), settle: 2500 },
  // 템플릿 파일 답변은 검토 판단이 없는 자료에서만 만들어지므로(서버 규칙) 판단이 없는 '제품 연구'에서 실제로 만듭니다.
  { id: 'C-34', group: 'AI 채팅', screen: 'AI 채팅', state: '템플릿 양식으로 만든 파일 답변', route: '/templates?mode=register', settle: 2500,
    act: async (page, context) => {
      await page.getByLabel('이름', { exact: true }).fill('주간 보고 양식'); await context.queue([join(context.files, '주간보고.docx')]); await page.getByRole('button', { name: /고르기/ }).click(); await page.getByLabel('지침').fill('각 항목은 한 문장으로 요약하세요.'); await button(page, '저장').click(); await page.waitForURL(/templateId=/, { timeout: 20000 }); await wait(page, 1000);
      await context.open('/chat'); await freshChat(page); await button(page, '옵션 열기').click(); await page.getByRole('menuitem', { name: /템플릿/ }).click(); await page.getByRole('radio', { name: /주간 보고 양식/ }).first().click(); await page.getByRole('button', { name: /질문하기$/ }).click();
      await ask(page, '이번 주 점검 결과를 양식으로 정리해줘 #템플릿');
      await page.getByText(/주간 보고 양식 템플릿 · .*KB/).first().waitFor({ timeout: 60000 });
    } },
  { id: 'C-35', group: 'AI 채팅', screen: 'AI 채팅', state: '템플릿 파일을 만들지 못함 · 파일 다시 만들기', data: 'altered', route: '/chat', settle: 2500,
    rules: { 'templates:prepare-result': fail('템플릿 파일을 만들지 못했습니다. 잠시 후 다시 시도해 주세요.', 'template_render_failed') } },
];
