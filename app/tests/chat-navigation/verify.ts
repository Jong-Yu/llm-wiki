import assert from 'node:assert/strict';
import { auditAccessibility } from '../accessibility/audit';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow } from 'electron';
import { buildChatTranscript } from '@renderer/features/chat-with-knowledge/model/chatTranscript';
import { workspaceRequestSchema } from '@contracts/workspace.contract';
import { questionClarificationSchema } from '@contracts/questionRuns.contract';
import {
  composeQuestion,
  NO_EVIDENCE_MARKER,
  splitQuestion,
} from '@renderer/features/chat-with-knowledge/model/externalMaterial';
import { fitAttachment } from '@renderer/features/chat-with-knowledge/model/attachments';
import {
  excerptRanges,
  validUses,
} from '@renderer/features/chat-with-knowledge/model/citationUses';
/** 테스트 자료는 실행기가 만든 새 임시 경로로만 한정합니다. */
function testRoot(): string {
  const value = process.env.WIKI_CHAT_IA_ROOT;
  if (!value?.startsWith('/private/tmp/wiki-chat-ia-'))
    throw new Error('Isolated test root required');
  return value;
}
const root = testRoot();
app.setPath('userData', join(root, 'user'));
let window: BrowserWindow;
/** 별도 시각 사례를 실제 앱 스타일과 함께 보관합니다. */
async function captureVisual(name: string): Promise<void> {
  const directory = process.env.WIKI_CHAT_IA_CAPTURE;
  if (!directory) return;
  await js(
    'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
  );
  await writeFile(
    join(directory, name + '.png'),
    (await window.webContents.capturePage()).toPNG(),
  );
}
/** 실제 렌더러 DOM을 읽거나 사용자 입력을 전달합니다. */
async function js(source: string): Promise<unknown> {
  return window.webContents.executeJavaScript(source);
}
/** 대상 UI가 바뀔 때까지 제한된 시간 동안 기다립니다. */
async function until(source: string): Promise<void> {
  for (let i = 0; i < 120; i += 1) {
    if (await js(source)) return;
    await new Promise<void>((done: () => void): void => {
      setTimeout(done, 25);
    });
  }
  throw new Error(
    `Timed out: ${source}\n${String(await js('document.body.innerText'))}`,
  );
}
/** 표시된 버튼만 실행해 숨겨진 영역과 같은 이름의 행동을 혼동하지 않습니다. */
/** 답변의 근거 목록(시안 CH-12 Sources)은 접혀 있으므로 누르기 전에 펼칩니다. */
async function openSources(): Promise<void> {
  await js(
    "document.querySelectorAll('[data-chat-sources][aria-expanded=false]').forEach((trigger)=>trigger.click())",
  );
}
async function click(label: string): Promise<void> {
  await openSources();
  await until(
    `[...document.querySelectorAll('button')].some(x=>(x.textContent.trim()===${JSON.stringify(label)}||x.getAttribute('aria-label')===${JSON.stringify(label)})&&!x.disabled&&x.getBoundingClientRect().width>0)`,
  );
  await js(
    `(() => { const b=[...document.querySelectorAll('button')].find(x=>(x.textContent.trim()===${JSON.stringify(label)}||x.getAttribute('aria-label')===${JSON.stringify(label)})&&x.getBoundingClientRect().width>0); if(!b||b.disabled)throw new Error('Button unavailable'); b.focus(); b.click(); })()`,
  );
}
/** 추가 질문 카드의 세로 선택 목록은 네이티브 라디오로 고릅니다. */
async function chooseAnswer(label: string): Promise<void> {
  const selector = `[...document.querySelectorAll('[data-chat-awaiting-input] input[type=radio]')].find(x=>(x.getAttribute('aria-labelledby')?.split(' ').map(id=>document.getElementById(id)?.textContent).join(' ') ?? x.closest('label')?.textContent.trim())===${JSON.stringify(label)})`;
  await until(`Boolean(${selector})`);
  await js(
    `(() => { const input=${selector}; if(input.disabled)throw new Error('Answer unavailable'); input.focus(); input.click(); })()`,
  );
}
/** 입력 원문의 공백과 줄바꿈을 보존하며 실제 React 입력 경로를 거칩니다. */
async function setDraft(value: string): Promise<void> {
  await js(
    `(() => { const t=document.querySelector('textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,${JSON.stringify(value)}); t.dispatchEvent(new Event('input',{bubbles:true})); })()`,
  );
}
/** 내려받기 메뉴에서 형식을 명시 선택해 현행 파일 저장 동작을 실행합니다. */
async function downloadMarkdown(): Promise<void> {
  // 시안 CH-18 파일 카드의 형식 메뉴(Radix)는 포인터를 누를 때 열립니다.
  await until(
    "[...document.querySelectorAll('button')].some(x=>x.textContent.trim()==='내려받기'&&!x.disabled)",
  );
  await js(
    "(() => { const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='내려받기'); b.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerType:'mouse'})); })()",
  );
  const menuItem = `[...document.querySelectorAll('button[role="menuitem"]')].find(x=>x.textContent.startsWith('Markdown (.md)'))`;
  await until(`Boolean(${menuItem})`);
  await js(`(${menuItem}).click()`);
}
/** 실제 폴링으로 도착한 실행 단계 하나가 사용자 문구 하나로 바뀌는지 확인합니다. */
async function expectProgress(phase: string, message: string): Promise<void> {
  await js(`window.__chatChecks.run.phase=${JSON.stringify(phase)}`);
  await until(
    `document.querySelector('[data-chat-progress]')?.innerText===${JSON.stringify(message)}`,
  );
  assert.equal(
    await js("document.querySelectorAll('[data-chat-progress]').length"),
    1,
  );
}
/** 새 실행이 끝나면 같은 대화의 답과 작성 중이던 질문을 함께 표시합니다. */
async function verifyFollowUp(
  mode: 'web' | 'retry',
  pinned: boolean,
): Promise<void> {
  const conversation = 'a'.repeat(32);
  const pin = pinned
    ? '&questionRunId=' + '7'.repeat(32) + '&panel=history'
    : '';
  const selection =
    pinned && mode === 'web'
      ? '&answer=' + 'e'.repeat(32) + '&evidence=all'
      : '';
  await window.loadURL(
    pathToFileURL(join(root, 'renderer/index.html')).href +
      `?follow-up=${mode}#/chat?conversationId=${conversation}${pin}${selection}`,
  );
  await until("document.querySelector('textarea')?.value==='A의 초안'");
  await setDraft('다음에 보낼 질문');
  if (mode === 'retry') await click('다시 묻기');
  else {
    const card = `document.querySelector('[role=group][aria-label="웹 검색 승인"]')`;
    await until(`!!${card}`);
    await captureVisual('web-permission');
    // 고르고 보내는 질문과 달리 한 번 누르면 바로 다시 묻습니다.
    assert.equal(
      await js(
        `[...${card}.querySelectorAll('button')].map(x=>x.innerText).join()`,
      ),
      '거절,허락',
    );
    await js(`${card}.querySelector('button:last-child').click()`);
  }
  if (mode === 'retry') {
    await until('window.__chatChecks.replyStarted');
    await until(
      `!!document.querySelector('#chat-history [aria-label="진행 중"]')`,
    );
    assert.equal(
      await js(
        'JSON.parse(window.__chatChecks.recovery()).threads[0].runNotices[0].status',
      ),
      'failed',
    );
    await js(
      "document.documentElement.dataset.active='false'; window.dispatchEvent(new Event('fixture-activity'))",
    );
    await js('window.__chatChecks.holdRetry=false');
  }
  await until('window.__chatChecks.replyFinal');
  await until(
    "document.body.innerText.includes('하한 미달 조건을 원래 자료에서 확인했습니다.')",
  );
  if (mode === 'retry') {
    // 보관된 화면에서 답변과 목록이 모두 도착해도 복귀하기 전에는 읽지 않았습니다.
    const reads =
      "window.__chatChecks.calls.filter(x=>x.operation==='conversationRead')";
    await until(
      `!!document.querySelector('#chat-history [aria-label="새 답 확인 필요"]')`,
    );
    assert.equal(await js(`${reads}.length`), 0);
    // 좁은 화면에서는 복귀한 뒤에도 목록이 본문을 가리고 있습니다.
    window.setSize(480, 800);
    await until("!!document.querySelector('[role=log]')?.closest('[inert]')");
    await js(
      "document.documentElement.dataset.active='true'; window.dispatchEvent(new Event('fixture-activity'))",
    );
    await js(
      'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
    );
    assert.equal(await js(`${reads}.length`), 0);
    window.setSize(1400, 900);
    await until(`${reads}.length===1`);
    assert.deepEqual(await js(`${reads}[0].input`), {
      record_id: conversation,
      answer_id: 'd'.repeat(32),
    });
  }
  assert.equal(
    await js("document.querySelector('textarea')?.value"),
    '다음에 보낼 질문',
  );
  assert.equal(
    await js('location.hash'),
    `#/chat?conversationId=${conversation}${pinned ? '&panel=history' : ''}`,
  );
  if (pinned) return;

  // 내 질문·답변만 추가됐을 때는 그대로 보낼 수 있고, 이후 다른 기기의 질문은 확인해야 합니다.
  assert.equal(
    await js(
      'JSON.parse(window.__chatChecks.recovery()).threads[0].draftRevision',
    ),
    '3'.repeat(64),
  );
  await js('window.__chatChecks.externalQuestion = true');
  await click('질문 보내기');
  await until(
    "document.body.innerText.includes('갱신된 대화 확인 · 질문 유지')",
  );
  assert.equal(
    await js(
      "window.__chatChecks.calls.filter(x=>x.operation==='appendTurn').length",
    ),
    1,
  );
  assert.equal(
    await js("document.querySelector('textarea')?.value"),
    '다음에 보낼 질문',
  );
}
/** 첨부 한도에 걸친 이모지만 제외하고 머리글과 복원한 본문 길이를 유지합니다. */
function verifyAttachmentBoundary(): void {
  const draft = {
    id: '1',
    kind: 'text' as const,
    name: '자료',
    text: '가'.repeat(19999) + '😀',
  };
  const cut = fitAttachment([], draft);
  const full = fitAttachment([], { ...draft, text: '가'.repeat(19998) + '😀' });
  assert.ok(cut && full);
  assert.equal(cut.text, '가'.repeat(19999));
  assert.equal(cut.truncated, true);
  assert.equal(full.truncated, false);
  assert.equal(full.text.endsWith('😀'), true);
  assert.equal(fitAttachment([cut, full], { ...draft, text: '😀' }), null);
  assert.deepEqual(
    splitQuestion(composeQuestion('질문', [cut, full])).attachments,
    [cut, { ...full, id: '2' }],
  );
}

/** 취소선 안에서도 기간의 범위 기호를 뺀 구절은 칠하지 않습니다. */
function verifyRangeExcerpts(): void {
  const exact = '검토 기간은 10~20일입니다';
  const changed = '검토 기간은 1020일입니다';
  assert.deepEqual(excerptRanges(changed, exact), []);
  for (const quote of [exact, '검토 기간은 ~~10~20일~~입니다']) {
    assert.deepEqual(excerptRanges(quote, exact), [
      { start: 0, end: quote.length },
    ]);
    assert.deepEqual(excerptRanges(quote, changed), []);
  }
}

