"""이전 대화를 고정 입력에 포함하고 최신 근거·소유권·옛 계약과 구별한다."""
import asyncio
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from copy import deepcopy
from datetime import timedelta
from hashlib import sha256
from threading import Barrier
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4
import unittest

from core.tests.poc_knowledge.test_storage import KnowledgeFixture, ACTOR
from core.modules.documents.store import StorageBusyError
from core.modules.personal import workflow_io
from core.modules.personal.store import PersonalStore, PersonalConflictError
from core.modules.personal.question_runs import QuestionRunStore, _now
from core.modules.knowledge.aggregation import prepare_question
from core.client.question import run_question
from core.client.question_ai import assemble_question, question_answer_schema
from core.client.question_sessions import pointer_name
from core.client.transport import AnalysisClientError
from core.common.json_codec import canonical_json_hash
from core.runtime.client_platform import private_directory


class SessionAdapter:
    persist_session = False

    def __init__(self):
        self.calls = []

    async def preflight(self):
        return {'provider': 'claude'}

    async def run(self, *, prompt, directory, schema, session_id=None):
        self.calls.append((session_id, prompt))
        if session_id is None:
            self._session_directory = private_directory(directory)
        return {'value': {'content': '로컬 답변', 'citations': []}, 'execution': {
            'provider': 'claude', 'cli_version': 'test', 'status': 'completed',
            'prompt_sha256': sha256(prompt.encode()).hexdigest(), 'session_persisted': self.persist_session,
            'session_id': session_id or str(uuid4()), 'session_directory': str(self._session_directory)}}


