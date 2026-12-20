import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'vite';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../../..', import.meta.url));
async function load(file) {
  const built = await build({
    configFile: false,
    logLevel: 'silent',
    root,
    resolve: { alias: { '@contracts': resolve(root, 'src/shared/contracts') } },
    ssr: { noExternal: true },
    build: {
      write: false,
      ssr: fileURLToPath(new URL(file, import.meta.url)),
      rolldownOptions: { output: { format: 'es' } },
    },
  });
  const chunk = (Array.isArray(built) ? built[0].output : built.output).find(
    (item) => item.type === 'chunk' && item.isEntry,
  );
  assert.ok(chunk);
  return await import(
    `data:text/javascript;base64,${Buffer.from(chunk.code).toString('base64')}`
  );
}

const { validUses, linkCitationUses, citationUseIndex, excerptRanges } =
  await load('./citationUses.ts');

const content = '키가 필요합니다 [1]. 삭제합니다 [1].';
const uses = [
  { citation: 1, at: 9, excerpt: 'a key', match: 'verified' },
  { citation: 1, at: 20, excerpt: 'nope', match: 'not_found' },
];

await test('인용 번호 위치가 본문과 맞을 때만 누를 수 있게 한다', () => {
  assert.deepEqual(validUses(content, uses, 1), uses);
  assert.deepEqual(validUses(content, uses, 0), []);
  assert.deepEqual(validUses(content, [uses[1], uses[0]], 1), []);
  assert.deepEqual(validUses(content, [{ ...uses[0], at: 8 }], 1), []);
  assert.deepEqual(validUses(content, undefined, 1), []);
});

await test('파일 지시문을 뺀 본문에서 저장된 위치만큼만 인용을 옮긴다', () => {
  const header = '[[파일: md]]\n';
  const stored = uses.map((use) => ({ ...use, at: use.at + header.length }));
  assert.deepEqual(validUses(header + content, stored, 1, content), uses);
  assert.deepEqual(validUses(header + content, uses, 1, content), []);
  assert.deepEqual(
    validUses(header + content, stored, 1, '다른 문장 [1].'),
    [],
  );
  assert.deepEqual(
    validUses(header + content, stored, 1, '삭제합니다 [1].'),
    [],
  );
});

await test('같은 [1]도 자리마다 다른 링크가 된다', () => {
  const linked = linkCitationUses(content, uses);
  assert.equal(
    linked,
    '키가 필요합니다 [\\[1\\]](#chat-use-0). 삭제합니다 [\\[1\\]](#chat-use-1).',
  );
  assert.equal(citationUseIndex('#chat-use-1'), 1);
  assert.equal(citationUseIndex('https://example.com'), null);
});

await test('띄어쓰기·대소문자·따옴표 차이와 생략 부호를 넘어 원문 범위를 찾는다', () => {
  const quote =
    'Signing runs ONLY when a key is "configured".\nOtherwise skip.';
  const [range] = excerptRanges(quote, 'only  when a key is configured');
  assert.equal(
    quote.slice(range.start, range.end),
    'ONLY when a key is "configured',
  );
  const parts = excerptRanges(quote, 'Signing runs … Otherwise skip');
  assert.deepEqual(
    parts.map((item) => quote.slice(item.start, item.end)),
    ['Signing runs', 'Otherwise skip'],
  );
  assert.deepEqual(excerptRanges(quote, 'deleted files'), []);
  const emoji = excerptRanges('알림 🔔 보냄', '알림🔔');
  assert.equal('알림 🔔 보냄'.slice(emoji[0].start, emoji[0].end), '알림 🔔');
});
