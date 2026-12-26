"""Isolated synthetic approval/concurrency/storage contracts; no user documents."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext
from copy import deepcopy
from datetime import timedelta
from io import BytesIO
import json
import os
from unittest.mock import patch
from uuid import uuid4
import unittest

from core.api.v1.analysis_plans.schemas import CreateConversion
from core.api.v1.notifications.schemas import Approve, Claim, CreateWorkflow, Execution, PageDecisions, ReadFlags, Dismiss, ReportedEvent
from core.common.json_codec import canonical_json_hash
from core.modules.analysis_jobs.contracts import JobConflictError, JobValidationError
from core.modules.analysis_jobs.store import JobStore
from core.modules.analysis_plans.store import PlanStore
from core.modules.analysis_plans.contracts import PlanCommand
from core.modules.notifications.store import LOW, NotificationStore, identity, review_pages
from core.tests.poc_analysis.test_registration import RegistrationTest


class NotificationTest(unittest.TestCase):
    setUp = RegistrationTest.setUp
    auth = RegistrationTest.auth
    new = RegistrationTest.new
    query = RegistrationTest.query
    claim = RegistrationTest.claim
    prepare = RegistrationTest.prepare
    save_markdown = RegistrationTest.save_markdown
    graph_args = RegistrationTest.graph_args

    def service(self, actor=None):
        return NotificationStore(self.store, actor or self.actor, rulesets=self.rules)

    def conversion(self):
        staged = self.sources.stage(BytesIO(b'%PDF-1.4\n% synthetic approval fixture\n%%EOF\n'),
                                    kind='file', title='PDF', format='pdf', filename='fixture.pdf')
        registered = self.sources.commit(staged, **self.scope, request_id=uuid4().hex, authorize=self.auth)
        catalog = self.sources.get_source(registered['receipt']['source_id'])
        original = catalog['versions'][-1]
        self.source = {key: original[key] for key in ('source_id', 'source_version', 'source_sha256')}
        self.source['registration_revision'] = catalog['registration_revision']
        self.conversion_body = CreateConversion(request_id=uuid4().hex, source_ref=self.source, method='ocr', complete=False,
            unread_ranges=[f'page 1: {LOW}', f'page 2: {LOW}'], warnings=[LOW], units=[
                dict(unit_id='page1', location=dict(kind='pages', start=1, end=1), content='Synthetic retained text one.'),
                dict(unit_id='page2', location=dict(kind='pages', start=2, end=2), content='Synthetic retained text two.')])
        command = self.conversion_body.model_dump(exclude={"profile"})
        before = deepcopy(command)
        result = PlanStore(self.store, self.actor, rulesets=self.rules).conversion(command, self.auth)
        self.assertEqual(command, before)
        self.reference = dict(conversion_id=result['manifest']['id'], conversion_revision=result['revision'])
        self.workflow_id = result['manifest']['id']
        self.request.update(source_ref=self.source, conversion_ref=self.reference)
        return result

    def detail(self):
        return self.service().detail(self.workflow_id)['workflow']

    def test_conversion_command_and_stored_report_are_isolated_from_returned_manifest(self):
        self.conversion()
        command = self.conversion_body.model_dump(exclude={"profile"})
        command['request_id'] = uuid4().hex
        before = deepcopy(command)
        plans = PlanStore(self.store, self.actor, rulesets=self.rules)
        result = plans.conversion(body=command, authorize=self.auth)
        stored = deepcopy(result['manifest'])
        result['manifest']['warnings'].append('caller-only change')
        result['manifest']['units'][0]['location']['start'] = 999
        self.assertEqual(command, before)
        self.assertEqual(plans.read('conversions', stored['id'])['manifest'], stored)
        replay = plans.conversion(command, self.auth)
        self.assertTrue(replay['replayed'])
        self.assertEqual(replay['revision'], result['revision'])

    def test_plain_plan_command_preserves_nullable_fields_and_detaches_result(self):
        self.conversion()
        plans = PlanStore(self.store, self.actor, rulesets=self.rules)
        conversion = self.conversion_body.model_dump(exclude={"profile"})
        conversion.update(request_id=uuid4().hex, complete=True, unread_ranges=[], warnings=[])
        converted = plans.conversion(conversion, self.auth)
        command: PlanCommand = dict(request_id=uuid4().hex, source_ref=deepcopy(self.source),
            wiki_ref=None, conversion_ref=dict(conversion_id=converted['manifest']['id'],
                conversion_revision=converted['revision']), locations=[], context_documents=[],
            outputs=[dict(document='command-plan.md', title='Synthetic plan', purpose='Contract isolation',
                          locations=[], outputs=['wiki', 'ontology'])])
        before = deepcopy(command)
        result = plans.create(body=command, authorize=self.auth)
        result['manifest']['plan']['outputs'][0]['title'] = 'caller-only change'
        self.assertEqual(command, before)
        stored = plans.read('plans', result['manifest']['id'])
        self.assertEqual(stored['manifest']['plan'], before)
        replay = plans.create(command, self.auth)
        self.assertTrue(replay['replayed'])
        self.assertEqual(replay['revision'], result['revision'])

    def mutate(self, operation, model, **kwargs):
        body = model(request_id=uuid4().hex, expected_revision=self.detail()['revision'], **kwargs)
        return self.service().mutate(self.workflow_id, operation, body, self.auth)['workflow']

    def approve(self):
        self.mutate('pages', PageDecisions, decisions=[dict(page=p, state='usable') for p in (1, 2)])
        return self.mutate('approve', Approve, device_id='1' * 32, device_name='Approval PC', target_document='pump.md')

    def grant(self):
        return self.mutate('claim', Claim, device_id='2' * 32, device_name='Execution PC')

    def link(self, workflow):
        self.request['request_id'] = workflow['resume_request_id']
        registered = self.jobs.create_registration(**self.request)
        self.job_id = registered['job_id']
        linked = self.service().mutate(self.workflow_id, 'execution', Execution(request_id=uuid4().hex,
            expected_revision=workflow['revision'], claim_id=workflow['execution']['claim_id'], job_id=self.job_id), self.auth)['workflow']
        return linked

    def test_read_page_hold_final_approval_and_exactly_one_executor(self):
        original = self.conversion()
        notices = self.service().list()
        self.assertEqual((notices['unread_count'], notices['approval_count']), (1, 1))
        self.service().read_flags(ReadFlags(notification_ids=[notices['items'][0]['notification_id']], read=True), self.auth)
        self.assertEqual(self.detail()['state'], 'review')
        with self.assertRaises(JobConflictError):
            self.jobs.create_registration(**self.request)
        self.mutate('pages', PageDecisions, decisions=[dict(page=1, state='held'), dict(page=2, state='usable')])
        with self.assertRaises(JobConflictError):
            self.mutate('approve', Approve, device_id='1' * 32, device_name='A', target_document='pump.md')
        approved = self.approve()
        self.assertEqual(self.service().list()['approval_count'], 0)
        with self.assertRaises(JobConflictError):
            self.jobs.create_registration(**self.request)  # must share stable resume ID
        granted = self.grant()
        linked = self.link(granted)
        job = self.jobs.query(self.job_id, **self.scope)
        args = dict(**self.scope, expected_job_revision=job['job_revision'], authorize=self.auth)
        with self.assertRaises(JobConflictError):
            self.jobs.claim(self.job_id, **args)
        with self.assertRaises(JobConflictError):
            self.jobs.claim(self.job_id, **args, execution_claim_id='f' * 32)
        claimed = self.jobs.claim(self.job_id, **args, execution_claim_id=linked['execution']['claim_id'])
        self.assertIsNotNone(claimed['run_id'])
        with self.assertRaises(JobConflictError) as replay:
            self.jobs.claim(self.job_id, **args, execution_claim_id=linked['execution']['claim_id'])
        self.assertEqual(replay.exception.code, 'execution_claim_consumed')
        preserved = PlanStore(self.store, self.actor).read('conversions', self.workflow_id)
        self.assertEqual(preserved['manifest'], original['manifest'])
        self.assertEqual(preserved['components'], original['components'])
        self.assertFalse(preserved['manifest']['complete'])
        self.assertNotEqual(approved['approval']['device_id'], self.detail()['execution']['device_id'])

    def test_two_pc_cas_approval_and_grant(self):
        self.conversion()
        self.mutate('pages', PageDecisions, decisions=[dict(page=p, state='usable') for p in (1, 2)])
        def compete(operation, model, extra):
            revision = self.detail()['revision']
            def submit(index):
                try:
                    return self.service().mutate(self.workflow_id, operation, model(request_id=uuid4().hex,
                        expected_revision=revision, device_id=str(index + 1) * 32, device_name=f'PC{index}', **extra), self.auth)
                except JobConflictError as error:
                    return error.code
            with ThreadPoolExecutor(max_workers=2) as workers:
                results = list(workers.map(submit, (0, 1)))
            self.assertEqual(sum(isinstance(result, dict) for result in results), 1)
        compete('approve', Approve, dict(target_document='pump.md'))
        compete('claim', Claim, {})

    def test_dismiss_preserves_source_workflow_and_event_and_survives_restart(self):
        original = self.conversion()
        service = self.service()
        before = service.detail(self.workflow_id)
        initial = service.list()
        notification = initial['items'][0]
        body = Dismiss(notification_ids=[notification['notification_id']])
        self.assertEqual(service.dismiss(body, self.auth), dict(updated=1))
        self.assertEqual(self.service().dismiss(body, self.auth), dict(updated=0))
        delta = self.service().list(after_change_seq=initial['latest_change_sequence'])
        self.assertEqual(delta['items'], [])
        self.assertTrue(delta['refresh_required'])
        self.assertFalse(self.service().list(after_change_seq=delta['latest_change_sequence'])['refresh_required'])
        self.assertFalse(self.service().list()['refresh_required'])
        for filter in ('all', 'unread', 'approval'):
            result = self.service().list(filter=filter)
            self.assertEqual(result['items'], [])
            self.assertEqual((result['total_count'], result['unread_count'], result['approval_count']), (0, 0, 0))
            self.assertEqual(result['latest_sequence'], notification['sequence'])
        self.assertEqual(service.detail(self.workflow_id), before)
        preserved = PlanStore(self.store, self.actor).read('conversions', self.workflow_id)
        self.assertEqual(preserved['manifest'], original['manifest'])
        self.assertEqual(preserved['components'], original['components'])
        with service.database() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM notifications').fetchone()[0], 1)
        # A later event is a new inbox item, not suppressed by a dismissed request.
        with service.database() as db:
            service._event(db, before['workflow'], 'failed', uuid4().hex, notify=True)
        self.assertEqual(len(service.list()['items']), 1)

    def test_read_notifications_are_tidied_after_seven_days_except_waiting_checks(self):
        from datetime import datetime, timedelta, timezone
        self.conversion()
        service = self.service()
        workflow = service.detail(self.workflow_id)['workflow']
        with service.database() as db:
            service._event(db, workflow, 'failed', uuid4().hex, notify=True)
        items = service.list()['items']
        self.assertEqual(len(items), 2)
        unread = next(item for item in items if item['kind'] != 'approval_required')
        start = datetime.now(timezone.utc)
        reader = NotificationStore(self.store, self.actor, rulesets=self.rules, clock=lambda: start)
        reader.read_flags(ReadFlags(notification_ids=[item['notification_id'] for item in items], read=True), self.auth)
        soon = NotificationStore(self.store, self.actor, rulesets=self.rules, clock=lambda: start + timedelta(days=6))
        self.assertEqual(len(soon.list()['items']), 2)
        later = NotificationStore(self.store, self.actor, rulesets=self.rules, clock=lambda: start + timedelta(days=8))
        before = later.list(filter='all')
        # 읽은 지 7일 지난 알림은 빠지고, 아직 내용 확인을 기다리는 등록 알림은 남는다.
        self.assertEqual([item['kind'] for item in before['items']], ['approval_required'])
        self.assertNotIn(unread['notification_id'], [item['notification_id'] for item in before['items']])
        self.assertEqual(later.list()['total_count'], 1)
        with later.database() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM notifications').fetchone()[0], 2)
        # 다른 사람의 알림 상자는 건드리지 않는다.
        with later.database() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM notification_dismissals WHERE user_id<>?',
                                        (self.actor['user_id'],)).fetchone()[0], 0)

    def test_dismiss_is_scoped_and_atomic_on_failure(self):
        self.conversion()
        service = self.service()
        notification = service.list()['items'][0]
        body = Dismiss(notification_ids=[notification['notification_id']])
        for actor in (dict(self.actor, user_id='bob'), dict(self.actor, profile_id='other'), dict(self.actor, tenant='other')):
            self.assertEqual(self.service(actor).dismiss(body, lambda: actor), dict(updated=0))
        def denied():
            raise PermissionError('access revoked')
        with self.assertRaises(PermissionError):
            service.dismiss(body, denied)
        with patch.object(service, '_changed', side_effect=OSError('simulated write failure')):
            with self.assertRaises(OSError):
                service.dismiss(body, self.auth)
        self.assertEqual(service.list()['items'], [notification])
        with ThreadPoolExecutor(max_workers=2) as workers:
            results = list(workers.map(lambda _: self.service().dismiss(body, self.auth), (0, 1)))
        self.assertEqual(sum(result['updated'] for result in results), 1)

    def test_failed_notification_write_preserves_conversion_and_reconciles_once(self):
        with patch.object(NotificationStore, 'database', side_effect=OSError('simulated notification disk error')):
            converted = self.conversion()
        original = PlanStore(self.store, self.actor).read('conversions', self.workflow_id)
        self.assertEqual(original['revision'], converted['revision'])
        notices = self.service().list()
        self.assertEqual(len(notices['items']), 1)
        self.assertEqual(len(self.service().list()['items']), 1)
        directory = self.service().root / 'outbox' / identity(*self.service().scope)
        self.assertEqual(list(directory.iterdir()), [])

    def test_large_outbox_delivers_oldest_hundred_and_keeps_draining(self):
        with patch.object(NotificationStore, 'deliver_locked', return_value=False):
            self.conversion()
        service = self.service()
        pending = service.pending_path('conversion', self.workflow_id)
        os.utime(pending, (1, 1))
        job_id = uuid4().hex
        for number in range(10001):
            event_id = f'{number:032x}'
            path = service.pending_path('job', job_id, event_id)
            path.write_text(json.dumps(dict(actor=self.actor, kind='job', identifier=job_id, event_id=event_id)))
        self.assertEqual(service.list()['approval_count'], 1)
        self.assertFalse(pending.exists())
        self.assertEqual(len(list(pending.parent.iterdir())), 9902)
        self.assertEqual(self.detail()['state'], 'review')
        self.assertEqual(len(list(pending.parent.iterdir())), 9802)

    def test_client_failure_before_delivery_keeps_report_and_recovers_review_once(self):
        with patch.object(NotificationStore, 'database', side_effect=OSError('알림 저장 실패')):
            self.conversion()
        service = self.service()
        failure = ReportedEvent(request_id=uuid4().hex, source_ref=self.source, conversion_ref=self.reference,
            title='변환 실패', kind='failed', device_id='1' * 32, device_name='A')
        service.reported_event(failure, self.auth)
        self.assertEqual(service.list()['approval_count'], 1)
        self.assertFalse(service.pending_path('conversion', self.workflow_id).exists())
        self.assertTrue(service.reported_event(failure, self.auth)['replayed'])
        detail = service.detail(self.workflow_id)
        self.assertEqual([(event['kind'], event['origin']) for event in detail['events']],
                         [('failed', 'client_reported'), ('approval_required', 'server')])
        self.assertEqual([page['page'] for page in detail['workflow']['pages']], [1, 2])
        self.assertEqual(self.approve()['state'], 'approved')
        self.assertEqual(service.list()['total_count'], 2)

    def test_settled_report_only_workflow_recovers_without_pending_delivery(self):
        # 구버전에서 전달을 완료로 처리하고 실패 신고만 남긴 상태를 재현한다.
        with patch.object(NotificationStore, 'ensure_locked'):
            self.conversion()
        service = self.service()
        self.assertFalse(service.pending_path('conversion', self.workflow_id).exists())
        service.reported_event(ReportedEvent(request_id=uuid4().hex, source_ref=self.source,
            conversion_ref=self.reference, title='중단', kind='stopped', device_id='1' * 32, device_name='A'), self.auth)
        self.assertEqual(service.list(filter='approval')['approval_count'], 1)
        self.assertEqual(self.detail()['state'], 'review')
        self.assertEqual(service.list()['total_count'], 2)

    def test_explicit_review_of_report_only_workflow_is_atomic(self):
        with patch('core.modules.notifications.store.review_targets', return_value=[]):
            self.conversion()
        service = self.service()
        service.reported_event(ReportedEvent(request_id=uuid4().hex, source_ref=self.source,
            conversion_ref=self.reference, title='중단', kind='stopped', device_id='1' * 32, device_name='A'), self.auth)
        before = self.detail()
        body = CreateWorkflow(request_id=uuid4().hex, source_ref=self.source, conversion_ref=self.reference,
                              title='검토 문서', target_document='pump.md')
        with patch.object(service, '_event', side_effect=OSError('알림 저장 실패')):
            with self.assertRaises(OSError):
                service.create(body, self.auth)
        self.assertEqual(self.detail(), before)
        self.assertEqual(service.create(body, self.auth)['workflow']['state'], 'review')
        self.assertTrue(service.create(body, self.auth)['replayed'])
        self.assertEqual(service.list()['approval_count'], 1)

    def test_failed_approval_transaction_keeps_draft_and_history(self):
        self.conversion()
        before = self.detail()
        with patch.object(NotificationStore, '_event', side_effect=OSError('simulated transaction write failure')):
            with self.assertRaises(OSError):
                self.mutate('pages', PageDecisions, decisions=[dict(page=1, state='usable')])
        self.assertEqual(self.detail(), before)

    def test_current_access_profile_user_and_stale_report(self):
        self.conversion()
        for actor in (dict(self.actor, user_id='bob'), dict(self.actor, profile_id='other'), dict(self.actor, tenant='other')):
            self.assertEqual(self.service(actor).list()['items'], [])
            with self.assertRaises(FileNotFoundError):
                self.service(actor).detail(self.workflow_id)
        self.actor['access_revision'] = 'c' * 64
        with self.assertRaises(JobConflictError) as stale:
            self.mutate('pages', PageDecisions, decisions=[dict(page=1, state='usable')])
        self.assertEqual(stale.exception.code, 'access_basis_changed')
        with self.assertRaises(Exception):
            self.service().create(CreateWorkflow(request_id=uuid4().hex, source_ref=self.source,
                conversion_ref=dict(self.reference, conversion_revision='d' * 64), title='PDF'), self.auth)

    def test_mutation_replay_conflict_and_restart(self):
        self.conversion()
        body = PageDecisions(request_id=uuid4().hex, expected_revision=self.detail()['revision'],
                             decisions=[dict(page=1, state='usable')])
        first = self.service().mutate(self.workflow_id, 'pages', body, self.auth)
        restarted = self.service().mutate(self.workflow_id, 'pages', body, self.auth)
        self.assertEqual(first['workflow'], restarted['workflow'])
        self.assertTrue(restarted['replayed'])
        with self.assertRaises(JobConflictError):
            self.service().mutate(self.workflow_id, 'pages', body.model_copy(update={
                'decisions': PageDecisions(request_id=body.request_id, expected_revision=body.expected_revision,
                    decisions=[dict(page=2, state='held')]).decisions}), self.auth)

    def test_hard_errors_or_missing_text_are_not_approvable(self):
        report = self.conversion()
        manifest = deepcopy(report['manifest'])
        manifest['unread_ranges'].append('remaining source: conversion_checkpoint_read_failed')
        self.assertEqual(review_pages(manifest, report['components']), [])
        self.assertEqual(review_pages(report['manifest'], dict(report['components'], page1=' ')), [])

    def test_index_pagination_isolation_and_no_text_copy(self):
        self.conversion()
        service = self.service()
        with service.sources._coordination_lock():
            with service.database() as db:
                value = service._get(db, self.workflow_id)
                for index in range(150):
                    service._event(db, value, 'failed', identity('event', str(index)), notify=True)
                plan = db.execute('EXPLAIN QUERY PLAN SELECT * FROM notifications WHERE tenant=? AND user_id=? '
                    'AND profile=? AND sequence<? ORDER BY sequence DESC LIMIT 30', (*service.scope, 999999)).fetchall()
                self.assertTrue(any('notification_page' in row[3] for row in plan))
        first = service.list(limit=30)
        second = service.list(limit=30, cursor=first['next_cursor'])
        self.assertEqual(len(first['items']), 30)
        self.assertFalse({v['notification_id'] for v in first['items']} & {v['notification_id'] for v in second['items']})
        data = (service.root / 'notifications.sqlite3').read_bytes()
        self.assertNotIn(b'Synthetic retained text one', data)

    def test_txt_completion_and_failure_are_receipt_based(self):
        self.new(); self.claim()
        job = self.query()
        self.jobs.update(self.job_id, **self.scope, run_id=job['run_id'], expected_job_revision=job['job_revision'],
            reported_status='failed', message='fixture failure', authorize=self.auth)
        notices = self.service().list()['items']
        self.assertEqual([v['kind'] for v in notices], ['failed'])
        self.claim(reclaim=True); self.save_markdown()
        self.assertNotIn('completed', [v['kind'] for v in self.service().list()['items']])
        args, _ = self.graph_args()
        self.results.generate_ontology(self.job_id, **args)
        notices = self.service().list()['items']
        self.assertEqual([v['kind'] for v in notices], ['completed', 'failed'])
        self.assertIsNone(notices[0]['conversion_ref'])

    def test_detail_after_expiry_preserves_reported_terminal_status_and_read_flag(self):
        service = self.service()
        for status in ('failed', 'stopped'):
            with self.subTest(status=status):
                self.request['request_id'] = uuid4().hex
                self.new()
                job = self.claim()
                self.jobs.update(self.job_id, **self.scope, run_id=job['run_id'],
                    expected_job_revision=job['job_revision'], reported_status=status, authorize=self.auth)
                notices = service.list()['items']
                notice = notices[0]
                self.assertEqual(notice['kind'], status)
                service.read_flags(ReadFlags(notification_ids=[n['notification_id'] for n in notices], read=True), self.auth)
                later = NotificationStore(self.store, self.actor, rulesets=self.rules,
                                          clock=lambda: self.jobs._now() + timedelta(minutes=6))
                before = later.list()
                self.assertEqual(before['unread_count'], 0)
                self.assertEqual(later.detail(notice['workflow_id'])['workflow']['state'], status)
                self.assertEqual(later.list()['items'], before['items'])

    def test_client_failure_is_labeled_and_cannot_claim_completion(self):
        payload = ReportedEvent(request_id=uuid4().hex, source_ref=self.source, title='Local conversion stopped',
                                kind='stopped', device_id='1' * 32, device_name='A')
        self.service().reported_event(payload, self.auth)
        self.service().reported_event(payload, self.auth)
        notice = self.service().list()['items'][0]
        self.assertEqual(notice['origin'], 'client_reported')
        self.assertEqual(len(self.service().list()['items']), 1)

    def test_failure_receipt_survives_source_update(self):
        event = ReportedEvent(request_id=uuid4().hex, source_ref=self.source, title='등록 실패',
                              kind='failed', device_id='1' * 32, device_name='A')
        self.assertFalse(self.service().reported_event(event, self.auth)['replayed'])
        staged = self.sources.stage(BytesIO(b'Updated text.\n'), kind='text', title='Pump', format='txt')
        self.sources.commit(staged, **self.scope, request_id=uuid4().hex, source_id=self.source['source_id'],
            expected_registration_revision=self.source['registration_revision'], authorize=self.auth)

        self.assertTrue(self.service().reported_event(event, self.auth)['replayed'])
        for change, code in (({'title': '다른 신고'}, 'request_conflict'),
                             ({'request_id': uuid4().hex}, 'source_basis_changed')):
            with self.assertRaises(JobConflictError) as error:
                self.service().reported_event(event.model_copy(update=change), self.auth)
            self.assertEqual(error.exception.code, code)
        self.assertEqual(len(self.service().list()['items']), 1)

    def test_standalone_failure_reports_cannot_be_reclaimed(self):
        for kind in ('failed', 'stopped'):
            with self.subTest(kind=kind):
                event = ReportedEvent(request_id=uuid4().hex, source_ref=self.source, title='등록 중단',
                    kind=kind, device_id='1' * 32, device_name='A')
                self.service().reported_event(event, self.auth)
                self.workflow_id = identity('reported', event.request_id)
                before = self.detail()
                with self.assertRaises(JobConflictError) as error:
                    self.mutate('claim', Claim, reclaim=True, device_id='2' * 32, device_name='B')
                self.assertEqual(error.exception.code, 'approval_required')
                self.assertEqual(self.detail(), before)

    def complete_conversion(self):
        self.conversion()
        command = self.conversion_body.model_dump(exclude={'profile'})
        command.update(request_id=uuid4().hex, complete=True, unread_ranges=[], warnings=[])
        converted = PlanStore(self.store, self.actor, rulesets=self.rules).conversion(command, self.auth)
        return dict(conversion_id=converted['manifest']['id'], conversion_revision=converted['revision'])

    def test_independent_registrations_keep_separate_notifications_for_one_conversion(self):
        reference = self.complete_conversion()
        self.request.update(conversion_ref=reference, document='first.md', title='첫 문서')
        first = self.new()
        self.jobs.cancel(self.job_id, **self.scope, expected_job_revision=first['job_revision'], authorize=self.auth)
        service = self.service()
        notice = service.list()['items'][0]
        self.request.update(request_id=uuid4().hex, document='second.md', title='둘째 문서')
        second = self.new()
        self.assertEqual(service.list()['items'][0], notice)
        self.assertEqual(notice['state'], 'stopped')
        self.jobs.cancel(self.job_id, **self.scope, expected_job_revision=second['job_revision'], authorize=self.auth)
        for job, document, title in ((first, 'first.md', '첫 문서'), (second, 'second.md', '둘째 문서')):
            workflow = service.detail(identity('job', job['job_id']))['workflow']
            self.assertEqual(workflow['execution']['job_id'], job['job_id'])
            self.assertEqual((workflow['target_document'], workflow['title']), (document, title))
            self.assertEqual(workflow['conversion_ref'], reference)
        self.assertEqual([item['title'] for item in service.list()['items'] if item['kind'] == 'stopped'],
                         ['둘째 문서', '첫 문서'])

    def test_legacy_conversion_notification_keeps_its_link_and_identity(self):
        reference = self.complete_conversion()
        self.request.update(conversion_ref=reference)
        service = self.service()
        # 구버전은 독립 등록도 변환 ID로 저장했다.
        with patch.object(NotificationStore, 'sync_job_locked'):
            first = self.new()
        with service.database() as db:
            legacy = service._new(reference['conversion_id'], self.source, reference, 'Pump', [], 'pump.md')
            legacy['execution'] = dict(job_id=first['job_id'])
            service._put(db, legacy)
        self.jobs.cancel(self.job_id, **self.scope, expected_job_revision=first['job_revision'], authorize=self.auth)
        notice = service.list()['items'][0]
        self.assertEqual(notice['workflow_id'], reference['conversion_id'])
        self.request.update(request_id=uuid4().hex, document='second.md', title='둘째 문서')
        self.new()
        saved = service.detail(notice['workflow_id'])['workflow']
        self.assertEqual(saved['execution']['job_id'], first['job_id'])
        self.assertEqual(service.list()['items'][0], notice)

    def test_failure_diagnostics_preserve_legacy_receipts_and_survive_new_reader(self):
        """진단 없는 옛 요청 지문을 유지하고 새 사건의 안전한 코드만 다른 기기에서 읽는다."""
        payload = ReportedEvent(request_id=uuid4().hex, source_ref=self.source, title='Conversion failed',
                                kind='failed', device_id='1' * 32, device_name='A')
        service = self.service()
        service.reported_event(payload, self.auth)
        with service.database() as db:
            digest = db.execute('SELECT payload_hash FROM requests WHERE request_id=?',
                                (payload.request_id,)).fetchone()['payload_hash']
        self.assertEqual(digest, canonical_json_hash(payload.model_dump(exclude={'profile', 'diagnostic_codes'})))
        self.assertTrue(self.service().reported_event(payload, self.auth)['replayed'])
        with self.assertRaises(JobConflictError):
            self.service().reported_event(payload.model_copy(update={'diagnostic_codes': ['worker_failed']}), self.auth)
        codes = ['conversion_checkpoint_locked', 'worker_failed', 'future_converter_code']
        updated = payload.model_copy(update={'request_id': uuid4().hex, 'diagnostic_codes': codes})
        service.reported_event(updated, self.auth)
        workflow_id = identity('reported', updated.request_id)
        detail = self.service().detail(workflow_id)
        self.assertIsNone(detail['conversion'])
        self.assertEqual(detail['events'][-1]['details']['diagnostic_codes'], codes)
        self.assertEqual(detail['workflow']['state'], 'failed')
        self.assertTrue(self.service().reported_event(updated, self.auth)['replayed'])
        self.assertEqual(len(self.service().detail(workflow_id)['events']), 1)

    def test_resolved_approval_filter_and_independent_event_change_watermarks(self):
        self.conversion()
        before = self.service().list()
        self.approve()
        self.assertEqual(self.service().list(filter='approval')['items'], [])
        self.assertEqual(self.service().list()['items'][0]['state'], 'approved')
        self.assertEqual(self.service().list(after_seq=before['latest_sequence'])['items'], [])
        changed = self.service().list(after_change_seq=before['latest_change_sequence'])['items']
        self.assertEqual(len(changed), 1)
        self.assertEqual(changed[0]['sequence'], before['items'][0]['sequence'])

    def test_new_report_invalidates_old_approval_without_modifying_old_report(self):
        old = self.conversion()
        self.approve()
        fresh = self.conversion_body.model_copy(update={'request_id': uuid4().hex})
        PlanStore(self.store, self.actor, rulesets=self.rules).conversion(fresh.model_dump(exclude={"profile"}), self.auth)
        with self.assertRaises(JobConflictError) as stale:
            self.grant()
        self.assertEqual(stale.exception.code, 'conversion_basis_changed')
        self.assertEqual(PlanStore(self.store, self.actor).read('conversions', self.workflow_id)['manifest'], old['manifest'])

    def test_latest_publication_wins_with_equal_or_regressing_clock_and_delayed_delivery(self):
        for seconds, delayed in ((0, False), (-1, False), (-1, True)):
            with self.subTest(seconds=seconds, delayed=delayed):
                now = self.jobs._now()
                with patch.object(NotificationStore, 'now', return_value=now.isoformat()):
                    with patch.object(NotificationStore, 'deliver_locked', return_value=False) if delayed else nullcontext():
                        self.conversion()
                old_id = self.workflow_id
                fresh = self.conversion_body.model_copy(update={'request_id': uuid4().hex})
                with patch.object(NotificationStore, 'now', return_value=(now + timedelta(seconds=seconds)).isoformat()):
                    new = PlanStore(self.store, self.actor, rulesets=self.rules).conversion(
                        fresh.model_dump(exclude={'profile'}), self.auth)
                self.workflow_id = new['manifest']['id']
                listing = self.service().list(filter='approval')
                self.assertEqual([item['workflow_id'] for item in listing['items']], [self.workflow_id])
                self.assertEqual(self.service().detail(old_id)['workflow']['blocked_reason'], 'report_changed')
                self.assertEqual(self.approve()['state'], 'approved')

    def test_list_detects_interrupted_start_without_lease_before_detail(self):
        self.conversion(); self.approve()
        grant = self.link(self.grant())['execution']
        job = self.query()
        with patch.object(self.jobs, '_write', side_effect=OSError('실행권 기록 중단')):
            with self.assertRaises(OSError):
                self.jobs.claim(self.job_id, **self.scope, expected_job_revision=job['job_revision'],
                                authorize=self.auth, execution_claim_id=grant['claim_id'])
        self.assertEqual(self.query()['lease_status'], 'none')
        service = self.service()
        items = service.list()['items']
        self.assertEqual([(item['kind'], item['state']) for item in items],
                         [('stopped', 'stopped'), ('approval_required', 'stopped')])
        self.assertEqual(self.detail()['state'], 'stopped')
        self.assertEqual(service.list()['items'], items)

    def test_claim_write_failure_requires_explicit_reclaim_and_no_old_grant_reuse(self):
        self.conversion(); self.approve()
        granted = self.link(self.grant())
        old_claim = granted['execution']['claim_id']
        job = self.query()
        original_write = self.jobs._write
        def fail_lease(path, value):
            if path.parent.name == 'leases':
                raise OSError('simulated lease write interruption')
            return original_write(path, value)
        with patch.object(self.jobs, '_write', side_effect=fail_lease):
            with self.assertRaises(OSError):
                self.jobs.claim(self.job_id, **self.scope, expected_job_revision=job['job_revision'],
                                authorize=self.auth, execution_claim_id=old_claim)
        with self.assertRaises(JobConflictError):
            self.jobs.claim(self.job_id, **self.scope, expected_job_revision=job['job_revision'],
                            authorize=self.auth, execution_claim_id=old_claim)
        reclaimed = self.mutate('claim', Claim, reclaim=True, device_id='3' * 32, device_name='Recovery PC')
        self.assertNotEqual(reclaimed['execution']['claim_id'], old_claim)
        self.assertEqual(reclaimed['execution']['job_id'], self.job_id)
        execution = self.jobs.claim(self.job_id, **self.scope, expected_job_revision=job['job_revision'],
                         authorize=self.auth, execution_claim_id=reclaimed['execution']['claim_id'])
        self.assertEqual(execution['state'], 'claimed')

    def test_page_decision_history_keeps_actual_prior_decisions(self):
        self.conversion()
        self.mutate('pages', PageDecisions, decisions=[dict(page=1, state='held')])
        self.mutate('pages', PageDecisions, decisions=[dict(page=1, state='usable')])
        events = self.service().detail(self.workflow_id)['events']
        self.assertEqual([event['details']['decisions'][0]['state'] for event in events if event['kind'] == 'pages'],
                         ['held', 'usable'])


    def test_delayed_job_events_share_one_lease_expiry_time_and_identity(self):
        now = self.jobs._now()
        self.jobs.clock = lambda: now
        with patch.object(NotificationStore, 'database', side_effect=OSError('알림 전달 중단')):
            self.new()
            now += timedelta(hours=1)
            job = self.claim()
        now += timedelta(minutes=6)
        service = NotificationStore(self.store, self.actor, rulesets=self.rules, clock=self.jobs.clock)
        first = service.list()['items']
        for _ in range(2):
            service.detail(identity('job', self.job_id))
        self.assertEqual([(item['kind'], item['created_at']) for item in first],
                         [('stopped', job['lease_expires_at'])])
        self.assertEqual(service.list()['items'], first)

    def test_delayed_completion_uses_final_saved_receipt_time(self):
        now = self.jobs._now()
        self.jobs.clock = lambda: now
        service = NotificationStore(self.store, self.actor, rulesets=self.rules, clock=self.jobs.clock)
        with patch.object(NotificationStore, 'database', side_effect=OSError('알림 전달 중단')):
            self.new()
            now += timedelta(hours=1)
            job = self.claim()
            self.save_markdown()
            args, _ = self.graph_args()
            now += timedelta(seconds=30)
            saved = self.results.generate_ontology(self.job_id, **args)
        now += timedelta(seconds=15)
        os.utime(service.pending_path('job', self.job_id, job['events'][0]['event_id']), (1, 1))
        first = service.list()['items']
        for _ in range(2):
            service.detail(identity('job', self.job_id))
        self.assertEqual([(item['kind'], item['created_at']) for item in first],
                         [('completed', saved['receipt']['recorded_at'])])
        self.assertEqual(service.list()['items'], first)

    def test_saved_results_survive_notification_failure_and_deliver_once(self):
        self.new(); self.claim(); self.save_markdown()
        args, _ = self.graph_args()
        with patch.object(NotificationStore, 'database', side_effect=OSError('simulated delivery outage')):
            saved = self.results.generate_ontology(self.job_id, **args)
        self.assertTrue(saved['saved'])
        self.assertEqual(saved['state'], 'complete')
        revision = self.store.read('pump.md').revision
        self.assertEqual([n['kind'] for n in self.service().list()['items']], ['completed'])
        self.assertEqual([n['kind'] for n in self.service().list()['items']], ['completed'])
        self.assertEqual(self.store.read('pump.md').revision, revision)

    def test_two_process_claim_calls_consume_one_grant(self):
        self.conversion(); self.approve()
        linked = self.link(self.grant())
        revision = self.query()['job_revision']
        def start(_):
            try:
                return JobStore(self.store, rulesets=self.rules).claim(self.job_id, **self.scope,
                    expected_job_revision=revision, authorize=self.auth, execution_claim_id=linked['execution']['claim_id'])
            except JobConflictError as error:
                return error.code
        with ThreadPoolExecutor(max_workers=2) as workers:
            attempts = list(workers.map(start, (0, 1)))
        self.assertEqual(sum(isinstance(result, dict) for result in attempts), 1)
        self.assertIn('execution_claim_consumed', attempts)

    def test_existing_report_explicit_initialization_preserves_manifest(self):
        with patch('core.modules.notifications.store.review_targets', return_value=[]):
            original = self.conversion()
        self.assertNotIn('approval_workflow_id', original['manifest'])
        self.assertEqual(self.service().list()['items'], [])
        initialized = self.service().create(CreateWorkflow(request_id=uuid4().hex, source_ref=self.source,
            conversion_ref=self.reference, title='Old report', target_document='pump.md'), self.auth)
        self.assertGreaterEqual(initialized['workflow']['created_at'], original['manifest']['created_at'])
        events = self.service().detail(self.workflow_id)['events']
        self.assertEqual(events[0]['details']['initialization'], 'existing_report')
        self.assertEqual(PlanStore(self.store, self.actor).read('conversions', self.workflow_id)['manifest'], original['manifest'])

    def test_expiry_notification_is_observed_once_and_requires_explicit_new_grant(self):
        from datetime import timedelta
        self.conversion(); self.approve()
        linked = self.link(self.grant())
        self.jobs.claim(self.job_id, **self.scope, expected_job_revision=self.query()['job_revision'],
            authorize=self.auth, execution_claim_id=linked['execution']['claim_id'])
        later = self.jobs._now() + timedelta(minutes=6)
        service = NotificationStore(self.store, self.actor, rulesets=self.rules, clock=lambda: later)
        first = service.list()
        self.assertEqual([n['kind'] for n in first['items']], ['stopped', 'approval_required'])
        self.assertEqual(service.detail(self.workflow_id)['workflow']['state'], 'stopped')
        self.assertEqual(len(service.list()['items']), 2)
        self.assertEqual(self.query()['run_id'], self.detail()['execution']['run_id'])


    def test_new_report_delivery_failure_still_blocks_old_approval(self):
        self.conversion(); self.approve()
        fresh = self.conversion_body.model_copy(update={'request_id': uuid4().hex})
        with patch.object(NotificationStore, 'database', side_effect=OSError('simulated delivery outage')):
            PlanStore(self.store, self.actor, rulesets=self.rules).conversion(fresh.model_dump(exclude={"profile"}), self.auth)
        with patch.object(NotificationStore, 'reconcile_locked', return_value=None):
            with self.assertRaises(JobConflictError) as stale:
                self.grant()
        self.assertEqual(stale.exception.code, 'conversion_basis_changed')


    def publish_fresh(self, *, delivery=True, publication=True):
        fresh = self.conversion_body.model_copy(update={'request_id': uuid4().hex})
        plans = PlanStore(self.store, self.actor, rulesets=self.rules)
        outage = nullcontext() if delivery else patch.object(
            NotificationStore, 'database', side_effect=OSError('simulated delivery outage'))
        interrupted = nullcontext() if publication else patch(
            'core.modules.analysis_plans.store.inputs_files.publish', side_effect=OSError('simulated publication failure'))
        with outage, interrupted:
            return plans.conversion(fresh.model_dump(exclude={'profile'}), self.auth)['manifest']['id']

    def fail_publication(self):
        with self.assertRaisesRegex(OSError, 'simulated publication failure'):
            self.publish_fresh(publication=False)

    def test_failed_publications_do_not_hide_an_undelivered_newer_report(self):
        for failures in (1, 2):
            with self.subTest(failures=failures):
                self.conversion()
                self.link(self.grant_after_approval())
                newer = self.publish_fresh(delivery=False)
                for _ in range(failures):
                    self.fail_publication()
                with self.assertRaises(JobConflictError) as stale:
                    self.claim_with_grant()
                self.assertEqual(stale.exception.code, 'conversion_basis_changed')
                self.assertEqual(self.query()['state'], 'awaiting_cli')
                old = self.detail()
                self.assertEqual((old['state'], old['blocked_reason']), ('stopped', 'report_changed'))
                self.workflow_id = newer
                self.assertEqual(self.approve()['state'], 'approved')

    def test_failed_publication_alone_keeps_the_existing_approval(self):
        for legacy in (False, True):
            with self.subTest(legacy=legacy):
                self.conversion()
                if legacy:  # 0.10.0까지의 포인터에는 변환 ID만 있다.
                    service = self.service()
                    path = service._head_path(self.source)
                    path.write_text(json.dumps(dict(conversion_id=self.workflow_id)))
                self.link(self.grant_after_approval())
                self.fail_publication()
                self.fail_publication()
                self.service().list()
                self.assertEqual(self.claim_with_grant()['lease_status'], 'active')

    def test_legacy_unpublished_pointer_keeps_the_existing_approval(self):
        self.conversion()
        self.link(self.grant_after_approval())
        self.service()._head_path(self.source).write_text(json.dumps(dict(conversion_id='f' * 32)))
        self.fail_publication()
        self.assertEqual(self.claim_with_grant()['lease_status'], 'active')

    def grant_after_approval(self):
        self.approve()
        return self.grant()

    def claim_with_grant(self):
        job = self.query()
        claim_id = self.detail()['execution']['claim_id']
        with patch.object(NotificationStore, 'reconcile_locked', return_value=None):
            return self.jobs.claim(self.job_id, **self.scope, expected_job_revision=job['job_revision'],
                                   authorize=self.auth, execution_claim_id=claim_id)

    def test_new_report_settles_old_review_and_preserves_approval_history(self):
        original = self.conversion(); approved = self.approve()
        before = self.service().list()['latest_sequence']
        fresh = self.conversion_body.model_copy(update={'request_id': uuid4().hex})
        new = PlanStore(self.store, self.actor, rulesets=self.rules).conversion(fresh.model_dump(exclude={"profile"}), self.auth)
        listing = self.service().list(filter='approval')
        self.assertEqual(listing['approval_count'], 1)
        self.assertEqual([item['workflow_id'] for item in listing['items']], [new['manifest']['id']])
        old = self.service().detail(self.workflow_id)
        self.assertEqual(old['workflow']['state'], 'stopped')
        self.assertEqual(old['workflow']['blocked_reason'], 'report_changed')
        self.assertEqual(old['workflow']['approval'], approved['approval'])
        self.assertEqual(old['workflow']['pages'], approved['pages'])
        self.assertEqual(old['conversion']['manifest'], original['manifest'])
        obsolete = [event for event in old['events'] if event['kind'] == 'approval_obsolete']
        self.assertEqual(len(obsolete), 1)
        self.assertEqual(obsolete[0]['details']['blocked_reason'], 'report_changed')
        self.assertEqual([item['workflow_id'] for item in self.service().list(after_seq=before)['items']], [new['manifest']['id']])
        self.assertEqual(len([event for event in self.service().detail(self.workflow_id)['events']
                              if event['kind'] == 'approval_obsolete']), 1)

    def test_new_source_settles_review_without_touching_report_or_running_job(self):
        original = self.conversion()
        staged = self.sources.stage(BytesIO(b'%PDF-1.4\n% replacement fixture\n%%EOF\n'), kind='file',
                                    title='PDF revision', format='pdf', filename='fixture.pdf')
        self.sources.commit(staged, **self.scope, request_id=uuid4().hex, source_id=self.source['source_id'],
            expected_registration_revision=self.source['registration_revision'], authorize=self.auth)
        listing = self.service().list(filter='approval')
        self.assertEqual((listing['approval_count'], listing['items']), (0, []))
        old = self.service().detail(self.workflow_id)
        self.assertEqual((old['workflow']['state'], old['workflow']['blocked_reason']), ('stopped', 'source_changed'))
        self.assertEqual(old['conversion']['manifest'], original['manifest'])

    def test_delayed_obsolete_outbox_is_retained_settled_and_not_retried(self):
        with patch.object(NotificationStore, 'database', side_effect=OSError('simulated disconnected metadata')):
            original = self.conversion()
        old_id = self.workflow_id
        service = self.service()
        old_path = service.pending_path('conversion', old_id)
        original_pointer = json.loads(old_path.read_text())
        fresh = self.conversion_body.model_copy(update={'request_id': uuid4().hex})
        new = PlanStore(self.store, self.actor, rulesets=self.rules).conversion(fresh.model_dump(exclude={"profile"}), self.auth)
        first = service.list()
        self.assertEqual(first['approval_count'], 1)
        old_notice = next(item for item in first['items'] if item['workflow_id'] == old_id)
        self.assertEqual(old_notice['blocked_reason'], 'report_changed')
        archive = service.root / 'outbox_settled' / identity(*service.scope) / old_path.name
        settled = json.loads(archive.read_text())
        self.assertEqual(settled['outbox'], original_pointer)
        self.assertEqual((settled['delivery_state'], settled['blocked_reason']), ('obsolete', 'report_changed'))
        self.assertFalse(old_path.exists())
        before = archive.read_bytes()
        with patch.object(NotificationStore, '_deliver', side_effect=AssertionError('settled work was retried')):
            after = service.list(after_seq=first['latest_sequence'])
        self.assertEqual(after['items'], [])
        self.assertEqual(archive.read_bytes(), before)
        self.assertEqual(service.detail(old_id)['conversion']['manifest'], original['manifest'])
        self.assertEqual([item['workflow_id'] for item in service.list(filter='approval')['items']], [new['manifest']['id']])

    def test_expired_unlinked_claim_is_shared_stopped_and_another_pc_can_reclaim(self):
        from datetime import timedelta
        self.conversion(); self.approve()
        granted = self.grant()
        later = self.jobs._now() + timedelta(minutes=6)
        service = NotificationStore(self.store, self.actor, rulesets=self.rules, clock=lambda: later)
        stopped = service.detail(self.workflow_id)
        self.assertEqual(stopped['workflow']['state'], 'stopped')
        self.assertIsNone(stopped['workflow']['execution']['job_id'])
        self.assertEqual(len([event for event in stopped['events'] if event['kind'] == 'stopped']), 1)
        self.assertEqual(len([event for event in service.detail(self.workflow_id)['events'] if event['kind'] == 'stopped']), 1)
        body = Claim(request_id=uuid4().hex, expected_revision=stopped['workflow']['revision'], reclaim=True,
                     device_id='3' * 32, device_name='Another PC')
        new = service.mutate(self.workflow_id, 'claim', body, self.auth)['workflow']
        self.assertEqual((new['state'], new['execution']['device_id']), ('claimed', '3' * 32))
        self.assertNotEqual(new['execution']['claim_id'], granted['execution']['claim_id'])

    def test_new_report_does_not_retroactively_stop_running_approved_job(self):
        self.conversion(); self.approve(); linked = self.link(self.grant())
        claimed = self.jobs.claim(self.job_id, **self.scope, expected_job_revision=self.query()['job_revision'],
            authorize=self.auth, execution_claim_id=linked['execution']['claim_id'])
        fresh = self.conversion_body.model_copy(update={'request_id': uuid4().hex})
        PlanStore(self.store, self.actor, rulesets=self.rules).conversion(fresh.model_dump(exclude={"profile"}), self.auth)
        old = self.service().detail(self.workflow_id)['workflow']
        self.assertEqual(old['state'], 'running')
        self.assertNotIn('blocked_reason', old)
        self.assertEqual(self.query()['run_id'], claimed['run_id'])
        staged = self.sources.stage(BytesIO(b'%PDF-1.4\n% newer source fixture\n%%EOF\n'), kind='file',
                                    title='PDF replacement', format='pdf', filename='fixture.pdf')
        self.sources.commit(staged, **self.scope, request_id=uuid4().hex, source_id=self.source['source_id'],
            expected_registration_revision=self.source['registration_revision'], authorize=self.auth)
        self.assertEqual(self.service().detail(self.workflow_id)['workflow']['state'], 'running')
        self.assertEqual(self.query()['run_id'], claimed['run_id'])


    def test_delayed_source_changed_outbox_settles_without_repeated_delivery(self):
        with patch.object(NotificationStore, 'database', side_effect=OSError('simulated offline delivery')):
            original = self.conversion()
        service = self.service()
        pending = service.pending_path('conversion', self.workflow_id)
        pointer = pending.read_bytes()
        staged = self.sources.stage(BytesIO(b'%PDF-1.4\n% changed fixture\n%%EOF\n'), kind='file',
                                    title='PDF changed', format='pdf', filename='fixture.pdf')
        self.sources.commit(staged, **self.scope, request_id=uuid4().hex, source_id=self.source['source_id'],
            expected_registration_revision=self.source['registration_revision'], authorize=self.auth)
        listed = service.list()
        self.assertEqual(listed['approval_count'], 0)
        self.assertEqual(listed['items'][0]['blocked_reason'], 'source_changed')
        archive = service.root / 'outbox_settled' / identity(*service.scope) / pending.name
        record = json.loads(archive.read_text())
        self.assertEqual(record['outbox'], json.loads(pointer))
        self.assertEqual(record['blocked_reason'], 'source_changed')
        self.assertFalse(pending.exists())
        with patch.object(NotificationStore, '_deliver', side_effect=AssertionError('obsolete intent retried')):
            self.assertEqual(service.list(after_seq=listed['latest_sequence'])['items'], [])
        self.assertEqual(service.detail(self.workflow_id)['conversion']['manifest'], original['manifest'])


    def test_linked_cancellation_before_and_after_start_stops_once(self):
        for started in (False, True):
            with self.subTest(started=started):
                self.conversion(); self.approve()
                grant = self.link(self.grant())['execution']
                if started:
                    self.jobs.claim(self.job_id, **self.scope, expected_job_revision=self.query()['job_revision'],
                                    authorize=self.auth, execution_claim_id=grant['claim_id'])
                cancelled = self.jobs.cancel(self.job_id, **self.scope, expected_job_revision=self.query()['job_revision'],
                                             authorize=self.auth)
                notice = self.service().list()['items'][0]
                self.assertEqual((notice['kind'], notice['state']), ('stopped', 'stopped'))
                later = NotificationStore(self.store, self.actor, rulesets=self.rules,
                                          clock=lambda: self.jobs._now() + timedelta(minutes=6))
                detail = later.detail(self.workflow_id)
                self.assertEqual(detail['workflow']['execution']['consumed'], started)
                self.assertEqual([e['event_id'] for e in detail['events'] if e['kind'] == 'stopped'],
                                 [cancelled['events'][-1]['event_id']])

    def test_linked_unconsumed_grant_is_protected_until_expiry(self):
        from datetime import datetime, timedelta
        self.conversion(); self.approve(); linked = self.link(self.grant())
        grant = linked['execution']
        now = datetime.fromisoformat(grant['claimed_at']) + timedelta(minutes=5, seconds=-1)
        service = NotificationStore(self.store, self.actor, rulesets=self.rules, clock=lambda: now)
        body = Claim(request_id=uuid4().hex, expected_revision=linked['revision'], reclaim=True,
                     device_id='3' * 32, device_name='B')
        with self.assertRaises(JobConflictError) as error:
            service.mutate(self.workflow_id, 'claim', body, self.auth)
        self.assertEqual(error.exception.code, 'already_claimed')
        self.assertEqual(service.detail(self.workflow_id)['workflow'], linked)
        job = self.query()
        claimed = self.jobs.claim(self.job_id, **self.scope, expected_job_revision=job['job_revision'],
            authorize=self.auth, execution_claim_id=grant['claim_id'])
        self.assertEqual(claimed['state'], 'claimed')

    def test_expired_linked_claim_cannot_start_before_or_after_reconciliation(self):
        from datetime import datetime, timedelta
        self.conversion(); self.approve(); linked = self.link(self.grant())
        grant = linked['execution']
        expiry = datetime.fromisoformat(grant['claimed_at']) + timedelta(minutes=5)
        self.jobs.clock = lambda: expiry
        service = NotificationStore(self.store, self.actor, rulesets=self.rules, clock=self.jobs.clock)
        job = self.query()
        args = dict(**self.scope, expected_job_revision=job['job_revision'], authorize=self.auth)
        for reconciled in (False, True):
            if reconciled:
                self.assertEqual(service.detail(self.workflow_id)['workflow']['state'], 'stopped')
                # 서버 시계가 되돌아가도 이미 중단된 실행권은 다시 쓸 수 없다.
                self.jobs.clock = lambda: expiry - timedelta(seconds=1)
            with self.assertRaises(JobConflictError) as error:
                self.jobs.claim(self.job_id, **args, execution_claim_id=grant['claim_id'])
            self.assertEqual(error.exception.code, 'execution_claim_required')
            self.assertEqual(self.query()['job_revision'], job['job_revision'])
        self.jobs.clock = service.clock
        stopped = service.detail(self.workflow_id)['workflow']
        fresh = service.mutate(self.workflow_id, 'claim', Claim(request_id=uuid4().hex,
            expected_revision=stopped['revision'], reclaim=True, device_id='3' * 32, device_name='B'), self.auth)['workflow']
        claimed = self.jobs.claim(self.job_id, **args, execution_claim_id=fresh['execution']['claim_id'])
        self.assertEqual(claimed['state'], 'claimed')

    def test_grant_expiring_between_validation_and_consumption_cannot_start(self):
        from datetime import datetime, timedelta
        from core.modules.analysis_jobs import records
        self.conversion(); self.approve(); linked = self.link(self.grant())
        grant = linked['execution']
        now = datetime.fromisoformat(grant['claimed_at'])
        service = NotificationStore(self.store, self.actor, rulesets=self.rules, clock=lambda: now)
        with service.sources._coordination_lock():
            job = records.owned_state(self.jobs, self.job_id, **self.scope)
            service.consume_claim_locked(job, grant['claim_id'])
            now += timedelta(minutes=5)
            with self.assertRaises(JobConflictError) as error:
                service.consume_claim_locked(job, grant['claim_id'], uuid4().hex)
            self.assertEqual(error.exception.code, 'execution_claim_required')
        self.assertFalse(service.detail(self.workflow_id)['workflow']['execution']['consumed'])

    def test_expired_linked_but_unstarted_claim_is_also_recoverable(self):
        from datetime import timedelta
        self.conversion(); self.approve(); linked = self.link(self.grant())
        later = self.jobs._now() + timedelta(minutes=6)
        service = NotificationStore(self.store, self.actor, rulesets=self.rules, clock=lambda: later)
        stopped = service.detail(self.workflow_id)['workflow']
        self.assertEqual(stopped['state'], 'stopped')
        self.assertEqual(stopped['execution']['job_id'], self.job_id)
        reclaimed = service.mutate(self.workflow_id, 'claim', Claim(request_id=uuid4().hex,
            expected_revision=stopped['revision'], reclaim=True, device_id='3' * 32, device_name='Another PC'), self.auth)['workflow']
        self.assertEqual(reclaimed['execution']['job_id'], linked['execution']['job_id'])
        self.assertNotEqual(reclaimed['execution']['claim_id'], linked['execution']['claim_id'])


class NotificationAPITest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        from core.tests.poc_analysis.test_source_preview import SourcePreviewTests
        await SourcePreviewTests.asyncSetUp(self)
        self.base = f'/api/v1/tenants/{self.tenant}'
        source_ref = {key: self.source[key] for key in ('source_id', 'source_version', 'source_sha256')}
        source_ref['registration_revision'] = self.query['registration_revision']
        response = await self.http.post(self.base + '/analysis-conversions', json=dict(request_id=uuid4().hex,
            source_ref=source_ref, method='ocr', complete=False, unread_ranges=[f'page 1: {LOW}'], warnings=[LOW],
            units=[dict(unit_id='p1', location=dict(kind='pages', start=1, end=1), content='Synthetic page text')]))
        self.assertEqual(response.status_code, 201, response.text)
        self.workflow_id = response.json()['data']['manifest']['id']

    async def test_authenticated_route_read_flags_cas_and_strict_body(self):
        listed = await self.http.get(self.base + '/notifications', params={'limit': '30', 'after_seq': '0'})
        self.assertEqual(listed.status_code, 200, listed.text)
        data = listed.json()['data']
        item = data['items'][0]
        detail = await self.http.get(self.base + '/notification-workflows/' + self.workflow_id)
        workflow = detail.json()['data']['workflow']
        read = await self.http.post(self.base + '/notifications/read', json=dict(notification_ids=[item['notification_id']], read=True))
        self.assertEqual(read.status_code, 200, read.text)
        page = await self.http.post(self.base + '/notification-workflows/' + self.workflow_id + '/pages',
            json=dict(request_id=uuid4().hex, expected_revision=workflow['revision'], decisions=[dict(page=1, state='usable')]))
        self.assertEqual(page.status_code, 200, page.text)
        forged = await self.http.post(self.base + '/notification-workflows/' + self.workflow_id + '/approve',
            json=dict(request_id=uuid4().hex, expected_revision=page.json()['data']['workflow']['revision'],
                      device_id='1' * 32, device_name='A', target_document='test.md', user_id='someone-else'))
        self.assertEqual(forged.status_code, 422)
        denied = await self.http.get(self.base + '/notifications', headers={'Authorization': 'Bearer invalid'})
        self.assertEqual(denied.status_code, 401)

    async def test_failure_diagnostic_codes_round_trip_and_reject_raw_error_text(self):
        detail = await self.http.get(self.base + '/notification-workflows/' + self.workflow_id)
        source = detail.json()['data']['workflow']['source_ref']
        body = dict(request_id=uuid4().hex, source_ref=source, title='Synthetic local failure',
                    kind='failed', device_id='1' * 32, device_name='A',
                    diagnostic_codes=['conversion_worker_io_failed', 'worker_failed'])
        result = await self.http.post(self.base + '/notification-events', json=body)
        self.assertEqual(result.status_code, 200, result.text)
        recorded_id = identity('reported', body['request_id'])
        recorded = await self.http.get(self.base + '/notification-workflows/' + recorded_id)
        self.assertEqual(recorded.status_code, 200, recorded.text)
        self.assertEqual(recorded.json()['data']['events'][-1]['details']['diagnostic_codes'], body['diagnostic_codes'])
        for codes in [['/private/secret/path'], ['raw error\nmessage'], ['x' * 129], ['worker_failed'] * 101]:
            denied = await self.http.post(self.base + '/notification-events',
                json=dict(body, request_id=uuid4().hex, diagnostic_codes=codes))
            self.assertEqual(denied.status_code, 422, denied.text)

    async def test_dismiss_route_preserves_detail_and_rejects_foreign_actor(self):
        listed = await self.http.get(self.base + '/notifications')
        sequence = listed.json()['data']['latest_change_sequence']
        item = listed.json()['data']['items'][0]
        body = dict(notification_ids=[item['notification_id']])
        forged = await self.http.post(self.base + '/notifications/dismiss', json=dict(body, user_id='someone-else'))
        self.assertEqual(forged.status_code, 422)
        denied = await self.http.post(self.base + '/notifications/dismiss', json=body,
                                      headers={'Authorization': 'Bearer invalid'})
        self.assertEqual(denied.status_code, 401)
        result = await self.http.post(self.base + '/notifications/dismiss', json=body)
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(result.json()['data']['updated'], 1)
        delta = await self.http.get(self.base + '/notifications', params={'after_change_seq': sequence})
        self.assertEqual(delta.status_code, 200, delta.text)
        self.assertTrue(delta.json()['data']['refresh_required'])
        listed = await self.http.get(self.base + '/notifications')
        self.assertEqual(listed.json()['data']['items'], [])
        detail = await self.http.get(self.base + '/notification-workflows/' + self.workflow_id)
        self.assertEqual(detail.status_code, 200)
        self.assertEqual(detail.json()['data']['workflow']['state'], 'review')