/** 지시문·이모지 뒤의 인용을 옮기고, 원문에 실제로 칠한 구절만 안내합니다. */
async function verifyCitations(): Promise<void> {
  verifyRangeExcerpts();
  const use = {
    at: 2,
    citation: 1,
    match: 'verified' as const,
    excerpt: '센서경고발생',
  };
  const body = '😀 [1]';
  const header = '[[파일: md]]\n';
  assert.deepEqual(
    validUses(header + body, [{ ...use, at: header.length + 2 }], 1, body),
    [{ ...use, at: 3 }],
  );
  assert.deepEqual(validUses(body, [{ ...use, at: 3 }], 1), []);
  await window.loadURL(
    pathToFileURL(join(root, 'renderer/index.html')).href +
      '?follow-up=citation#/chat?conversationId=' +
      'a'.repeat(32),
  );
  const buttons = `document.querySelectorAll('button[data-chat-evidence-trigger*=":use:"]')`;
  await until(`${buttons}.length===2`);
  await js(`${buttons}[0].click()`);
  await until("!!document.querySelector('#chat-evidence mark')");
  assert.equal(
    await js("document.querySelector('#chat-evidence mark').textContent"),
    '센서경고발생 Straße'.normalize('NFD'),
  );
  const success =
    "document.querySelector('#chat-evidence').textContent.includes('구절을 칠했어요')";
  assert.equal(await js(success), true);
  await js(`${buttons}[1].click()`);
  await until("location.hash.includes('use=1')");
  assert.equal(
    await js("document.querySelectorAll('#chat-evidence mark').length"),
    0,
  );
  assert.equal(await js(success), false);
}

/** 다른 대화가 열려 있을 때 새 답을 읽음 처리하지 않고 목록만 갱신합니다. */
async function verifyBackgroundStatus(): Promise<void> {
  await window.loadURL(
    pathToFileURL(join(root, 'renderer/index.html')).href +
      '?follow-up=history#/chat?conversationId=' +
      'b'.repeat(32),
  );
  await until("document.querySelector('textarea')?.value==='B의 초안'");
  await until(
    `!!document.querySelector('#chat-history [aria-label="진행 중"]')`,
  );
  await js('window.__chatChecks.backgroundAnswered=true');
  await until(
    `!!document.querySelector('#chat-history [aria-label="새 답 확인 필요"]')`,
  );
  assert.equal(
    await js(
      "window.__chatChecks.calls.some(x=>x.operation==='conversationRead')",
    ),
    false,
  );
  const reads =
    "window.__chatChecks.calls.filter(x=>x.operation==='conversations').length";
  const before = await js(reads);
  await js('new Promise(resolve=>setTimeout(resolve, 2200))');
  assert.equal(await js(reads), before);
  await click('대화 목록 열기');
  await until(`${reads} > ${before}`);
  // 목록에만 도착한 답변은 이전 본문을 열어도 읽음 처리하지 않습니다.
  await js("location.hash='/chat?conversationId='+'a'.repeat(32)");
  await until("document.body.innerText.includes('자료에서 확인되지 않음')");
  assert.equal(
    await js(
      "window.__chatChecks.calls.some(x=>x.operation==='conversationRead')",
    ),
    false,
  );
}

/** 빈 대화만 회수하고 새 대화와 처음 여는 저장 대화 모두에 자리를 만듭니다. */
async function verifyEmptyRecovery(): Promise<void> {
  const url =
    pathToFileURL(join(root, 'renderer/index.html')).href + '?full-recovery';
  const threads = 'JSON.parse(window.__chatChecks.recovery()).threads';
  await window.loadURL(url + '#/chat?threadId=' + '1'.repeat(32));
  await click('새 대화');
  await until(`${threads}.length===7`);
  await click('새 대화');
  assert.equal(await js(`${threads}.length`), 7);
  assert.equal(
    await js('JSON.parse(window.__chatChecks.recovery()).activeId'),
    '1'.repeat(32),
  );
  await window.loadURL(url + '&saved#/chat?conversationId=' + 'a'.repeat(32));
  await until("document.body.innerText.includes('보존된 답변의 본문입니다.')");
  await until(`${threads}.some(t=>t.conversationId==='a'.repeat(32))`);
  for (const condition of [
    "t.draft==='보존할 질문'",
    "t.documents.includes('자료.md')",
    "t.template==='tpl-'+'b'.repeat(32)",
    't.webEnabled',
    "t.attachments[0]?.text==='보존할 첨부'",
    "t.conversationId==='b'.repeat(32)",
  ])
    assert.equal(await js(`${threads}.some(t=>${condition})`), true);
}

/** 저장된 답변과 범위를 복원한 뒤 입력할 수 있을 때까지 기다립니다. */
async function openScopedChat(scenario: string): Promise<void> {
  await window.loadURL(
    pathToFileURL(join(root, 'renderer/index.html')).href +
      `?follow-up=scope&scenario=${scenario}#/chat?conversationId=` +
      'a'.repeat(32),
  );
  await until(
    "!!document.querySelector('[role=log] code') && !document.querySelector('textarea').disabled",
  );
}

/** 인용 위치가 없는 답변의 코드와 링크는 원문대로 두고 본문의 번호만 숨깁니다. */
async function verifyFallbackCitations(): Promise<void> {
  await openScopedChat('code');
  assert.deepEqual(
    await js(
      "[...document.querySelectorAll('[role=log] code')].map(x=>x.textContent.trim())",
    ),
    ['items[1]', 'items[1]'],
  );
  assert.equal(
    await js("document.querySelector('code').closest('p').textContent"),
    '확인한 값은 items[1]입니다.',
  );
  assert.equal(await js("document.body.innerText.includes('목록[1]')"), true);
}

/** 아홉 번째 문서는 거절 이유와 입력을 남기고, 자리가 생기면 같은 문서를 받습니다. */
async function verifyMentionLimit(): Promise<void> {
  await openScopedChat('mention');
  const enter =
    "document.querySelector('textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))";
  const option =
    "document.querySelector('#knowledge-chat-mention-0')?.textContent.includes('mention-target')";
  await setDraft('질문 @men');
  await until(option);
  await js(enter);
  assert.equal(
    await js("document.querySelector('textarea').value"),
    '질문 @men',
  );
  await until(
    "document.querySelector('form [role=status]')?.innerText.includes('8개')",
  );
  await click('doc0 범위에서 빼기');
  await setDraft('질문 @ment');
  await until(option);
  await js(enter);
  await until(
    "document.querySelector('textarea').value==='질문 ' && document.body.innerText.includes('mention-target')",
  );
}

/** 다음 질문에서 범위를 바꿔도 답변 당시 일부 검색 안내가 남습니다. */
async function verifySearchNotice(): Promise<void> {
  await openScopedChat('notice');
  const warnings = `[...document.querySelectorAll('[role=log] article')]
    .filter(x=>x.innerText.includes('검색 범위 일부만 확인했어요.'))
    .map(x=>x.innerText.includes('확인한 값은') ? '현재' : x.innerText.includes('일부 자료를 검색했습니다.') ? '이전' : '순위')`;
  const expected = ['이전', '현재'];
  assert.deepEqual(await js(warnings), expected);
  await click('doc1 범위에서 빼기');
  await until(
    "JSON.parse(window.__chatChecks.recovery()).threads[0].searchNotice===''",
  );
  assert.deepEqual(await js(warnings), expected);
}

/** 글자 수 또는 개수가 가득 차도 붙이지 못한 이름과 본문은 대화상자에 남습니다. */
async function verifyPasteLimit(count: number): Promise<void> {
  await openScopedChat(`paste-${count}`);
  await click('새 대화');
  await until(
    "location.hash.includes('threadId=') && document.querySelector('textarea')?.value===''",
  );
  await js(`(() => {
    const data = new DataTransfer();
    data.setData('text/plain','가'.repeat(${count === 2 ? 20000 : 320}));
    for(let i=0;i<${count};i++) document.querySelector('textarea').dispatchEvent(
      new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
  })()`);
  await until(
    `document.querySelectorAll('form strong[title]').length===${count}`,
  );
  /** 첨부를 취소한 뒤에도 같은 입력을 다시 열 수 있습니다. */
  async function openPaste(): Promise<void> {
    await click('옵션 열기');
    await js(
      "[...document.querySelectorAll('[role=menuitem]')].find(x=>x.textContent.includes('자료 붙여넣기')).click()",
    );
    await until("!!document.querySelector('[role=dialog] textarea')");
  }
  await openPaste();
  await js(`(() => {
    for (const [tag,value] of [['input','추가 자료'],['textarea','보존할 메모']]) {
      const field=document.querySelector('[role=dialog] '+tag);
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value').set.call(field,value);
      field.dispatchEvent(new Event('input',{bubbles:true}));
    }
  })()`);
  await click('질문에 붙이기');
  await until(
    "document.querySelector('[role=dialog]')?.innerText.includes('첨부는 최대')",
  );
  assert.equal(
    await js("document.querySelector('[role=dialog] input').value"),
    '추가 자료',
  );
  assert.equal(
    await js("document.querySelector('[role=dialog] textarea').value"),
    '보존할 메모',
  );
  await click('취소');
  await click('붙여넣은 텍스트 #1 지우기');
  await openPaste();
  await click('질문에 붙이기');
  await until(
    `!document.querySelector('[role=dialog]') && !!document.querySelector('form strong[title="추가 자료"]')`,
  );
  assert.equal(
    await js("document.querySelectorAll('form strong[title]').length"),
    count,
  );
}

/** 로그인만 확인한 경우에도 전송은 가능하고, 실제 응답 확인 여부만 구별합니다. */
async function verifyProviderStatus(): Promise<void> {
  for (const verified of [false, true]) {
    await window.loadURL(
      pathToFileURL(join(root, 'renderer/index.html')).href +
        (verified ? '?verified' : '?login') +
        '#/chat?conversationId=' +
        'b'.repeat(32),
    );
    await until(
      `!!document.querySelector('button[aria-label="질문 보내기"]:enabled')`,
    );
    await js(
      `document.querySelector('button[aria-label="답할 AI 고르기 · Codex"]').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerType:'mouse'}))`,
    );
    const selected = `document.querySelector('[role=menuitemradio][aria-checked=true]')`;
    await until(`!!${selected}`);
    assert.equal(
      await js(`${selected}.textContent`),
      verified ? 'Codex연결됨' : 'Codex로그인만 확인',
    );
  }
}

/** 초안에 같은 수치를 새로 써도 원래 답변의 근거 변경으로 오인하지 않습니다. */
async function verifyArtifactHighlights(): Promise<void> {
  await window.loadURL(
    pathToFileURL(join(root, 'renderer/index.html')).href +
      '?preview#/artifact?artifactId=' +
      'a'.repeat(32),
  );
  const marks = `document.querySelectorAll('mark[title="현재 근거 값 105℃"]').length`;
  await until(`${marks}===1`);
  for (const [content, expected] of [
    ['추가 설명\n냉각수 **110℃**', 1],
    ['냉각수 **110℃**\n오븐 110℃', 0],
    ['오븐 **110℃**', 0],
  ] as const) {
    await click('본문 편집');
    await setDraft(content);
    await click('프리뷰 보기');
    await until(
      "!!document.querySelector('article') && !document.querySelector('#artifact-markdown')",
    );
    assert.equal(await js(marks), expected);
    assert.equal(
      await js("!!document.querySelector('[data-evidence-changed]')"),
      true,
    );
  }
}

