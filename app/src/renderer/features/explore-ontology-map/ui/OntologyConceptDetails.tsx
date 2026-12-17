import type { JSX, ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import { documentDisplayName } from '@renderer/domains/documents';
import {
  ArrowRight,
  Check,
  CircleHelp,
  FileText,
  Sparkles,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import {
  Button,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@renderer/shared/ui/kit';
import { cn } from '@renderer/shared/lib/cn';
import { documentEvidenceLink } from '@renderer/shared/lib/documentEvidence';
import type {
  DocumentKnowledge,
  KnowledgeJson,
} from '@contracts/knowledge.contract';
import type {
  MapAssertion,
  MapConcept,
  OntologyScope,
} from '../model/ontologyMap.types';
import { OntologyGlossaryCard } from './OntologyGlossaryCard';
import { OntologyValue } from './OntologyValue';
import { sourceAnchorValue } from '../model/sourceAnchors';
import { conceptKey, valueObject } from '../model/buildOntologyGraph';
import {
  ontologyClaimLabel,
  ontologyProvenanceValue,
  ontologyValueLabel,
  ontologyQualifierSummary,
} from '../model/ontologyLabels';

type OntologyConceptDetailsProps = {
  concept: MapConcept;
  assertions: MapAssertion[];
  knowledge: DocumentKnowledge | null;
  scope: OntologyScope | null;
  active: boolean;
  onScopeInvalidated: () => void;
  onSelectAssertion: (assertion: MapAssertion) => void;
  /** 지도의 중심이 아닌 개념일 때만 주어지며 그 개념을 지도 중심으로 옮깁니다. */
  onMove?: (concept: MapConcept) => void;
  /** 관계 탭 끝에 두는 연결 더 보기·새로 불러오기 같은 동작입니다. */
  relationFooter?: ReactNode;
  /** 근거 탭 끝에 두는 문서 링크들입니다. */
  sourceFooter?: ReactNode;
};

/** 선택 개념의 관계와 속성을 읽기 목록으로 제공하고 각 항목에서 기존 근거 상세로 연결합니다. */
export function OntologyConceptDetails({
  concept,
  assertions,
  knowledge,
  scope,
  active,
  onScopeInvalidated,
  onSelectAssertion,
  onMove,
  relationFooter,
  sourceFooter,
}: OntologyConceptDetailsProps): JSX.Element {
  const location = useLocation();
  const related = assertions.filter(
    (assertion: MapAssertion): boolean =>
      assertion.subject === concept.key || assertion.object === concept.key,
  );
  const relations = related.filter(
    (assertion: MapAssertion): boolean => assertion.collection !== 'attributes',
  );
  const attributes = related.filter(
    (assertion: MapAssertion): boolean => assertion.collection === 'attributes',
  );
  const anchorValueObject = valueObject(concept.entity.anchor);
  const anchor =
    anchorValueObject?.kind === 'source_anchor' ? anchorValueObject : null;
  const anchorValue = anchor ? sourceAnchorValue(anchor) : undefined;
  const evidenceLink = knowledge
    ? documentEvidenceLink(
        concept.document,
        knowledge.sourceRevision,
        anchor ?? concept.entity.evidence,
        location.pathname + location.search,
      )
    : { to: `/document?path=${encodeURIComponent(concept.document)}` };
  const provenance = ontologyProvenanceValue(
    concept.entity.provenance,
    knowledge?.effectiveGraph.entities ?? [concept.entity],
  );
  const additional = Object.fromEntries(
    Object.entries(concept.entity).filter(
      ([key]: [string, KnowledgeJson]): boolean =>
        ![
          'id',
          'label',
          'type',
          'context',
          'identifiers',
          'evidence',
          'anchor',
          'status',
          'provenance',
        ].includes(key),
    ),
  );
  /** 관계의 반대편 개념 이름입니다. 지도에 없는 끝점은 관계 문장으로 대신합니다. */
  function otherName(assertion: MapAssertion): string {
    const other =
      assertion.subject === concept.key ? assertion.object : assertion.subject;
    const entity = assertion.knowledge.effectiveGraph.entities.find(
      (item: { id: string }): boolean =>
        conceptKey(assertion.document, item.id) === other,
    );
    return entity?.label ?? '';
  }
  const groups: [string, MapAssertion[]][] = [
    [
      '진입 관계',
      relations.filter(
        (assertion: MapAssertion): boolean =>
          assertion.origin !== 'candidate' && assertion.subject !== concept.key,
      ),
    ],
    [
      '진출 관계',
      relations.filter(
        (assertion: MapAssertion): boolean =>
          assertion.origin !== 'candidate' && assertion.subject === concept.key,
      ),
    ],
    [
      '후보',
      relations.filter(
        (assertion: MapAssertion): boolean => assertion.origin === 'candidate',
      ),
    ],
  ];
  return (
    // 시안 OE-04: 개요 · 속성 · 관계 · 근거 네 탭이며 관계 탭을 먼저 엽니다.
    <Tabs defaultValue="relations" className="grid">
      <TabsList>
        <TabsTrigger value="summary">개요</TabsTrigger>
        <TabsTrigger value="attributes">속성 {attributes.length}</TabsTrigger>
        <TabsTrigger value="relations">관계 {relations.length}</TabsTrigger>
        <TabsTrigger value="sources">근거</TabsTrigger>
      </TabsList>
      <TabsContent value="summary" className="grid gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <Link
            {...evidenceLink}
            className="inline-flex items-center gap-1 text-primary hover:underline"
          >
            <FileText className="size-3.5" aria-hidden="true" />
            {documentDisplayName(concept.document)}
          </Link>
          {onMove && (
            <Button
              variant="outline"
              size="sm"
              className="ml-auto"
              onClick={(): void => onMove(concept)}
            >
              이 개념 중심으로 보기
            </Button>
          )}
        </div>
        {Object.keys(additional).length > 0 && (
          <section aria-label="추가 개념 정보" className="grid gap-1">
            <h3 className="m-0 text-xs font-medium text-muted-foreground">
              추가 개념 정보
            </h3>
            <OntologyValue value={additional} />
          </section>
        )}
      </TabsContent>
      <TabsContent value="attributes">
        <section aria-label="속성 주장" className="grid gap-1">
          {attributes.map((assertion: MapAssertion): JSX.Element => (
            <button
              data-slot="map-control"
              key={assertion.key}
              type="button"
              className="flex items-center justify-between gap-3 rounded-md border px-3 py-2 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={(): void => onSelectAssertion(assertion)}
            >
              <span className="text-muted-foreground">{assertion.label}</span>
              <span className="font-mono text-xs">
                {ontologyValueLabel(assertion.value.value)}
                {assertion.value.unit != null
                  ? ` ${ontologyValueLabel(assertion.value.unit)}`
                  : ''}
              </span>
            </button>
          ))}
          {attributes.length === 0 && (
            <p className="m-0 text-muted-foreground">
              현재 조회 범위에 속성 주장이 없습니다.
            </p>
          )}
        </section>
      </TabsContent>
      <TabsContent value="relations">
        <section aria-label="연결된 관계" className="grid gap-4">
          {groups
            .filter(
              ([, rows]: [string, MapAssertion[]]): boolean => rows.length > 0,
            )
            .map(([title, rows]: [string, MapAssertion[]]): JSX.Element => (
              <div key={title} className="grid gap-1">
                <h3 className="m-0 text-xs font-medium text-muted-foreground">
                  {title}
                </h3>
                {rows.map((assertion: MapAssertion): JSX.Element => {
                  const sentence = ontologyClaimLabel(
                    assertion.value,
                    assertion.knowledge.effectiveGraph.entities,
                  );
                  const qualifier = ontologyQualifierSummary(assertion.value);
                  const candidate = assertion.origin === 'candidate';
                  const OriginIcon = originIcon[assertion.origin];
                  return (
                    <button
                      data-slot="map-control"
                      key={assertion.key}
                      type="button"
                      aria-label={
                        qualifier ? `${sentence} · ${qualifier}` : sentence
                      }
                      title={
                        qualifier ? `${sentence} · ${qualifier}` : sentence
                      }
                      className={cn(
                        'flex min-w-0 items-center gap-2 rounded-md border px-3 py-2 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                        candidate && 'border-dashed',
                      )}
                      onClick={(): void => onSelectAssertion(assertion)}
                    >
                      <span className="truncate font-medium">
                        {otherName(assertion) || sentence}
                      </span>
                      <ArrowRight
                        className="size-3.5 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                      <span className="truncate">{assertion.label}</span>
                      {candidate ? (
                        <span className="ml-auto shrink-0 text-xs text-primary">
                          판단하기
                        </span>
                      ) : (
                        <span
                          className={cn(
                            'ml-auto flex shrink-0 items-center gap-1 rounded-full border px-1.5 text-xs',
                            originChip[assertion.origin],
                          )}
                        >
                          <OriginIcon className="size-3" aria-hidden="true" />
                          {assertion.claim?.authored_kind === 'source'
                            ? '원문 추가'
                            : originText[assertion.origin]}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
          {relations.length === 0 && (
            <p className="m-0 text-muted-foreground">
              현재 조회 범위에 연결된 관계가 없습니다.
            </p>
          )}
          {relationFooter}
        </section>
      </TabsContent>
      <TabsContent value="sources" className="grid gap-4">
        {anchor ? (
          <section aria-label="원문 근거 내용" className="grid gap-2">
            <h3 className="m-0 text-xs font-medium text-muted-foreground">
              원문 근거
            </h3>
            <p className="m-0 text-muted-foreground">
              이 표시는 문서의 원문 위치를 가리킵니다.
            </p>
            {anchorValue !== null && typeof anchorValue === 'object' ? (
              <details>
                <summary className="cursor-pointer">
                  원문 메타데이터 보기
                </summary>
                <OntologyValue value={anchorValue} />
              </details>
            ) : (
              <blockquote className="m-0 border-l-2 border-primary pl-3 leading-6">
                <OntologyValue value={anchorValue} />
              </blockquote>
            )}
          </section>
        ) : (
          <OntologyGlossaryCard
            concept={concept}
            knowledge={knowledge}
            scope={scope}
            active={active}
            onScopeInvalidated={onScopeInvalidated}
          />
        )}
        {provenance && (
          <section aria-label="출처와 귀속" className="grid gap-1">
            <h3 className="m-0 text-xs font-medium text-muted-foreground">
              출처와 귀속
            </h3>
            <OntologyValue value={provenance} />
          </section>
        )}
        {sourceFooter}
      </TabsContent>
    </Tabs>
  );
}

const originText: Record<MapAssertion['origin'], string> = {
  machine: 'AI 추출',
  expert: '전문가 승인',
  candidate: '후보',
};
const originIcon: Record<MapAssertion['origin'], LucideIcon> = {
  machine: Sparkles,
  expert: Check,
  candidate: CircleHelp,
};
const originChip: Record<MapAssertion['origin'], string> = {
  machine: 'border-info/40 bg-info-soft text-info',
  expert: 'border-expert/50 bg-expert-soft text-expert',
  candidate: 'border-candidate/50 bg-candidate-soft text-candidate',
};
