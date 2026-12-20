import assert from 'node:assert/strict';
import type { BrowserWindow } from 'electron';
import { auditAccessibility } from '../accessibility/audit';

type OcrChecks = {
  window: BrowserWindow;
  js: (source: string) => Promise<unknown>;
  until: (condition: string) => Promise<void>;
  click: (label: string, selector?: string) => Promise<void>;
  open: (route: string) => Promise<void>;
  layout: (name: string) => Promise<void>;
  effects: () => Promise<unknown>;
  openLibrary: (count: number) => Promise<void>;
  filterAttention: () => Promise<void>;
  openListedTask: (taskId: string) => Promise<void>;
};

const taskId = '0'.repeat(30) + 'c9';
const workflowId = 'd'.repeat(32);
const reviewRoute = `/documents?workflowId=${workflowId}&returnTask=${taskId}`;
const active = '[data-active=true]';
const detail = `${active} [data-task-detail="${taskId}"]`;
const link = `${detail} a[href="${reviewRoute}"]`;
const workflow = `${active} [data-workflow-detail="${workflowId}"]`;
const editor = `${workflow} textarea#registration-content`;
const noWork = {
  registrations: 0,
  creates: 0,
  conversions: 0,
  analysisStarts: 0,
  analysisExecutes: 0,
};

