import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow } from 'electron';
import {
  auditAccessibility,
  captureWorkflowScreen,
} from '../accessibility/audit';
const root = process.env.WIKI_SESSION_UI_ROOT;
if (!root?.startsWith('/private/tmp/wiki-session-ui-'))
  throw new Error('Isolated fixture path required');
app.setPath('userData', join(root, 'user'));
let window: BrowserWindow;
/** 현재 목록 DOM과 테스트 전용 응답 제어기를 읽습니다. */
async function js(source: string): Promise<unknown> {
  return window.webContents.executeJavaScript(source);
}
/** 사용자 행동 후 실제 React 갱신을 기다립니다. */
async function until(source: string): Promise<void> {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (await js(source)) return;
    await new Promise<void>((resolve: () => void): void => {
      setTimeout(resolve, 25);
    });
  }
  throw new Error(
    `Timed out: ${source}\n${String(await js('document.body.innerText'))}`,
  );
}
/** 표시된 활성 버튼에 사용자 입력을 전달합니다. */
async function click(label: string): Promise<void> {
  await js(
    `(() => { const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()===${JSON.stringify(label)} && x.getBoundingClientRect().width>0); if(!b || b.disabled) throw new Error('Unavailable button'); b.click(); })()`,
  );
}
/** 격리된 응답으로 실제 목록의 접근 무효화와 페이지 합치기를 검증합니다. */
async function verify(directory: string): Promise<void> {
  await app.whenReady();
  window = new BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  try {
    await window.loadURL(
      pathToFileURL(join(directory, 'renderer/index.html')).href,
    );
    await until(
      "document.querySelectorAll('li').length===1 && !document.querySelector('[aria-busy=true]')",
    );
    await captureWorkflowScreen(window, 'wide');
    await auditAccessibility(window, 'wf-sessions-light', {
      textSpacing: true,
      zoom: true,
    });
    if (
      process.env.WIKI_A11Y === '1' ||
      process.env.WIKI_WORKFLOW_CAPTURE_DIR
    ) {
      window.setContentSize(320, 900);
      await auditAccessibility(window, 'wf-sessions-narrow', {
        textSpacing: true,
      });
      await captureWorkflowScreen(window, 'narrow');
      window.setContentSize(1280, 900);
      await js("document.documentElement.dataset.wikiTheme='dark'");
      await auditAccessibility(window, 'wf-sessions-dark');
      await captureWorkflowScreen(window, 'dark');
      await js("document.documentElement.dataset.wikiTheme='light'");
    }
    await click('더 불러오기');
    await until(
      "!document.body.innerText.includes('더 불러오기') && !document.querySelector('[aria-busy=true]')",
    );
    console.log(
      'PASS StrictMode initial read and final cursor clear the pagination notice',
    );

    await click('새로고침');
    await until(
      "document.body.innerText.includes('더 불러오기') && !document.querySelector('[aria-busy=true]')",
    );
    await js("window.__sessionChecks.mode='network'");
    await click('더 불러오기');
    await until("document.body.innerText.includes('네트워크 실패 검증')");
    await captureWorkflowScreen(window, 'error');
    await auditAccessibility(window, 'wf-sessions-error');
    assert.equal(await js("document.querySelectorAll('li').length"), 1);
    assert.equal(
      await js(
        "[...document.querySelectorAll('[role=status]')].some(x=>x.textContent.includes('네트워크 실패 검증'))",
      ),
      true,
    );
    console.log(
      'PASS ordinary partial failure preserves authorized previous rows and explains gaps',
    );

    await js("window.__sessionChecks.mode='ok'");
    await click('새로고침');
    await until(
      "document.body.innerText.includes('더 불러오기') && !document.querySelector('[aria-busy=true]')",
    );
    await js('window.__sessionChecks.hold=true');
    await click('더 불러오기');
    await until('window.__sessionChecks.waiting');
    await click('화면 전환');
    await until("document.querySelector('[data-catalog]').hidden");
    await js(
      "window.__sessionChecks.mode='forbidden'; window.__sessionChecks.hold=false; window.__sessionChecks.release()",
    );
    await until(
      "document.querySelectorAll('li').length===0 && document.querySelector('[role=alert]')?.textContent.includes('접근 거부 검증')",
    );
    console.log(
      'PASS late 403 removes previous rows even when the retained page is hidden',
    );

    await click('화면 전환');
    await until(
      "!document.querySelector('[aria-busy=true]') && !!document.querySelector('[role=alert]')",
    );
    assert.equal(await js("document.querySelectorAll('li').length"), 0);
    await js("window.__sessionChecks.mode='ok'");
    await click('새로고침');
    await until(
      "document.querySelectorAll('li').length===1 && !document.querySelector('[aria-busy=true]')",
    );
    await click('화면 전환');
    await js("window.dispatchEvent(new Event('wiki-connection-changed'))");
    await until("document.querySelectorAll('li').length===0");
    console.log(
      'PASS scope change clears hidden cached rows before any reactivation',
    );

    const openScenario = async (name: string): Promise<void> => {
      await window.loadURL(
        pathToFileURL(join(directory, 'renderer/index.html')).href +
          '?scenario=' +
          name,
      );
    };
    await openScenario('paged');
    await until("document.body.innerText.includes('더 불러오기')");
    assert.equal(await js("document.querySelectorAll('li').length"), 0);
    assert.equal(
      await js("document.body.innerText.includes('돌고 있는 작업이 없습니다')"),
      false,
    );
    await click('더 불러오기');
    await until("document.body.innerText.includes('이전 분석 자료')");
    console.log('PASS an empty filtered page retains its continuation');

    await openScenario('source');
    await until(
      "document.body.innerText.includes('최근 끝난 작업') && document.body.innerText.includes('이전 분석 자료')",
    );
    assert.equal(await js("document.querySelectorAll('li').length"), 1);
    assert.equal(await js('window.__sessionChecks.finishedCount()'), 3);
    console.log(
      'PASS source history shows only verified finished jobs without dismissing other work',
    );

    await openScenario('older');
    await until("!!document.querySelector('select:not(:disabled)')");
    assert.equal(
      await js("document.querySelector('select').value"),
      '9'.repeat(32),
    );
    assert.match(
      String(await js("document.querySelector('option:checked').textContent")),
      /^이전/,
    );
    assert.match(
      String(await js("document.querySelector('option').textContent")),
      /^최신/,
    );
    await click('대조 결과 새로고침');
    await until("!document.querySelector('select').disabled");
    assert.equal(await js("document.querySelectorAll('option').length"), 2);
    console.log(
      'PASS an older selected comparison stays distinct from the latest record',
    );

    for (const stage of ['read', 'list']) {
      await openScenario('poll');
      await until("document.body.innerText.includes('이 대조 중단')");
      await js(`window.__sessionChecks.pause='${stage}'`);
      await until('window.__sessionChecks.waiting');
      if (stage === 'read') {
        await click('이 대조 중단');
        await until("!document.body.innerText.includes('이 대조 중단')");
        assert.deepEqual(await js('window.__sessionChecks.stops'), [
          '9'.repeat(32),
        ]);
      } else {
        await js(
          "(() => {const s=document.querySelector('select'); s.selectedIndex=0; s.dispatchEvent(new Event('change',{bubbles:true}));})()",
        );
        await until(
          "document.querySelector('select').value==='f'.repeat(32) && !document.querySelector('select').disabled",
        );
      }
      await js('window.__sessionChecks.release()');
      await until('!window.__sessionChecks.waiting');
      assert.equal(
        await js("document.querySelector('select').value"),
        (stage === 'read' ? '9' : 'f').repeat(32),
      );
      assert.equal(
        await js("document.body.innerText.includes('이 대조 중단')"),
        false,
      );
    }
    console.log('PASS 대조 자동 조회 중 중단과 선택을 적용하고 늦은 응답 무시');

    for (const [name, message] of [
      ['restart', '대조 판본 충돌'],
      ['recovery', '확인 기록 조회 실패'],
    ]) {
      await openScenario(name);
      await until("!!document.querySelector('select:not(:disabled)')");
      assert.equal(await js("document.querySelectorAll('option').length"), 1);
      await click('최신 자료로 검색·대조 다시 실행');
      await until('window.__sessionChecks.waiting');
      const before = await js('window.__sessionChecks.reads');
      await click('화면 전환');
      await until("document.querySelector('[data-catalog]').hidden");
      await click('화면 전환');
      await until("!document.querySelector('[data-catalog]').hidden");
      await js('window.__sessionChecks.release()');
      await until(
        `window.__sessionChecks.reads > ${before} && !document.querySelector('select').disabled`,
      );
      assert.equal(
        await js("document.querySelector('[role=alert]')?.textContent"),
        message,
      );
      assert.equal(
        await js(
          "document.querySelectorAll('[data-catalog] button:disabled').length",
        ),
        0,
      );
    }
    console.log(
      'PASS returning during a restart refreshes the view and preserves actionable errors',
    );

    for (const [name, expected] of [
      ['partial', '현재 반영 여부 확인 필요'],
      ['oldBasis', '현재 반영 여부 확인 필요'],
      ['current', '지금 문서에 반영된 결과'],
      ['changed', '저장 후 문서가 바뀌었습니다'],
    ]) {
      await openScenario(name);
      await until("document.body.innerText.includes('분석 당시 원본 열기')");
      assert.ok(
        String(await js('document.body.innerText')).includes(expected),
        name,
      );
    }
    console.log(
      'PASS reflection requires current receipts for both requested outputs',
    );

    window.setContentSize(1440, 1000);
    await window.loadURL(
      pathToFileURL(join(directory, 'renderer/index.html')).href + '?visual=1',
    );
    await until(
      "document.querySelector('.wiki-theme') && document.body.innerText.includes('관련 후보 2개')",
    );
    await js(
      "(() => {const summary=[...document.querySelectorAll('summary')].find(x=>x.textContent.includes('대조 완료')); if(summary && !summary.parentElement.open) summary.click();})()",
    );
    await until(
      "document.body.innerText.includes('경고를 보내는 조건과 센서의 동작 범위')",
    );
    await captureWorkflowScreen(window, 'representative-sessions-light');
    await auditAccessibility(window, 'visual-sessions-light', {
      textSpacing: true,
    });
    await js(
      "[...document.querySelectorAll('summary')].find(x=>x.textContent.includes('온도-센서-인터페이스')).click()",
    );
    await js(
      "[...document.querySelectorAll('blockquote')].find(x=>x.textContent.includes('온도가 설정 범위')).scrollIntoView({block:'center'})",
    );
    await captureWorkflowScreen(window, 'representative-sessions-comparison');
    await js("document.documentElement.dataset.wikiTheme='dark'");
    await auditAccessibility(window, 'visual-sessions-dark');
    await captureWorkflowScreen(window, 'representative-sessions-dark');
    window.setContentSize(720, 900);
    await auditAccessibility(window, 'visual-sessions-narrow', {
      textSpacing: true,
    });
    await captureWorkflowScreen(window, 'representative-sessions-narrow');
    console.log(
      'PASS representative sessions renders actual AppShell, controls, saved records and schema-validated comparison without execution',
    );
    await window.loadURL(
      pathToFileURL(join(directory, 'renderer/index.html')).href +
        '?conversionFailure=1',
    );
    await until(
      "document.body.innerText.includes('본문을 변환하지 못했습니다')",
    );
    assert.equal(
      await js(
        "[...document.querySelectorAll('button')].some(x=>x.textContent.trim()==='본문 변환 다시 시도' && !x.disabled)",
      ),
      true,
    );
    await js(
      "[...document.querySelectorAll('summary')].find(x=>x.textContent.includes('변환한 본문과 미독 구간 확인')).click()",
    );
    await until(
      "document.body.innerText.includes('구체적인 중단 원인이 남아 있지 않습니다')",
    );
    assert.equal(
      await js(
        "[...document.querySelectorAll('details')].some(x=>x.textContent.includes('remaining source: worker_failed') && !x.open)",
      ),
      true,
    );
    assert.equal(
      await js(
        "document.body.innerText.includes('변환 시간이 제한을 넘어') && document.body.innerText.includes('원본에서 읽을 수 있는 본문을 얻지 못했습니다')",
      ),
      true,
    );
    await click('본문 변환 다시 시도');
    await until('window.__conversionRetries === 1');
    await until(
      "document.body.innerText.includes('본문을 변환하지 못했습니다')",
    );
    assert.equal(
      await js(
        "[...document.querySelectorAll('a')].some(x=>x.textContent.includes('등록 원본 열기'))",
      ),
      true,
    );
    console.log(
      'PASS actual conversion failure UI explains unknown worker failure, preserves technical detail and retries without registering or executing AI',
    );
  } finally {
    window.destroy();
  }
}
void verify(root)
  .then((): void => app.exit(0))
  .catch((error: unknown): void => {
    console.error(error);
    app.exit(1);
  });