/** 주소의 초안을 읽지 못하면 기존 편집본이나 새 초안으로 저장하지 않고 같은 주소를 다시 읽습니다. */
async function verifyDraftReadFailure(cached: boolean): Promise<void> {
  const route = '/artifact?artifactId=' + 'a'.repeat(32) + '&draftId=';
  await window.loadURL(
    pathToFileURL(join(root, 'renderer/index.html')).href +
      `?preview&cached=${cached}#` +
      route +
      (cached ? '1' : '2').repeat(32),
  );
  if (cached) {
    await until(
      "document.querySelector('article')?.innerText.includes('초안 A')",
    );
    await click('본문 편집');
    await setDraft('보존할 A 편집본');
    await js(`location.hash=${JSON.stringify(route + '2'.repeat(32))}`);
  }
  await until("document.body.innerText.includes('결과물을 읽지 못했습니다')");
  assert.equal(
    await js(
      "[...document.querySelectorAll('button')].some(x=>x.textContent.trim()==='개인 초안 저장'&&!x.disabled)",
    ),
    false,
  );
  await js('window.__chatChecks.failDraftRead=false');
  await click('다시 불러오기');
  if (cached) {
    await click('최신 초안으로 병합 편집 시작');
    await until(
      "document.querySelector('#artifact-markdown')?.value==='초안 B'",
    );
    assert.equal(
      await js("document.querySelector('details pre')?.textContent"),
      '보존할 A 편집본',
    );
  } else {
    await until(
      "document.querySelector('article')?.innerText.includes('초안 B')",
    );
  }
  assert.equal(
    await js(
      "window.__chatChecks.draftRequests.every(x=>x.operation==='read')",
    ),
    true,
  );
}

/** 충돌 비교 후 최신 판본으로 재제출하는 지침과 예시 질문을 확인합니다. */
async function verifyTemplateMerge(): Promise<void> {
  for (const mode of ['local', 'remote', 'both']) {
    await openTemplateEditor(mode);
    if (mode !== 'remote')
      await js(`(() => {
        const input = document.querySelector('input[aria-label="예시 질문 1"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'내 질문');
        input.dispatchEvent(new Event('input',{bubbles:true}));
      })()`);
    await click('저장');
    await click('최신 내용 비교');
    await until(
      "document.body.innerText.includes('내 변경을 최신 내용에 반영')",
    );
    assert.deepEqual(
      await js(
        "[...document.querySelectorAll('dl dt, dl dd')].slice(-2).map(x=>x.textContent)",
      ),
      ['최신 예시 질문', mode === 'local' ? '기존 질문' : '최신 질문'],
    );
    await click('내 변경을 최신 내용에 반영');
    await click('저장');
    await until("location.hash==='#/templates?templateId='+'b'.repeat(32)");
    assert.deepEqual(
      await js(
        'window.__chatChecks.templateSaves.map(x=>[x.expectedRevision,x.instructions,x.exampleQuestions])',
      ),
      [
        [
          'f'.repeat(64),
          '항목 작성',
          [mode === 'remote' ? '기존 질문' : '내 질문'],
        ],
        [
          '2'.repeat(64),
          '최신 지침',
          [mode === 'remote' ? '최신 질문' : '내 질문'],
        ],
      ],
    );
  }
}

/** 보관된 편집 화면에서 저장이 끝나도 현재 주소는 그대로입니다. */
async function verifyBackgroundTemplateSave(): Promise<void> {
  await openTemplateEditor('background');
  await click('저장');
  await until('!!window.__chatChecks.releaseSave');
  await js("location.hash='/documents'");
  await until(
    `!!document.querySelector('[hidden] input[aria-label="예시 질문 1"]')`,
  );
  await js('window.__chatChecks.releaseSave()');
  await until("document.querySelector('textarea')?.value==='최신 지침'");
  assert.equal(await js('location.hash'), '#/documents');
}

/** 같은 편집 주소에서 충돌과 지연 응답을 각각 재현합니다. */
async function openTemplateEditor(mode: string): Promise<void> {
  await window.loadURL(
    pathToFileURL(join(root, 'renderer/index.html')).href +
      `?template-edit=${mode}#/templates?mode=edit&templateId=` +
      'b'.repeat(32),
  );
  await until(
    `document.querySelector('input[aria-label="예시 질문 1"]')?.value==='기존 질문'`,
  );
}

/** 등록 템플릿 전송 응답을 잃어도 영수증 확인 뒤 첨부와 초안만 비웁니다. */
async function verifyTemplateReceipt(edited: boolean): Promise<void> {
  await window.loadURL(
    pathToFileURL(join(root, 'renderer/index.html')).href +
      `?follow-up=receipt&edited=${edited}#/chat?conversationId=` +
      'a'.repeat(32),
  );
  await until("document.querySelector('textarea')?.value==='A의 초안'");
  await setDraft('점검표 작성');
  await js('window.__chatChecks.loseReplyResponse=true');
  await click('질문 보내기');
  await until(
    'JSON.parse(window.__chatChecks.recovery()).pending?.step==="question" && !document.querySelector("textarea").disabled',
  );
  if (edited) await setDraft('다음에 보낼 질문');
  await click('다시 확인');
  await until('JSON.parse(window.__chatChecks.recovery()).pending===null');
  const thread = 'JSON.parse(window.__chatChecks.recovery()).threads[0]';
  assert.deepEqual(
    await js(
      `[${thread}.draft, ${thread}.draftRevision, ${thread}.attachments.length]`,
    ),
    edited ? ['다음에 보낼 질문', 'f'.repeat(64), 1] : ['', null, 0],
  );
  assert.equal(await js(`${thread}.template`), 'tpl-' + 'b'.repeat(32));
  // 이전 실행이 완료됐어도 확인한 후속 질문은 사용자가 직접 답변을 요청할 수 있어야 합니다.
  if (!edited) {
    await until(
      "[...document.querySelectorAll('button')].some(x=>x.textContent.trim()==='답변 요청'&&!x.disabled&&x.getBoundingClientRect().width>0)",
    );
    assert.equal(await js('window.__chatChecks.creates.length'), 0);
  }
  assert.equal(
    await js(
      "window.__chatChecks.calls.filter(x=>x.operation==='appendTurn').length",
    ),
    1,
  );
  assert.equal(await js('window.__chatChecks.starts.length'), 0);
}
/** 이전 질문이 저장된 대화에서 같은 후속 질문을 준비합니다. */
async function prepareDraft(scenario: string): Promise<void> {
  const mode = scenario === 'prepare' ? 'retry' : 'web';
  await window.loadURL(
    pathToFileURL(join(root, 'renderer/index.html')).href +
      `?follow-up=${mode}&scenario=${scenario}#/chat?conversationId=${'a'.repeat(32)}`,
  );
  await until("document.querySelector('textarea')?.value==='A의 초안'");
  await setDraft('새 질문');
}

/** 저장을 거절한 경우에만 미확인 표시를 지우고 초안 기준은 그대로 둡니다. */
async function verifyAppendRefusal(): Promise<void> {
  for (const code of ['conflict', 'storage_busy']) {
    await prepareDraft(code);
    await js(`window.__chatChecks.appendError='${code}'`);
    await click('질문 보내기');
    await until("document.body.innerText.includes('질문 저장 거절')");
    const saved = 'JSON.parse(window.__chatChecks.recovery())';
    assert.deepEqual(
      await js(
        `[${saved}.pending, ${saved}.threads[0].draft, ${saved}.threads[0].draftRevision]`,
      ),
      [null, '새 질문', 'f'.repeat(64)],
    );
    if (code === 'conflict') {
      await until(
        "document.body.innerText.includes('다른 기기에서 보낸 질문')",
      );
      assert.equal(
        await js(
          'document.querySelector(\'[aria-label="질문 보내기"]\')?.disabled',
        ),
        true,
      );
      await click('갱신된 대화 확인 · 질문 유지');
    }
    await until(
      '!!document.querySelector(\'button[aria-label="질문 보내기"]:enabled\')',
    );
    assert.equal(await js('window.__chatChecks.creates.length'), 0);
    await click('새 대화');
    await until("document.querySelector('textarea')?.value===''");
  }
}

/** 로컬 조회가 서버보다 먼저 알린 실패도 질문 기록에 남겨 다음 질문 뒤에 보이게 합니다. */
async function verifyLocalFailure(): Promise<void> {
  await prepareDraft('local-failure');
  await js('window.__chatChecks.holdRetry=true');
  await click('질문 보내기');
  await until('window.__chatChecks.starts.length===1');
  await js("window.__chatChecks.localFailure='ai_web_search_failed'");
  await until(
    "JSON.parse(window.__chatChecks.recovery()).threads[0].runNotices.some(x=>x.errorCode==='ai_web_search_failed')",
  );
}

/** 실행 접수 전 보호 저장 거절과 접수 응답 유실을 구분합니다. */
async function verifyRunRefusal(): Promise<void> {
  for (const code of ['recovery_unavailable', 'outcome_unknown']) {
    await prepareDraft(code);
    await js(`window.__chatChecks.creationError='${code}'`);
    await click('질문 보내기');
    // 접수 여부를 모를 때에는 오류 원문 대신 저장 확인 안내를 보입니다.
    await until(
      `document.body.innerText.includes('${code === 'outcome_unknown' ? '질문이 저장됐는지 확인하지 못했어요' : '질문 접수 기록 저장 실패'}')`,
    );
    const pending = 'JSON.parse(window.__chatChecks.recovery()).pending';
    assert.equal(await js('window.__chatChecks.starts.length'), 0);
    if (code === 'outcome_unknown') {
      assert.equal(await js(`${pending}.step`), 'run');
      continue;
    }
    assert.equal(await js(pending), null);
    await js("window.__chatChecks.creationError=''");
    await click('답변 다시 시도');
    await until('window.__chatChecks.starts.length===1');
    assert.equal(
      await js(
        'window.__chatChecks.creates[1].questionTurnId===window.__chatChecks.replyId',
      ),
      true,
    );
    assert.equal(
      await js(
        "window.__chatChecks.calls.filter(x=>x.operation==='appendTurn').length",
      ),
      1,
    );
  }
}

