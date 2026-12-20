// 화면·상태 목록. id는 사용자가 고를 때 쓰는 고정 번호이며 group은 화면 묶음입니다.
// data: real(격리 서버의 실제 응답) · altered(실제 응답 일부를 바꿈) · fixture(응답 전체를 대신함)

const ACCOUNT = '디자인 검토';

/** 로그인 전 화면과 가입·배정·자료 준비. 뒤 화면의 전제이므로 필터와 관계없이 실행합니다. */
export const authScenarios = [
  {
    id: 'A-01',
    group: '로그인',
    screen: '로그인',
    state: '첫 실행 · 로그인 탭',
    required: true,
    after: async (page) => {
      await page.getByRole('button', { name: '로그인', exact: true }).click();
      await page.getByText('이름을 입력해 주세요.', { exact: true }).waitFor();
      await page.getByText('서버 주소를 입력해 주세요.', { exact: true }).waitFor();
    },
  },
  {
    id: 'A-02',
    group: '로그인',
    screen: '로그인',
    state: '회원가입 탭',
    required: true,
    act: async (page) => {
      await page.getByText('회원가입', { exact: true }).click();
    },
    after: async (page) => {
      await page.getByRole('button', { name: '가입하고 시작', exact: true }).click();
      await page.getByText('이름을 입력해 주세요.', { exact: true }).waitFor();
      await page.getByText('서버 주소를 입력해 주세요.', { exact: true }).waitFor();
    },
  },
  {
    id: 'A-03',
    group: '로그인',
    screen: '로그인',
    state: '없는 계정으로 로그인 실패',
    required: true,
    act: async (page, context) => {
      await page.getByText('로그인', { exact: true }).first().click();
      await page.getByRole('textbox', { name: '계정 이름' }).fill('없는 사용자');
      await page.getByRole('textbox', { name: '서버 주소' }).fill(context.serverUrl);
      await page.getByRole('button', { name: '로그인', exact: true }).click();
      await page.waitForTimeout(1500);
    },
  },
  {
    id: 'A-04',
    group: '로그인',
    screen: '로그인',
    state: '가입 처리 중',
    data: 'altered',
    required: true,
    rules: { 'connection:authenticate': { mode: 'hang' } },
    act: async (page, context) => {
      await page.getByText('회원가입', { exact: true }).click();
      await page.getByRole('textbox', { name: '계정 이름' }).fill(ACCOUNT);
      await page.getByRole('textbox', { name: '서버 주소' }).fill(context.serverUrl);
      await page.getByRole('button', { name: '가입하고 시작' }).click();
    },
    // 다음 단계에서 같은 가입을 실제로 실행하도록 창을 새로 읽습니다.
    after: async (page, context) => {
      await context.application.evaluate(() => {
        globalThis.__catalogRules = {};
      });
      await page.reload();
      await page.waitForTimeout(800);
    },
  },
  {
    id: 'A-05',
    group: '로그인',
    screen: '사용자 가이드 (로그인 전)',
    state: '로그인 화면에서 연 가이드',
    required: true,
    act: async (page) => {
      await page.getByRole('link', { name: '사용자 가이드' }).click();
      await page.waitForTimeout(800);
    },
    after: async (page) => {
      await page.getByRole('link', { name: '로그인으로 돌아가기' }).click();
      await page.waitForTimeout(600);
    },
  },
  {
    id: 'A-06',
    group: '로그인',
    screen: '배정 대기',
    state: '가입 직후 · 작업 공간 없음',
    required: true,
    act: async (page, context) => {
      await page.getByText('회원가입', { exact: true }).click();
      await page.getByRole('textbox', { name: '계정 이름' }).fill(ACCOUNT);
      await page.getByRole('textbox', { name: '서버 주소' }).fill(context.serverUrl);
      await page.getByRole('button', { name: '가입하고 시작' }).click();
      await page.getByRole('heading', { name: '작업 공간 배정을 기다리고 있습니다' }).waitFor();
    },
  },
  {
    id: 'A-07',
    group: '로그인',
    screen: '배정 대기',
    state: '다시 확인 툴팁',
    kind: 'overlay',
    required: true,
    act: async (page) => {
      await page.getByRole('button', { name: '지금 확인', exact: true }).hover();
      await page.waitForTimeout(300);
    },
  },
  {
    id: 'A-13R',
    group: '로그인',
    screen: '배정 대기',
    state: '관리자에게 배정 요청 칸',
    required: true,
    act: async (page, context) => {
      await context.admin('admin', '운영 관리자');
      await page.reload();
      await page.getByRole('button', { name: '관리자에게 배정 요청' }).waitFor();
    },
  },
  {
    id: 'A-14',
    group: '로그인',
    screen: '배정 대기',
    state: '배정 요청 보냄 · 다시 알리기 10분 대기',
    required: true,
    act: async (page) => {
      await page.getByLabel('관리자에게 남길 말(선택)').fill('센서 문서를 검토해야 합니다');
      await page.getByRole('button', { name: '관리자에게 배정 요청' }).click();
      await page.getByText(/관리자 1명에게 보냄/).waitFor();
    },
  },
  {
    id: 'A-14B', group: '로그인', screen: '배정 대기', state: '관리자에게 다시 알림',
    data: 'altered', route: '/documents',
    rules: { 'admin:call': { mode: 'transform', fn: "if (value?.ok && value.data.request) { value.data.request.count = 2; value.data.request.notified_at = new Date().toISOString(); } return value;" } },
    act: async (page) => { await page.getByText(/방금 다시 알림/).waitFor(); },
  },
  {
    id: 'A-14C', group: '로그인', screen: '배정 대기', state: '배정 확인 실패',
    data: 'altered', route: '/documents',
    rules: { 'connection:refresh-access': { mode: 'replace', fn: "return { ok: false, error: { code: 'network_unavailable', message: '서버에 연결할 수 없습니다.' } };" } },
    act: async (page) => {
      await page.getByRole('button', { name: '지금 확인', exact: true }).click();
      await page.getByText('배정 여부를 확인하지 못했습니다').waitFor();
    },
    after: async (page, context) => { await context.rules({}); await context.open('/documents'); },
  },
  {
    id: 'A-08',
    group: '로그인',
    screen: '배정 대기',
    state: '배정 확인 중',
    data: 'altered',
    required: true,
    rules: { 'connection:refresh-access': { mode: 'hang' } },
    act: async (page) => {
      await page.getByRole('button', { name: '지금 확인', exact: true }).click();
      await page.mouse.move(0, 0);
    },
    after: async (page, context) => {
      await context.application.evaluate(() => {
        globalThis.__catalogRules = {};
      });
      await page.reload();
      await context.seed();
      await page.getByRole('button', { name: '지금 확인', exact: true }).click();
      await page.getByRole('link', { name: '문서', exact: true }).waitFor();
    },
  },
];

export { scenarios } from './scenarios-main.mjs';
