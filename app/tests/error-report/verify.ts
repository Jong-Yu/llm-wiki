import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow } from 'electron';
import type { Event, WebContentsConsoleMessageEventParams } from 'electron';
import { auditAccessibility } from '../accessibility/audit';

const root = process.env.WIKI_VOC_UI_ROOT;
if (!root?.startsWith('/private/tmp/wiki-error-report-'))
  throw new Error('Isolated fixture root required');
app.setPath('userData', join(root, 'user'));
app.setName('LLM Wiki isolated error report checks');
let window: BrowserWindow;
const rendererErrors: string[] = [];
let assertions = 0;

/** 합성 bridge와 실제 제품 DOM만 조회하고 조작합니다. */
async function js(source: string): Promise<unknown> {
  return window.webContents.executeJavaScript(source);
}

/** React 상태와 실제 라우트 전환이 반영될 때까지만 기다립니다. */
async function until(source: string): Promise<void> {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (await js(source)) return;
    await new Promise<void>((done: () => void): void => {
      setTimeout(done, 25);
    });
  }
  throw new Error(
    `Timed out: ${source}\n${String(await js('document.body.innerText'))}\n${JSON.stringify(await js("({calls:window.__vocChecks.calls,mode:window.__vocChecks.mode,content:document.querySelector('textarea')?.value,focus:document.activeElement?.outerHTML})"))}\n${rendererErrors.join('\n')}`,
  );
}

