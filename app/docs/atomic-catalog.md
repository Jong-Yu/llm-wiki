# 화면 조립용 아토믹 UI 목록

공용 React 요소 32개와 이를 사용하는 제품 화면을 정리했습니다. 원자는 하나의 표시나 조작을 제공하고, 분자는 여러 원자를 묶어 검색·선택 같은 한 가지 일을 맡습니다. 유기체는 사용자가 한 작업을 수행하는 영역입니다. 템플릿이 그 영역의 자리를 정하고, 페이지가 현재 주소의 데이터와 동작을 연결합니다.

**직접 조작하기** — 앱 디렉터리에서 `node docs/atomic-preview/build.mjs`를 실행하고 `test-results/atomic-ui.html`을 엽니다. 서버 없이 세 테마에서 조작할 수 있습니다. 마지막 ‘템플릿으로 조립한 페이지’에서는 로컬 예시 문서 3건을 검색하고 필터를 바꿔 빈 상태까지 확인할 수 있습니다. [견본 소스](atomic-preview/Preview.tsx) · [공용 import 목록](../src/renderer/shared/ui/index.ts)

## 기초값과 기본 HTML 요소

| 화면을 그릴 때 정할 것 | 코드에서 선택할 것 |
| --- | --- |
| 본문·보조 글자·제목·숫자 | `font.family`, `font.size`, `font.weight`, `font.lineHeight`. 제목 단계는 `Heading.level`, 시각 크기는 `size`로 정합니다. |
| 바탕·경계·강조·상태 | `color.surface`, `color.border`, `color.text`, `color.action`, `color.status`. 지도에서 근거의 출처는 `color.relation`을 사용합니다. |
| 간격·모서리·선·초점 | `space`, `radius`, `border.width`. 공통 컨트롤의 높이·모서리·줄높이는 `component.control`을 따릅니다. |
| 읽기 폭·속성 영역·좁은 배치 | `layout.content`, `layout.responsive`. 앱 프레임의 치수는 `layout.workbench`에 있습니다. |
| 비활성·움직임 | `opacity.disabled`, `motion.duration`, `prefers-reduced-motion`. 비활성 입력은 네이티브 `disabled`로도 전달합니다. |

색과 치수의 원본, 생성 CSS/TypeScript의 사용법, 기본 컨트롤의 키보드 초점 규칙을 확인할 수 있습니다. [토큰 원본](../design/tokens.json) · [토큰 사용법](design-tokens.md) · [공통 컨트롤 CSS](../src/renderer/shared/theme/controls.scss)

작은 요소 중에는 HTML 자체로 조립하는 것도 있습니다.

| 요소 | 조립 단위와 실제 사용처 |
| --- | --- |
| 필드 라벨·필수 표시·도움말·오류 문구 | `label[for]`, 장식 별표, 설명/오류 ID를 `Field`가 입력에 연결합니다. [Field](../src/renderer/shared/ui/Field.tsx) |
| 체크박스·라디오 | `input[type=checkbox]` + `label`, 또는 `fieldset` + `legend` + 같은 name의 라디오. [검토 이력](../src/renderer/features/explore-ontology-map/ui/OntologyReviewHistory.tsx) · [테마 설정](../src/renderer/features/configure-workspace-tools/ui/ThemeSettings.tsx) |
| 링크·목록·열 제목·행·셀 | 앱 내부 주소는 `Link`, 순서 있는 항목은 `ol`, 일반 목록은 `ul/li`, 열 관계가 있는 목록은 `table/caption/th/td`로 표현합니다. [문서 목록](../src/renderer/features/browse-document-library/ui/DocumentLibrary.tsx) |
| 접기·펼치기·진행 막대 | 간단한 펼침은 `details/summary`, 총량이 확인된 처리량은 이름을 붙인 `progress`를 사용합니다. [작업 영수증](../src/renderer/features/browse-ai-sessions/ui/AnalysisReceiptDetails.tsx) · [문서 작업 상세](../src/renderer/features/browse-document-tasks/ui/DocumentTaskDetail.tsx) |

