import { expect, test } from '@playwright/test';
import type { ElectronApplication, Locator, Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';

/** 일반 질문과 추가 질문 카드의 직접 답변 입력을 접근 가능한 이름으로 찾습니다. */
// 질문 칸은 @문서 고르기를 지원하므로 역할이 combobox입니다.
export const composer = (page: Page): Locator =>
  page
    .getByRole('textbox', { name: /^(질문|답변)$/ })
    .or(page.getByRole('combobox', { name: /^(질문|답변)$/ }));
/** 대화(질문·답변) 영역입니다. */
export const conversation = (page: Page): Locator =>
  page.getByRole('log', { name: '질문과 답변' });
/** 현재 실행의 클라이언트 오류 안내를 찾으며 내부 오류 코드 노출에 의존하지 않습니다. */
export const failure = (page: Page): Locator =>
  page.locator('[data-chat-run-failure]');

/** 저장된 답변이 먼저 보여도 이전 실행이 끝나 전송할 수 있을 때 Enter를 누릅니다. */
export async function ask(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  // 답 아래 질문 창에도 보내기 단추가 있어 맨 아래 입력창의 단추를 봅니다.
  await expect(
    page.getByRole('button', { name: /^(질문|답변) 보내기$/ }).last(),
  ).toBeEnabled();
  await composer(page).press('Enter');
}

/** 답변 한 건이 저장 확인까지 끝나 화면에 나타날 때까지 기다립니다. */
export async function answered(page: Page): Promise<Locator> {
  const answer = conversation(page)
    .getByRole('article')
    .filter({ hasText: '답변' })
    .last();
  await expect(answer).toBeVisible();
  return answer;
}

/** 새 대화를 시작합니다. */
export async function newConversation(page: Page): Promise<void> {
  // 대화 목록이 열려 있으면 머리글과 목록 양쪽에 ‘새 대화’가 있습니다.
  await page
    .getByRole('button', { name: '새 대화', exact: true })
    .first()
    .click();
}

/** 시안 CH: 대화 목록은 머리글의 ‘대화 목록 열기’로 엽니다. 이미 열려 있으면 그대로 둡니다. */
export async function openHistory(page: Page): Promise<void> {
  const open = page.getByRole('button', { name: '대화 목록 열기' });
  const list = page.getByRole('complementary', { name: '대화 목록' });
  // 다시 연 직후에는 머리글이 늦게 그려지므로 단추나 목록 중 하나가 보일 때까지 기다립니다.
  await open.or(list).first().waitFor();
  if (await open.isVisible()) await open.click();
  await expect(list).toBeVisible();
}

/** 창 크기를 바꿉니다. Electron에서는 페이지 뷰포트가 아니라 창 자체를 조절해야 합니다. */
export async function resize(
  application: ElectronApplication,
  width: number,
  height: number,
): Promise<void> {
  await application.evaluate(
    ({ BrowserWindow }, size) => {
      const [window] = BrowserWindow.getAllWindows();
      window?.setSize(size.width, size.height);
    },
    { width, height },
  );
}

/** 이 시험이 띄운 가짜 AI만 고릅니다. 다른 시험이나 셸 명령의 글자는 세지 않습니다. */
export function fakeAiPattern(mode = '(exec|app-server)'): string {
  const { runDirectory } = test.info() as unknown as { runDirectory: string };
  return `${runDirectory}/fake-ai/codex ${mode}`;
}
/** 가짜 AI가 남아 있는지 확인합니다(취소·종료 뒤 고아 프로세스 검사). */
export function lingeringFakeAi(mode?: string): number {
  try {
    return execFileSync('pgrep', ['-f', fakeAiPattern(mode)])
      .toString()
      .trim()
      .split('\n')
      .filter(Boolean).length;
  } catch {
    return 0;
  }
}
