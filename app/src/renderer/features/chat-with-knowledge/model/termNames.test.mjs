import assert from 'node:assert/strict';
import test from 'node:test';
import { termForAnswer, termQuestion } from './termNames.ts';

const item = (names, answer = null, answered_at = null, mine = !!answer) => ({
  names,
  answer,
  answered_at,
  mine,
});
const pair = item(['배포 생성', '캠페인 생성']);

void test('답변에 두 이름이 모두 있을 때만 묻습니다', () => {
  const asked = (content) => termForAnswer([pair], content, undefined);
  assert.equal(asked('**배포 생성**과 ‘캠페인 생성’이 같은지 모릅니다.'), pair);
  assert.equal(asked('배포 생성만 있습니다.'), undefined);
  assert.equal(
    termForAnswer([item(['이벤트', '통합 이벤트'])], '통합 이벤트', undefined),
    undefined,
  );
});

void test('이 답변 뒤에 내가 답한 짝은 되돌릴 수 있게 남기고 이전 답은 숨깁니다', () => {
  const content = '배포 생성, 캠페인 생성';
  const done = item(pair.names, 'same', '2026-12-27T10:00:00+00:00');
  assert.equal(termForAnswer([done], content, '2026-12-27T09:00:00Z'), done);
  assert.equal(
    termForAnswer([done], content, '2026-12-27T11:00:00Z'),
    undefined,
  );
  assert.equal(
    termForAnswer([{ ...done, mine: false }], content, '2026-12-27T09:00:00Z'),
    undefined,
  );
});

void test('받침에 맞는 조사를 씁니다', () => {
  assert.equal(
    termQuestion(['배포 생성', '캠페인 생성']),
    '‘배포 생성’과 ‘캠페인 생성’은 같은 것인가요?',
  );
  assert.equal(
    termQuestion(['번들', '스토어']),
    '‘번들’과 ‘스토어’는 같은 것인가요?',
  );
  assert.equal(
    termQuestion(['osv', 'dependency-track']),
    '‘osv’과(와) ‘dependency-track’은(는) 같은 것인가요?',
  );
});