## 원자 · 9개

| 요소 | 입력·상태 | 제품 사용 예 |
| --- | --- | --- |
| [Button](../src/renderer/shared/ui/Button.tsx) | `variant`는 primary/secondary/surface, `size`는 default/small. 기본은 일반 버튼이며 폼 제출은 `type="submit"` | 오류 보고의 ‘보고하기’ |
| [Icon](../src/renderer/shared/ui/Icon.tsx) | `name`, `size`. 접근 이름은 감싸는 컨트롤이나 인접 문구가 전달 | 메뉴 항목, 검색 입력 |
| [BrandMark](../src/renderer/shared/ui/BrandMark.tsx) | 테마에 맞는 장식 로고 | 앱 사이드바, 로그인 |
| [Heading](../src/renderer/shared/ui/Heading.tsx) | `level` 1–6, `size` section/page | 독립 화면 제목, 채팅 패널 제목 |
| [Badge](../src/renderer/shared/ui/Badge.tsx) | 종류·상태 문구와 `tone` neutral/success/warning/danger. 이동이 필요하면 링크 안에 조합 | 문서 진행 상세 링크, AI 지난 기록 |
| [Spinner](../src/renderer/shared/ui/Spinner.tsx) | 처리 중 아이콘과 `size`. 모션 감소 시 정지하며 인접 문구가 작업을 설명 | 원본 내려받기, 문서 저장, 채팅 작성 |
| [SkeletonBar](../src/renderer/shared/ui/Skeleton.tsx) | `shape`로 icon/title/sub/badge/bar/heading/line 선택 | 기록을 불러오는 동안 표의 열 너비 유지 |
| [TextInput](../src/renderer/shared/ui/TextInput.tsx) | 한 줄 네이티브 입력, 값·이벤트·ref 전달. 직접 사용하면 접근 이름 지정 | 문서 검색과 제목 필드의 입력 부분 |
| [SelectInput](../src/renderer/shared/ui/SelectInput.tsx) | 네이티브 select, option·값·이벤트·ref 전달 | 문서 상태·템플릿 형식 필터 |

## 분자 · 19개