/** 준비 중이거나 저장하지 못한 후속 질문에는 앞선 실행의 본문과 재시도를 붙이지 않습니다. */
async function verifyFailedPreparation(): Promise<void> {
  await prepareDraft('prepare');
  await until("document.body.innerText.includes('이전 질문의 미완성 답변')");
  await js('window.__chatChecks.delayContext=true');
  await click('질문 보내기');
  await until(
    "document.querySelector('[data-chat-progress]')?.innerText.includes('관련 문서와 연결된 근거를 찾고 있어요')",
  );
  assert.equal(
    await js(
      "document.body.innerText.includes('이전 질문의 미완성 답변') || !!document.querySelector('[data-chat-streaming]')",
    ),
    false,
  );
  await js('window.__chatChecks.releaseContext()');
  await until(
    "document.querySelector('[data-chat-run-failure]')?.innerText.includes('범위 확인 후 AI 실행 전 중단')",
  );
  assert.equal(
    await js("document.body.innerText.includes('응답 대기 시간이 지났어요')"),
    true,
  );
  assert.equal(
    await js(
      "document.body.innerText.includes('다시 묻기') || document.body.innerText.includes('답변 다시 시도')",
    ),
    false,
  );
  assert.equal(
    await js("window.__chatChecks.calls.some(x=>x.operation==='appendTurn')"),
    false,
  );
  await js('window.__chatChecks.delayContext=false');
  await click('질문 보내기');
  await until('window.__chatChecks.starts.length===1');
  assert.equal(
    splitQuestion(String(await js('window.__chatChecks.replyContent')))
      .question,
    '새 질문',
  );
  assert.deepEqual(
    await js('window.__chatChecks.creates.map(x=>x.questionTurnId)'),
    [await js('window.__chatChecks.replyId')],
  );
}