/** 네이티브 값 변경과 input 이벤트로 실제 React 입력 경로를 통과합니다. */
async function fill(content: string): Promise<void> {
  await js(`(() => {
    const input=document.querySelector('[data-active="true"] textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,${JSON.stringify(content)});
    input.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  await until(
    `document.querySelector('[data-active="true"] textarea')?.value===${JSON.stringify(content)}`,
  );
}

/** 보이는 폼만 제출해 보관된 숨김 화면과 혼동하지 않습니다. */
async function submit(): Promise<void> {
  await js(
    'document.querySelector(\'[data-active="true"] button[type=submit]\').click()',
  );
}

/** 사용자 메뉴 이름으로 제품 탐색 링크를 누릅니다. 오류 보고는 도움말 메뉴에서 엽니다. */
async function navigate(label: string, route: string): Promise<void> {
  if (route === '/report') {
    await js(
      `(() => { const trigger=document.querySelector('button[aria-label="도움말"]'); trigger.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerType:'mouse'})); })()`,
    );
    await until(
      "[...document.querySelectorAll('[role=menuitem]')].some((item)=>item.textContent.includes('오류 보고'))",
    );
    await js(
      "[...document.querySelectorAll('[role=menuitem]')].find((item)=>item.textContent.includes('오류 보고')).click()",
    );
  } else
    await js(
      `document.querySelector('aside a[aria-label=${JSON.stringify(label)}]').click()`,
    );
  await until(`window.__vocLocation===${JSON.stringify(route)}`);
}

/** 완료 화면에서 같은 출발 화면으로 새 보고를 시작합니다. */
async function anotherReport(): Promise<void> {
  await js(
    "[...document.querySelectorAll('[data-active=\"true\"] button')].find((b)=>b.textContent.trim()==='다른 보고 쓰기').click()",
  );
  await until('!!document.querySelector(\'[data-active="true"] textarea\')');
}

/** 사진 동의는 같은 사진의 재시도에만 남고, 다른 사진이나 새 보고로 이어지지 않습니다. */
async function verifyScreenshotConsent(): Promise<void> {
  const checkbox = `document.querySelector('[data-report-info="screenshot"] [role="checkbox"]')`;
  const preview = `document.querySelector('[data-report-info="screenshot"] img')`;
  const draft = '화면을 바꿔도 남아야 하는 초안';
  await js(`(() => {
    const ids = ['a'.repeat(32), 'b'.repeat(32)];
    window.wiki.voc.capture = async () => {
      const canvas = document.createElement('canvas');
      canvas.width = ids.length;
      canvas.height = 1;
      return {ok:true, data:{screenshotId:ids.shift(), previewDataUrl:canvas.toDataURL()}};
    };
  })()`);
  await navigate('문서', '/documents');
  await navigate('오류 보고', '/report');
  await anotherReport();
  await fill(draft);
  await js(`${checkbox}.click()`);
  await until(`!!${preview}`);
  await js("window.__vocChecks.mode='failure'");
  await submit();
  await until("document.body.innerText.includes('보고를 보내지 못했습니다')");
  assert.equal(
    await js('window.__vocChecks.calls.at(-1).screenshotId'),
    'a'.repeat(32),
  );
  assert.equal(await js(`${checkbox}.getAttribute('aria-checked')`), 'true');
  await js("window.__vocChecks.mode='throw'");
  await submit();
  await until("document.body.innerText.includes('보고 전송을 확인하지 못했습니다.')");
  assert.equal(
    await js('window.__vocChecks.calls.at(-1).screenshotId'),
    'a'.repeat(32),
  );

  await navigate('문서', '/documents');
  await navigate('오류 보고', '/report');
  assert.equal(await js("document.querySelector('textarea').value"), draft);
  assert.equal(await js(`${checkbox}.getAttribute('aria-checked')`), 'false');
  assert.equal(await js(`!!${preview}`), false);
  await js("window.__vocChecks.mode='failure'");
  await submit();
  await until("document.body.innerText.includes('오류 보고를 저장하지 못했습니다.')");
  assert.equal(
    await js("'screenshotId' in window.__vocChecks.calls.at(-1)"),
    false,
  );

  await js(`${checkbox}.click()`);
  await until(`!!${preview}`);
  await js("window.__vocChecks.mode='success'");
  await submit();
  await until("document.body.innerText.includes('보고했습니다')");
  assert.equal(
    await js('window.__vocChecks.calls.at(-1).screenshotId'),
    'b'.repeat(32),
  );
  await anotherReport();
  assert.equal(await js(`${checkbox}.getAttribute('aria-checked')`), 'false');
  assert.equal(await js(`!!${preview}`), false);
  assertions += 10;
}

/** 끊김 확인 주기를 직접 진행해 입력과 늦게 도착한 보고 실패가 남는지 확인합니다. */
async function verifyReconnectPoll(): Promise<void> {
  const draft = '연결이 끊긴 동안 작성한 내용';
  await fill(draft);
  await js(`(() => {
    const checks = window.__vocChecks;
    const getState = window.wiki.connection.getState;
    const interval = window.setInterval;
    checks.reads = 0;
    checks.input = document.querySelector('textarea');
    window.wiki.connection.getState = async () => {
      checks.reads++;
      await checks.hold;
      const result = structuredClone(await getState());
      result.data.serverUnreachable = true;
      if (checks.changed) result.data.accessRevision = 'b'.repeat(64);
      return result;
    };
    window.setInterval = (callback, ms, ...args) => {
      if (ms !== 8000) return interval(callback, ms, ...args);
      checks.poll = callback;
      return 0;
    };
    window.dispatchEvent(new Event('focus'));
  })()`);
  await until(
    "!!window.__vocChecks.poll && document.body.innerText.includes('서버 연결 끊김')",
  );
  await js(
    `window.__vocChecks.mode='pending'; window.__vocChecks.finish=null;`,
  );
  await submit();
  await until('!!window.__vocChecks.finish');
  const reads = await js('window.__vocChecks.reads');
  // 실제 IPC처럼 확인 응답이 한 번의 렌더보다 늦게 도착하게 합니다.
  await js(`(() => {
    const checks = window.__vocChecks;
    checks.hold = new Promise((resolve) => { checks.release = resolve; });
    checks.poll();
    return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
  })()`);
  await until(`window.__vocChecks.reads > ${reads}`);
  assert.equal(await js('window.__vocChecks.input.isConnected'), true);
  await js('window.__vocChecks.release()');
  await js(
    "window.__vocChecks.finish({ok:false,error:{code:'server_error',message:'늦게 도착한 보고 실패'}})",
  );
  await until("document.body.innerText.includes('늦게 도착한 보고 실패')");
  assert.equal(
    await js("document.querySelector('textarea')===window.__vocChecks.input"),
    true,
  );
  assert.equal(await js("document.querySelector('textarea').value"), draft);
  await js(
    "window.__vocChecks.changed=true; window.dispatchEvent(new Event('wiki-connection-changed'))",
  );
  await until("document.querySelector('textarea')?.value===''");
  assertions += 4;
}

/** 각 테마/폭의 가로 넘침과 보고 행동의 표시를 검사하고 증거를 저장합니다. */
async function layout(): Promise<void> {
  for (const width of [1280, 320]) {
    window.setContentSize(width, 900);
    for (const theme of ['light', 'dark']) {
      await js(
        `localStorage.setItem('llm-wiki.theme-preference',${JSON.stringify(theme)}); window.dispatchEvent(new StorageEvent('storage',{key:'llm-wiki.theme-preference'}))`,
      );
      await until(
        `document.querySelector('.wiki-theme')?.dataset.wikiTheme===${JSON.stringify(theme)}`,
      );
      await js(
        'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
      );
      const result = await js(`(() => {
        const active=document.querySelector('[data-active="true"]');
        const textarea=active.querySelector('textarea').getBoundingClientRect();
        const button=active.querySelector('button[type=submit]').getBoundingClientRect();
        return {overflow:Math.max(document.documentElement.scrollWidth-innerWidth,active.scrollWidth-active.clientWidth),
          textareaInside:textarea.left>=0&&textarea.right<=innerWidth+1,
          buttonInside:button.left>=0&&button.right<=innerWidth+1&&button.width>0};
      })()`);
      assert.ok(
        result &&
          typeof result === 'object' &&
          'overflow' in result &&
          typeof result.overflow === 'number' &&
          result.overflow <= 1,
        `${width} ${theme}: ${JSON.stringify(result)}`,
      );
      assert.ok(
        'textareaInside' in result &&
          result.textareaInside &&
          'buttonInside' in result &&
          result.buttonInside,
        `${width} ${theme}: controls visible`,
      );
      assertions += 2;
      const directory = process.env.WIKI_VOC_CAPTURE_DIR;
      if (directory) {
        await mkdir(directory, { recursive: true });
        await writeFile(
          join(directory, `error-report-${width}-${theme}.png`),
          (await window.webContents.capturePage()).toPNG(),
        );
      }
      await auditAccessibility(window, `error-report-${width}-${theme}`, {
        textSpacing: true,
      });
    }
  }
  window.setContentSize(1280, 900);
}

/** 보고 폼의 글자만 200% 키워 입력과 주요 행동이 화면 밖으로 나가지 않는지 확인합니다. */
async function textZoom(): Promise<void> {
  await js(
    `(() => { for (const e of document.querySelectorAll('[data-active="true"] form label,[data-active="true"] form textarea,[data-active="true"] form button')) {e.dataset.originalFontSize=e.style.fontSize;e.style.fontSize=(parseFloat(getComputedStyle(e).fontSize)*2)+'px';} })()`,
  );
  try {
    await js(
      'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
    );
    assert.equal(
      await js(
        `(() => { const active=document.querySelector('[data-active="true"]');return active.scrollWidth<=active.clientWidth+1&&[...active.querySelectorAll('textarea,button')].every(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.left>=0&&r.right<=innerWidth+1;});})()`,
      ),
      true,
    );
    assert.equal(
      await js(
        "(() => {const s=getComputedStyle(document.querySelector('textarea'));return parseFloat(s.lineHeight)>=parseFloat(s.fontSize);})()",
      ),
      true,
      '글자 확대 시 textarea 줄 겹침 방지',
    );
    assertions += 2;
    const directory = process.env.WIKI_VOC_CAPTURE_DIR;
    if (directory)
      await writeFile(
        join(directory, 'error-report-text-200.png'),
        (await window.webContents.capturePage()).toPNG(),
      );
  } finally {
    await js(
      `(() => {for (const e of document.querySelectorAll('[data-original-font-size]')) {e.style.fontSize=e.dataset.originalFontSize;delete e.dataset.originalFontSize;}})()`,
    );
  }
}

/** 명시 보고만 일어나고 성공/실패/중복/복귀가 입력을 올바르게 보존하는지 확인합니다. */
async function verify(): Promise<void> {
  if (!root) throw new Error('Missing root');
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
  window.webContents.on(
    'console-message',
    (event: Event<WebContentsConsoleMessageEventParams>): void => {
      if (
        event.level === 'error' &&
        !event.message.includes('Electron Security Warning')
      )
        rendererErrors.push(event.message);
    },
  );
  await window.loadURL(pathToFileURL(join(root, 'renderer/index.html')).href);
  await until('!!document.querySelector(\'[data-active="true"] textarea\')');
  assert.equal(
    await js("document.querySelector('h1')?.textContent.trim()"),
    '오류 보고',
  );
  assert.equal(
    await js("!!document.querySelector('button[aria-label=\"도움말\"]')"),
    true,
  );
  assert.equal(await js('window.__vocChecks.calls.length'), 0);
  assertions += 3;

  assert.equal(await js("document.querySelector('button[type=submit]')?.disabled"),true);
  // 단추 비활성과 별개로 폼이 직접 제출되어도 빈 글을 서버로 보내지 않습니다.
  await js("document.querySelector('textarea')?.form.requestSubmit()");
  await until(
    "document.querySelector('textarea')?.getAttribute('aria-invalid')==='true'",
  );
  assert.equal(await js('window.__vocChecks.calls.length'), 0);
  assert.equal(await js('document.activeElement?.tagName'), 'TEXTAREA');
  await fill('  \n\t');
  assert.equal(await js("document.querySelector('button[type=submit]')?.disabled"),true);
  await submit();
  assert.equal(await js('window.__vocChecks.calls.length'), 0);
  assertions += 5;

  const draft =
    '문서 등록 후 오류가 발생했습니다.\n재현 내용과 한글 입력을 그대로 보존합니다.  ';
  await fill(draft);
  await navigate('문서', '/documents');
  await navigate('오류 보고', '/report');
  assert.equal(
    await js('document.querySelector(\'[data-active="true"] textarea\').value'),
    draft,
  );
  assert.equal(await js('window.__vocChecks.calls.length'), 0);
  assertions += 2;
  await layout();
  await textZoom();

  await js("window.__vocChecks.mode='failure'");
  await submit();
  await until(
    "document.body.innerText.includes('오류 보고를 저장하지 못했습니다.')",
  );
  assert.equal(await js("document.querySelector('textarea').value"), draft);
  // 도움말 메뉴로 다시 들어왔으므로 쓴 글 끝에 ‘지금 화면’이 붙습니다.
  assert.deepEqual(await js('window.__vocChecks.calls[0]'), {
    connectionId: 'fixture',
    content: `${draft.trimEnd()}\n\n---\n함께 보낸 정보\n- 지금 화면: 문서 (/documents)\n`,
    // 서버가 칸별로 보관하도록 같은 정보를 따로도 보냅니다(A8).
    attachments: { screen: '문서 (/documents)' },
  });
  assertions += 2;

  await js("window.__vocChecks.mode='throw'");
  await submit();
  await until(
    "document.body.innerText.includes('보고 전송을 확인하지 못했습니다.')",
  );
  assert.equal(await js("document.querySelector('textarea').value"), draft);
  assertions += 1;

  await js("window.__vocChecks.mode='pending'");
  const beforePending = await js(
    "(() => {const r=document.querySelector('button[type=submit]').getBoundingClientRect();return {width:r.width,height:r.height};})()",
  );
  await js(
    `(() => { const form=document.querySelector('[data-active="true"] form'); form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})); form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})); })()`,
  );
  await until("document.querySelector('button[type=submit]')?.disabled===true");
  const duringPending = await js(
    "(() => {const r=document.querySelector('button[type=submit]').getBoundingClientRect();return {width:r.width,height:r.height};})()",
  );
  assert.deepEqual(duringPending, beforePending, '보고 중 버튼 크기 유지');
  assertions += 1;
  assert.equal(await js('window.__vocChecks.calls.length'), 3);
  assert.equal(await js("document.querySelector('textarea').readOnly"), true);
  assert.equal(
    await js(
      "document.querySelector('button[type=submit]').getAttribute('aria-busy')",
    ),
    'true',
  );
  await navigate('문서', '/documents');
  await js(
    "window.__vocChecks.finish({ok:true,data:{report_id:'a'.repeat(32),created_at:'2026-11-26T00:00:00Z'}})",
  );
  await navigate('오류 보고', '/report');
  await until("document.body.innerText.includes('보고했습니다')");
  assert.equal(
    await js("document.body.innerText.includes('접수 번호 AAAAAAAA')"),
    true,
  );
  await anotherReport();
  assert.equal(await js("document.querySelector('textarea').value"), '');
  assert.equal(await js('window.__vocChecks.calls.length'), 3);
  assertions += 6;

  await fill('키보드로 작성한 오류 보고');
  await js("document.querySelector('textarea').focus()");
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
  window.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
  window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
  assert.equal(await js('window.__vocChecks.calls.length'), 3);
  // 글 다음에는 함께 보낼 정보 칸을 지나 보고 단추에 닿습니다.
  for (let step = 0; step < 6; step += 1) {
    if (await js("document.activeElement?.getAttribute('type')==='submit'"))
      break;
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' });
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' });
    await new Promise((done: (value: unknown) => void): void => {
      setTimeout(done, 50);
    });
  }
  await until("document.activeElement?.getAttribute('type')==='submit'");
  await js("window.__vocChecks.mode='success'");
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
  window.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
  window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
  await until(
    "window.__vocChecks.calls.length===4 && document.body.innerText.includes('보고했습니다')",
  );
  await verifyScreenshotConsent();
  await verifyReconnectPoll();
  assert.deepEqual(rendererErrors, []);
  assertions += 2;
  console.log(
    `Error report UI: ${assertions} checks passed (synthetic bridge, real AppShell/form, 1280/320 light/dark).`,
  );
  window.destroy();
  app.quit();
}

void verify().catch((error: unknown): void => {
  console.error(error);
  app.exit(1);
});