| 요소 | 조합과 선택 기준 | 제품 사용 예 |
| --- | --- | --- |
| [Field](../src/renderer/shared/ui/Field.tsx) | 라벨 + 컨트롤 슬롯 + 설명 + 오류. 슬롯이 받은 `id`, `aria-describedby`, `aria-invalid`를 실제 입력에 전달 | 문서 메타정보 수정 |
| [TextField](../src/renderer/shared/ui/TextField.tsx) | Field + TextInput | 문서 제목, 서버 연결 입력 |
| [SelectField](../src/renderer/shared/ui/SelectField.tsx) | Field + SelectInput | 작업 공간 선택 |
| [TextareaField](../src/renderer/shared/ui/TextareaField.tsx) | Field + 여러 줄 입력. `rows`, `readOnly`, 폼 등록용 ref 지원 | 오류 보고, 문서 본문, 템플릿 지침 |
| [SearchInput](../src/renderer/shared/ui/SearchInput.tsx) | 검색 아이콘 + TextInput + 접근 이름. 조회 시점은 호출자가 결정 | 문서·템플릿 목록의 Enter 검색 |
| [ExportFormatSelect](../src/renderer/shared/ui/ExportFormatSelect.tsx) | 지원 형식 + 표시명 + 현재 선택. 선택지가 두 개 이상일 때 표시 | 산출물 내려받기 |
| [Tooltip](../src/renderer/shared/ui/Tooltip.tsx) | 트리거 + hover/focus 설명. 열렸을 때 받은 ID를 트리거의 `aria-describedby`로 연결 | 알림 필터 설명, 아이콘 버튼 |
| [IconButton](../src/renderer/shared/ui/IconButton.tsx) | Button + Icon + Tooltip. `label`이 버튼의 접근 이름 | 알림 삭제, 문서 작업 이력 |
| [FilterGroup](../src/renderer/shared/ui/FilterGroup.tsx) | 이름 있는 버튼 그룹 + 현재 선택 + 선택적 건수. 0은 0건, null은 조회 대기, 생략하면 건수 숨김 | 알림 상태, 온톨로지의 전체·개념·문서 검색 |
| [Tabs](../src/renderer/shared/ui/Tabs.tsx) | 탭 목록 + 패널. 방향키로 이동하고 기본 모드에서 Enter/Space로 활성화. 숨긴 패널의 입력 유지 | 연결 설정, 온톨로지 작업 |
| [SectionHeader](../src/renderer/shared/ui/SectionHeader.tsx) | Heading + 행동 슬롯. 제목 ID·단계 지정 | 작업 섹션, 채팅 목록·근거 패널 |
| [PropertyItem](../src/renderer/shared/ui/PropertyItem.tsx) | 이름 `dt` + 값 `dd` 한 쌍 | 문서 설명, 템플릿 파일명 |
| [PropertyList](../src/renderer/shared/ui/PropertyList.tsx) | 여러 PropertyItem을 이름·값 두 열의 `dl`로 배치 | 문서·템플릿 정보 팝오버 |
| [MetadataPopover](../src/renderer/shared/ui/MetadataPopover.tsx) | 여는 버튼 + 이름 있는 내용 + 닫기. Esc로 닫고 트리거에 초점 복귀 | 템플릿 정보, 문서 판본 선택 |
| [StatusNotice](../src/renderer/shared/ui/StatusNotice.tsx) | 상태 + 선택적 제목·본문·행동. tone은 info/success/warning/error. 오류는 기본 `alert` | 오류 보고 성공, 등록 경고 |
| [ConnectionNotice](../src/renderer/shared/ui/PageNotice.tsx) | 연결 종류별 문구 + StatusNotice + 호출자가 전달한 행동 | 앱 연결 끊김, 채팅 AI 연결 안내 |
| [EmptyState](../src/renderer/shared/ui/PageNotice.tsx) | 제목 + 선택적 아이콘·설명·상세·복구 행동 | 검토함·채팅의 빈 상태 |
| [SkeletonText](../src/renderer/shared/ui/Skeleton.tsx) | SkeletonBar를 지정한 줄 수만큼 쌓아 문단 표현 | 원본 상세 본문 |
| [SkeletonList](../src/renderer/shared/ui/Skeleton.tsx) | 이름 있는 `aria-busy` 영역 + 자리표시자 슬롯 | 세션 기록·사용량을 불러오는 동안 |

## 유기체와 템플릿

| 종류 | 요소 | 조립과 책임 |
| --- | --- | --- |
| 공용 유기체 | [LineComparison](../src/renderer/shared/ui/LineComparison.tsx) | 이전·이후 본문과 제목을 받아 줄 번호, 변경 구간, 문맥을 표시. 문서 이력과 산출물에서 사용 |
| 공용 유기체 | [ReadingProperties](../src/renderer/shared/ui/ReadingProperties.tsx) | 제목 + 속성 영역. 작업 폭이 좁아지면 접기 버튼을 제공하고 전환 전후의 초점을 관리 |
| 섹션 템플릿 | [WorkspaceSection](../src/renderer/shared/ui/WorkspaceSection.tsx) | 제목·행동·본문 슬롯. `headingLevel`로 상위 제목과 순서 연결 |
| 페이지 템플릿 | [WorkspacePage](../src/renderer/shared/ui/WorkspacePage.tsx) | 화면 이름·본문·주 행동·복귀. 앱 안의 주 행동은 헤더로 보내고 `standalone`은 제목을 자체 표시 |
| 앱 템플릿 | [AppShell](../src/renderer/app/AppShell.tsx) · [RetainedWorkspace](../src/renderer/app/RetainedWorkspace.tsx) | 탐색·헤더·작업 영역·상태줄을 배치하고 화면을 오갈 때 초안과 스크롤을 보존 |

