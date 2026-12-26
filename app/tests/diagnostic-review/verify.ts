import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow } from 'electron';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProposalComparison } from '../../src/renderer/features/review-analysis-proposals/ui/ProposalComparison';
import { auditAccessibility } from '../accessibility/audit';
import { proposalRelations } from '../../src/renderer/features/review-analysis-proposals/model/proposalRelations';
import { ProposalExecutionSession } from '../../src/renderer/features/review-analysis-proposals/model/ProposalExecutionSession';
import type {
  ProposalExecutionDetail,
  ProposalExecutionResult,
  ProposalExecutionStart,
} from '@contracts/proposalExecution.contract';
import type { ProposalClaim } from '../../src/renderer/features/review-analysis-proposals/model/analysisProposal.schema';
import { fixture } from './fixtures';
import type { WebContentsConsoleMessageEventParams, Event } from 'electron';

const root = process.env.WIKI_DIAGNOSTIC_ROOT;
if (!root?.startsWith('/private/tmp/wiki-diagnostic-review-'))
  throw new Error('Isolated fixture required');
app.setPath('userData', join(root, 'user'));
let window: BrowserWindow | null = null;
const errors: string[] = [];
/** 실제 React 화면의 관찰과 합성 fixture 전환만 실행합니다. */
async function js(source: string): Promise<unknown> {
  if (!window) throw new Error('Window missing');
  return window.webContents.executeJavaScript(source);
}
/** 렌더와 비동기 hash 검사를 한정된 시간만 기다립니다. */
async function until(source: string): Promise<void> {
  for (let i = 0; i < 120; i += 1) {
    if (await js(source)) return;
    await new Promise<void>((done: () => void): void => {
      setTimeout(done, 25);
    });
  }
  throw new Error(
    `Timed out: ${source}\n${String(await js('document.body.innerText'))}\n${errors.join('\n')}`,
  );
}
/** 필요한 전후 화면만 지정된 위치에 보관합니다. */
async function capture(name: string): Promise<void> {
  const directory = process.env.WIKI_DIAGNOSTIC_CAPTURE_DIR;
  if (!directory || !window) return;
  await js(
    'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
  );
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, `${name}.png`),
    (await window.webContents.capturePage()).toPNG(),
  );
}
/** 네이티브 선택 화살표 때문에 axe가 보류한 본문 글자와 배경색을 계산합니다. */
async function checkSentenceContrast(): Promise<void> {
  const contrast = await js(`(() => {
    const style = getComputedStyle(document.querySelector('select[name=sentenceStart]'));
    const ctx = document.createElement('canvas').getContext('2d');
    function luminance(color) {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      const channels = Array.from(ctx.getImageData(0,0,1,1).data);
      if (channels[3] !== 255) throw new Error('Check translucent background manually');
      const [r,g,b] = channels.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
      return .2126*r + .7152*g + .0722*b;
    }
    const a = luminance(style.color), b = luminance(style.backgroundColor);
    return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
  })()`);
  assert.ok(typeof contrast === 'number' && contrast >= 4.5);
  console.log('PASS sentence picker text contrast', contrast.toFixed(2));
}
/** 알려진 fixture로 바꾼 즉시 이전 판본의 진단과 편집 행동이 사라져야 합니다. */
async function change(mode: string): Promise<void> {
  const instant = await js(
    `window.__diagnosticChecks.switch(${JSON.stringify(mode)})`,
  );
  assert.equal(typeof instant, 'string');
  assert(!String(instant).includes('후보에서 조건 A가 빠졌습니다.'));
  assert(!String(instant).includes('진단을 보며 전체 추출 결과 편집'));
}
/** 버튼 상태와 호출 횟수는 실제 DOM에서 확인합니다. */
async function editEnabled(): Promise<unknown> {
  return js(
    "[...document.querySelectorAll('button')].some(button=>button.textContent.trim()==='진단을 보며 전체 추출 결과 편집' && !button.disabled)",
  );
}
/** 제출 전 한도 초과만 같은 실행과 갱신된 제안 판본을 확인한 뒤 다시 시작합니다. */
async function checkDocumentQuotaRetry(): Promise<void> {
  const record = await fixture('v2');
  const revision = '9'.repeat(64);
  const starts: ProposalExecutionStart[] = [];
  let detail: ProposalExecutionDetail;
  const session = new ProposalExecutionSession(
    {
      connectionId: 'fixture',
      userId: 'tester',
      tenant: 'fixture',
      profileId: 'default',
      permissions: [],
      policyRevision: revision,
    },
    {
      start: async (
        request: ProposalExecutionStart,
      ): Promise<ProposalExecutionResult> => {
        starts.push(request);
        detail = {
          proposalId: request.proposalId,
          executionId: request.requestId,
          local: {
            status: 'failed',
            phase: 'failed',
            errorCode: 'ai_rate_limited',
            requestId: null,
            preview: '',
            previewTruncated: false,
            cleanupWarning: false,
          },
          server: {
            proposal_id: request.proposalId,
            execution_id: request.requestId,
            proposal_state_revision: request.expectedStateRevision,
            state_revision: revision,
            state: 'ready',
            job: {
              state: 'claimed',
              lease_status: 'active',
              reported_status: null,
            },
          },
        };
        return { ok: true, data: detail };
      },
      read: async (): Promise<ProposalExecutionResult> => ({
        ok: true,
        data: detail,
      }),
      cancel: async (): Promise<never> => {
        throw new Error('취소 없이 다시 실행해야 합니다.');
      },
    },
  );
  await session.start(record, false);
  const first = session.snapshot().detail;
  assert(first?.server);
  const current = {
    ...record,
    active_execution_id: first.executionId,
    state_revision: revision,
    events: [{ kind: 'execution_requested', execution_id: first.executionId }],
  };
  assert(!session.canPrepareNext());
  const expired = {
    ...first.server,
    job: { state: 'claimed', lease_status: 'expired', reported_status: null },
  };
  for (const patch of [
    { local: { ...first.local, phase: 'unconfirmed' }, server: expired },
    { local: { ...first.local, requestId: '8'.repeat(32) }, server: expired },
    { server: { ...expired, execution_id: '7'.repeat(32) } },
    { server: { ...expired, state: 'pending_reconcile' } },
  ]) {
    detail = { ...first, ...patch };
    await session.read();
    assert(!session.canPrepareNext());
  }
  detail = { ...first, server: expired };
  await session.read();
  assert(session.canPrepareNext());
  await session.start(record, false);
  assert.equal(starts.length, 1);
  session.restore(session.snapshot());
  assert(!session.canPrepareNext());
  detail = {
    ...first,
    local: {
      ...first.local,
      status: 'idle',
      phase: 'not_started',
      errorCode: null,
    },
    server: {
      ...expired,
      job: {
        state: 'claimed',
        lease_status: 'active',
        reported_status: 'stopped',
      },
    },
  };
  await session.read();
  assert(session.canPrepareNext());
  await session.start(current, false);
  assert.equal(starts.length, 2);
  assert.equal(starts[1].expectedStateRevision, revision);
  assert.notEqual(starts[1].requestId, starts[0].requestId);
  assert.equal(session.snapshot().previous[0].executionId, first.executionId);
}

