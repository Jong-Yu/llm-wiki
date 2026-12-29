import { pickScope } from '@contracts/access.contract';
import { notificationLocationKey } from '@contracts/notifications.contract';
import type {
  NotificationDetailResult,
  NotificationLocation,
  NotificationSession,
  NotificationWorkflow,
} from '@contracts/notifications.contract';
import type { SourceConversionScope } from '@contracts/sourceConversion.contract';

export type NotificationDetail = Extract<
  NotificationDetailResult,
  { ok: true }
>['data'];
export type ConversionUnit = NonNullable<
  NotificationDetail['conversion']
>['manifest']['units'][number];
export type ReviewPage = NotificationWorkflow['pages'][number];

type Correction = NotificationDetail['corrections'][number];

/** 받은 목록은 바뀌지 않으므로, 문서 전체를 합칠 때 쪽마다 다시 훑지 않게 목록마다 한 번만 색인합니다. */
function indexed<Item extends object, Index>(
  build: (items: Item[]) => Index,
): (items: Item[]) => Index {
  const cache = new WeakMap<Item[], Index>();
  return (items: Item[]): Index => {
    let index = cache.get(items);
    if (index === undefined) {
      index = build(items);
      cache.set(items, index);
    }
    return index;
  };
}

/** 같은 키의 항목을 원래 순서대로 묶습니다. */
function grouped<Item>(
  items: Item[],
  key: (item: Item) => string,
): Map<string, Item[]> {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const name = key(item);
    const group = groups.get(name);
    if (group) group.push(item);
    else groups.set(name, [item]);
  }
  return groups;
}

function correctionKey(
  location: string,
  reference: Correction['correction_ref'],
): string {
  return JSON.stringify([
    location,
    reference.correction_id,
    reference.correction_revision,
  ]);
}

const pagesByLocation = indexed(
  (pages: ReviewPage[]): Map<string, ReviewPage[]> =>
    grouped(pages, notificationLocationKey),
);
const correctionsByReference = indexed(
  (corrections: Correction[]): Map<string, Correction[]> =>
    grouped(corrections, (entry: Correction): string =>
      correctionKey(notificationLocationKey(entry), entry.correction_ref),
    ),
);
const unitsById = indexed(
  (units: ConversionUnit[]): Map<string, ConversionUnit[]> =>
    grouped(units, (unit: ConversionUnit): string => unit.unit_id),
);
const unitsByLocation = indexed(
  (units: ConversionUnit[]): Map<string, ConversionUnit[]> =>
    grouped(units, (unit: ConversionUnit): string =>
      notificationLocationKey(unitLocation(unit)),
    ),
);

/** 한 쪽만 담은 변환 단위는 쪽 번호로, 나머지는 단위 ID로 가리킵니다. */
export function unitLocation(unit: ConversionUnit): NotificationLocation {
  const { location } = unit;
  return location.kind === 'pages' &&
    location.start === location.end &&
    location.start
    ? { page: location.start }
    : { unit_id: unit.unit_id };
}

/** 모든 항목이 쪽 번호를 가질 때만 쪽 순서로 놓습니다. 섞여 있으면 원래 순서를 지킵니다. */
export function sortByPage<Item extends { page?: number }>(
  entries: Item[],
): void {
  if (entries.every((entry: Item): boolean => entry.page !== undefined))
    entries.sort(
      (left: Item, right: Item): number => (left.page ?? 0) - (right.page ?? 0),
    );
}

/** 현재 사용자와 정책 판본을 모든 보호된 알림 요청에 고정합니다. */
export function notificationSession(
  scope: SourceConversionScope,
): NotificationSession {
  return {
    connectionId: scope.connectionId,
    expectedScope: pickScope(scope),
  };
}

/** 작업 주소는 실행 명령 없이 서버의 고정 보고 식별자만 전달합니다. */
export function notificationWorkflowPath(workflowId: string): string {
  return `/documents?${new URLSearchParams({ workflowId })}`;
}

/** 서버에 저장된 상태를 기기의 실행 여부와 섞지 않고 표시합니다. */
export function workflowStateLabel(
  state: string,
  blockedReason?: 'source_changed' | 'report_changed',
): string {
  if (blockedReason === 'source_changed') return '원본 변경 · 다시 검토 필요';
  if (blockedReason === 'report_changed')
    return '새 변환 보고 · 다시 검토 필요';
  switch (state) {
    case 'review':
      return '내용 확인 필요';
    case 'approved':
      return '등록 준비됨';
    case 'claimed':
      return '등록 접수 확인 중';
    case 'running':
      return '처리 중';
    case 'complete':
      return '처리 완료';
    case 'failed':
      return '처리 실패';
    case 'stopped':
      return '처리 중단';
    default:
      return '상태 확인 필요';
  }
}