class QuestionContextTests(KnowledgeFixture, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.document(); self.generate()
        self.scope = SimpleNamespace(store=self.wiki, **ACTOR)
        self.personal = PersonalStore(self.scope)
        self.runs = QuestionRunStore(self.scope)
        self.basis = prepare_question(self.wiki, ACTOR, documents=['a.md'], required_documents=[], claims=[], source_refs=[])
        self.conversation = self.personal.create('conversations', uuid4().hex, {},
            {'title':'연속 질문'}, ACTOR, before_commit=lambda:None)

    def turn(self, role, content, reply_to=None):
        request_id = uuid4().hex
        event = {'role':role,'content':content,'basis':self.basis,'reply_to':reply_to,'status':'complete'}
        self.conversation = self.personal.append('conversations', self.conversation['record']['id'], request_id,
            self.conversation['revision'], event, event, ACTOR, before_commit=lambda:None)
        return request_id

    def create(self, question, revision=None):
        return self.runs.create(request_id=uuid4().hex, conversation_id=self.conversation['record']['id'],
            question_turn_id=question, expected_conversation_revision=revision or self.conversation['revision'],
            before_commit=lambda:None)

    def execute_question(self, question, *, lost_claim=False, reclaim=False, preview=None, lost_receipt=False,
                         run=None):
        """통신 없이 임시 원장에 실행 명령을 전달한다."""
        run = run or self.create(question)['record']['id']
        conversation = self.conversation['record']['id']
        cancel = asyncio.Event()
        adapter = SessionAdapter()
        authorize = lambda: None

        def on_event(event):
            if preview and event['type'] == 'answer_preview':
                preview(cancel)

        async def request(method, path, *, json=None):
            url = urlsplit(path)
            operation = url.path.split('/')[-1]
            payload = {key: value for key, value in (json or {}).items() if key != 'profile'}
            if operation == 'access-context':
                value = {**ACTOR, 'memberships': {'team': {}}}
            elif operation == run:
                value = self.runs.read(run)
            elif operation == 'input':
                value = self.runs.input(run, parse_qs(url.query)['run_id'][0], authorize=authorize)
            elif operation == conversation:
                value = self.personal.read('conversations', conversation)
            elif operation == 'answers':
                try:
                    value = self.runs.submit(run, payload, authorize=authorize)
                    if lost_receipt:
                        raise OSError('저장 응답 유실')
                except PersonalConflictError:
                    return SimpleNamespace(status_code=409, content=b'', json=lambda: {'error': {'code': 'conflict'}})
                except StorageBusyError:
                    return SimpleNamespace(status_code=503, content=b'', json=lambda: {'error': {'code': 'storage_busy'}})
            elif '/answers/' in path:
                if lost_receipt:
                    raise OSError('영수증 조회 실패')
                value = self.runs.answer_receipt(run, operation)
            else:
                value = self.runs.command(run, operation, payload, authorize=authorize)
                if operation == 'claim' and lost_claim:
                    if reclaim:
                        with patch('core.modules.personal.question_runs._now', return_value=_now() + timedelta(seconds=301)):
                            self.runs.command(run, 'claim', {'request_id': uuid4().hex, 'reclaim': True,
                                'expected_state_revision': value['state_revision']}, authorize=authorize)
                    raise OSError('접수 응답 유실')
            return SimpleNamespace(status_code=200, content=b'', json=lambda: {'data': value})

        result = asyncio.run(run_question(base_url='http://localhost', tenant='team', token='test',
            question_run_id=run, work_dir=self.root / 'client', session_dir=self.root / 'sessions',
            adapter=adapter, http=SimpleNamespace(request=request), cancel_event=cancel, on_event=on_event))
        self.conversation = self.personal.read('conversations', conversation)
        return result, adapter.calls

    def test_only_live_runner_can_report_failure_after_workspace_changes(self):
        self.basis = prepare_question(self.wiki, ACTOR, documents=['a.md'], required_documents=[], claims=[],
            source_refs=[], retrieval_scope='workspace', lookup_question='A uses B')
        queued = self.create(self.turn('user', 'A uses B'))
        run = queued['record']['id']
        def command(operation, **payload):
            return self.runs.command(run, operation, dict(request_id=uuid4().hex, **payload), authorize=lambda: None)
        active = command('claim', expected_state_revision=queued['state_revision'], reclaim=False)
        runner = active['runtime']['run_id']
        renewed = command('heartbeat', run_id=runner, expected_lease_revision=active['lease_revision'])
        self.document('new.md')
        failure = dict(run_id=runner, expected_state_revision=renewed['state_revision'], progress='failed', message='근거 변경')
        with self.assertRaises(PersonalConflictError):
            command('heartbeat', run_id=runner, expected_lease_revision=renewed['lease_revision'])
        for change in (dict(progress='answering'), dict(run_id=uuid4().hex),
                       dict(expected_state_revision=queued['state_revision'])):
            with self.assertRaises(PersonalConflictError):
                command('progress', **{**failure, **change})
        with patch('core.modules.personal.question_runs._now', return_value=_now() + timedelta(seconds=301)):
            with self.assertRaises(PersonalConflictError):
                command('progress', **failure)
        failed = command('progress', **failure)
        self.assertEqual(failed['runtime']['status'], 'failed')
        self.assertEqual(failed['lease_status'], 'none')
        self.assertEqual(failed['answer_requests'], [])

    def test_lost_claim_response_only_recovers_the_original_run(self):
        result, calls = self.execute_question(self.turn('user', '첫 질문'), lost_claim=True)
        self.assertTrue(result['saved'], result)
        self.assertEqual(len(calls), 1)
        result, calls = self.execute_question(self.turn('user', '다음 질문'), lost_claim=True, reclaim=True)
        events = self.runs.read(result['question_run_id'])['record']['events']
        self.assertEqual([event['operation'] for event in events], ['claim', 'claim'])
        self.assertNotEqual(events[0]['runtime']['run_id'], events[1]['runtime']['run_id'])
        self.assertEqual(result['error']['code'], 'question_lease_lost')
        self.assertEqual(calls, [])

    def answer_request(self, question):
        made = self.create(question)
        run = made['record']['id']
        active = self.runs.command(run, 'claim', {'request_id': uuid4().hex, 'reclaim': False,
            'expected_state_revision': made['state_revision']}, authorize=lambda: None)
        runner = active['runtime']['run_id']
        handoff = self.runs.input(run, runner, authorize=lambda: None)
        content = '완성된 답변'
        return run, {'request_id': uuid4().hex, 'run_id': runner, 'expected_state_revision': active['state_revision'],
            'expected_conversation_revision': self.conversation['revision'], 'content': content, 'citations': [],
            'execution': {'provider': 'claude', 'cli_version': 'test', 'prompt_sha256': '0' * 64,
                'input_sha256': handoff['input_sha256'], 'output_sha256': sha256(content.encode()).hexdigest()}}

    def test_busy_answer_allows_only_identical_resends_and_saves_once(self):
        question = self.turn('user', '잠금 대기 뒤 재전송')
        run, payload = self.answer_request(question)
        start = workflow_io.start_request

        def hold_after_intent(*args, **kwargs):
            result = start(*args, **kwargs)
            # 최초 근거 확인은 통과하고 저장 직전의 실제 쓰기 잠금만 다투게 한다.
            locks.enter_context(self.wiki._write_lock())
            return result

        with ExitStack() as locks, patch.object(self.wiki, 'lock_timeout_seconds', 0), patch.object(
                workflow_io, 'start_request', hold_after_intent), self.assertRaises(StorageBusyError):
            self.runs.submit(run, payload, authorize=lambda: None)
        pending = self.runs.answer_receipt(run, payload['request_id'])
        self.assertEqual(pending['state'], 'pending_reconcile')
        self.assertIsNone(pending['saved'])
        self.assertEqual(self.runs.read(run)['runtime']['status'], 'running')
        with self.assertRaises(PersonalConflictError):
            self.runs.submit(run, {**payload, 'content': '다른 답변'}, authorize=lambda: None)
        with self.assertRaises(PersonalConflictError):
            self.runs.submit(run, {**payload, 'request_id': uuid4().hex}, authorize=lambda: None)

        ready = Barrier(2)
        def resend():
            runs = QuestionRunStore(self.scope)
            ready.wait(timeout=5)
            return runs.submit(run, payload, authorize=lambda: None)

        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(resend) for _ in range(2)]
            receipts = [future.result() for future in futures]
        self.assertEqual(receipts[0], receipts[1])
        self.assertIs(receipts[0]['saved'], True)
        self.assertEqual(receipts[0]['state'], 'complete')
        stored = self.personal.read('conversations', self.conversation['record']['id'])
        self.assertEqual([event['id'] for event in stored['record']['events']], [question, payload['request_id']])
        events = self.runs.read(run)['record']['events']
        self.assertEqual([e['id'] for e in events if e['operation'] == 'answer_stored'], [payload['request_id']])

    def test_busy_after_answer_publication_recovers_the_stored_turn(self):
        question = self.turn('user', '저장 직후 잠금 오류')
        run, payload = self.answer_request(question)
        append = self.runs.personal.append_locked

        def busy_after_append(kind, *args, **kwargs):
            result = append(kind, *args, **kwargs)
            if kind == 'conversations':
                raise StorageBusyError(1)
            return result

        with patch.object(self.runs.personal, 'append_locked', busy_after_append):
            first = self.runs.submit(run, payload, authorize=lambda: None)
        receipt = QuestionRunStore(self.scope).submit(run, payload, authorize=lambda: None)
        self.assertIs(receipt['saved'], True)
        self.assertEqual(receipt, first)
        self.assertEqual(self.runs.read(run)['runtime']['status'], 'complete')
        stored = self.personal.read('conversations', self.conversation['record']['id'])
        self.assertEqual(receipt['receipt']['conversation_revision'], stored['revision'])
        self.assertEqual([event['id'] for event in stored['record']['events']], [question, payload['request_id']])

    def test_rejected_answer_ends_runner_and_later_checks_do_not_reclaim(self):
        question = self.turn('user', '저장 거절')
        append = self.runs.personal.append_locked

        def conflict_on_answer(kind, *args, **kwargs):
            if kind == 'conversations':
                raise PersonalConflictError()
            return append(kind, *args, **kwargs)

        with patch.object(self.runs.personal, 'append_locked', conflict_on_answer), patch.object(
                self.runs, 'submit', wraps=self.runs.submit) as submit:
            result, calls = self.execute_question(question)
            # 바쁨 응답 뒤에는 같은 요청만 다시 보내며 거절 영수증을 받으면 멈춘다.
            self.assertEqual(len({str(call.args) for call in submit.call_args_list}), 1)
            self.assertLessEqual(submit.call_count, 2)
        self.assertEqual(len(calls), 1)
        self.assertEqual(result['error']['code'], 'question_answer_rejected')
        self.assertIs(result['saved'], False)
        run = result['question_run_id']
        state = self.runs.read(run)
        self.assertEqual(state['runtime']['status'], 'failed')
        self.assertEqual(state['lease_status'], 'none')
        self.assertEqual(state['answer_requests'], [result['receipt']])
        self.assertEqual(result['receipt']['state'], 'rejected')
        self.assertEqual(QuestionRunStore(self.scope).submit(*submit.call_args.args, authorize=lambda: None),
                         result['receipt'])
        with patch.object(self.runs, 'command', wraps=self.runs.command) as command:
            checked, calls = self.execute_question(question, run=run, reclaim=True)
            command.assert_not_called()
        self.assertEqual(calls, [])
        self.assertEqual(checked['status'], 'failed')
        self.assertEqual(checked['error'], result['error'])
        self.assertEqual(checked['receipt'], result['receipt'])

    def test_rejection_for_another_run_cannot_stop_the_active_runner(self):
        def other_receipt(run, request_id):
            return {'record_id': run, 'request_id': request_id, 'run_id': uuid4().hex,
                    'state': 'rejected', 'saved': False}

        with patch('core.client.transport.BUSY_PAUSES', (0, 0, 0, 0)), patch.object(
                self.runs, 'submit', side_effect=StorageBusyError(1)), patch.object(
                self.runs, 'answer_receipt', other_receipt):
            result, _ = self.execute_question(self.turn('user', '다른 실행의 영수증'))
        self.assertEqual(result['status'], 'unconfirmed')
        self.assertEqual(result['error']['code'], 'question_receipt_mismatch')
        self.assertEqual(self.runs.read(result['question_run_id'])['runtime']['status'], 'running')

    def test_failed_receipt_lookup_leaves_another_runner_active(self):
        for failure in ('not_found', 'connection_failed', 'question_cancelled'):
            with self.subTest(failure=failure):
                made = self.create(self.turn('user', '다른 기기에서 답변 중'))
                run = made['record']['id']
                active = self.runs.command(run, 'claim', {'request_id': uuid4().hex, 'reclaim': False,
                    'expected_state_revision': made['state_revision']}, authorize=lambda: None)
                receipt_id = uuid4().hex
                writes = []

                async def request(method, path, *, json=None):
                    operation = urlsplit(path).path.split('/')[-1]
                    if method == 'POST':
                        writes.append(operation)
                        value = self.runs.command(run, operation, json, authorize=lambda: None)
                    elif operation == 'access-context':
                        value = {**ACTOR, 'memberships': {'team': {}}}
                    elif operation == run:
                        value = self.runs.read(run)
                    elif operation == receipt_id:
                        if failure == 'connection_failed':
                            raise OSError('영수증 조회 실패')
                        if failure == 'question_cancelled':
                            raise asyncio.CancelledError()
                        return SimpleNamespace(status_code=404, content=b'', json=lambda: {'error': {'code': 'not_found'}})
                    return SimpleNamespace(status_code=200, content=b'', json=lambda: {'data': value})

                result = asyncio.run(run_question(base_url='http://localhost', tenant='team', token='test',
                    question_run_id=run, receipt_request_id=receipt_id, work_dir=self.root / 'client',
                    http=SimpleNamespace(request=request)))
                self.assertEqual(writes, [])
                self.assertEqual(self.runs.read(run)['state_revision'], active['state_revision'])
                self.assertEqual(result['status'], 'unconfirmed')
                self.assertIsNone(result['saved'])
                self.assertEqual(result['error']['code'], failure)
                self.assertEqual(result['request_id'], receipt_id)

    def test_cancelled_preview_cannot_supply_the_next_session(self):
        self.turn('user', '앞선 질문')
        question = self.turn('user', '취소할 질문')
        result, calls = self.execute_question(question, preview=lambda cancel: cancel.set())
        self.assertEqual(result['status'], 'cancelled')
        self.assertIsNone(result['request_id'])
        self.assertIsNone(calls[0][0])
        self.turn('assistant', '실제로 저장한 답변', question)
        result, calls = self.execute_question(self.turn('user', '후속 질문'))
        self.assertTrue(result['saved'], result)
        self.assertIsNone(calls[0][0])
        self.assertIn('실제로 저장한 답변', calls[0][1])

    def test_rejected_resumed_answer_discards_the_old_pointer(self):
        self.turn('user', '앞선 질문')
        result, _ = self.execute_question(self.turn('user', '세션 시작'))
        self.assertTrue(result['saved'], result)
        question = self.turn('user', '경쟁 질문')
        result, calls = self.execute_question(question,
            preview=lambda cancel: self.turn('assistant', '다른 기기의 답변', question))
        self.assertIsNotNone(calls[0][0])
        self.assertEqual(result['error']['code'], 'conflict')
        self.assertIs(result['saved'], False)
        result, calls = self.execute_question(self.turn('user', '후속 질문'))
        self.assertTrue(result['saved'], result)
        self.assertIsNone(calls[0][0])
        self.assertIn('다른 기기의 답변', calls[0][1])

    def test_saved_answer_out_of_turn_does_not_publish_a_session(self):
        self.turn('user', '앞선 질문')
        question = self.turn('user', '답변할 질문')
        self.turn('user', '그 사이에 추가된 질문')
        result, _ = self.execute_question(question)
        self.assertTrue(result['saved'], result)
        name = pointer_name(self.conversation['record']['id'], 'claude')
        self.assertFalse((self.root / 'sessions' / 'pointers' / name).exists())

    def test_unconfirmed_answer_cannot_resume_even_if_storage_succeeded(self):
        self.turn('user', '앞선 질문')
        result, _ = self.execute_question(self.turn('user', '세션 시작'))
        self.assertTrue(result['saved'], result)
        result, calls = self.execute_question(self.turn('user', '저장 확인 불가'), lost_receipt=True)
        self.assertIsNotNone(calls[0][0])
        self.assertEqual(result['status'], 'unconfirmed')
        self.assertIsNone(result['saved'])
        self.assertEqual(self.conversation['record']['events'][-1]['id'], result['request_id'])
        name = pointer_name(self.conversation['record']['id'], 'claude')
        self.assertFalse((self.root / 'sessions' / 'pointers' / name).exists())

    def test_empty_selection_is_rejected_unless_explicitly_allowed(self):
        with self.assertRaises(ValueError):
            prepare_question(self.wiki, ACTOR, documents=[], required_documents=[], claims=[], source_refs=[])
        basis = prepare_question(self.wiki, ACTOR, documents=[], required_documents=[], claims=[], source_refs=[],
                                 allow_empty=True)
        self.assertTrue(basis['can_prepare']); self.assertTrue(basis['complete'])
        self.assertEqual((basis['documents'], basis['originals'], basis['skipped']), ([], [], []))
        self.assertEqual(basis['scope']['empty_selection'], 'no_matching_documents')
        # 문서를 고른 요청은 allow_empty와 무관하며 근거 묶음의 모양도 그대로다.
        chosen = prepare_question(self.wiki, ACTOR, documents=['a.md'], required_documents=[], claims=[], source_refs=[],
                                  allow_empty=True)
        self.assertNotIn('empty_selection', chosen['scope'])
        self.assertEqual(chosen['snapshot_revision'], self.basis['snapshot_revision'])

    def test_request_body_keeps_the_old_shape_unless_allow_empty_is_set(self):
        from core.api.v1.knowledge.schemas import QuestionContextRequest
        self.assertNotIn('allow_empty', QuestionContextRequest(documents=['a.md']).model_dump())
        self.assertEqual(QuestionContextRequest(allow_empty=True).model_dump(exclude={'profile'})['allow_empty'], True)

    def test_question_without_matching_documents_runs_with_no_citable_reference(self):
        self.basis = prepare_question(self.wiki, ACTOR, documents=[], required_documents=[], claims=[], source_refs=[],
                                      allow_empty=True)
        question = self.turn('user', '위키에 없는 내용을 묻는다.')
        made = self.create(question)
        handoff = self.runs._input(made['record'])
        self.assertEqual(handoff['output']['citation_references'], [])
        self.assertEqual(question_answer_schema(handoff)['properties']['citations']['maxItems'], 0)
        self.assertEqual(handoff['basis']['documents'], [])
        self.assertIn('위키에 없는 내용을 묻는다.', assemble_question(handoff, made['record']))

    def test_prefix_is_frozen_and_later_turns_are_not_injected(self):
        first=self.turn('user','내 비교 대상은 A다.')
        self.turn('assistant','A의 속성을 비교하겠습니다.',first)
        follow=self.turn('user','그 대상은 무엇을 사용하는가?')
        made=self.create(follow)
        handoff=self.runs._input(made['record'])
        self.assertEqual(handoff['contract_version'],'personal-question-v3')
        self.assertEqual([t['role'] for t in handoff['conversation_context']['turns']],['user','assistant'])
        self.assertEqual(handoff['conversation_context']['purpose'],'dialogue_context_only')
        prompt=assemble_question(handoff,made['record'])
        self.assertIn('내 비교 대상은 A다.',prompt)
        self.assertNotIn('"basis":',str(handoff['conversation_context']))
        self.turn('user','나중에 다른 질문')
        current=self.runs.read(made['record']['id'])
        self.assertEqual(self.runs._input(current['record']),handoff)
        self.assertNotIn('나중에 다른 질문',assemble_question(handoff,current['record']))
        self.assertTrue(question_answer_schema(handoff))

    def test_context_tamper_is_rejected_and_old_contract_is_unchanged(self):
        self.turn('user','처음 질문')
        made=self.create(self.turn('user','이어서 질문'))
        handoff=self.runs._input(made['record'])
        changed=deepcopy(handoff)
        changed['conversation_context']['turns'][0]['content']='tampered'
        with self.assertRaises(AnalysisClientError): assemble_question(changed,made['record'])
        legacy=deepcopy(made['record'])
        legacy['data'].pop('conversation_context')
        legacy['data']['input_contract_version']='personal-question-v2'
        previous=self.runs._input(legacy)
        self.assertNotIn('conversation_context',previous)
        self.assertEqual(previous['input_sha256'],canonical_json_hash({k:v for k,v in previous.items() if k!='input_sha256'}))
        self.assertTrue(assemble_question(previous,legacy))

    def test_stale_conversation_and_other_owner_are_rejected(self):
        first=self.turn('user','처음 질문')
        revision=self.conversation['revision']
        self.turn('user','새 질문')
        with self.assertRaises(PersonalConflictError): self.create(first,revision)
        made=self.create(first)
        other=QuestionRunStore(SimpleNamespace(store=self.wiki,**{**ACTOR,'user_id':'bob'}))
        with self.assertRaises(FileNotFoundError): other.read(made['record']['id'])


if __name__ == '__main__':
    unittest.main()