async function verify(): Promise<void> {
  verifyAttachmentBoundary();
  const legacyClarification = { options: ['상한 초과', '하한 미달'] };
  const optionDetail = {
    option: '하한 미달',
    description:
      '  하한값보다 낮을 때의 조건을 정리합니다.\n예외도 확인합니다.  ',
    recommended: true,
  };
  assert.deepEqual(
    questionClarificationSchema.parse(legacyClarification),
    legacyClarification,
  );
  for (const details of [
    [],
    [optionDetail],
    [{ ...optionDetail, recommended: false }],
  ]) {
    const clarification = { ...legacyClarification, option_details: details };
    assert.deepEqual(
      questionClarificationSchema.parse(clarification),
      clarification,
    );
  }
  const invalidDetails: unknown[] = [
    null,
    [optionDetail, optionDetail],
    [{ ...optionDetail, option: '없는 선택지' }],
    [{ ...optionDetail, option: '하한 미달 ' }],
    [optionDetail, { ...optionDetail, option: '상한 초과' }],
    [{ ...optionDetail, description: ' \n ' }],
    [{ ...optionDetail, description: '가'.repeat(401) }],
    [{ ...optionDetail, description: '원문 [[evidence:1]]' }],
    [{ ...optionDetail, description: 'wiki-template-result 내부 내용' }],
    [{ ...optionDetail, recommended: 'true' }],
    [{ ...optionDetail, extra: '숨은 값' }],
  ];
  for (const details of invalidDetails)
    assert.equal(
      questionClarificationSchema.safeParse({
        ...legacyClarification,
        option_details: details,
      }).success,
      false,
    );
  assert.equal(
    questionClarificationSchema.safeParse({
      options: [],
      option_details: [optionDetail],
    }).success,
    false,
  );
  for (const options of [
    ['하한 미달', '하한 미달'],
    ['하한 미달', '[[evidence:1]]'],
    ['하한 미달', 'wiki-template-result'],
  ]) {
    assert.equal(
      questionClarificationSchema.safeParse({ options }).success,
      true,
    );
    assert.equal(
      questionClarificationSchema.safeParse({ options, option_details: [] })
        .success,
      false,
    );
    assert.equal(
      questionClarificationSchema.safeParse({
        options,
        option_details: [optionDetail],
      }).success,
      false,
    );
  }
  console.log(
    'PASS 선택지 설명·추천 계약: 기존/희소 메타데이터 보존·잘못된 참조/중복/추천/설명 거부',
  );
  const clarificationInput = {
    connectionId: 'fixture',
    operation: 'appendTurn',
    input: {
      record_id: 'a'.repeat(32),
      request_id: 'b'.repeat(32),
      expected_revision: 'f'.repeat(64),
      role: 'user',
      content: '자유 응답',
      clarification_turn_id: 'c'.repeat(32),
    },
  };
  assert.equal(
    workspaceRequestSchema.safeParse(clarificationInput).success,
    true,
  );
  for (const changed of [
    { context_request: { allow_empty: true } },
    { template_ref: { id: 'd'.repeat(32), revision: 'f'.repeat(64) } },
    { content: ' '.repeat(2) },
    { content: '가'.repeat(16001) },
  ])
    assert.equal(
      workspaceRequestSchema.safeParse({
        ...clarificationInput,
        input: { ...clarificationInput.input, ...changed },
      }).success,
      false,
    );
  const lineage = buildChatTranscript(
    [
      { id: '1'.repeat(32), role: 'user', content: '원래 요청의 자료와 양식' },
      {
        id: '2'.repeat(32),
        role: 'assistant',
        content: '어느 조건인가요?',
        reply_to: '1'.repeat(32),
        clarification: { options: [] },
      },
      {
        id: '3'.repeat(32),
        role: 'user',
        content: '하한 조건' + NO_EVIDENCE_MARKER,
        clarification_turn_id: '2'.repeat(32),
      },
      {
        id: '4'.repeat(32),
        role: 'assistant',
        content: '최종 결과',
        reply_to: '3'.repeat(32),
      },
    ],
    [],
  );
  assert.equal(
    lineage[2]?.question?.question,
    '하한 조건' + NO_EVIDENCE_MARKER,
  );
  assert.equal(lineage[3]?.question?.question, '원래 요청의 자료와 양식');
  await app.whenReady();
  window = new BrowserWindow({
    show: false,
    width: 1400,
    height: 900,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  window.webContents.on(
    'console-message',
    (
      details: Electron.Event<Electron.WebContentsConsoleMessageEventParams>,
    ): void => {
      if (details.level === 'error') console.error(details.message);
    },
  );
  try {
    await verifyProviderStatus();
    await verifyBackgroundTemplateSave();
    await verifyTemplateMerge();
    await verifyArtifactHighlights();
    await verifyDraftReadFailure(true);
    await verifyDraftReadFailure(false);
    console.log(
      'PASS AI 로그인·호출 표시, 템플릿 저장·충돌 병합, 산출물 초안 수치 강조',
    );
    await verifyEmptyRecovery();
    await verifyFallbackCitations();
    await verifySearchNotice();
    await verifyMentionLimit();
    await verifyPasteLimit(2);
    await verifyPasteLimit(20);
    await verifyCitations();
    await verifyTemplateReceipt(false);
    await verifyTemplateReceipt(true);
    await verifyAppendRefusal();
    await verifyRunRefusal();
    await verifyLocalFailure();
    await verifyFailedPreparation();
    console.log(
      'PASS 질문 저장·실행 접수 거절 복구와 후속 질문 준비 실패 후 명시 전송',
    );
    await verifyBackgroundStatus();
    await verifyFollowUp('web', false);
    await verifyFollowUp('retry', true);
    await verifyFollowUp('web', true);
    console.log('PASS 일회성 질문 초안 판본 보호와 세션 기록에서 실행 교체');
    await window.loadURL(
      pathToFileURL(join(root, 'renderer/index.html')).href +
        '#/chat?conversationId=' +
        'a'.repeat(32),
    );
    await until("document.querySelector('textarea')?.value === 'A의 초안'");
    assert.equal(await js("document.querySelectorAll('dialog').length"), 0);
    await expectProgress('starting', '답변을 준비하고 있어요');
    assert.equal(
      await js("document.body.innerText.includes('위키 근거 없이 답해요')"),
      false,
    );
    console.log('PASS 답변 준비 중 근거 없이 답한다는 문구 없음');
    await expectProgress('internal_unknown_phase', '답변을 준비하고 있어요');
    const started = (minutes: number): Promise<unknown> =>
      js(
        `window.__chatChecks.run.startedAt=new Date(Date.now()-${minutes}*60000-1000).toISOString()`,
      );
    await started(2);
    await expectProgress('internal_unknown_phase', '답변을 준비하고 있어요');
    assert.equal(
      await js("document.querySelector('[data-chat-slow]')===null"),
      true,
    );
    await started(3);
    await until(
      "document.querySelector('[data-chat-slow]')?.innerText.replace(/\\s+/g,' ')==='보통보다 오래 걸리고 있어요 3분 지남 응답 중단'",
    );
    await captureVisual('slow-answer');
    await js('delete window.__chatChecks.run.startedAt');
    await until("document.querySelector('[data-chat-slow]')===null");
    console.log('PASS 3분이 지난 답변만 지난 시간과 응답 중단 안내');
    assert.equal(
      await js("document.body.innerText.includes('internal_unknown_phase')"),
      false,
    );
    await js(
      "window.__chatChecks.run.commentaries=[{id:'read',content:'센서 경고 조건을 원문에서 확인하겠습니다.'}]",
    );
    await until(
      "document.querySelector('[data-chat-commentary]')?.textContent==='센서 경고 조건을 원문에서 확인하겠습니다.'",
    );
    await js(
      "window.__chatChecks.run.commentaries=[{id:'read',content:'센서 경고 조건을 확인했습니다. 다음으로 운전 모드별 차이를 살펴보겠습니다.'},{id:'compare',content:'운전 모드별 예외를 비교하고, 확인되지 않은 내용은 따로 표시하겠습니다.'}]",
    );
    await until(
      "document.querySelectorAll('[data-chat-commentary]').length===2 && document.body.innerText.includes('센서 경고 조건을 확인했습니다.')",
    );
    assert.equal(
      await js("document.querySelector('[data-chat-progress]')===null"),
      true,
    );
    assert.equal(
      await js(
        "document.body.innerText.includes('센서 경고 조건을 원문에서 확인하겠습니다.')",
      ),
      false,
    );
    // 서버 대화 조회가 늦어도 생성 중 본문은 로컬 채널로 도착하며 오래된 조회로 되돌아가지 않습니다.
    await js(
      'window.__chatChecks.conversationDelayed=false; window.__chatChecks.delayConversation=true',
    );
    await until('window.__chatChecks.conversationDelayed');
    const serverReads = await js('window.__chatChecks.runReads');
    const localReads = Number(await js('window.__chatChecks.localReads'));
    await js(
      "window.__chatChecks.run.preview='## 실시간 답변\\n\\n첫 문장이 도착했습니다.'",
    );
    await until("document.body.innerText.includes('첫 문장이 도착했습니다.')");
    assert.equal(await js('window.__chatChecks.runReads'), serverReads);
    assert.ok(Number(await js('window.__chatChecks.localReads')) > localReads);
    assert.equal(
      await js("document.querySelectorAll('[data-chat-streaming]').length"),
      1,
    );
    await js(
      "window.__chatChecks.run.preview+='\\n\\n다음 문장을 이어서 보여줍니다.'",
    );
    await until(
      "document.body.innerText.includes('다음 문장을 이어서 보여줍니다.')",
    );
    await js(
      'window.__chatChecks.delayConversation=false; window.__chatChecks.releaseConversation(); new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
    );
    assert.equal(
      await js(
        "document.body.innerText.includes('다음 문장을 이어서 보여줍니다.')",
      ),
      true,
    );
    console.log('PASS 로컬 본문 실시간 갱신·서버 조회 분리·늦은 스냅샷 차단');
    await js(
      "window.__chatChecks.run.preview='A에서 생성 중인 임시 답변입니다.'",
    );
    await js("window.__chatChecks.run.phase='submitting'");
    await until(
      "document.body.innerText.includes('A에서 생성 중인 임시 답변입니다.')",
    );
    await captureVisual('commentary-in-progress');
    await js("location.hash='/chat?conversationId='+'b'.repeat(32)");
    await until("document.querySelector('textarea')?.value==='B의 초안'");
    assert.equal(
      await js("document.querySelector('[data-chat-progress]')===null"),
      true,
    );
    assert.equal(
      await js("document.querySelector('[data-chat-commentaries]')===null"),
      true,
    );
    assert.equal(
      await js(
        "document.body.innerText.includes('A에서 생성 중인 임시 답변입니다.')",
      ),
      false,
    );
    await js("location.hash='/chat?conversationId='+'a'.repeat(32)");
    await until("document.querySelector('textarea')?.value==='A의 초안'");
    await until(
      "document.querySelectorAll('[data-chat-commentary]').length===2",
    );
    await js('window.__chatChecks.run.savedAnswer=true');
    await until("document.body.innerText.includes('완성된 최종 답변입니다.')");
    assert.equal(await js('window.__chatChecks.run.localStatus'), 'running');
    assert.equal(
      await js("document.querySelector('[data-chat-progress]')===null"),
      true,
    );
    assert.equal(
      await js("document.querySelector('[data-chat-commentaries]')===null"),
      true,
    );
    assert.equal(
      await js(
        "document.body.innerText.includes('A에서 생성 중인 임시 답변입니다.')",
      ),
      false,
    );
    await captureVisual('commentary-final-answer');
    console.log(
      'PASS AI 작업 설명 두 개와 같은 ID 갱신·단계 라벨 숨김·대화 분리·확정 답변 전환',
    );
    await js(
      "window.__chatChecks.run.savedAnswer=false; window.__chatChecks.run.localStatus='stopping'",
    );
    await until(
      "document.body.innerText.includes('답변 생성을 멈추고 있어요')",
    );
    await js(
      "window.__chatChecks.run.status='cancelled'; window.__chatChecks.run.localStatus='exited'",
    );
    await until("document.body.innerText.includes('중단 전 생성된 내용')");
    assert.equal(
      await js("document.querySelector('[data-chat-progress]')===null"),
      true,
    );
    assert.equal(
      await js("document.querySelector('[data-chat-commentaries]')===null"),
      true,
    );
    await js("location.hash='/chat?conversationId='+'b'.repeat(32)");
    await until("document.querySelector('textarea')?.value==='B의 초안'");
    await js(
      "window.__chatChecks.run.status='failed'; window.__chatChecks.run.localStatus='failed'; window.__chatChecks.run.errorCode='ai_timeout'; location.hash='/chat?conversationId='+'a'.repeat(32)",
    );
    await until(
      "document.body.innerText.includes('응답 대기 시간이 지났어요')",
    );
    assert.equal(
      await js(
        "document.body.innerText.includes('오류 전 생성된 내용') && document.body.innerText.includes('A에서 생성 중인 임시 답변입니다.') && !document.body.innerText.includes('응답 일부 · 저장 미확인')",
      ),
      true,
    );
    assert.equal(
      await js("document.querySelector('[data-chat-progress]')===null"),
      true,
    );
    assert.equal(
      await js("document.querySelector('[data-chat-commentaries]')===null"),
      true,
    );
    assert.equal(await js('window.__chatChecks.cancels'), 0);
    console.log(
      'PASS 중지·취소·실패 종료 후 진행 메시지 숨김과 부분 답변 보존',
    );
    await js("location.hash='/chat?conversationId='+'b'.repeat(32)");
    await until("document.querySelector('textarea')?.value==='B의 초안'");
    await js(
      "window.__chatChecks.run.savedAnswer=true; window.__chatChecks.run.status='complete'; window.__chatChecks.run.localStatus='running'; window.__chatChecks.run.errorCode=null; window.__chatChecks.run.preview=''; location.hash='/chat?conversationId='+'a'.repeat(32)",
    );
    await until("document.body.innerText.includes('완성된 최종 답변입니다.')");
    // 서버에 답변이 저장돼도 로컬 실행이 끝나기 전에는 후속 질문을 보내지 않습니다.
    const followUpCalls =
      "window.__chatChecks.calls.filter(x=>x.operation==='questionContext'||x.operation==='appendTurn').length";
    const beforeFollowUp = await js(followUpCalls);
    const retryNotice =
      "[...document.querySelectorAll('[role=status]')].some(x=>x.innerText.includes('Enter를 다시 눌러 주세요'))";
    await until("document.querySelector('textarea')?.value==='A의 초안'");
    await js(
      "document.querySelector('textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))",
    );
    await until(retryNotice);
    await js("window.__chatChecks.run.localStatus='exited'");
    await until(
      'document.querySelector(\'[aria-label="질문 보내기"]\')?.disabled===false',
    );
    assert.equal(await js(retryNotice), false);
    assert.equal(await js(followUpCalls), beforeFollowUp);
    assert.equal(
      await js("document.querySelector('textarea').value"),
      'A의 초안',
    );
    await js('window.__chatChecks.delayContext=true');
    await click('질문 보내기');
    await until(
      "document.querySelector('[data-chat-progress]')?.innerText.includes('관련 문서와 연결된 근거를 찾고 있어요')",
    );
    assert.equal(
      await js("document.body.innerText.includes('완성된 최종 답변입니다.')"),
      true,
    );
    assert.equal(
      await js("document.querySelector('[data-chat-commentaries]')===null"),
      true,
    );
    await js('window.__chatChecks.releaseContext()');
    await until(
      "document.querySelector('[data-chat-progress]')===null && document.body.innerText.includes('범위 확인 후 AI 실행 전 중단')",
    );
    console.log('PASS 이전 답변이 있어도 새 질문의 근거 준비 메시지 표시');
    await js("location.hash='/chat?conversationId='+'b'.repeat(32)");
    await until("document.querySelector('textarea')?.value==='B의 초안'");
    await js(
      "window.__chatChecks.run.savedAnswer=false; window.__chatChecks.run.status='running'; window.__chatChecks.run.localStatus='running'; window.__chatChecks.run.preview='취소 전 생성된 답변입니다.'; location.hash='/chat?conversationId='+'a'.repeat(32)",
    );
    await until(
      "document.querySelectorAll('[data-chat-commentary]').length===2",
    );
    await js(
      'window.__chatChecks.conversationDelayed=false; window.__chatChecks.delayConversation=true',
    );
    await until('window.__chatChecks.conversationDelayed');
    await js('window.__chatChecks.delayLocal=true');
    await until('window.__chatChecks.localDelayed');
    await js('window.__chatChecks.cancelEnabled=true');
    await click('응답 중단');
    await until("document.body.innerText.includes('중단 전 생성된 내용')");
    // 취소가 화면에 반영된 뒤 이전 폴링의 대화 조회를 풀어 늦은 응답을 도착시킵니다.
    await js(
      'window.__chatChecks.releaseConversation(); window.__chatChecks.releaseLocal(); new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
    );
    assert.equal(await js('window.__chatChecks.cancels'), 1);
    assert.equal(
      await js("document.querySelector('[data-chat-commentaries]')===null"),
      true,
      '취소 전 폴링 응답이 작업 설명을 다시 표시하면 안 됩니다.',
    );
    assert.equal(
      await js(
        "document.querySelector('[data-chat-progress]')===null && document.body.innerText.includes('중단 전 생성된 내용')",
      ),
      true,
    );
    console.log(
      'PASS 취소 전 서버·로컬 조회가 늦게 도착해도 취소 상태와 설명 숨김 유지',
    );
    // 서버 첫 조회가 아직 대기 상태일 때 로컬 종료만으로 저장 미확인 화면에 멈추지 않습니다.
    await js("location.hash='/chat?conversationId='+'b'.repeat(32)");
    await until("document.querySelector('textarea')?.value==='B의 초안'");
    await js(
      "Object.assign(window.__chatChecks.run,{status:'queued',localStatus:'running',errorCode:null,savedAnswer:false,preview:'빠른 실행 확인 중'});location.hash='/chat?conversationId='+'a'.repeat(32)",
    );
    await until("document.body.innerText.includes('빠른 실행 확인 중')");
    // 답변 전송 뒤 영수증을 읽기 전은 정상 저장 과정이므로 저장 미확인으로 알리지 않습니다.
    await js(
      "window.__chatChecks.delayLocal=false;Object.assign(window.__chatChecks.run,{requestId:'8'.repeat(32),preview:'저장하고 있는 답변'})",
    );
    await until("document.body.innerText.includes('저장하고 있는 답변')");
    assert.equal(
      await js("!!document.querySelector('[data-chat-save-status]')"),
      false,
    );
    console.log('PASS 답변 저장 중에는 저장 미확인 안내를 띄우지 않음');
    await js('window.__chatChecks.run.requestId=null');
    await js(
      'window.__chatChecks.delayLocal=false;window.__chatChecks.fastEnd=true',
    );
    await until("document.body.innerText.includes('완성된 최종 답변입니다.')");
    assert.equal(
      await js("!!document.querySelector('[data-chat-save-status]')"),
      false,
    );
    console.log(
      'PASS 로컬 종료가 첫 서버 폴링보다 빠르면 같은 실행과 저장한 대화를 다시 읽음',
    );
    // 아래 기존 이동·내려받기 사례는 처음의 정상 fixture로 다시 시작합니다.
    await window.loadURL(
      pathToFileURL(join(root, 'renderer/index.html')).href +
        '?flow=main#/chat?conversationId=' +
        'a'.repeat(32),
    );
    await until("document.querySelector('textarea')?.value==='A의 초안'");
    await auditAccessibility(window, 'flow-chat-conversation-light', {
      textSpacing: true,
      zoom: true,
    });
    await js(
      "(() => { const p=document.querySelector('[role=log]'); p.scrollTop=250; p.dispatchEvent(new Event('scroll')); })()",
    );
    await js(
      "[...document.querySelectorAll('aside[aria-label=\"대화 목록\"] button')].find(x=>x.innerText.includes('대화 B')).click()",
    );
    await until(
      "location.hash.includes('conversationId='+'b'.repeat(32)) && document.querySelector('textarea')?.value==='B의 초안'",
    );
    await js('history.back()');
    await until("document.querySelector('textarea')?.value==='A의 초안'");
    await until("document.querySelector('[role=log]')?.scrollTop>200");
    console.log('PASS A/B 대화 주소·뒤로가기·개별 초안·스크롤 복원');
    assert.equal(await js('window.__chatChecks.cancels'), 0);
    await click('새 대화');
    await until(
      "document.querySelector('textarea')?.value==='' && location.hash.includes('threadId=')",
    );
    await js("location.hash='/chat?conversationId='+'a'.repeat(32)");
    await until("document.querySelector('textarea')?.value==='A의 초안'");
    assert.equal(await js('window.__chatChecks.cancels'), 0);
    await js('window.__chatChecks.activeRun=false');
    await until(
      "document.body.innerText.includes('보존된 답변의 본문입니다.')",
    );
    console.log(
      'PASS 진행 중 대화에서 다른 대화·새 대화 이동과 초안 보존, 자동 중단 없음',
    );
    await click('근거 1 확인 · example 1행 근거 1');
    await until(
      "location.hash.includes('evidence=0') && document.querySelector('aside[aria-label=\"답변 근거\"]')?.innerText.includes('원문 인용')",
    );
    assert.equal(await js("document.querySelectorAll('dialog').length"), 0);
    // 승인된 채팅의 문서 단추32px·새 대화 아이콘32px·근거 카드 크기를 구분합니다.
    const metrics = (await js(
      "['새 대화','근거 1 확인 · example 1행 근거 1','현재 문서 열기'].map(label=>{const element=[...document.querySelectorAll('button,a')].find(x=>(x.textContent.trim()===label || x.getAttribute('aria-label')===label) && x.getBoundingClientRect().width>0);const style=getComputedStyle(element);return [element.getBoundingClientRect().height,style.fontSize,style.lineHeight]})",
    )) as [number, string, string][];
    assert.deepEqual(metrics[0], [32, '13px', '20px']);
    assert.deepEqual(metrics[2], [32, '13px', '20px']);
    // 시안 CH-13에서 문서 제목과 줄 위치를 함께 보여 주는 근거 카드입니다.
    assert.ok(metrics[1][0] >= 56);
    assert.equal(
      await js(
        "document.querySelector('[data-slot=citation-card]')?.innerText.includes('1행')",
      ),
      true,
    );
    if (process.env.WIKI_CHAT_IA_CAPTURE)
      await writeFile(
        join(process.env.WIKI_CHAT_IA_CAPTURE, 'chat-wide.png'),
        (await window.webContents.capturePage()).toPNG(),
      );
    await auditAccessibility(window, 'flow-chat-evidence-light', {
      textSpacing: true,
      zoom: true,
    });
    window.setSize(480, 800);
    await until(
      "document.querySelector('aside[aria-label=\"답변 근거\"]').getBoundingClientRect().width>0 && document.querySelector('textarea').getBoundingClientRect().width===0",
    );
    assert.equal(
      await js('document.body.scrollWidth <= innerWidth'),
      true,
      String(
        await js(
          "JSON.stringify({width:innerWidth,scroll:document.body.scrollWidth,overflow:[...document.querySelectorAll('*')].filter(x=>x.getBoundingClientRect().right>innerWidth).map(x=>[x.tagName,x.className,x.getBoundingClientRect().width])})",
        ),
      ),
    );
    if (process.env.WIKI_CHAT_IA_CAPTURE)
      await writeFile(
        join(process.env.WIKI_CHAT_IA_CAPTURE, 'chat-narrow.png'),
        (await window.webContents.capturePage()).toPNG(),
      );
    await js("document.documentElement.dataset.wikiTheme='dark'");
    await auditAccessibility(window, 'flow-chat-evidence-narrow-dark');
    if (process.env.WIKI_CHAT_IA_CAPTURE)
      await writeFile(
        join(process.env.WIKI_CHAT_IA_CAPTURE, 'chat-narrow-dark.png'),
        (await window.webContents.capturePage()).toPNG(),
      );
    await js("document.documentElement.dataset.wikiTheme='light'");
    await click('대화로');
    await until(
      "document.querySelector('textarea').getBoundingClientRect().width>0",
    );
    assert.equal(
      await js(
        "document.activeElement?.textContent.trim()==='근거 1 확인 · example 1행 근거 1'",
      ),
      true,
      String(await js('document.activeElement.outerHTML')),
    );
    window.setSize(1400, 900);
    await until(
      "document.querySelector('section[aria-label=\"AI 채팅\"]').dataset.layout==='wide'",
    );
    await click('근거 1 확인 · example 1행 근거 1');
    await js(
      "document.querySelector('textarea').focus(); document.querySelector('textarea').setSelectionRange(2,4)",
    );
    window.setSize(320, 800);
    await until(
      "document.querySelector('section[aria-label=\"AI 채팅\"]').dataset.layout==='narrow'",
    );
    assert.equal(
      await js(
        "document.activeElement===document.querySelector('textarea') && document.querySelector('textarea').selectionStart===2 && document.querySelector('textarea').value==='A의 초안'",
      ),
      true,
    );
    assert.equal(
      await js('document.body.scrollWidth <= innerWidth'),
      true,
      String(
        await js(
          "JSON.stringify({width:innerWidth,scroll:document.body.scrollWidth,overflow:[...document.querySelectorAll('*')].filter(x=>x.getBoundingClientRect().right>innerWidth).map(x=>[x.tagName,x.className,x.getBoundingClientRect().width])})",
        ),
      ),
    );
    await js(
      'document.querySelector(\'button[aria-label="선택한 답변 근거 열기"]\').click()',
    );
    await until(
      'document.querySelector(\'aside[aria-label="답변 근거"]\').hidden===false',
    );
    await click('대화로');
    window.setSize(480, 800);
    await js(
      'document.querySelector(\'button[aria-label="대화 목록 열기"]\').click()',
    );
    await until(
      "location.hash.includes('panel=history') && document.querySelector('aside[aria-label=\"대화 목록\"]').getBoundingClientRect().width>0",
    );
    await click('대화로');
    console.log('PASS 근거 주소·비차단 영역·좁은 화면 목록/근거 복귀');
    await js("location.hash='/chat?document=example.md'");
    await until(
      "document.body.innerText.includes('질문 범위: example') && location.hash.includes('threadId=')",
    );
    assert.equal(
      await js(
        "window.__chatChecks.calls.filter(x=>x.operation==='questionContext').length",
      ),
      0,
    );
    await js(
      "(() => { const t=document.querySelector('textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'범위 확인 질문'); t.dispatchEvent(new Event('input',{bubbles:true})); })()",
    );
    await click('질문 보내기');
    await until(
      "window.__chatChecks.calls.some(x=>x.operation==='questionContext')",
    );
    assert.deepEqual(
      await js(
        "window.__chatChecks.calls.find(x=>x.operation==='questionContext').input",
      ),
      {
        mode: 'on_demand',
        documents: ['example.md'],
        required_documents: ['example.md'],
        allow_empty: true,
        lookup_question: '범위 확인 질문',
        retrieval_scope: 'workspace',
      },
    );
    assert.equal(
      await js("window.__chatChecks.calls.some(x=>x.operation==='search')"),
      false,
    );
    console.log('PASS 문서에서 시작한 질문의 명시 범위·자동 실행 없음');
    // ‘@이름’을 치면 이름이 맞는 문서가 먼저 나오고, Enter로 고르면 질문 범위에 더해지며 입력한 ‘@이름’은 지워집니다.
    await js(
      "(() => { const t=document.querySelector('textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'질문 @ment'); t.setSelectionRange(9,9); t.dispatchEvent(new Event('input',{bubbles:true})); t.focus(); })()",
    );
    await until(
      "!document.getElementById('knowledge-chat-mentions')?.hidden && document.querySelector('#knowledge-chat-mention-0')?.textContent.includes('mention-target')",
    );
    await js(
      "document.querySelector('textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))",
    );
    await until(
      "document.body.innerText.includes('질문 범위: example, mention-target') && document.querySelector('textarea').value==='질문 '",
    );
    console.log('PASS @문서로 질문 범위에 문서 더하기');
    await js(
      "location.hash='/chat?conversationId='+'b'.repeat(32)+'&questionRunId='+'6'.repeat(32)",
    );
    await until(
      "document.querySelector('textarea')?.value==='B의 초안' && document.body.innerText.includes('보존된 답변의 본문입니다.')",
    );
    assert.equal(
      await js("location.hash.includes('questionRunId='+'6'.repeat(32))"),
      true,
    );
    await click('근거 2 확인 · second 2–3행 근거 1');
    await until(
      "location.hash.includes('evidence=1') && document.querySelector('aside[aria-label=\"답변 근거\"]')?.innerText.includes('두 번째 원문의 인용')",
    );
    await auditAccessibility(window, 'flow-chat-selected-source-light');
    await click('답변의 모든 근거 2개');
    await until("location.hash.includes('evidence=all')");
    await click('대화로');
    // 일반 답변과 본문 없는/실패한 파일 답변에는 내려받기 행동이 없습니다.
    const noDownload =
      "![...document.querySelectorAll('button')].some(x=>['내려받기'].includes(x.textContent.trim()))";
    assert.equal(await js(noDownload), true);
    await js(
      "window.__chatChecks.answerMode='empty'; location.hash='/chat?conversationId='+'a'.repeat(32)",
    );
    await until("document.querySelector('textarea')?.value==='A의 초안'");
    await until(
      "!document.querySelector('[role=log]')?.innerText.includes('보존된 답변의 본문입니다.')",
    );
    assert.equal(await js(noDownload), true);
    await js(
      "window.__chatChecks.answerMode='failed'; location.hash='/chat?conversationId='+'b'.repeat(32)",
    );
    await until(
      "document.body.innerText.includes('이 답변은 실패 상태로 저장되었어요.')",
    );
    assert.equal(await js(noDownload), true);
    await js(
      "window.__chatChecks.answerMode='file'; location.hash='/chat?conversationId='+'a'.repeat(32)",
    );
    await until(
      "document.querySelector('textarea')?.value==='A의 초안' && [...document.querySelectorAll('button')].some(x=>x.textContent.trim()==='내려받기')",
    );
    await js("location.hash='/chat?conversationId='+'b'.repeat(32)");
    await until(
      "document.querySelector('textarea')?.value==='B의 초안' && [...document.querySelectorAll('button')].some(x=>x.textContent.trim()==='내려받기')",
    );
    console.log('PASS 일반·빈·실패 답변의 내려받기 숨김과 실제 파일 행동 표시');
    // D-094: 답변은 대화에 보관하고 결과물 복사본은 내려받기를 명시했을 때만 만듭니다.
    assert.equal(
      await js(
        "window.__chatChecks.calls.filter(x=>x.operation==='createSavedResult').length",
      ),
      0,
    );
    await downloadMarkdown();
    await until('window.__chatChecks.exports.length===1');
    assert.equal(
      await js(
        "window.__chatChecks.calls.filter(x=>x.operation==='createSavedResult').length",
      ),
      1,
    );
    assert.equal(
      await js('window.__chatChecks.exports[0].content'),
      '저장 당시 답변 본문',
    );
    assert.equal(
      await js(
        "location.hash.includes('/artifact') || window.__chatChecks.calls.filter(x=>x.operation==='createSavedResult').length!==1 || document.body.innerText.includes('저장됨')",
      ),
      false,
    );
    console.log(
      'PASS 실제 파일의 다른 형식 메뉴·명시 내려받기 때 결과물1회 저장·고정 본문 내보내기·저장됨 칩 없음',
    );
    await js("location.hash='/chat?conversationId='+'a'.repeat(32)");
    await until("document.querySelector('textarea')?.value==='A의 초안'");
    // 결과물 저장이 실패해도 답변 파일은 저장하고 확인 필요를 안내합니다.
    await js(
      'window.__chatChecks.forgetSaved(); window.__chatChecks.failSave=true',
    );
    await js('window.__chatChecks.delayExport=true');
    await downloadMarkdown();
    await js(
      "document.documentElement.dataset.active='false'; window.dispatchEvent(new Event('fixture-activity'))",
    );
    await js('window.__chatChecks.releaseExport()');
    await until('window.__chatChecks.exports.length===2');
    await until(
      "document.body.innerText.includes('내 폴더의 결과물 저장 확인이 필요합니다')",
    );
    console.log('PASS 결과물 저장 실패에도 내려받기 진행·저장 확인 필요 안내');
    assert.equal(
      await js(
        "location.hash.includes('/chat?conversationId='+'a'.repeat(32))",
      ),
      true,
    );
    await js(
      "document.documentElement.dataset.active='true'; window.dispatchEvent(new Event('fixture-activity'))",
    );
    console.log('PASS 비활성 채팅의 내려받기 완료가 현재 주소를 바꾸지 않음');
    // 파일 저장 취소와 개인 복사본의 저장 불확실성은 각각 안내합니다.
    const personalWarning =
      "document.body.innerText.includes('내 폴더의 결과물 저장 확인이 필요합니다')";
    await js(
      'window.__chatChecks.delayExport=false; window.__chatChecks.exportResult={started:false}',
    );
    await downloadMarkdown();
    await until("document.body.innerText.includes('파일 저장을 취소했습니다')");
    assert.equal(
      await js("document.body.innerText.includes('파일은 저장했지만')"),
      false,
    );
    assert.equal(await js(personalWarning), true);
    await js(
      "window.__chatChecks.exportResult={started:true,warning:'파일 정리 확인 필요'}",
    );
    await downloadMarkdown();
    await until("document.body.innerText.includes('파일 정리 확인 필요')");
    assert.equal(await js(personalWarning), true);
    await js('window.__chatChecks.failSave=false');
    // 좁은 화면에서는 목록이 숨겨지므로 넓은 배치로 돌아가 새 대화를 시작합니다.
    window.setSize(1400, 900);
    await until(
      "document.querySelector('section[aria-label=\"AI 채팅\"]').dataset.layout==='wide'",
    );
    await js(
      'document.querySelector(\'button[aria-label="대화 목록 열기"]\')?.click()',
    );
    await click('새 대화');
    await until("document.querySelector('textarea')?.value===''");
    await js(
      "(() => { const t=document.querySelector('textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'읽기 전용 초안'); t.dispatchEvent(new Event('input',{bubbles:true})); })()",
    );
    await until(
      "document.querySelector('button[type=submit]')?.disabled===false",
    );
    const beforeIme = await js('window.__chatChecks.calls.length');
    await js(
      "document.querySelector('textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true,cancelable:true}))",
    );
    assert.equal(await js('window.__chatChecks.calls.length'), beforeIme);
    await js(
      "window.__chatChecks.setReadOnly(); window.dispatchEvent(new Event('wiki-connection-changed'))",
    );
    await until(
      "document.querySelector('button[type=submit]')?.disabled===true",
    );
    const beforeReadOnly = await js('window.__chatChecks.calls.length');
    await js(
      "document.querySelector('textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))",
    );
    await js(
      'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
    );
    assert.equal(await js('window.__chatChecks.calls.length'), beforeReadOnly);
    assert.equal(
      await js("document.querySelector('textarea').value"),
      '읽기 전용 초안',
    );
    await auditAccessibility(window, 'flow-chat-readonly-light');
    if (process.env.WIKI_A11Y === '1') {
      window.setSize(320, 800);
      await auditAccessibility(window, 'flow-chat-readonly-320-light', {
        textSpacing: true,
      });
    }
    console.log(
      'PASS IME Enter 오발송 없음·읽기전용 버튼/Enter 동일 차단·초안 유지',
    );
    await js("location.hash='/chat?conversationId='+'9'.repeat(32)");
    await until(
      "document.body.innerText.includes('이 대화를 찾을 수 없습니다')",
    );
    assert.equal(
      await js(
        "[...document.querySelectorAll('[role=log]')].some(x=>x.getBoundingClientRect().width>0)",
      ),
      false,
    );
    console.log('PASS 없는 대화 주소를 기존 대화로 대체하지 않음');

    const clarificationUrl =
      pathToFileURL(join(root, 'renderer/index.html')).href +
      '?clarification=1#/chat?conversationId=' +
      'a'.repeat(32);
    await window.loadURL(clarificationUrl);
    await until(
      "document.querySelector('[data-chat-awaiting-input]') && document.querySelector('textarea')?.placeholder==='직접 답하기'",
    );
    assert.equal(
      await js(
        "document.querySelector('[data-chat-clarification]')?.innerText.includes('답변을 기다리고 있어요')",
      ),
      true,
    );
    assert.equal(
      await js(
        "document.querySelectorAll('[data-chat-clarification] input[type=radio]').length",
      ),
      2,
    );
    assert.equal(
      await js(
        "document.querySelector('[data-chat-clarification]')?.closest('article')===null",
      ),
      true,
    );
    assert.equal(
      await js(
        "document.querySelector('[data-chat-clarification]')?.innerText.includes('내려받기')",
      ),
      false,
    );
    assert.equal(
      await js(
        "document.querySelectorAll('[data-chat-awaiting-input] input[type=radio][aria-describedby]').length===0 && !document.querySelector('[data-chat-awaiting-input]').innerText.includes('AI 추천')",
      ),
      true,
    );
    await chooseAnswer('하한 미달');
    assert.equal(
      await js(
        "document.querySelector('[data-chat-awaiting-input] input:checked')?.closest('label')?.textContent.trim()==='하한 미달' && document.querySelector('textarea').value===''",
      ),
      true,
    );
    assert.equal(
      await js(
        'window.__chatChecks.creates.length + window.__chatChecks.starts.length',
      ),
      0,
    );
    assert.equal(
      await js(
        "window.__chatChecks.calls.filter(x=>x.operation==='appendTurn'||x.operation==='questionContext').length",
      ),
      0,
    );
    await captureVisual('clarification-awaiting-input');
    await auditAccessibility(window, 'chat-clarification-awaiting');
    await js("location.hash='/chat?conversationId='+'b'.repeat(32)");
    await until("document.querySelector('textarea')?.value==='B의 초안'");
    assert.equal(
      await js("document.querySelector('[data-chat-awaiting-input]')===null"),
      true,
    );
    await js("location.hash='/chat?conversationId='+'a'.repeat(32)");
    await until(
      "document.querySelector('[data-chat-awaiting-input] input:checked')?.closest('label')?.textContent.trim()==='하한 미달' && document.querySelector('textarea').value===''",
    );
    // 재마운트 때도 서버의 clarification으로 대기 상태만 복원하며 AI를 자동 실행하지 않습니다.
    await window.loadURL(
      clarificationUrl.replace('?clarification=1', '?clarification=1&reload=1'),
    );
    await until(
      "document.querySelector('[data-chat-awaiting-input]') && document.querySelector('textarea')?.placeholder==='직접 답하기'",
    );
    assert.equal(
      await js(
        'window.__chatChecks.creates.length + window.__chatChecks.starts.length',
      ),
      0,
    );
    const reply = '  하한 미달 조건만 정리해 주세요.\n예외도 포함해 주세요.  ';
    await setDraft(reply);
    await js('window.__chatChecks.delayReply=true');
    await click('답변 보내기');
    await until('window.__chatChecks.replyDelayed');
    await js(
      "document.querySelector('textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))",
    );
    assert.equal(
      await js(
        "window.__chatChecks.calls.filter(x=>x.operation==='appendTurn').length",
      ),
      1,
    );
    assert.equal(await js('window.__chatChecks.creates.length'), 0);
    await js('window.__chatChecks.releaseReply()');
    await until(
      "document.body.innerText.includes('하한 미달 조건을 원래 자료에서 확인했습니다.') && !document.querySelector('[data-chat-awaiting-input]')",
    );
    assert.deepEqual(
      await js(
        "window.__chatChecks.calls.filter(x=>x.operation==='appendTurn').map(x=>({content:x.input.content,clarification_turn_id:x.input.clarification_turn_id,context:'context_request' in x.input,template:'template_ref' in x.input}))",
      ),
      [
        {
          content: reply,
          clarification_turn_id: 'e'.repeat(32),
          context: false,
          template: false,
        },
      ],
    );
    assert.equal(
      await js(
        "window.__chatChecks.calls.filter(x=>x.operation==='questionContext').length",
      ),
      0,
    );
    assert.deepEqual(
      await js('window.__chatChecks.creates.map(x=>x.interactionContract)'),
      ['user-input-v1'],
    );
    assert.equal(await js('window.__chatChecks.starts.length'), 1);
    assert.equal(
      await js(
        "document.querySelectorAll('[data-chat-clarification]').length===1 && document.querySelectorAll('[data-chat-clarification] button').length===0",
      ),
      true,
    );
    console.log(
      'PASS 저장된 추가 질문·선택/자유 입력·대화/재시작 복원·명시 답변 1회·원래 작업 계속',
    );

    await window.loadURL(
      clarificationUrl.replace('?clarification=1', '?clarification=1&reload=2'),
    );
    await until("!!document.querySelector('[data-chat-awaiting-input]')");
    await setDraft('충돌 뒤에도 보존할 답변');
    await js("window.__chatChecks.clarificationRevision='1'.repeat(64)");
    await click('답변 보내기');
    await until(
      "document.body.innerText.includes('답변 작성 중 대화가 변경되었습니다')",
    );
    assert.equal(
      await js(
        "document.querySelector('textarea')?.value==='충돌 뒤에도 보존할 답변'",
      ),
      true,
    );
    assert.equal(
      await js(
        "window.__chatChecks.calls.filter(x=>x.operation==='appendTurn').length + window.__chatChecks.creates.length",
      ),
      0,
    );
    console.log('PASS 추가 질문 응답의 대화 판본 충돌 시 초안 보존·전송 없음');

    await window.loadURL(
      clarificationUrl.replace('?clarification=1', '?clarification=1&reload=3'),
    );
    await until("!!document.querySelector('[data-chat-awaiting-input]')");
    await js(
      "window.__chatChecks.clarificationOptions=[]; location.hash='/chat?conversationId='+'b'.repeat(32)",
    );
    await until("document.querySelector('textarea')?.value==='B의 초안'");
    await js("location.hash='/chat?conversationId='+'a'.repeat(32)");
    await until("!!document.querySelector('[data-chat-awaiting-input]')");
    assert.equal(
      await js(
        "document.querySelectorAll('[data-chat-clarification] input[type=radio]').length",
      ),
      0,
    );
    await setDraft('선택지 없이 직접 답합니다.');
    await js('window.__chatChecks.loseReplyResponse=true');
    await click('답변 보내기');
    await until(
      "document.body.innerText.includes('저장됐는지 확인하지 못했어요')",
    );
    assert.equal(
      await js(
        "document.querySelector('textarea')?.value==='선택지 없이 직접 답합니다.'",
      ),
      true,
    );
    assert.equal(await js('window.__chatChecks.creates.length'), 0);
    // 안내는 채팅 맨 위가 아니라 대화 영역 아래, 입력칸 위에 있어야 합니다.
    assert.equal(
      await js(
        "!!(document.querySelector('[role=log]').compareDocumentPosition(document.querySelector('[data-chat-save-status]')) & Node.DOCUMENT_POSITION_FOLLOWING)",
      ),
      true,
    );
    await click('다시 확인');
    await until(
      "!document.body.innerText.includes('저장됐는지 확인하지 못했어요') && !document.querySelector('[data-chat-awaiting-input]')",
    );
    assert.equal(
      await js(
        "window.__chatChecks.calls.filter(x=>x.operation==='appendTurn').length",
      ),
      1,
    );
    assert.equal(
      await js(
        'window.__chatChecks.creates.length + window.__chatChecks.starts.length',
      ),
      0,
    );
    assert.equal(await js("document.querySelector('textarea')?.value"), '');
    console.log(
      'PASS 선택지 없는 추가 질문·저장 응답 유실 확인·중복 전송/자동 AI 재시작 없음',
    );

    window.setContentSize(320, 800);
    await window.loadURL(
      clarificationUrl.replace(
        '?clarification=1',
        '?clarification=1&option-details=recommended',
      ),
    );
    await until(
      "!!document.querySelector('[data-chat-awaiting-input] input[aria-describedby]')",
    );
    assert.deepEqual(
      await js(
        "[...document.querySelectorAll('[data-chat-awaiting-input] input[aria-labelledby]')].map(x=>({name:document.getElementById(x.getAttribute('aria-labelledby')).textContent,description:x.getAttribute('aria-describedby').split(' ').map(id=>document.getElementById(id).textContent).join(' ')}))",
      ),
      [
        {
          name: '상한 초과',
          description: '상한값보다 높을 때 발생하는 경고와 예외를 정리합니다.',
        },
        {
          name: '하한 미달',
          description:
            '하한값보다 낮을 때 발생하는 경고와 예외를 정리합니다. AI 추천',
        },
      ],
    );
    assert.equal(
      await js(
        "document.querySelector('[data-chat-awaiting-input] input:checked')===null && document.querySelector('textarea')?.value==='' && window.__chatChecks.creates.length + window.__chatChecks.starts.length===0",
      ),
      true,
    );
    await chooseAnswer('상한 초과');
    window.webContents.focus();
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Down' });
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Down' });
    await until(
      "document.querySelector('[data-chat-awaiting-input] input:checked')?.value==='하한 미달'",
    );
    assert.equal(
      await js(
        'window.__chatChecks.creates.length + window.__chatChecks.starts.length',
      ),
      0,
    );
    await captureVisual('clarification-option-details-narrow');
    await auditAccessibility(window, 'chat-clarification-option-details');
    window.setContentSize(1400, 900);
    await auditAccessibility(
      window,
      'chat-clarification-option-details-light',
      {
        zoom: true,
      },
    );
    await js(
      "(document.querySelector('.wiki-theme') ?? document.body).dataset.wikiTheme='dark'",
    );
    assert.equal(
      await js(
        "getComputedStyle(document.querySelector('[data-chat-awaiting-input]')).colorScheme",
      ),
      'dark',
    );
    await auditAccessibility(window, 'chat-clarification-option-details-dark', {
      zoom: true,
    });
    await js(
      "(document.querySelector('.wiki-theme') ?? document.body).dataset.wikiTheme='light'",
    );
    window.setContentSize(320, 800);
    await click('답변 보내기');
    await until(
      "!document.querySelector('[data-chat-awaiting-input]') && window.__chatChecks.replyFinal",
    );
    assert.equal(await js('window.__chatChecks.replyContent'), '하한 미달');
    assert.equal(
      await js(
        "document.querySelector('[data-chat-clarification]')?.innerText.includes('AI 추천') || document.querySelector('[data-chat-clarification]')?.innerText.includes('하한값보다 낮을 때')",
      ),
      false,
    );
    console.log(
      'PASS 선택지 설명·추천 접근성 이름/설명 분리·추천 자동선택 없음·방향키 선택·선택지 이름만 전송',
    );

    await window.loadURL(
      clarificationUrl.replace(
        '?clarification=1',
        '?clarification=1&option-details=description',
      ),
    );
    await until(
      "!!document.querySelector('[data-chat-awaiting-input] input[aria-describedby]')",
    );
    await js(
      "window.__chatChecks.clarificationOptionDetails[1].description='긴 설명을 줄바꿈하여 읽고 직접 선택할 수 있습니다. '.repeat(10); location.hash='/chat?conversationId='+'b'.repeat(32)",
    );
    await until("document.querySelector('textarea')?.value==='B의 초안'");
    await js("location.hash='/chat?conversationId='+'a'.repeat(32)");
    await until(
      "document.querySelector('[data-chat-awaiting-input]')?.innerText.includes('긴 설명을 줄바꿈')",
    );
    assert.equal(
      await js(
        "document.querySelector('[data-chat-awaiting-input]').innerText.includes('AI 추천')",
      ),
      false,
    );
    assert.deepEqual(
      await js(
        "(() => { const card=document.querySelector('[data-chat-awaiting-input]'); const submit=card.querySelector('button[type=submit]').getBoundingClientRect(); return {cardFits:card.scrollWidth<=card.clientWidth,choicesFit:[...card.querySelectorAll('label:has(input[type=radio])')].every(x=>x.scrollWidth<=x.clientWidth),submitFits:submit.left>=0 && submit.right<=innerWidth && submit.bottom<=innerHeight}; })()",
      ),
      { cardFits: true, choicesFit: true, submitFits: true },
    );
    await chooseAnswer('하한 미달');
    await setDraft('하한 미달');
    assert.equal(
      await js(
        "document.querySelector('textarea')?.value==='하한 미달' && !document.querySelector('[data-chat-awaiting-input] input:checked')",
      ),
      true,
    );
    await chooseAnswer('하한 미달');
    assert.equal(
      await js(
        "document.querySelector('textarea')?.value==='' && document.querySelector('[data-chat-awaiting-input] input:checked')?.value==='하한 미달'",
      ),
      true,
    );
    await setDraft('하한 미달 조건과 예외를 함께 정리해 주세요.');
    assert.equal(
      await js(
        'window.__chatChecks.creates.length + window.__chatChecks.starts.length',
      ),
      0,
    );
    console.log(
      'PASS 추천 없는 설명만 표시·320px 긴 설명 줄바꿈/제출 접근·직접 입력 초안 유지',
    );

    window.setContentSize(1400, 900);
    await window.loadURL(
      clarificationUrl.replace('?clarification=1', '?follow-up=terms'),
    );
    const term = "document.querySelector('[data-chat-term]')";
    await until(
      `${term}?.innerText.includes('‘배포 생성’과 ‘캠페인 생성’은 같은 것인가요?')`,
    );
    await captureVisual('term-question');
    await auditAccessibility(window, 'chat-term-question', { zoom: true });
    /** 용어 질문 창에서만 고르거나 적고 보냅니다. 아래 입력창은 건드리지 않습니다. */
    const pick = (label: string): Promise<unknown> =>
      js(`${term}.querySelector('input[value="${label}"]').click()`);
    const type = (value: string): Promise<unknown> =>
      js(
        `(() => { const t=${term}.querySelector('textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,${JSON.stringify(value)}); t.dispatchEvent(new Event('input',{bubbles:true})); })()`,
      );
    const send = async (): Promise<void> => {
      await until(`!${term}.querySelector('button[type=submit]').disabled`);
      await js(`${term}.querySelector('button[type=submit]').click()`);
    };
    assert.equal(
      await js(`${term}.querySelector('button[type=submit]').disabled`),
      true,
    );
    await js('window.__chatChecks.termError=true');
    await pick('같아요');
    await captureVisual('term-picked');
    await send();
    await until(`${term}?.innerText.includes('저장하지 못했습니다')`);
    assert.equal(
      await js(`${term}.querySelector('input:checked')?.value`),
      '같아요',
    );
    await js('window.__chatChecks.termError=false');
    for (const [label, saved] of [
      ['같아요', '두 말을 같은 것으로 기억했습니다'],
      ['달라요', '두 말을 다른 것으로 기억했습니다'],
      ['모르겠어요', '확실하지 않은 용어로 남겨 두었습니다'],
      ['', '적어 주신 설명을 기억했습니다'],
    ]) {
      if (label) await pick(label);
      else {
        await pick('같아요');
        await type(' 캠페인은 배포를 묶은 것 ');
        assert.equal(
          await js(`${term}.querySelector('input:checked')===null`),
          true,
        );
      }
      await send();
      await until(`${term}?.innerText.includes('${saved}')`);
      assert.equal(
        await js(
          `document.activeElement?.textContent==='되돌리기' && ${term}.querySelectorAll('button').length===1`,
        ),
        true,
      );
      if (label === '같아요') await captureVisual('term-saved');
      await click('되돌리기');
      await until(`${term}?.innerText.includes('같은 것인가요?')`);
      await until(`${term}.contains(document.activeElement)`);
    }
    window.setContentSize(320, 800);
    assert.equal(
      await js(
        `${term}.scrollWidth<=${term}.clientWidth && [...${term}.querySelectorAll('button')].every(x=>x.getBoundingClientRect().right<=innerWidth)`,
      ),
      true,
    );
    await captureVisual('term-question-narrow');
    assert.deepEqual(
      await js(
        "window.__chatChecks.calls.filter(x=>x.operation==='answerTopicNames').map(x=>x.input.note ?? x.input.answer)",
      ),
      [
        'same',
        'same',
        null,
        'different',
        null,
        'unknown',
        null,
        '캠페인은 배포를 묶은 것',
        null,
      ],
    );
    assert.equal(
      await js(
        'window.__chatChecks.creates.length + window.__chatChecks.starts.length',
      ),
      0,
    );
    console.log(
      'PASS 답 아래 용어 질문·저장 실패 안내·세 가지 답과 직접 답, 되돌리기·초점 이동·320px',
    );

    window.setContentSize(1600, 1000);
    await window.loadURL(
      pathToFileURL(join(root, 'renderer/index.html')).href +
        '?visual=1#/chat?conversationId=' +
        'a'.repeat(32),
    );
    await until(
      "document.querySelector('.wiki-theme') && document.body.innerText.includes('추가로 확인할 점')",
    );
    await js("document.querySelector('[role=log]').scrollTop=0");
    await captureVisual('representative-chat-conversation');
    await click('근거 2 확인 · 운전-모드-전환 2–3행 근거 1');
    await until(
      "document.querySelector('aside[aria-label=\"답변 근거\"]')?.innerText.includes('운전-모드-전환')",
    );
    await captureVisual('representative-chat-sources');
    await openSources();
    await js(
      "[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='근거 1 확인 · 온도-센서-인터페이스 1행 근거 1').click()",
    );
    await until(
      "document.querySelector('aside[aria-label=\"답변 근거\"]')?.innerText.includes('온도가 설정 범위를')",
    );
    await captureVisual('representative-chat-selected-source');
    await auditAccessibility(window, 'visual-chat-light', {
      textSpacing: true,
    });
    await js("document.documentElement.dataset.wikiTheme='dark'");
    await auditAccessibility(window, 'visual-chat-dark');
    await captureVisual('representative-chat-dark');
    window.setContentSize(720, 900);
    await auditAccessibility(window, 'visual-chat-narrow');
    await captureVisual('representative-chat-narrow');
    assert.equal(
      await js(
        "window.__chatChecks.calls.some(x=>x.operation==='questionContext'||x.operation==='createSavedResult')",
      ),
      false,
    );
    console.log(
      'PASS representative conversation, two sources and selected citation render inside actual AppShell without AI or save requests',
    );
  } finally {
    window.destroy();
  }
}
void verify()
  .then((): void => app.exit(0))
  .catch((error: unknown): void => {
    console.error(error);
    app.exit(1);
  });