/** 알림이 발생한 사건과 현재 작업 상태는 별개로 읽습니다. */
export function notificationEventLabel(kind: string): string {
  switch (kind) {
    case 'approval_required':
      return '내용 확인 필요';
    case 'completed':
      return '처리 완료';
    case 'failed':
      return '처리 실패';
    case 'stopped':
      return '처리 중단';
    case 'pages_decided':
      return '페이지 내용 확인';
    case 'page_corrected':
    case 'correction_saved':
      return '페이지 내용 수정';
    case 'approved':
      return '등록 내용 확정';
    case 'claimed':
      return '등록 접수';
    case 'running':
      return '처리 시작';
    default:
      return '처리 기록';
  }
}

/** 선택한 위치에 고정된 수정 내용을 원래 변환 문자와 구별해 읽습니다. */
export function contentText(
  detail: NotificationDetail,
  location: NotificationLocation,
  overrides?: Readonly<Record<string, string>>,
): string | null {
  const key = notificationLocationKey(location);
  if (!location.whole_document && overrides?.[key] !== undefined)
    return overrides[key];
  const reference = pagesByLocation(detail.workflow.pages).get(key)?.[0]
    ?.correction_ref;
  if (!reference)
    return location.whole_document
      ? selectedDocumentText(detail, overrides)
      : originalContentText(detail, location);
  const matches =
    correctionsByReference(detail.corrections).get(
      correctionKey(key, reference),
    ) ?? [];
  return matches.length === 1 ? (matches[0]?.content ?? null) : null;
}

/** 전체 입력의 시작값에 현재 선택된 구간 보정을 포함하며 누락된 보정은 숨기지 않습니다. */
function selectedDocumentText(
  detail: NotificationDetail,
  overrides?: Readonly<Record<string, string>>,
): string | null {
  if (!detail.conversion) return null;
  const locations = new Map<string, NotificationLocation>();
  for (const unit of detail.conversion.manifest.units) {
    const location = unitLocation(unit);
    // 같은 페이지에 여러 단위가 있어도 page 조회가 합친 문자열은 한 번만 넣습니다.
    locations.set(notificationLocationKey(location), location);
  }
  for (const page of detail.workflow.pages) {
    const key = notificationLocationKey(page);
    if (
      page.whole_document ||
      (!page.correction_ref && overrides?.[key] === undefined)
    )
      continue;
    if (locations.has(key)) continue;
    // 원보고에 없던 페이지 입력도 보존하며, 알 수 없는 단위 보정을 버리지 않습니다.
    if (page.page === undefined) return null;
    locations.set(key, { page: page.page });
  }
  const selected = [...locations.values()];
  // 서버의 유효 입력과 같이 PDF 누락 페이지는 실제 페이지 번호 사이에 끼웁니다.
  sortByPage(selected);
  const contents = selected.map(
    (location: NotificationLocation): string | null =>
      contentText(detail, location, overrides),
  );
  return contents.length > 0 &&
    contents.every((value: string | null): value is string => value !== null)
    ? contents.join('\n\n')
    : null;
}

/** 원래 보고의 빈 문자열과 실제로 없는 변환 단위를 구분합니다. */
export function originalContentText(
  detail: NotificationDetail,
  location: NotificationLocation,
): string | null {
  const conversion = detail.conversion;
  if (!conversion) return null;
  const all = conversion.manifest.units;
  const units = location.whole_document
    ? all
    : ((location.unit_id !== undefined
        ? unitsById(all).get(location.unit_id)
        : unitsByLocation(all).get(notificationLocationKey(location))) ?? []);
  if (!units.length) return null;
  const contents = units.map(
    (unit: ConversionUnit): string | undefined =>
      conversion.components[unit.unit_id],
  );
  return contents.every(
    (value: string | undefined): value is string => typeof value === 'string',
  )
    ? contents.join('\n\n')
    : null;
}

/** 재전송되는 한 동작에 같은 요청 식별자를 쓰도록 생성합니다. */
export function notificationRequestId(): string {
  return crypto.randomUUID().replaceAll('-', '');
}

/** 보호된 응답의 접근 거부에서는 이미 표시된 본문도 즉시 숨깁니다. */
export function notificationAccessLost(error: {
  code: string;
  status?: number;
}): boolean {
  return (
    error.status === 401 ||
    error.status === 403 ||
    /scope|access|unauthorized|forbidden/.test(error.code)
  );
}
