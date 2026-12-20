import {
  adminUserTitleKey,
  adminWorkspaceTitleKey,
  artifactTitleKey,
  documentTitleKey,
  proposalTitleKey,
  ontologyViewTitleKey,
  chatTitleKey,
  sourceTitleKey,
  templateTitleKey,
} from '@renderer/shared/lib/routeTitle';

/** 실제 업무 화면만 보존하며 대상이 다른 문서의 초안을 같은 인스턴스에 섞지 않습니다. */
export function workspacePageKey(pathname: string, search: string): string {
  const query = new URLSearchParams(search);
  switch (pathname) {
    case '/templates':
      return `templates:${query.get('templateId') ?? ''}:${query.get('mode') ?? ''}`;
    case '/document':
      return `document:${query.get('path') ?? ''}`;
    case '/source':
      return `source:${query.get('sourceId') ?? ''}:${query.get('version') ?? ''}`;
    case '/analysis-proposals':
      return proposalTitleKey(
        query.get('document') ?? '',
        query.get('proposalId') ?? '',
      );
    case '/jobs':
      return `job:${query.get('jobId') ?? ''}`;
    case '/documents':
    case '/tasks':
      if (query.has('jobId')) return `document-progress:${query.get('jobId')}`;
      if (query.has('workflowId'))
        return `workflow:${query.get('workflowId') ?? ''}`;
      return query.has('taskId')
        ? `task:${query.get('taskId')}:${query.get('view') ?? 'progress'}`
        : '/documents';
    case '/notifications':
    case '/documents/trash':
    case '/register':
    case '/ontology':
    case '/review':
    case '/chat':
    case '/artifact':
    case '/settings':
    case '/guide':
    case '/report':
    case '/admin':
    case '/sessions':
    case '/sessions/history':
      return pathname;
    default:
      return 'not-found';
  }
}

/**
 * 화면 칸이 페이지 여백 없이 끝까지 붙는 화면입니다. 높이를 꽉 채워 칸을 나누는 지도·검토·채팅·비교·가이드가 해당하며
 * 이 화면들은 안쪽 여백을 스스로 정합니다. 나머지 화면은 칸이 넣는 공통 여백을 씁니다(UI RULES 3.1).
 * 원본과 등록할 내용을 나란히 고치는 내용 확인(`/documents?workflowId=…`)도 시안 CR처럼 끝까지 붙입니다.
 */
export function workspacePageBleeds(
  pathname: string,
  search: string = '',
): boolean {
  if (
    pathname === '/documents' &&
    new URLSearchParams(search).has('workflowId')
  )
    return true;
  return ['/ontology', '/chat', '/analysis-proposals', '/guide'].includes(
    pathname,
  );
}

/** 직접 주소 진입에서는 대상의 상위 화면을 명시적으로 선택합니다. */
export function workspaceParentLocation(
  pathname: string,
  search: string,
): string {
  const query = new URLSearchParams(search);
  const document = query.get('path') ?? query.get('document');
  if (pathname === '/templates')
    return query.get('templateId') && query.get('mode') === 'edit'
      ? `/templates?templateId=${encodeURIComponent(query.get('templateId') ?? '')}`
      : '/templates';
  if (pathname === '/ontology')
    return document
      ? `/ontology?path=${encodeURIComponent(document)}`
      : '/ontology';
  if (pathname === '/analysis-proposals' && document)
    return `/document?path=${encodeURIComponent(document)}`;
  if (
    pathname === '/document' &&
    document &&
    (query.has('mode') || query.has('tab'))
  )
    return `/document?path=${encodeURIComponent(document)}`;
  if (pathname === '/sessions/history') return '/sessions';
  if (pathname === '/jobs' && /^[a-f0-9]{32}$/.test(query.get('jobId') ?? ''))
    return `/documents?jobId=${query.get('jobId')}`;
  if (pathname === '/tasks') return '/documents';
  if (pathname === '/notifications') return '/notifications';
  if (pathname === '/artifact' || pathname === '/chat') return '/chat';
  return '/documents';
}

/** 화면이 알려 준 제목을 키로 조회합니다. 없으면 undefined입니다. */
export type RouteTitleLookup = (key: string) => string | undefined;

export type WorkspaceCrumb = { label: string; to?: string };

/** 문서 경로에서 폴더와 확장자를 뺀 표시 이름을 만듭니다. */
function documentLabel(path: string | null): string {
  const name = (path ?? '').split('/').filter(Boolean).pop() ?? '';
  return name.replace(/\.md$/i, '') || '문서';
}