/** 다른 관계 복구로 후보가 바뀌면 제외만 다시 판단하고 남아 있는 복구·대응은 유지합니다. */
async function checkCandidateDecisions(): Promise<void> {
  const record = await fixture('v2');
  const current = record.candidate_ref;
  const restored = record.preview_claims[0];
  assert(current && restored);
  const [a, b, c] = ['1', '2', '3'].map((id: string): ProposalClaim => ({
    ...restored,
    claim_id: id.repeat(64),
  }));
  record.missing_claims = [a, b, c];
  const previous = { ...current, candidate_id: 'e'.repeat(32) };
  const decision_id = '4'.repeat(32);
  record.decisions = [
    {
      old_claim_id: b.claim_id,
      action: 'keep',
      candidate_ref: previous,
      new_claim_id: restored.claim_id,
    },
    {
      old_claim_id: c.claim_id,
      action: 'reextract',
      decision_id,
      candidate_ref: previous,
    },
  ];
  record.resolution_bindings = [
    { decision_id, new_claim_id: restored.claim_id, reason: '대응 확인' },
  ];
  for (const candidate_ref of [
    previous,
    { ...current, candidate_revision: 'e'.repeat(64) },
  ]) {
    record.decisions.push({
      old_claim_id: a.claim_id,
      action: 'exclude',
      candidate_ref,
    });
    const result = proposalRelations(record);
    assert.deepEqual(result.undecidedIds, [a.claim_id]);
    assert.equal(result.decisionLabels.get(a.claim_id), null);
  }
  record.decisions.push({
    old_claim_id: a.claim_id,
    action: 'exclude',
    candidate_ref: current,
  });
  assert.deepEqual(proposalRelations(record).undecidedIds, []);
}