/** 실제 작업 상세의 고정 변환 링크를 따라 쪽별 원문과 등록 전 권한 경계를 검사합니다. */
export async function verifyOcr({
  window,
  js,
  until,
  click,
  open,
  layout,
  effects,
  openLibrary,
  filterAttention,
  openListedTask,
}: OcrChecks): Promise<void> {
  /** 보관된 시나리오를 바꾼 뒤 새 렌더러에서 호환 경로로 다시 진입합니다. */
  async function scenario(mode: string): Promise<void> {
    await js(`window.__documentTaskChecks.scenario(${JSON.stringify(mode)})`);
    await open(`/tasks?taskId=${taskId}`);
    await until(
      `!!document.querySelector('${link}') && !!document.querySelector('${detail} [data-progress-focus] h2')?.textContent`,
    );
  }
  /** 원본과 같은 고정 변환을 가리키는 상세 링크만 엽니다. */
  async function enter(): Promise<void> {
    await until(`!!document.querySelector('${link}')`);
    await js(`document.querySelector('${link}').click()`);
    await until(
      `window.__documentTaskLocation===${JSON.stringify(reviewRoute)} && !!document.querySelector('${editor}')`,
    );
  }
  /** 쪽 번호와 줄바꿈까지 써야 원본의 서로 다른 구간을 잘못 재사용한 경우를 잡습니다. */
  async function retained(page: number): Promise<void> {
    const expected = `검증용 ${page}쪽 변환 문자입니다.\n사용자 원문을 포함하지 않는 합성 자료입니다.`;
    await until(
      `document.querySelector('${editor}')?.getAttribute('aria-label')==='${page}페이지 등록할 내용'`,
    );
    assert.equal(
      await js(`document.querySelector('${editor}').value`),
      expected,
    );
  }
  /** 단순 확인이나 잘못된 제출이 실행, 재변환, 승인 요청을 만들지 않았는지 확인합니다. */
  async function unchanged(): Promise<void> {
    assert.deepEqual(await effects(), noWork);
    assert.deepEqual(await js('window.__ocrWrites'), []);
    assert.deepEqual(
      await js(
        '(() => { const a=window.__documentTaskChecks.snapshot().tasks[0].conversions.at(-1); return [a.state,a.reportSummary.complete]; })()',
      ),
      ['partial', false],
    );
  }

  await scenario('text-review');
  assert.equal(
    await js(`document.querySelector('${link}').textContent.trim()`),
    '등록할 내용 확인',
  );
  assert.equal(
    await js(
      `[...document.querySelectorAll('${detail} button')].some(b=>['보관한 문자로 계속','다시 변환','본문 준비 시작'].includes(b.textContent.trim()))`,
    ),
    false,
  );
  await enter();
  await retained(1);
  await until(
    `document.querySelector('${workflow} img[alt="등록한 PDF의 1페이지 원본"]')?.naturalWidth>0`,
  );
  const picker = `document.querySelector('${workflow} button[data-segment][aria-expanded]')`;
  assert.equal(
    await js(`${picker}.textContent.replaceAll(' ', '')`),
    '확인필요1/30·1페이지',
  );
  await js(`${picker}.click()`);
  await until("document.body.innerText.includes('30개 확인 대상')");
  await click('페이지 선택 닫기');
  for (let index = 0; index < 30; index++) {
    if (index) await click('다음 확인 페이지');
    await retained(1 + 5 * index);
  }
  assert.equal(
    await js(
      `document.querySelector('${workflow} [aria-label="다음 확인 페이지"]').disabled`,
    ),
    true,
  );
  await layout('ocr-text-review');
  await auditAccessibility(window, 'document-task-text-review', {
    textSpacing: true,
  });
  await click('상태 다시 확인');
  await until(
    `document.querySelector('${workflow}')?.getAttribute('aria-busy')==='false' && !!document.querySelector('${editor}')`,
  );
  await unchanged();
  await open(`/tasks?taskId=${taskId}`);
  await until(`!!document.querySelector('${link}')`);
  assert.equal(
    await js(
      'window.__documentTaskChecks.snapshot().tasks[0].conversions.at(-1).reportSummary.unreadRanges.length',
    ),
    30,
  );
  await openLibrary(1);
  await filterAttention();
  await openListedTask(taskId);
  await enter();
  await retained(1);
  await unchanged();
  console.log(
    'PASS 30 distinct OCR warning pages and their stored text, original PDF preview, partial receipt, refresh, restart and document attention filter',
  );
  console.log(
    'PASS document task opens its exact fixed review workflow without starting conversion, analysis or approval',
  );

  await scenario('text-review-frame');
  assert.equal(
    await js(`document.querySelector('${link}').textContent.trim()`),
    '등록할 내용 확인',
  );
  await enter();
  await until(
    `document.querySelector('${editor}').getAttribute('aria-label')==='2페이지 등록할 내용'`,
  );
  assert.equal(
    await js(`!!document.querySelector('${workflow} img[alt*="PDF"]')`),
    false,
  );
  // 시안 CR: 원본 칸은 따로 번호 입력 없이 머리에 지금 보는 쪽을 함께 보입니다(위치 이동은 한 곳).
  assert.equal(
    await js(
      `document.querySelector('${workflow} section[aria-label="원본"] > div > span').textContent.trim()`,
    ),
    '원본 · 2페이지',
  );
  assert.equal(
    await js(
      `document.querySelector('${workflow} [aria-label="원본에서 빈 페이지입니다"]').getAttribute('aria-checked')`,
    ),
    'false',
  );
  await unchanged();
  assert.equal(
    await js(`document.querySelector('${editor}').value`),
    '접수 번호 2512\n',
  );
  await click('이 내용으로 등록 계속');
  await until("window.__ocrWrites.includes('decide')");
  assert.deepEqual(await js('window.__ocrDecisions'), [
    { page: 2, state: 'usable' },
  ]);
  assert.deepEqual(await js('window.__ocrWrites'), ['decide']);
  console.log(
    'PASS TIFF frame 2 matches the selected original image and a single click accepts the retained second-frame OCR',
  );

  await scenario('text-review-read-only');
  await enter();
  await retained(1);
  await click('다음 확인 페이지');
  await retained(6);
  assert.equal(await js(`document.querySelector('${editor}').readOnly`), true);
  assert.equal(
    await js(
      "[...document.querySelectorAll('button:enabled')].some(b=>b.textContent.trim()==='이 내용으로 등록 계속' && b.getBoundingClientRect().width>0)",
    ),
    false,
  );
  await unchanged();
  console.log(
    'PASS read-only OCR retains navigable text while preventing edits, submission, and reconversion',
  );

  await scenario('text-review-missing-text');
  await enter();
  await until(
    `document.querySelector('${editor}').getAttribute('aria-label')==='1페이지 등록할 내용'`,
  );
  assert.equal(await js(`document.querySelector('${editor}').value`), '');
  assert.equal(
    await js(
      `document.querySelector('${workflow} [aria-label="원본에서 빈 페이지입니다"]')?.getAttribute('aria-checked')`,
    ),
    'false',
  );
  await until(
    "[...document.querySelectorAll('button:enabled')].some(b=>b.textContent.trim()==='이 내용으로 등록 계속' && b.getBoundingClientRect().width>0)",
  );
  await click('이 내용으로 등록 계속');
  await until(
    "document.body.innerText.includes('1페이지의 내용을 입력하거나 실제로 빈 페이지인지 확인해 주세요.')",
  );
  await unchanged();
  console.log(
    'PASS missing OCR text remains partial and requires manual content or explicit blank-page confirmation before registration',
  );
}
