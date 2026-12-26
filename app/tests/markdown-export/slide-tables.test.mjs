import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import MarkdownIt from 'markdown-it';
import { outline } from '../../src/shared/markdownOutline.ts';
import {
  SLIDE_TABLE,
  slideRowHeight,
  slidesFrom,
} from '../../src/shared/slideOutline.ts';

test('표지에 안 들어가는 첫 문단과 긴 본문은 문자 묶음을 보존해 이어 싣는다', () => {
  const text = '한'.repeat(1000);
  const paragraph = { kind: 'paragraph', text };
  const deck = slidesFrom([paragraph], '소개');
  assert.equal(deck.subtitle, '');
  assert.ok(deck.slides.length > 1);
  assert.equal(deck.slides[0].title, '개요');
  assert.equal(deck.slides[1].title, '개요 (계속)');
  assert.equal(
    deck.slides
      .flatMap((s) => s.blocks)
      .map((b) => b.text.replaceAll('\n', ''))
      .join(''),
    text,
  );
  assert.equal(
    slidesFrom([{ ...paragraph, text: '짧은 소개' }], '').subtitle,
    '짧은 소개',
  );
  for (const kind of ['paragraph', 'quote', 'heading', 'item', 'code']) {
    const value = '각👩🏽‍💻'.repeat(500);
    const { slides } = slidesFrom(
      [
        { kind: 'heading', level: 2, text: '내용' },
        { kind, level: 3, ordered: true, text: value },
      ],
      '',
    );
    assert.ok(slides.length > 1);
    const lines = slides
      .flatMap((s) => s.blocks)
      .flatMap((b) => b.text.split('\n'));
    assert.equal(lines.join(''), value);
    for (const line of lines) assert.match(line, /^(?:각|👩🏽‍💻)*$/u);
  }
});

test('100줄 코드와 다음 블록은 본문 높이 안에서 원래 순서로 나뉜다', () => {
  const lines = Array.from({ length: 100 }, (_, i) => `줄 ${i}`);
  const { slides } = slidesFrom(
    [
      { kind: 'code', text: lines.join('\n') },
      { kind: 'code', text: '마지막' },
    ],
    '',
  );
  assert.ok(slides.length > 1);
  const actual = slides.flatMap(({ blocks }) => {
    const page = blocks.flatMap((b) => b.text.split('\n'));
    assert.ok(page.length <= 11);
    return page;
  });
  assert.deepEqual(actual, [...lines, '마지막']);
});

function pagesFor(blocks) {
  return slidesFrom(blocks, '표 확인').slides.flatMap((slide) => {
    const grid = slide.blocks.find((block) => block.kind === 'table');
    if (!grid) return [];
    const height = grid.rows.reduce(
      (total, row) => total + slideRowHeight(row),
      0,
    );
    assert.ok(height <= SLIDE_TABLE.height + 1e-8, `표 높이 ${height}`);
    assert.ok(
      Math.abs(
        slide.tableColumnWidths.reduce((a, b) => a + b, 0) - SLIDE_TABLE.width,
      ) < 1e-8,
    );
    return [grid.rows];
  });
}

test('여러 장 길이의 절 제목과 줄 경계의 조합형 글자를 원문 단위로 보존한다', () => {
  const title = '서로 다른 부서의 검토 결과 '.repeat(80).trimEnd();
  const cluster = '각👩🏽‍💻';
  const value = cluster.repeat(420);
  const { slides } = slidesFrom(
    [
      { kind: 'heading', level: 2, text: title },
      {
        kind: 'table',
        rows: [
          ['번호', '내용'],
          ['1', value],
        ],
      },
    ],
    '',
  );
  const headings = slides.filter((slide) => slide.titleLayout === 'full');
  assert.ok(headings.length > 1);
  assert.equal(
    headings.map((s) => s.title.replaceAll('\n', '')).join(''),
    title,
  );
  const tables = slides.filter((s) => s.blocks[0]?.kind === 'table');
  assert.ok(tables.length > 1);
  const lines = tables.flatMap((s) =>
    s.blocks[0].rows.slice(1).flatMap((r) => r[1].split('\n')),
  );
  assert.equal(lines.join(''), value);
  for (const line of lines) assert.match(line, /^(?:각|👩🏽‍💻)*$/u);
});

test('기능 카탈로그의 모든 식별자와 각 열 원문이 슬라이드 높이 안의 행으로 보존된다', async () => {
  const source = await readFile(
    new URL('../../../docs/reference/FEATURES.md', import.meta.url),
    'utf8',
  );
  const blocks = outline(new MarkdownIt().parse(source, {}));
  const featureTables = blocks.filter(
    (block) => block.kind === 'table' && block.rows[0]?.[0] === 'ID',
  );
  const expected = featureTables.flatMap((table) => table.rows.slice(1));
  assert.ok(expected.some((row) => row[0] === 'F-10'));
  assert.ok(expected.some((row) => row[0] === 'F-34'));
  const actual = featureTables.flatMap((table) =>
    pagesFor([table]).flatMap(([header, ...body]) => {
      assert.deepEqual(
        header.map((s) => s.replaceAll('\n', '')),
        table.rows[0],
      );
      return body.map((row) => row.map((s) => s.replaceAll('\n', '')));
    }),
  );
  assert.deepEqual(actual, expected);
});

