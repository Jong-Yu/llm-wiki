import { useState } from 'react';
import type { ChangeEvent, JSX, ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { designThemes } from '@renderer/shared/theme/tokens';
import type { DesignTheme } from '@renderer/shared/theme/tokens';
import {
  Badge,
  BrandMark,
  Button,
  ConnectionNotice,
  EmptyState,
  ExportFormatSelect,
  Field,
  FilterGroup,
  Heading,
  Icon,
  IconButton,
  LineComparison,
  MetadataPopover,
  PropertyItem,
  PropertyList,
  ReadingProperties,
  SearchInput,
  SectionHeader,
  SelectField,
  SelectInput,
  SkeletonBar,
  SkeletonList,
  SkeletonText,
  Spinner,
  StatusNotice,
  Tabs,
  TextareaField,
  TextField,
  TextInput,
  WorkspacePage,
  WorkspaceSection,
} from '@renderer/shared/ui';
import type { FieldControlProps } from '@renderer/shared/ui';
import '@renderer/shared/theme/tokens.css';
import '@renderer/shared/theme/controls.scss';
import './preview.scss';

type SpecimenProps = { name: string; children: ReactNode };

/** 각 견본 옆에 코드에서 찾을 수 있는 공개 이름을 붙입니다. */
function Specimen({ name, children }: SpecimenProps): JSX.Element {
  return (
    <div className="specimen">
      <dt>{name}</dt>
      <dd>{children}</dd>
    </div>
  );
}

const documents = [
  { title: '회의 기록', ready: true },
  { title: '회의 안건', ready: false },
  { title: '설계 노트', ready: true },
];

/** 로컬 예시 세 건에 검색과 필터를 적용해 독립된 부품이 한 화면에서 작동하는 모습을 보여 줍니다. */
function ExamplePage(): JSX.Element {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const visible = documents.filter(
    (item: (typeof documents)[number]): boolean =>
      item.title.includes(query.trim()) && (filter === 'all' || !item.ready),
  );
  return (
    <WorkspacePage title="문서 찾기" standalone>
      <WorkspaceSection title="검색 조건" headingLevel={3}>
        <div className="example-controls">
          <SearchInput
            label="예시 문서 검색"
            placeholder="제목으로 검색"
            value={query}
            onChange={(event: ChangeEvent<HTMLInputElement>): void =>
              setQuery(event.currentTarget.value)
            }
          />
          <FilterGroup
            label="예시 문서 상태"
            options={[
              { value: 'all', label: '전체' },
              { value: 'pending', label: '검토 대기' },
            ]}
            value={filter}
            onValueChange={setFilter}
            size="small"
          />
        </div>
      </WorkspaceSection>
      <WorkspaceSection
        title="검색 결과"
        headingLevel={3}
        actions={<Badge>{visible.length}건</Badge>}
      >
        {visible.length ? (
          <ul className="results">
            {visible.map((item: (typeof documents)[number]): JSX.Element => (
              <li key={item.title}>
                <span>
                  <Icon name="file-text" /> {item.title}
                </span>
                <Badge tone={item.ready ? 'success' : 'warning'}>
                  {item.ready ? '완료' : '검토 대기'}
                </Badge>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            title="조건에 맞는 문서가 없습니다"
            action={
              <Button
                size="small"
                variant="surface"
                onClick={(): void => {
                  setQuery('');
                  setFilter('all');
                }}
              >
                조건 지우기
              </Button>
            }
          />
        )}
      </WorkspaceSection>
    </WorkspacePage>
  );
}

/** 실제 renderer 부품으로 테마와 입력·선택·접근성 상태를 살펴보는 독립 문서입니다. */
function Preview(): JSX.Element {
  const [tab, setTab] = useState('current');
  const [format, setFormat] = useState<'md' | 'txt'>('md');
  const [title, setTitle] = useState('회의 기록');
  const [saved, setSaved] = useState(false);
  const [pinned, setPinned] = useState(false);
  return (
    <main>
      <header className="masthead">
        <div>
          <BrandMark />
          <h1>LLM Wiki · 화면 요소 목록</h1>
        </div>
        <SelectField
          label="견본 테마"
          defaultValue="light"
          onChange={(event: ChangeEvent<HTMLSelectElement>): void => {
            document.body.dataset.wikiTheme = event.currentTarget.value;
          }}
        >
          {designThemes.map((theme: DesignTheme): JSX.Element => (
            <option key={theme.value} value={theme.value}>
              {theme.label}
            </option>
          ))}
        </SelectField>
      </header>
      <nav aria-label="목록 구역">
        <a href="#atoms">원자</a>
        <a href="#molecules">분자</a>
        <a href="#organisms">유기체</a>
        <a href="#example">템플릿과 페이지</a>
      </nav>
      <section id="atoms">
        <h2>원자</h2>
        <dl className="samples">
          <Specimen name="Button">
            <div className="row">
              <Button onClick={(): void => setSaved(true)} disabled={saved}>
                {saved ? '저장됨' : '저장'}
              </Button>
              <Button variant="surface" onClick={(): void => setSaved(false)}>
                초기화
              </Button>
              <Button variant="secondary" disabled>
                비활성
              </Button>
            </div>
          </Specimen>
          <Specimen name="Badge">
            <div className="row">
              <Badge>문서</Badge>
              <Badge tone="success">완료</Badge>
              <Badge tone="warning">검토 대기</Badge>
              <Badge tone="danger">확인 필요</Badge>
            </div>
          </Specimen>
          <Specimen name="Icon · BrandMark · Spinner">
            <div
              className="row"
              role="group"
              aria-label="검색 아이콘, 앱 로고, 처리 중"
            >
              <Icon name="search" />
              <BrandMark />
              <Spinner /> 처리 중
            </div>
          </Specimen>
          <Specimen name="Heading">
            <Heading level={3} size="page">
              문서 제목
            </Heading>
          </Specimen>
          <Specimen name="TextInput">
            <TextInput aria-label="한 줄 입력 견본" placeholder="문서 이름" />
          </Specimen>
          <Specimen name="SelectInput">
            <SelectInput aria-label="목록 종류">
              <option>전체 문서</option>
              <option>원본</option>
            </SelectInput>
          </Specimen>
          <Specimen name="SkeletonBar">
            <SkeletonBar shape="title" />
          </Specimen>
          <Specimen name="기본 HTML 입력">
            <label>
              <input type="checkbox" defaultChecked />
              선택한 항목만 표시
            </label>
          </Specimen>
        </dl>
      </section>
      <section id="molecules">
        <h2>분자</h2>
        <dl className="samples">
          <Specimen name="Field · TextField">
            <TextField
              label="문서 제목"
              value={title}
              required
              onChange={(event: ChangeEvent<HTMLInputElement>): void =>
                setTitle(event.currentTarget.value)
              }
              error={title.trim() ? undefined : '문서 제목을 입력하세요.'}
              description="목록에 표시할 이름"
            />
          </Specimen>
          <Specimen name="TextareaField">
            <TextareaField
              label="설명"
              rows={2}
              required
              placeholder="한 줄 이상 입력"
            />
          </Specimen>
          <Specimen name="SelectField · ExportFormatSelect">
            <div className="row">
              <SelectField label="문서 종류">
                <option>Wiki 문서</option>
                <option>원본</option>
              </SelectField>
              <ExportFormatSelect
                formats={['md', 'txt']}
                labels={{ md: 'Markdown', txt: '텍스트' }}
                value={format}
                onChange={setFormat}
              />
            </div>
          </Specimen>
          <Specimen name="Field + 네이티브 입력">
            <Field label="기준일" description="비교할 날짜를 선택하세요">
              {(control: FieldControlProps): JSX.Element => (
                <input type="date" {...control} />
              )}
            </Field>
          </Specimen>
          <Specimen name="SectionHeader · IconButton · Tooltip">
            <SectionHeader
              title="문서 정보"
              headingLevel={3}
              actions={
                <IconButton
                  label={pinned ? '고정 해제' : '문서 정보 고정'}
                  aria-pressed={pinned}
                  icon={pinned ? 'check' : 'plus'}
                  onClick={(): void => setPinned(!pinned)}
                />
              }
            />
          </Specimen>
          <Specimen name="MetadataPopover · PropertyList · PropertyItem">
            <MetadataPopover
              label="문서 정보"
              popoverLabel="견본 문서 정보"
              icon="info"
            >
              {(): JSX.Element => (
                <PropertyList>
                  <PropertyItem label="이름">설계 노트</PropertyItem>
                  <PropertyItem label="판본">2</PropertyItem>
                </PropertyList>
              )}
            </MetadataPopover>
          </Specimen>
          <Specimen name="StatusNotice">
            <StatusNotice tone="warning" title="입력 확인">
              문서 제목을 입력하세요.
            </StatusNotice>
          </Specimen>
          <Specimen name="ConnectionNotice">
            <ConnectionNotice kind="ai-required" />
          </Specimen>
          <Specimen name="SkeletonList · SkeletonText">
            <SkeletonList label="본문 불러오는 중">
              <SkeletonText lines={2} />
            </SkeletonList>
          </Specimen>
          <Specimen name="Tabs">
            <Tabs
              label="판본 견본"
              value={tab}
              onValueChange={setTab}
              items={[
                { id: 'current', label: '현재', content: '현재 판본의 본문' },
                { id: 'history', label: '이력', content: '이전 판본의 본문' },
              ]}
            />
          </Specimen>
        </dl>
        <p className="reference">
          SearchInput, FilterGroup, EmptyState는{' '}
          <a href="#example">화면 조립 예시</a>에서 조작할 수 있습니다.
        </p>
      </section>
      <section id="organisms">
        <h2>유기체</h2>
        <dl className="samples">
          <Specimen name="LineComparison">
            <LineComparison
              leftTitle="이전 본문"
              rightTitle="현재 본문"
              left={'회의는 월요일입니다.'}
              right={'회의는 화요일입니다.'}
            />
          </Specimen>
          <Specimen name="ReadingProperties">
            <ReadingProperties title="파일 속성">
              <PropertyList>
                <PropertyItem label="형식">Markdown</PropertyItem>
                <PropertyItem label="판본">2</PropertyItem>
              </PropertyList>
            </ReadingProperties>
          </Specimen>
        </dl>
      </section>
      <section id="example">
        <h2>템플릿으로 조립한 페이지</h2>
        <p className="reference">
          WorkspacePage와 WorkspaceSection에 검색칸, 필터, 배지, 빈 상태를
          조합했습니다. 예시 문서 3건을 검색해 보세요.
        </p>
        <div className="example" data-workspace-container>
          <ExamplePage />
        </div>
      </section>
    </main>
  );
}

const root = document.getElementById('root');
if (root) createRoot(root).render(<Preview />);
