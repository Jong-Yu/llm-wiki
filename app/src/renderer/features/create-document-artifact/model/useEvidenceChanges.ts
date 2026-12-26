import { useState, useEffect } from 'react';
import { compareLines } from '@renderer/shared/lib/lineComparison';
import { readEvidenceVersions } from '../api/documentArtifact.api';
import type { ArtifactEvidence, ArtifactSession } from './documentArtifact';

export const measuredValue =
  /(?<![\da-zA-Z_+.-])[+-]?\d+(?:[.,]\d+)*(?:[ \t]?(?:℃|℉|°[CF]|%|㎜|mm|cm|km|ms|초|분|시간|일|회|개|원|[kM]?Hz|[kM]?W|m?[AV]|GB|MB|KB))(?![\da-zA-Z_])/gu;
type Difference = { before: string; after: string };
export type EvidenceChange = {
  document: string;
  versions?: string;
  historyId?: string;
  values: Difference[];
};
type EvidenceCheck = {
  answer: string;
  evidence: readonly ArtifactEvidence[];
  session: ArtifactSession;
  changed: EvidenceChange[];
  incomplete: boolean;
};

/** 문서 속성에 기록된 수치는 결과물의 본문 변경으로 해석하지 않습니다. */
function body(content: string): string {
  return content.replace(
    /^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/u,
    '',
  );
}

/** 값이 반복되면 어느 위치의 근거인지 특정할 수 없으므로 강조하지 않습니다. */
function occurrences(content: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const [token] of content.matchAll(measuredValue))
    counts.set(token, (counts.get(token) ?? 0) + 1);
  return counts;
}

/** 답변과 초안 양쪽에서 한 번만 나오고 그 줄의 문맥도 그대로인 값만 강조합니다. */
export function previewHighlights(
  changes: EvidenceChange[],
  answer: string,
  draft: string,
): Map<string, string> {
  const highlights = new Map<string, string>();
  if (
    !changes.some((change: EvidenceChange): boolean => change.values.length > 0)
  )
    return highlights;
  const originalLines = new Set(body(answer).split(/\r\n?|\n/u));
  const counts = occurrences(draft);
  const unchanged = new Set<string>();
  for (const line of body(draft).split(/\r\n?|\n/u)) {
    if (!originalLines.has(line)) continue;
    for (const [value] of line.matchAll(measuredValue))
      if (counts.get(value) === 1) unchanged.add(value);
  }
  for (const change of changes)
    for (const { before, after } of change.values)
      if (unchanged.has(before)) highlights.set(before, after);
  return highlights;
}

/** 같은 문장과 단위에서 수치 한 곳만 달라진 경우, 답변에 남아 있는 원래 값만 강조합니다. */
export function changedValues(
  before: string,
  after: string,
  answer: string,
): Difference[] {
  const original = body(before);
  const current = body(after);
  const diff = compareLines(original, current);
  if (diff.coarse) return [];
  const previous = occurrences(original);
  const remaining = occurrences(current);
  const cited = occurrences(body(answer));
  const matches: Difference[] = [];
  for (const row of diff.rows) {
    if (!row.before || !row.after || row.kind !== 'change') continue;
    const left = row.before.text,
      right = row.after.text;
    const a = left.match(measuredValue) ?? [],
      b = right.match(measuredValue) ?? [];
    if (
      !a.length ||
      a.length !== b.length ||
      left.replace(measuredValue, '#') !== right.replace(measuredValue, '#')
    )
      continue;
    const index = a.findIndex(
      (token: string, i: number): boolean => token !== b[i],
    );
    if (
      index < 0 ||
      a.some(
        (token: string, i: number): boolean => i !== index && token !== b[i],
      )
    )
      continue;
    const from = a[index],
      to = b[index];
    const number = /^[+-]?\d+(?:[.,]\d+)*[ \t]?/u;
    if (
      from.replace(number, '') !== to.replace(number, '') ||
      previous.get(from) !== 1 ||
      remaining.has(from) ||
      cited.get(from) !== 1
    )
      continue;
    matches.push({ before: from, after: to });
  }
  return matches;
}

/** 여러 근거가 서로 다른 현재 값을 가리키면 바뀐 문서만 표시합니다. */
function unambiguous(changes: EvidenceChange[]): EvidenceChange[] {
  const replacements = new Map<string, string | null>();
  for (const change of changes)
    for (const pair of change.values)
      replacements.set(
        pair.before,
        replacements.has(pair.before) &&
          replacements.get(pair.before) !== pair.after
          ? null
          : pair.after,
      );
  return changes.map((change: EvidenceChange): EvidenceChange => ({
    ...change,
    values: change.values.filter(
      (pair: Difference): boolean => !!replacements.get(pair.before),
    ),
  }));
}

/** 판본 전체를 화면 상태에 남기지 않습니다. 범위가 바뀌거나 읽지 못한 경우 비교의 한계를 알립니다. */
export function useEvidenceChanges(
  session: ArtifactSession | null,
  evidence: readonly ArtifactEvidence[],
  answer: string,
): { changed: EvidenceChange[]; incomplete: boolean } {
  const [checked, setChecked] = useState<EvidenceCheck | null>(null);
  useEffect((): (() => void) | undefined => {
    if (!session || !evidence.length) return;
    let live = true;
    /** 응답이 늦게 도착하면 다른 결과물의 강조에 섞지 않습니다. */
    async function inspect(active: ArtifactSession): Promise<void> {
      const changed: EvidenceChange[] = [];
      let incomplete = false;
      for (const item of evidence) {
        if (!live) return;
        if (!item.revision) {
          incomplete = true;
          continue;
        }
        try {
          const versions = await readEvidenceVersions(
            active,
            item.document,
            item.revision,
          );
          if (!live) return;
          if (versions === undefined) {
            incomplete = true;
            continue;
          }
          if (!versions) continue;
          const { before, after, ...details } = versions;
          const values =
            before !== undefined && after !== undefined
              ? changedValues(before, after, answer)
              : [];
          changed.push({ ...details, values });
        } catch {
          incomplete = true;
        }
      }
      if (live)
        setChecked({
          session: active,
          evidence,
          answer,
          changed: unambiguous(changed),
          incomplete,
        });
    }
    void inspect(session);
    return (): void => {
      live = false;
    };
  }, [session, evidence, answer]);
  return checked &&
    checked.session === session &&
    checked.evidence === evidence &&
    checked.answer === answer
    ? checked
    : { changed: [], incomplete: false };
}