/** 같은 이름의 관계도 서버 주장별로 한 번씩만 짝짓고 바뀐 근거와 조건을 표시합니다. */
async function checkProposalComparison(): Promise<void> {
  const record = await fixture('v2');
  const base = record.preview_claims[0];
  const claim = (
    id: string,
    polarity: string,
    condition: string,
  ): ProposalClaim => ({
    ...base,
    claim_id: id.repeat(64),
    value: { ...base.value, qualifiers: { polarity, condition } },
  });
  const a = claim('a', 'positive', '조건 A');
  const b = claim('b', 'positive', '조건 B');
  const negative = claim('c', 'negative', '조건 A');
  const compare = (before: ProposalClaim[], after: ProposalClaim[]): string =>
    renderToStaticMarkup(
      createElement(ProposalComparison, {
        previous: { ...record, preview_claims: before },
        next: { ...record, preview_claims: after },
      }),
    ).split('<details>')[0];
  const reversed = compare([a], [negative]);
  assert.match(reversed, /추가 1 · 사라짐 1 · 그대로 0/);
  assert.match(reversed, /negative/);
  assert.match(reversed, /positive/);
  assert.match(reversed, /센서는 조건 A에서 경고를 보낸다/);
  assert(!reversed.includes(a.claim_id));
  assert.match(compare([a], [b]), /추가 1 · 사라짐 1 · 그대로 0/);
  assert.match(compare([a, b], [a]), /추가 0 · 사라짐 1 · 그대로 1/);
  assert.match(compare([a, b], [a]), /조건 B/);
  assert.match(compare([a, a], [a]), /추가 0 · 사라짐 1 · 그대로 1/);
  assert.match(compare([a], [a, a]), /추가 1 · 사라짐 0 · 그대로 1/);
}