test('한 쪽보다 긴 한글 셀과 공백 없는 영문 셀을 끊어 싣고 머리글과 본문 순서를 지킨다', () => {
  const head = ['ID', '설명'];
  const text = '오래 걸리는 검증 '.repeat(200) + 'W'.repeat(300) + ' 마지막 값';
  const pages = pagesFor([
    { kind: 'table', rows: [head, ['A', text], ['B', '다음 행']] },
  ]);
  assert.ok(pages.length > 2);
  for (const [header] of pages) assert.deepEqual(header, head);
  const body = pages.flatMap((page) => page.slice(1));
  assert.deepEqual(body.map((row) => row[0]).filter(Boolean), ['A', 'B']);
  assert.equal(
    body
      .slice(0, -1)
      .map((row) => row[1].replaceAll('\n', ''))
      .join(''),
    text,
  );
  assert.deepEqual(body.at(-1), ['B', '다음 행']);
});

test('한 쪽보다 긴 머리글의 전체 원문과 본문 첫 행을 각각 확인할 수 있다', () => {
  const label = '여러 줄을 차지하는 열 설명 '.repeat(180) + '마지막 머리글';
  const headOnly = pagesFor([{ kind: 'table', rows: [[label]] }]);
  assert.ok(headOnly.length > 1);
  assert.equal(
    headOnly.map(([head]) => head[0].replaceAll('\n', '')).join(''),
    label,
  );
  const withBody = pagesFor([
    { kind: 'table', rows: [[label], ['첫 데이터 행']] },
  ]);
  assert.deepEqual(withBody.slice(0, headOnly.length), headOnly);
  assert.deepEqual(withBody.at(-1), [headOnly[0][0], ['첫 데이터 행']]);
  const slides = slidesFrom(
    [{ kind: 'table', rows: [[label], ['첫 데이터 행']] }],
    '긴 머리글',
  ).slides;
  assert.deepEqual(
    slides.map((slide) => slide.tableCaption),
    [
      ...headOnly.map((_, i) => `표 머리글 ${i + 1}/${headOnly.length}`),
      '머리글 첫 부분 반복',
    ],
  );
  assert.ok(slideRowHeight(withBody.at(-1)[0]) <= SLIDE_TABLE.height / 2);
});

test('넓은 표는 첫 열을 매 구간에 반복하고 모든 원래 셀을 행 순서대로 내보낸다', () => {
  for (const count of [8, 9, 12, 16, 24]) {
    const headers = Array.from({ length: count }, (_, c) => `C${c + 1}`);
    const rows = Array.from({ length: 3 }, (_, r) =>
      headers.map((h, c) =>
        c === 0
          ? '같은 이름'
          : c === count - 1 && r === 1
            ? '긴 값 W'.repeat(60) + '끝'
            : `${h}-${r + 1}`,
      ),
    );
    const slides = slidesFrom(
      [{ kind: 'table', rows: [headers, ...rows] }],
      '넓은 표',
    ).slides;
    const groups = new Map();
    for (const slide of slides) {
      const [header, ...parts] = slide.blocks[0].rows;
      assert.ok(header.length <= 8);
      assert.ok(header.length === slide.tableColumnWidths.length);
      const ids = header.map((h) => headers.indexOf(h.replaceAll('\n', '')));
      assert.equal(ids[0], 0);
      const key = ids.join(',');
      if (!groups.has(key)) groups.set(key, { ids, parts: [] });
      groups.get(key).parts.push(...parts);
      if (count <= 8) assert.equal(slide.tableCaption, undefined);
      else {
        const from = ids[1] === 1 ? 1 : ids[1] + 1;
        const to = ids.at(-1) + 1;
        const range = from === to ? from : `${from}–${to}`;
        const repeated = from === 1 ? '' : ' · 첫 열 반복';
        assert.equal(
          slide.tableCaption,
          `전체 ${count}열 중 ${range}열${repeated}`,
        );
      }
    }
    assert.deepEqual(
      [...groups.values()].flatMap((g) => g.ids.slice(1)),
      headers.map((_, i) => i).slice(1),
    );
    for (const { ids, parts } of groups.values()) {
      const restored = [];
      for (const part of parts) {
        if (part[0]) restored.push(ids.map(() => ''));
        part.forEach((s, i) => {
          restored.at(-1)[i] += s.replaceAll('\n', '');
        });
      }
      assert.deepEqual(
        restored,
        rows.map((row) => ids.map((i) => row[i])),
      );
    }
  }
});