업무 유기체는 feature가 소유합니다. 새 페이지는 해당 feature의 공개 진입점을 사용하며, 아래 파일에서 내부 부품의 조립 방법을 확인할 수 있습니다. [의존 방향](component-architecture.md#2-구현-위치와-의존-방향)

| 업무 영역 | 화면을 이루는 작은 요소 | 조립 위치 |
| --- | --- | --- |
| 알림 목록·세션 행 | 알림은 단일 선택 필터, 건수, 읽음 상태, 시각, 항목별 행동으로 구성합니다. 세션은 종류, 제목, 대상, 상태, 열기 링크와 추가 행동을 한 행에 배치합니다. | [NotificationList](../src/renderer/features/review-source-notifications/ui/NotificationList.tsx) · [SessionRow](../src/renderer/features/browse-ai-sessions/ui/SessionRow.tsx) |
| 채팅 작성·근거 | 질문 입력, 첨부 칩, 칩 제거, 전송·중단 버튼이 작성 영역을 이룹니다. 근거는 별도 패널에서 제목, 닫기 버튼, 인용과 원문 링크를 조합합니다. | [ChatComposer](../src/renderer/features/chat-with-knowledge/ui/ChatComposer.tsx) · [AttachmentChips](../src/renderer/features/chat-with-knowledge/ui/AttachmentChips.tsx) · [ChatEvidencePanel](../src/renderer/features/chat-with-knowledge/ui/ChatEvidencePanel.tsx) |
| 온톨로지 지도 | 개념 노드, 관계선, 선 종류 범례, 보기 범위 선택, 확대·축소·맞춤 버튼으로 지도를 구성합니다. | [OntologyGraphCanvas](../src/renderer/features/explore-ontology-map/ui/OntologyGraphCanvas.tsx) |
| 등록 진행·내용 확인 | 단계 이름, 상태, 확인된 처리량, 이어갈 행동을 배치합니다. 내용 확인에서는 원본 페이지와 수정할 내용을 대조합니다. | [DocumentTaskDetail](../src/renderer/features/browse-document-tasks/ui/DocumentTaskDetail.tsx) · [NotificationWorkflow](../src/renderer/features/review-source-notifications/ui/NotificationWorkflow.tsx) |

## 제품 페이지에서 조립 위치 찾기

| 화면 | 주소 | 주요 구성 |
| --- | --- | --- |
| 문서 목록·진행 | [DocumentLibraryPage](../src/renderer/pages/documents/DocumentLibraryPage.tsx) · `/documents` | DocumentLibrary → SearchInput + SelectInput + 표 + 링크 안의 Badge. 작업 참조로 들어오면 [진행 상세](../src/renderer/pages/documents/DocumentProgressPage.tsx) |
| 문서 등록 | [RegisterDocumentPage](../src/renderer/pages/register/RegisterDocumentPage.tsx) · `/register` | ImportDocumentContent → 등록 폼 → WorkspaceSection + TextField + TextareaField |
| 문서·원본 상세 | [DocumentDetailPage](../src/renderer/pages/document/DocumentDetailPage.tsx) · `/document`, [SourceDetailPage](../src/renderer/pages/source/SourceDetailPage.tsx) · `/source` | 문서 본문·편집·메타정보·판본 비교, 원본 판본·미리보기·연결 문서 |
| 휴지통 | [DocumentTrashPage](../src/renderer/pages/documents/DocumentTrashPage.tsx) · `/documents/trash` | 접근 상태 → DocumentTrashView |
| 지식 지도·검토함 | [OntologyMapPage](../src/renderer/pages/ontology/OntologyMapPage.tsx) · `/ontology`, [ReviewQueuePage](../src/renderer/pages/review/ReviewQueuePage.tsx) · `/review` | 지도 검색·그래프·선택 상세, 검토 목록과 선택 주장의 OntologyClaimWorkbench |
| 채팅·산출물 | [KnowledgeChatPage](../src/renderer/pages/chat/KnowledgeChatPage.tsx) · `/chat`, [ArtifactPreviewPage](../src/renderer/pages/artifact/ArtifactPreviewPage.tsx) · `/artifact` | 대화 목록·작성·답변·근거 패널, 산출물 본문과 ReadingProperties |
| 템플릿 | [TemplatesPage](../src/renderer/pages/templates/TemplatesPage.tsx) · `/templates` | TemplateWorkspace가 주소에 따라 TemplateList·상세·TemplateEditor를 선택 |
| 알림 | [NotificationsPage](../src/renderer/pages/notifications/NotificationsPage.tsx) · `/notifications` | 작업 공간 확인 → NotificationList → 필터와 건수·항목별 행동 |
| 세션·이력 | [AiSessionsPage](../src/renderer/pages/sessions/AiSessionsPage.tsx) · `/sessions`, [SessionHistoryPage](../src/renderer/pages/sessions/SessionHistoryPage.tsx) · `/sessions/history` | AiSessions의 세션 행, SessionHistory의 종류 필터·상태 배지·기록 표 |
| 분석 작업·추출안 | [AnalysisJobPage](../src/renderer/pages/jobs/AnalysisJobPage.tsx) · `/jobs`, [AnalysisProposalPage](../src/renderer/pages/analysis/AnalysisProposalPage.tsx) · `/analysis-proposals` | 작업 상태·영수증, 지정 문서의 추출안 비교·검토 |
| 설정·로그인 | [ConnectionSettingsPage](../src/renderer/pages/settings/ConnectionSettingsPage.tsx) · `/settings`, [WorkspaceLogin](../src/renderer/features/configure-workspace-tools/ui/WorkspaceLogin.tsx) | 로그인 게이트, WorkspaceTools의 설정 탭·입력 폼·테마·계정 사용량 |
| 오류 보고·가이드 | [ErrorReportPage](../src/renderer/pages/report/ErrorReportPage.tsx) · `/report`, [UserGuidePage](../src/renderer/pages/guide/UserGuidePage.tsx) · `/guide` | WorkspacePage → ErrorReportForm → TextareaField + Button + StatusNotice. 가이드는 앱에 포함된 문서를 프레임에서 표시 |

전체 주소와 호환 이동은 라우터에서 확인합니다. 예전 `/tasks` 주소는 현재 선택값과 함께 `/documents`로 연결합니다. [앱 라우터](../src/renderer/app/App.tsx) · [작업 주소 호환](../src/renderer/pages/tasks/DocumentTasksPage.tsx)

## 새 화면에 조립하는 예

다음 컴포넌트는 현재 선택과 건수를 props로 받습니다. 페이지나 feature에서 `onSelect`에 조회 동작을 연결하면 같은 버튼 그룹을 그대로 쓸 수 있습니다.

```tsx
import type { JSX } from 'react';
import { FilterGroup, WorkspacePage, WorkspaceSection } from '@renderer/shared/ui';

type ListScope = 'all' | 'unread';
type InboxProps = {
  selected: ListScope;
  unreadCount: number | null;
  onSelect: (value: ListScope) => void;
};

/** 호출자가 가진 현재 선택과 조회 건수를 필터에 연결합니다. */
export function Inbox({ selected, unreadCount, onSelect }: InboxProps): JSX.Element {
  return (
    <WorkspacePage title="알림">
      <WorkspaceSection title="표시할 알림">
        <FilterGroup<ListScope>
          label="알림 필터"
          value={selected}
          onValueChange={onSelect}
          options={[
            { value: 'all', label: '전체' },
            { value: 'unread', label: '읽지 않음', count: unreadCount },
          ]}
        />
      </WorkspaceSection>
    </WorkspacePage>
  );
}
```