/** 실제 Electron 모듈 평가를 완료한 후 ready와 React 비동기 표시를 확인합니다. */
async function run(directory: string): Promise<void> {
  await app.whenReady();
  await checkDocumentQuotaRetry();
  await checkCandidateDecisions();
  await checkProposalComparison();
  window = new BrowserWindow({
    show: false,
    width: 1280,
    height: 960,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  window.webContents.on(
    'console-message',
    (event: Event<WebContentsConsoleMessageEventParams>): void => {
      if (event.level === 'error') errors.push(event.message);
    },
  );
  await window.loadURL(
    pathToFileURL(join(directory, 'renderer/index.html')).href,
  );
  await until(
    "window.__diagnosticChecks?.ready && document.body.innerText.includes('AI 자기보고')",
  );
  assert.deepEqual(await js('window.__diagnosticChecks.calls'), []);
  if (process.env.WIKI_DIAGNOSTIC_BASELINE === '1') {
    await capture('diagnostic-before-wide');
    window.setContentSize(480, 900);
    await js(
      'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
    );
    await capture('diagnostic-before-narrow');
    assert.deepEqual(errors, []);
    console.log(
      'PASS current diagnostic baseline, exact report hashes and no bridge calls',
    );
    return;
  }
  let checks = 0;
  assert.deepEqual(await js('window.__diagnosticChecks.lineChecks()'), {
    exactCRLF: true,
    normalizedQuoteRejected: true,
    inflatedRangeRejected: true,
    unavailableReviewedRangeRejected: true,
  });
  checks++;
  await until(
    "document.body.innerText.includes('후보에서 조건 A가 빠졌습니다.')",
  );
  await auditAccessibility(window, 'wf-diagnostics-light', {
    textSpacing: true,
    zoom: true,
  });
  if (process.env.WIKI_A11Y === '1') {
    window.setContentSize(320, 900);
    await auditAccessibility(window, 'wf-diagnostics-narrow', {
      textSpacing: true,
    });
    window.setContentSize(1280, 960);
    await js("document.body.dataset.wikiTheme='dark'");
    await auditAccessibility(window, 'wf-diagnostics-dark');
    await js("document.body.dataset.wikiTheme='light'");
  }
  assert.deepEqual(
    await js(
      "(() => {const value=window.__diagnosticChecks.model('v2');return {ok:value.ok,version:value.report.schema_version,source:value.findings[0].sourceText,target:value.findings[0].target};})()",
    ),
    {
      ok: true,
      version: 2,
      source: '센서는 조건 A에서 경고를 보낸다.\n',
      target: {
        subject: 'sensor',
        predicate: 'produces',
        object: 'warning',
        evidence: '센서는 조건 A에서 경고를 보낸다.',
        condition: null,
      },
    },
  );
  for (const text of [
    '조건 표현을 원문과 다시 대조해야 합니다.',
    '추가 범위는 별도 확인한다는 문장이 구조화되지 않았습니다.',
    '첨부 2쪽의 글자를 확인하지 못했습니다.',
    '조건 A가 충족될 때만 경고를 보내나요?',
    '현재 후보의 관계',
    '원문 인용이 보고되지 않았습니다.',
  ])
    assert.equal(
      await js(`document.body.innerText.includes(${JSON.stringify(text)})`),
      true,
    );
  const candidate = await js(
    `document.querySelector('[aria-label="진단 1의 후보 대상"]').textContent`,
  );
  assert.equal(typeof candidate, 'string');
  for (const text of [
    '센서',
    '경고',
    '원문 근거',
    '센서는 조건 A에서 경고를 보낸다.',
    '조건',
  ])
    assert.equal(String(candidate).includes(text), true);
  assert.equal(String(candidate).includes('relations[0]'), false);
  assert.equal(String(candidate).includes('"subject"'), false);
  assert.equal(
    await js(
      `document.querySelector('[aria-label="진단 1의 후보 대상"] pre') === null`,
    ),
    true,
  );
  assert.equal(await editEnabled(), true);
  checks++;
  console.log(
    'PASS v2 diagnostics expose exact fixed source, candidate target, warnings, omissions, unread ranges and uncertainty',
  );

  await js(
    "document.querySelector('[aria-label=\"진단 항목과 검토 연결\"]').scrollIntoView({block:'start'})",
  );
  await capture('diagnostic-after-wide');
  window.setContentSize(480, 900);
  await js(
    'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
  );
  assert.equal(
    await js(
      'document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1',
    ),
    true,
  );
  await capture('diagnostic-after-narrow');
  await js("document.body.dataset.wikiTheme='dark'");
  await js(
    'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
  );
  await capture('diagnostic-after-dark-narrow');
  await js(
    "[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='진단을 보며 전체 추출 결과 편집').scrollIntoView({block:'center'})",
  );
  await js(
    'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
  );
  await capture('diagnostic-after-actions-narrow');
  window.setContentSize(1280, 960);
  await js("document.body.dataset.wikiTheme='light'");
  checks++;

  await js(
    "[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='진단을 보며 전체 추출 결과 편집').click()",
  );
  assert.equal(await js('window.__diagnosticChecks.edits'), 1);
  assert.deepEqual(await js('window.__diagnosticChecks.calls'), []);
  await js('window.__diagnosticChecks.lock(true)');
  assert.equal(await editEnabled(), false);
  await js(
    "[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='진단을 보며 전체 추출 결과 편집').click()",
  );
  assert.equal(await js('window.__diagnosticChecks.edits'), 1);
  await js('window.__diagnosticChecks.lock(false)');
  checks++;
  console.log(
    'PASS explicit edit navigation invokes one callback, respects lock and makes no bridge or AI calls',
  );

  await change('v1');
  await until(
    "document.body.innerText.includes('후보에서 조건 A가 빠졌습니다.')",
  );
  assert.equal(
    await js("window.__diagnosticChecks.model('v1').report.schema_version"),
    1,
  );
  assert.equal(await editEnabled(), true);
  assert.equal(
    await js(
      "document.body.innerText.includes('이 응답에는 규칙별 판정이 없습니다.')",
    ),
    true,
  );
  checks++;

  await change('sentence');
  await until("document.body.innerText.includes('선택한 한 문장 검사')");
  assert.equal(await editEnabled(), false);
  const isolated = String(await js('document.body.innerText'));
  for (const text of [
    '문장 안의 한정 조건을 옮기지 못했습니다.',
    '일부 기호의 뜻이 불명확합니다.',
    '한 문장 추출안의 관계',
  ])
    assert(isolated.includes(text), text);
  assert(!isolated.includes('다른 문장입니다.'));
  assert(!isolated.includes('현재 후보의 관계'));
  checks++;
  console.log(
    'PASS sentence-only findings preserve omissions and bind indices to the original fragment',
  );

  for (const [mode, message] of [
    ['tampered_sentence', '제출 내용 불일치'],
    ['stale', '현재성을 확인하지 못했습니다.'],
    ['tampered', '의미 검사 보고가 기록된 내용과 다릅니다.'],
    ['changed_candidate', '후보·입력·실행 참조가 다르거나'],
  ]) {
    await change(mode);
    await until(`document.body.innerText.includes(${JSON.stringify(message)})`);
    assert.equal(await editEnabled(), false);
    assert.equal(
      await js(
        '!!document.querySelector(\'[aria-label="진단 항목과 검토 연결"]\')',
      ),
      false,
    );
    checks++;
  }
  console.log(
    'PASS stale, tampered and changed-candidate reports never expose current diagnostic actions',
  );

  for (const mode of ['malformed', 'wrong_quote', 'wrong_target']) {
    await change(mode);
    await until(
      "document.body.innerText.includes('진단의 형식·원문 범위·후보 대상을 확인하지 못했습니다.')",
    );
    assert.equal(
      await js(`window.__diagnosticChecks.model(${JSON.stringify(mode)}).ok`),
      false,
    );
    assert.equal(await editEnabled(), false);
    assert.equal(
      await js(
        '!!document.querySelector(\'[aria-label="진단 항목과 검토 연결"]\')',
      ),
      false,
    );
    assert.equal(
      await js(
        "[...document.querySelectorAll('summary')].some(node=>node.textContent==='진단 원본·검증된 의미 보고')",
      ),
      false,
    );
    checks++;
  }
  console.log(
    'PASS malformed findings, absent source quotation and out-of-range candidate targets show an explanation without raw reports or structured actions',
  );
  await change('normalized_only');
  await until("document.body.innerText.includes('AI 자기보고')");
  assert.equal(await editEnabled(), false);
  assert.equal(
    await js(
      '!!document.querySelector(\'[aria-label="진단 항목과 검토 연결"]\')',
    ),
    false,
  );
  checks++;

  await js('window.__diagnosticChecks.showForms()');
  await until(`!!document.querySelector('textarea[name="reason"]')`);
  assert.equal(
    await js(
      `!!document.querySelector('textarea[name="contexts"], input[name="id"], textarea[name="replacement"]')`,
    ),
    false,
  );
  await js(
    "[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='미발견 판단 기록').click()",
  );
  await until(
    'document.activeElement?.name === "checkedWhole" && document.activeElement.getAttribute("aria-invalid") === "true"',
  );
  assert.equal(
    await js(
      'document.getElementById(document.activeElement.getAttribute("aria-describedby"))?.textContent.includes("현재 전체 원문")',
    ),
    true,
  );
  if (process.env.WIKI_A11Y === '1') {
    window.setContentSize(320, 900);
    await auditAccessibility(window, 'wf-proposal-checkbox-error-narrow', {
      textSpacing: true,
    });
  }
  checks++;
  console.log(
    'PASS structured proposal restoration keeps internal inputs out of the screen and associates required confirmation errors',
  );

  await js(`(() => {
    document.querySelector('input[name="action"][value="keep"]').click();
    const evidence=document.querySelector('textarea[name="evidence"]');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(evidence,'센서는 조건 A에서 경고를 보낸다.');
    evidence.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  await until("document.body.innerText.includes('복구할 관계')");
  assert.equal(
    await js(`document.querySelector('textarea[name="replacement"]') === null`),
    true,
  );
  await js(
    "[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='미발견 판단 기록').click()",
  );
  await until('window.__diagnosticChecks.lastDecision !== null');
  assert.deepEqual(
    await js('JSON.parse(window.__diagnosticChecks.lastDecision.replacement)'),
    {
      subject: 'sensor',
      predicate: 'produces',
      object: 'warning',
      condition: '조건 A',
      evidence: '센서는 조건 A에서 경고를 보낸다.',
    },
  );
  assert.equal(
    await js('window.__diagnosticChecks.lastDecision.action'),
    'keep',
  );
  await js('window.__diagnosticChecks.calls.length=0');
  checks++;
  console.log(
    'PASS restoration submits the exact new quotation while preserving the original condition and entity references without a JSON editor',
  );

  // 복구는 한 개씩만: 나머지에 같은 판단 체크는 다시 추출·제외에서만 보입니다.
  assert.equal(
    await js(`document.querySelector('input[name="applyToRest"]') === null`),
    true,
  );
  await js(`(() => {
    document.querySelector('input[name="action"][value="reextract"]').click();
  })()`);
  await until(`!!document.querySelector('input[name="applyToRest"]')`);
  assert.equal(
    await js(
      `document.querySelector('input[name="applyToRest"]').closest('label').textContent.includes('나머지 2건')`,
    ),
    true,
  );
  await js(`(() => {
    const reason=document.querySelector('textarea[name="reason"]');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(reason,'원문이 바뀌어 다시 추출');
    reason.dispatchEvent(new Event('input',{bubbles:true}));
    document.querySelector('input[name="applyToRest"]').click();
    window.__diagnosticChecks.lastDecision=null;
  })()`);
  await js(
    "[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='미발견 판단 기록').click()",
  );
  await until('window.__diagnosticChecks.lastDecision !== null');
  assert.equal(
    await js('window.__diagnosticChecks.lastDecision.action'),
    'reextract',
  );
  assert.equal(
    await js('window.__diagnosticChecks.lastDecision.applyToRest'),
    true,
  );
  await js('window.__diagnosticChecks.calls.length=0');
  checks++;
  console.log(
    'PASS reextract or exclude can carry the same decision to the remaining missing relations; restoration cannot',
  );

  assert.deepEqual(await js('window.__diagnosticChecks.calls'), []);
  window.setContentSize(1440, 960);
  await js(
    "document.body.dataset.wikiTheme='light';localStorage.setItem('llm-wiki.theme-preference','light');window.__diagnosticChecks.showWorkspace(false)",
  );
  await until("document.body.innerText.includes('비교할 결과가 없습니다')");
  await capture('proposal-prepare-wide');
  await auditAccessibility(window, 'wf-proposal-prepare-light');
  await js('window.__diagnosticChecks.showWorkspace(true)');
  await until("document.body.innerText.includes('판단할 것 1')");
  assert.equal(
    await js(
      "document.body.innerText.includes('추가 1') && document.body.innerText.includes('사라짐 1') && document.body.innerText.includes('그대로 0')",
    ),
    true,
  );
  await until("document.body.innerText.includes('자동 검사 통과')");
  await capture('proposal-workspace-wide');
  if (process.env.WIKI_DIAGNOSTIC_CAPTURE_DIR) {
    window.setContentSize(1296, 820);
    await until('innerWidth===1296 && innerHeight===820');
    await capture('RC-01');
    window.setContentSize(1440, 960);
    await until('innerWidth===1440 && innerHeight===960');
  }
  await js(
    "[...document.querySelectorAll('summary')].find(x=>x.textContent.trim()==='진단 결과')?.scrollIntoView({block:'start'})",
  );
  await capture('proposal-workspace-lower');
  await js(
    "document.querySelector('[aria-label=\"이 화면에서 할 일\"]')?.scrollIntoView({block:'start'})",
  );
  await auditAccessibility(window, 'wf-proposal-workspace-light', {
    textSpacing: true,
  });
  assert.equal(
    await js(
      "document.querySelectorAll('input[type=radio][name=action]').length",
    ),
    3,
  );
  await js(
    "[...document.querySelectorAll('button')].find(x=>x.textContent.includes('판단 닫기')).click()",
  );
  await until("!document.querySelector('input[type=radio][name=action]')");
  await js(
    "[...document.querySelectorAll('button')].find(x=>x.textContent.includes('판단 입력')).click()",
  );
  await until(
    "[...document.querySelectorAll('button')].some(x=>x.textContent.trim()==='다시 추출')",
  );
  await until("document.body.innerText.includes('관계 다시 추출 결과')");
  await capture('proposal-selected-wide');
  window.setContentSize(320, 900);
  await auditAccessibility(window, 'wf-proposal-selected-narrow', {
    textSpacing: true,
  });
  await js(
    "document.body.dataset.wikiTheme='dark'; localStorage.setItem('llm-wiki.theme-preference','dark');window.dispatchEvent(new StorageEvent('storage',{key:'llm-wiki.theme-preference'}))",
  );
  await auditAccessibility(window, 'wf-proposal-selected-dark');
  await capture('proposal-selected-dark-narrow');
  assert.deepEqual(
    await js(
      "window.__diagnosticChecks.calls.filter(x=>x.startsWith('proposal:'))",
    ),
    ['proposal:read', 'proposal:validate'],
  );
  assert.equal(await js('window.__diagnosticChecks.sentenceRuns.length'), 0);
  assert.equal(
    await js('!!document.querySelector(\'input[value="sentence"]:checked\')'),
    true,
  );
  assert.equal(
    await js("!!document.querySelector('input[name=applyToRest]')"),
    false,
  );
  await js(
    "document.body.dataset.wikiTheme='light';localStorage.setItem('llm-wiki.theme-preference','light');window.dispatchEvent(new StorageEvent('storage',{key:'llm-wiki.theme-preference'}))",
  );
  window.setContentSize(1296, 820);
  await until('innerWidth===1296 && innerHeight===820');
  await js(
    "[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='다시 추출').click()",
  );
  await until(
    "document.body.innerText.includes('이 문장에서 사라진 관계를 다시 찾았습니다.') && document.body.innerText.includes('자동 검사 통과')",
  );
  assert.equal(await js('window.__diagnosticChecks.sentenceRuns.length'), 1);
  const start = '# 검토 합성 원문\n'.length;
  assert.deepEqual(
    await js('window.__diagnosticChecks.sentenceRuns[0].sentence'),
    {
      target: {
        old_claim_id: '7'.repeat(64),
        start,
        end: start + '센서는 조건 A에서 경고를 보낸다.'.length,
      },
      reason: '',
    },
  );
  assert.equal(
    await js('window.__diagnosticChecks.sentenceRuns[0].semanticCheck'),
    false,
  );
  assert.equal(
    await js(
      "document.body.innerText.includes('사라짐 0') && document.body.innerText.includes('그대로 1')",
    ),
    true,
  );
  assert.equal(
    await js("window.__diagnosticChecks.calls.includes('proposal:apply')"),
    false,
  );
  await capture('RC-01-result');
  await auditAccessibility(window, 'wf-proposal-sentence-result', {
    textSpacing: true,
  });
  console.log(
    'PASS RC-01 sends one current sentence only on click, reloads the exact candidate and leaves apply to the user',
  );
  checks++;
  const executeButton =
    "[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='다시 추출')";
  const applyButton =
    "[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='반영')";
  // 자동 검사 통과 뒤 반영 직전 조회가 실패하면 앞선 통과 결과로 쓰지 않습니다.
  await until(
    "document.body.innerText.includes('자동 검사 통과') && !" +
      applyButton +
      '.disabled',
  );
  await js('window.__diagnosticChecks.failValidation=true');
  await js(applyButton + '.click()');
  await until(
    "document.body.innerText.includes('반영 직전 검사 실패') || window.__diagnosticChecks.calls.includes('proposal:apply')",
  );
  assert.equal(
    await js("window.__diagnosticChecks.calls.includes('proposal:apply')"),
    false,
  );
  assert.equal(
    await js("document.body.innerText.includes('자동 검사 통과')"),
    false,
  );
  await js('window.__diagnosticChecks.failValidation=false');
  checks++;
  for (const scenario of ['changed', 'repeated', 'unsupported']) {
    await js('window.__diagnosticChecks.showWorkspace(false)');
    await until("document.body.innerText.includes('비교할 결과가 없습니다')");
    await js(`window.__diagnosticChecks.showWorkspace(true,1,'${scenario}')`);
    await until(
      "document.body.innerText.includes('판단할 것 1') && document.body.innerText.includes('자동 검사 통과')",
    );
    assert.equal(await js(executeButton + '.disabled'), true);
    if (scenario === 'unsupported') {
      assert.equal(
        await js(
          "document.body.innerText.includes('서버에서 문장 범위를 받지 못했습니다')",
        ),
        true,
      );
      assert.equal(
        await js('window.__diagnosticChecks.sentenceRuns.length'),
        3,
      );
      checks++;
      continue;
    }
    await until("!!document.querySelector('select[name=sentenceStart]')");
    assert.equal(
      await js("document.querySelector('select[name=sentenceStart]').value"),
      '',
    );
    if (scenario === 'repeated') {
      assert.equal(
        await js(
          "document.querySelector('select[name=sentenceStart]').options.length",
        ),
        3,
      );
      window.setContentSize(320, 900);
      await until('innerWidth===320');
    }
    await js(`(() => {
      const select=document.querySelector('select[name=sentenceStart]');
      select.selectedIndex=2;
      select.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    await until('!' + executeButton + '.disabled');
    await capture(scenario === 'changed' ? 'RC-01-pick' : 'RC-01-narrow');
    await auditAccessibility(window, 'wf-proposal-sentence-' + scenario, {
      textSpacing: true,
    });
    await checkSentenceContrast();
    await js(executeButton + '.click()');
    if (scenario === 'changed') {
      await until(
        "document.body.innerText.includes('이 관계로 연결') && document.body.innerText.includes('자동 검사 통과')",
      );
      assert.equal(await js(applyButton + '.disabled'), true);
      assert.equal(
        await js(
          'window.__diagnosticChecks.sentenceRuns.at(-1).sentence.target.start',
        ),
        start,
      );
      await capture('RC-01-bind');
      await auditAccessibility(window, 'wf-proposal-sentence-bind');
      await checkSentenceContrast();
      await js(
        "[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='이 관계로 연결').click()",
      );
      await until(
        "document.body.innerText.includes('판단함 · 다시 추출한 관계와 연결')",
      );
      await until('!' + applyButton + '.disabled');
    } else {
      await until(
        "document.body.innerText.includes('기존 추출안을 유지했습니다.')",
      );
      assert.equal(
        await js(
          'window.__diagnosticChecks.sentenceRuns.at(-1).sentence.target.start',
        ),
        Array.from('🟠 앞 문장. 센서는 조건 A에서 경고를 보낸다. 다른 곳. ')
          .length,
      );
      assert.equal(await js(applyButton + '.disabled'), true);
      window.setContentSize(1296, 820);
    }
    assert.equal(
      await js("window.__diagnosticChecks.calls.includes('proposal:apply')"),
      false,
    );
    checks++;
  }
  console.log(
    'PASS changed and repeated quotations require a choice, new IDs need explicit binding, and unsupported servers cannot fall back to full extraction',
  );
  await js('window.__diagnosticChecks.showWorkspace(false)');
  await until("document.body.innerText.includes('비교할 결과가 없습니다')");
  await js('window.__diagnosticChecks.showWorkspace(true,101)');
  await until(
    "document.body.innerText.includes('판단할 것 101') && document.body.innerText.includes('자동 검사 통과')",
  );
  assert.equal(
    await js(
      "document.querySelectorAll('input[type=radio][name=action]').length",
    ),
    3,
  );
  await js(
    "[...document.querySelectorAll('button')].find(x=>x.textContent.includes('여러 관계에 재추출 요청만')).click()",
  );
  await until("!!document.querySelector('input[name=applyToRest]')");
  await js(`(() => {
    const reason=document.querySelector('textarea[name=reason]');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(reason,'관계 일괄 판단');
    reason.dispatchEvent(new Event('input',{bubbles:true}));
    document.querySelector('input[name=applyToRest]').click();
    document.querySelector('form:has([name=applyToRest])').requestSubmit();
  })()`);
  await until(
    "document.body.innerText.includes('일괄 판단 101건 중 101건 기록 확인')",
  );
  assert.deepEqual(await js('window.__diagnosticChecks.batchSizes'), [100, 1]);
  // 요청 기록은 남지만 누락이 해소되기 전에는 여전히 판단이 필요합니다.
  assert.equal(
    await js("document.body.innerText.includes('판단할 것 101')"),
    true,
  );
  assert.equal(await js(applyButton + '.disabled'), true);
  checks++;
  // 첫 조회가 실패한 화면에서 같은 추출안만 다시 읽습니다.
  const page = pathToFileURL(join(directory, 'renderer/index.html')).href;
  await window.loadURL(page);
  await until('window.__diagnosticChecks?.ready');
  await js(`(() => {
    const checks = window.__diagnosticChecks;
    checks.failNextRead = true;
    checks.showWorkspace(true);
    const execute = wiki.recovery.execute;
    wiki.recovery.execute = async request => {
      const result = await execute(request);
      if (request.operation === 'put') window.savedEntry = result.data.entries[0];
      return result;
    };
  })()`);
  await until("document.body.innerText.includes('추출 결과 조회 시간 초과')");
  assert.equal(
    await js("document.body.innerText.includes('비교할 결과가 없습니다')"),
    false,
  );
  const reread =
    "[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='현재 추출 결과 다시 읽기').click()";
  await js(reread);
  await until("document.body.innerText.includes('자동 검사 통과')");
  assert.deepEqual(await js('window.__diagnosticChecks.calls'), [
    'proposal:read',
    'proposal:read',
    'proposal:validate',
  ]);
  checks++;

  /** 실제 입력 이벤트로 종료 전과 복구 대기 중의 초안을 구분합니다. */
  const editReason = (value: string): string => `(() => {
    const reason = document.querySelector('textarea[name=reason]');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(reason,${JSON.stringify(value)});
    reason.dispatchEvent(new Event('input',{bubbles:true}));
  })()`;
  await js(editReason('보관한 이유'));
  await until("window.savedEntry?.payload.includes('보관한 이유')");
  // 접수 전 거절 직후의 복구 사본으로 다시 열어도 실행 잠금이 남지 않습니다.
  await js('window.__diagnosticChecks.rejectExecution=true');
  await js(executeButton + '.click()');
  await until("document.body.innerText.includes('접수 전 판본 변경')");
  assert.equal(
    await js('JSON.parse(savedEntry.payload).execution.request'),
    null,
  );
  assert.equal(await js(executeButton + '.disabled'), false);
  checks++;
  const saved = await js('window.savedEntry');
  // 검증만 실패한 뒤 새로고침과 다시 읽기는 저장된 초안과 새 입력을 구분합니다.
  for (const edited of [false, true]) {
    await window.loadURL(page);
    await until('window.__diagnosticChecks?.ready');
    await js(`(() => {
      const checks = window.__diagnosticChecks;
      checks.failNextRead = true;
      checks.showWorkspace(true);
      const execute = wiki.recovery.execute;
      window.protection = [];
      wiki.recovery.execute = async request => {
        protection.push(request.operation);
        const result = await execute(request);
        if (request.operation === 'list') result.data.entries = [${JSON.stringify(saved)}];
        return result;
      };
    })()`);
    await until("document.body.innerText.includes('자동 검사 통과')");
    assert.deepEqual(await js('protection'), ['list']);
    if (edited) {
      await js(editReason('새로 작성한 이유'));
      await js(reread);
    } else
      await js("document.querySelector('button[aria-label=새로고침]').click()");
    await until(
      "document.body.innerText.includes('대조한 서버 후보로 새 편집 시작')",
    );
    assert.equal(
      await js("document.querySelector('textarea[name=reason]').value"),
      edited ? '새로 작성한 이유' : '보관한 이유',
    );
    await js(
      "[...document.querySelectorAll('button')].find(b=>b.textContent.includes('대조한 서버 후보로 새 편집 시작')).click()",
    );
    await until("document.body.innerText.includes('자동 검사 통과')");
    await js("document.querySelector('input[value=exclude]').click()");
    await until("!!document.querySelector('input[name=checkedWhole]')");
    await js(
      "document.querySelector('input[name=checkedWhole]').click(); document.querySelector('textarea[name=reason]').form.requestSubmit()",
    );
    await until("window.__diagnosticChecks.calls.includes('proposal:decide')");
    assert.deepEqual(await js('protection.slice(0,3)'), [
      'list',
      'list',
      'put',
    ]);
    checks++;
  }
  assert.deepEqual(errors, []);
  console.log(
    `PASS: ${checks} diagnostic review component, exact-reference and model checks`,
  );
}
void run(root)
  .catch((error: unknown): void => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally((): void => {
    window?.destroy();
    app.exit(process.exitCode ? 1 : 0);
  });