/** 모든 화면의 위치 경로를 만듭니다. 맨 위 메뉴 화면은 자기 이름 한 단계이고, 마지막 단계가 현재 화면입니다. */
export function workspaceBreadcrumb(
  pathname: string,
  search: string,
  titleOf: RouteTitleLookup = (): undefined => undefined,
): readonly WorkspaceCrumb[] {
  const query = new URLSearchParams(search);
  const documents: WorkspaceCrumb = { label: '문서', to: '/documents' };
  switch (pathname) {
    case '/templates': {
      const templateId = query.get('templateId');
      const templates: WorkspaceCrumb = { label: '템플릿', to: '/templates' };
      if (query.get('mode') === 'register')
        return [templates, { label: '템플릿 등록' }];
      // 시안 TP-09: 편집은 ‘← 템플릿 이름 | 편집’입니다.
      if (templateId && query.get('mode') === 'edit')
        return [
          {
            label: titleOf(templateTitleKey(templateId)) ?? '템플릿 상세',
            to: `/templates?${new URLSearchParams({ templateId })}`,
          },
          { label: '편집' },
        ];
      return templateId
        ? [
            templates,
            { label: titleOf(templateTitleKey(templateId)) ?? '템플릿 상세' },
          ]
        : [{ label: '템플릿' }];
    }
    case '/register':
      return [documents, { label: '문서 등록' }];
    case '/documents/trash':
      return [{ label: '휴지통' }];
    case '/document':
      return [
        documents,
        {
          label:
            titleOf(documentTitleKey(query.get('path') ?? '')) ??
            documentLabel(query.get('path')),
        },
      ];
    case '/source':
      return [
        documents,
        {
          label:
            titleOf(sourceTitleKey(query.get('sourceId') ?? '')) ??
            '등록 원본 상세',
        },
      ];
    case '/analysis-proposals': {
      const document = query.get('document');
      return [
        documents,
        {
          label:
            titleOf(documentTitleKey(document ?? '')) ??
            documentLabel(document),
          to: document
            ? `/document?path=${encodeURIComponent(document)}`
            : undefined,
        },
        {
          label:
            titleOf(
              proposalTitleKey(document ?? '', query.get('proposalId') ?? ''),
            ) ?? '관계 추출 결과',
        },
      ];
    }
    case '/jobs': {
      const jobId = query.get('jobId') ?? '';
      return /^[a-f0-9]{32}$/.test(jobId)
        ? [
            { label: '등록 진행', to: `/documents?jobId=${jobId}` },
            { label: titleOf(`job:${jobId}`) ?? '분석 작업' },
          ]
        : [documents, { label: '분석 작업' }];
    }
    case '/documents':
    case '/tasks':
      if (query.has('jobId')) return [documents, { label: '등록 진행' }];
      if (query.has('workflowId')) {
        // 시안 CR: 문서 이름 > 내용 확인
        const title = titleOf(`workflow:${query.get('workflowId') ?? ''}`);
        const task = query.get('returnTask') ?? '';
        const parent = /^[a-f0-9]{32}$/.test(task)
          ? { label: '등록 진행', to: `/documents?taskId=${task}` }
          : documents;
        return title
          ? [parent, { label: title }, { label: '내용 확인' }]
          : [parent, { label: '내용 확인' }];
      }
      return query.get('taskId')
        ? [
            documents,
            {
              label:
                titleOf(`task:${query.get('taskId') ?? ''}`) ?? '등록 진행',
            },
          ]
        : [{ label: '문서' }];
    case '/artifact':
      return [
        { label: 'AI 채팅', to: '/chat' },
        {
          label:
            titleOf(artifactTitleKey(query.get('artifactId') ?? '')) ??
            '산출물',
        },
      ];
    case '/notifications':
      return [{ label: '할 일' }];
    case '/ontology': {
      // 시안 OE·OD: ‘온톨로지 › 경고 관리자 중심’ · ‘온톨로지 › 문서 이름’
      const document = query.get('path');
      if (document)
        return [
          { label: '온톨로지', to: '/ontology' },
          {
            label:
              titleOf(documentTitleKey(document)) ?? documentLabel(document),
          },
        ];
      const view = titleOf(ontologyViewTitleKey);
      return view
        ? [{ label: '온톨로지' }, { label: view }]
        : [{ label: '온톨로지' }];
    }
    case '/review':
      return [{ label: '할 일' }];
    case '/chat': {
      const conversation = titleOf(chatTitleKey);
      return conversation
        ? [{ label: 'AI 채팅' }, { label: conversation }]
        : [{ label: 'AI 채팅' }];
    }
    case '/sessions':
      return [{ label: 'AI 세션' }];
    case '/sessions/history':
      return [{ label: 'AI 세션', to: '/sessions' }, { label: '지난 기록' }];
    case '/settings':
      return [{ label: '설정' }];
    case '/guide':
      return [{ label: '사용자 가이드' }];
    case '/report':
      return [{ label: '오류 보고' }];
    case '/admin': {
      // 공간·사람 상세는 관리자 목록 아래 한 단계입니다. 소속 편집·새 공간은 창으로 열려 위치가 그대로입니다.
      const workspaceId = query.get('workspace');
      const userId = query.get('user');
      if (workspaceId)
        return [
          { label: '관리자', to: '/admin?tab=workspaces' },
          { label: titleOf(adminWorkspaceTitleKey(workspaceId)) ?? '공간' },
        ];
      if (userId && query.get('from') !== 'waiting')
        return [
          { label: '관리자', to: '/admin?tab=users' },
          { label: titleOf(adminUserTitleKey(userId)) ?? '사람' },
        ];
      return [{ label: '관리자' }];
    }
    default:
      return [];
  }
}
