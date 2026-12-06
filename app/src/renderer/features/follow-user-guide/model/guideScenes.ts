/** 사용자 가이드 ‘따라 하기’의 장면입니다. 순서·제목·한 줄 설명은 docs/guide/steps.js와 같게 둡니다. */
export type GuideScene = {
  id: string;
  title: string;
  lead: string;
  /** 이 장면을 해 볼 앱 화면입니다. */
  route: string;
  routeLabel: string;
  /** 앱이 스스로 끝났는지 확인하는 장면입니다. */
  auto?: 'server' | 'ai';
};

export const guideScenes: readonly GuideScene[] = [
  {
    id: 'sign-in',
    title: '서버 계정으로 시작하기',
    lead: '문서가 보관된 서버에 내 계정으로 접속합니다.',
    route: '/settings',
    routeLabel: '연결 설정 열기',
    auto: 'server',
  },
  {
    id: 'connect-ai',
    title: '개인 AI 연결하기',
    lead: '사용할 AI의 CLI를 이 컴퓨터에 먼저 설치한 뒤 앱에서 연결합니다.',
    route: '/settings',
    routeLabel: '연결 설정 열기',
    auto: 'ai',
  },
  {
    id: 'import-source',
    title: '첫 자료 등록하기',
    lead: '파일이나 붙여넣은 글을 원본으로 보관하고 문서와 관계를 만듭니다.',
    route: '/register',
    routeLabel: '문서 등록 열기',
  },
  {
    id: 'read-document',
    title: '저장된 본문 읽기',
    lead: '등록한 자료가 어떤 문서로 저장되었는지 확인합니다.',
    route: '/documents',
    routeLabel: '문서 목록 열기',
  },
  {
    id: 'explore-ontology',
    title: '개념과 관계 살펴보기',
    lead: '문서에서 추출한 개념을 시작점으로 관계와 조건을 읽습니다.',
    route: '/ontology',
    routeLabel: '온톨로지 지도 열기',
  },
  {
    id: 'ask-question',
    title: '문서에 질문하기',
    lead: '문서 이름과 알고 싶은 조건을 적어 AI에게 질문합니다.',
    route: '/chat',
    routeLabel: '채팅 열기',
  },
  {
    id: 'check-evidence',
    title: '답변의 근거 확인하기',
    lead: '답변의 조건과 수치를 실제 인용문과 대조합니다.',
    route: '/chat',
    routeLabel: '채팅 열기',
  },
  {
    id: 'download-answer',
    title: '결과물을 요청하고 파일로 받기',
    lead: '필요한 파일 형식을 요청하고, 완성된 결과물을 내려받습니다.',
    route: '/chat',
    routeLabel: '채팅 열기',
  },
  {
    id: 'edit-document',
    title: '본문 고치고 저장하기',
    lead: '현재 문서를 고친 뒤 저장 전 차이를 확인합니다.',
    route: '/documents',
    routeLabel: '문서 목록 열기',
  },
  {
    id: 'reextract-relations',
    title: '바뀐 본문으로 관계 갱신하기',
    lead: '저장한 본문으로 새 후보를 만들고 비교한 뒤 반영합니다.',
    route: '/documents',
    routeLabel: '문서 목록 열기',
  },
  {
    id: 'review-claim',
    title: '원문에 맞는 관계인지 검토하기',
    lead: 'AI가 추출한 주장을 원문과 대조하고 이유를 남깁니다.',
    route: '/review',
    routeLabel: '할 일 열기',
  },
  {
    id: 'manage-sessions',
    title: '작업 진행과 지난 결과 찾기',
    lead: '작업에서 문서 처리 상태를 확인하고, AI 실행 기록에서 대화·분석 실행을 찾습니다.',
    route: '/sessions',
    routeLabel: 'AI 세션 열기',
  },
];

/** 이 PC에만 남기는 ‘했어요’ 기록의 키입니다. 서버에는 보내지 않습니다. */
export const guideProgressKey = 'llm-wiki:user-guide:done';

/** 저장된 값을 알려진 장면 id 목록으로만 받아들입니다. */
export function parseGuideProgress(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    const known = new Set(
      guideScenes.map((scene: GuideScene): string => scene.id),
    );
    return [...new Set(value)].filter(
      (id: unknown): id is string => typeof id === 'string' && known.has(id),
    );
  } catch {
    return [];
  }
}

export type GuideSceneState = 'done' | 'next' | 'todo';
export type GuideProgress = {
  states: readonly GuideSceneState[];
  doneCount: number;
  /** 아직 끝내지 않은 첫 장면의 순번이고, 모두 끝냈으면 null입니다. */
  next: number | null;
};

/** 자동 확인 결과와 직접 체크를 합쳐 장면마다 끝냄·다음·남음을 정합니다. */
export function guideProgress(
  done: readonly string[],
  auto: { server: boolean; ai: boolean },
): GuideProgress {
  const checked = new Set(done);
  const finished = guideScenes.map((scene: GuideScene): boolean =>
    scene.auto ? auto[scene.auto] : checked.has(scene.id),
  );
  const nextIndex = finished.indexOf(false);
  return {
    states: finished.map((value: boolean, index: number): GuideSceneState =>
      value ? 'done' : index === nextIndex ? 'next' : 'todo',
    ),
    doneCount: finished.filter(Boolean).length,
    next: nextIndex === -1 ? null : nextIndex,
  };
}
