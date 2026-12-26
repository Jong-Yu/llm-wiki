"""실제 누락·빈 페이지·일반 단위·전체 입력의 불변 선택 계약. 모두 격리 합성 자료다."""
from hashlib import sha256
from uuid import uuid4
from io import BytesIO
import unittest
from unittest.mock import patch

from pydantic import ValidationError
from core.api.v1.analysis_plans.schemas import CreateConversion, CreatePlan
from core.common.json_codec import canonical_json_hash
from core.api.v1.notifications.schemas import Approve, ContentQuery, CreateWorkflow, PageCorrection, PageDecisions
from core.modules.analysis_jobs import records, registration
from core.modules.analysis_jobs.contracts import JobConflictError, JobValidationError
from core.modules.analysis_inputs.contracts import InputLimitError
from core.modules.analysis_results.contracts import ResultError
from core.modules.analysis_plans import corrections
from core.modules.analysis_plans.store import PlanStore
from core.modules.notifications.store import LOW
from core.tests.poc_analysis import test_page_corrections as previous
from core.tests.poc_analysis import test_registration as registration_cases


class RegistrationContentTests(unittest.TestCase):
    setUp = previous.PageCorrectionTests.setUp
    auth = previous.PageCorrectionTests.auth
    service = previous.PageCorrectionTests.service
    conversion = previous.PageCorrectionTests.conversion
    detail = previous.PageCorrectionTests.detail
    mutate = previous.PageCorrectionTests.mutate
    grant = previous.PageCorrectionTests.grant
    link = previous.PageCorrectionTests.link
    original_bytes = previous.PageCorrectionTests.original_bytes
    query = registration_cases.RegistrationTest.query
    prepare = registration_cases.RegistrationTest.prepare

    def report(self, *, units, unread, complete=False, method='ocr', pdf=True):
        if pdf:
            self.conversion()
        body = CreateConversion(request_id=uuid4().hex, source_ref=self.source, method=method,
            complete=complete, unread_ranges=unread, warnings=['Original diagnostic retained.'], units=units)
        result = PlanStore(self.store, self.actor, rulesets=self.rules).conversion(body.model_dump(exclude={"profile"}), self.auth)
        self.reference = dict(conversion_id=result['manifest']['id'], conversion_revision=result['revision'])
        self.workflow_id = result['manifest']['id']
        self.request.update(conversion_ref=self.reference)
        if complete:
            self.service().create(CreateWorkflow(request_id=uuid4().hex, source_ref=self.source,
                conversion_ref=self.reference, title='Normal content edit', target_document='pump.md'), self.auth)
        return result

    def correct(self, *, content, method='manual', **selected):
        body = PageCorrection(request_id=uuid4().hex, expected_revision=self.detail()['revision'],
                              content=content, method=method, **selected)
        return self.service().mutate(self.workflow_id, 'corrections', body, self.auth)

    def approve(self):
        pages = self.detail()['pages']
        for offset in range(0, len(pages), 100):
            self.mutate('pages', PageDecisions, decisions=[dict(**corrections.target(item), state='usable',
                **({'correction_ref': item['correction_ref']} if item.get('correction_ref') else {}))
                for item in pages[offset:offset + 100]])
        return self.mutate('approve', Approve, device_id='1' * 32, device_name='Content owner',
            target_document='pump.md', corrections_revision=self.detail()['corrections_revision'])

    def frozen(self):
        self.approve(); self.link(self.grant())
        job = records.owned_state(self.jobs, self.job_id, **self.scope)
        return registration.materialize(self.jobs, job, self.actor)

    @staticmethod
    def page(number, content):
        return dict(unit_id='page' + str(number), location=dict(kind='pages', start=number, end=number), content=content)

    def test_missing_page_requires_content_then_saves_with_separate_resolution(self):
        unread = ['page 2: no_text_detected_manual_review_required']
        original = self.report(units=[self.page(1, 'First page retained.')], unread=unread)
        before = self.original_bytes()
        with self.assertRaises(JobConflictError) as error:
            self.mutate('pages', PageDecisions, decisions=[dict(page=2, state='usable')])
        self.assertEqual(error.exception.code, 'content_input_required')
        self.correct(page=2, content='User supplied the second page.')
        markdown, report = self.frozen()
        self.assertLess(markdown.index('First page retained.'), markdown.index('User supplied'))
        self.assertFalse(report['complete'])
        self.assertEqual(report['unread_ranges'], unread)
        self.assertEqual(report['unit_count'], len(original['manifest']['units']))
        self.assertEqual(report['user_input_resolution'], dict(complete=True, resolved_ranges=unread, remaining_ranges=[]))
        self.assertEqual(len(report['effective_units']), 2)
        job = self.jobs.query(self.job_id, **self.scope)
        linked = self.detail()
        self.jobs.claim(self.job_id, **self.scope, expected_job_revision=job['job_revision'], authorize=self.auth,
                        execution_claim_id=linked['execution']['claim_id'])
        args, manifest, parts = registration_cases.RegistrationTest.prepare(self, 'prepare_wiki')
        self.assertTrue(manifest['completeness']['complete'])
        saved = self.results.write_wiki(self.job_id, **args, content=parts['data/registration.md'], expected_revision=None)
        self.assertTrue(saved['saved'])
        self.assertEqual(self.original_bytes(), before)

    def test_explicit_blank_page_is_distinct_from_empty_ocr(self):
        unread = ['page 2: ocr_no_text_detected_manual_review_required']
        self.report(units=[self.page(1, 'Text.'), self.page(2, '')], unread=unread)
        with self.assertRaises(ValidationError):
            self.correct(page=2, content='')
        with self.assertRaises(ValidationError):
            self.correct(page=2, method='blank', content='Not blank.')
        self.correct(page=2, method='blank', content='')
        markdown, report = self.frozen()
        self.assertIn('Text.', markdown)
        self.assertEqual(report['approved_corrections'][0]['method'], 'blank')
        self.assertTrue(report['user_input_resolution']['complete'])

    def test_missing_input_registration_completes_only_after_ontology_and_resumes_without_resaving_wiki(self):
        self.report(units=[self.page(1, 'Background retained.')],
            unread=['page 2: no_text_detected_manual_review_required'])
        before = self.original_bytes()
        self.correct(page=2, content=self.text)
        self.frozen()
        job = self.query()
        workflow = self.detail()
        self.jobs.claim(self.job_id, **self.scope, expected_job_revision=job['job_revision'], authorize=self.auth,
            execution_claim_id=workflow['execution']['claim_id'])
        args, manifest, parts = self.prepare('prepare_wiki')
        self.assertTrue(manifest['input_ready'])
        saved = self.results.write_wiki(self.job_id, **args, content=parts['data/registration.md'], expected_revision=None)
        self.assertTrue(saved['saved'])
        self.assertEqual(self.query()['result_summary']['status'], 'partial')
        self.assertNotEqual(self.detail()['state'], 'complete')
        wiki_revision = self.store.read('pump.md').revision
        graph_args, graph_manifest = registration_cases.RegistrationTest.graph_args(self)
        graph_args['submission']['entities'][0]['evidence'] = 'This evidence does not exist in the selected input.'
        with self.assertRaises(ResultError):
            self.results.generate_ontology(self.job_id, **graph_args)
        self.assertEqual(self.query()['result_summary']['status'], 'partial')
        graph_args, graph_manifest = registration_cases.RegistrationTest.graph_args(self)
        self.assertEqual(graph_manifest['previous_result']['source_revision'], wiki_revision)
        with patch.object(self.store, 'save', side_effect=AssertionError('The saved Wiki must not be written again.')):
            generated = self.results.generate_ontology(self.job_id, **graph_args)
        self.assertTrue(generated['saved'])
        self.assertEqual(generated['receipt']['source_revision'], wiki_revision)
        self.assertEqual(self.store.read('pump.md').revision, wiki_revision)
        self.assertEqual(self.query()['result_summary']['status'], 'complete')
        self.assertEqual(self.query()['result_summary']['saved_count'], 2)
        self.assertEqual(self.detail()['state'], 'complete')
        self.assertEqual(self.original_bytes(), before)

    def test_normal_page_can_be_edited_and_unchanged_pages_survive(self):
        self.report(units=[self.page(1, 'Low confidence text.'), self.page(2, 'Normal text.')],
                    unread=[f'page 1: {LOW}'])
        self.correct(page=2, content='Edited normal page.')
        self.assertEqual(len(self.detail()['pages']), 2)
        markdown, report = self.frozen()
        self.assertIn('Low confidence text.', markdown)
        self.assertIn('Edited normal page.', markdown)
        self.assertNotIn('Normal text.', markdown)
        self.assertFalse(report['complete'])

    def test_non_pdf_unit_edit_uses_original_location(self):
        self.report(pdf=False, method='verbatim', complete=True, unread=[], units=[
            dict(unit_id='lines1', location=dict(kind='lines', start=1, end=2), content=self.text)])
        self.correct(unit_id='lines1', content='Corrected text lines.')
        markdown, report = self.frozen()
        self.assertIn('Corrected text lines.', markdown)
        self.assertEqual(report['effective_units'][0]['location']['kind'], 'lines')
        self.assertEqual(report['approved_corrections'][0]['unit_id'], 'lines1')

    def slide_report(self, **changes):
        """실제 VOC와 같은 170단위·5쪽 경고를 합성 본문으로 재현한다."""
        from core.tests.poc_analysis.test_presentation_conversion import package
        staged = self.sources.stage(BytesIO(package()), kind='file', title='Synthetic PPT',
                                    format='pptx', filename='fixture.pptx')
        registered = self.sources.commit(staged, **self.scope, request_id=uuid4().hex, authorize=self.auth)
        catalog = self.sources.get_source(registered['receipt']['source_id'])
        original = catalog['versions'][-1]
        self.source = {key: original[key] for key in corrections.SOURCE_KEYS if key != 'registration_revision'}
        self.source['registration_revision'] = catalog['registration_revision']
        self.request.update(source_ref=self.source)
        values = dict(pdf=False, method='pptx_text', units=[
            dict(unit_id=f'slide-{number}', location=dict(kind='slides', start=number, end=number),
                 content=self.text if number == 1 else f'Synthetic slide {number}.')
            for number in range(1, 171)], unread=[f'slide {number}: {LOW}' for number in (121, 122, 124, 128, 136)])
        return self.report(**dict(values, **changes))

    def test_slide_confidence_review_reaches_registration_and_analysis_input(self):
        original = self.slide_report()
        before = self.original_bytes()
        pages = self.detail()['pages']
        self.assertEqual([item['unit_id'] for item in pages],
                         ['slide-121', 'slide-122', 'slide-124', 'slide-128', 'slide-136'])
        self.assertTrue(all(not item['input_required'] for item in pages))
        markdown, report = self.frozen()
        self.assertEqual(report['unit_count'], len(original['manifest']['units']))
        self.assertFalse(report['complete'])
        self.assertEqual(report['unread_ranges'], original['manifest']['unread_ranges'])
        self.jobs.claim(self.job_id, **self.scope, expected_job_revision=self.query()['job_revision'],
                        authorize=self.auth, execution_claim_id=self.detail()['execution']['claim_id'])
        args, manifest, parts = self.prepare('prepare_wiki')
        self.assertTrue(manifest['input_ready'])
        self.assertIn('Synthetic slide 170.', parts['data/registration.md'])
        saved = self.results.write_wiki(self.job_id, **args, content=parts['data/registration.md'], expected_revision=None)
        self.assertTrue(saved['saved'])
        graph_args, graph_manifest = registration_cases.RegistrationTest.graph_args(self)
        generated = self.results.generate_ontology(self.job_id, **graph_args)
        self.assertTrue(generated['saved'])
        self.assertEqual(self.query()['result_summary']['status'], 'complete')
        self.assertEqual(self.original_bytes(), before)

    def test_manual_slide_shape_heading_survives_registration_and_replay(self):
        text = '## 화면\n### 도형: 상자\n- 확인 절차\n```\n코드'
        shape = '## 화면\n### 도형: 상자\n- 확인 절차'
        self.slide_report(units=[dict(unit_id=f'slide-{n}', location=dict(kind='slides', start=n, end=n),
                                      content=shape if n == 2 else '원본') for n in (1, 2, 3)],
                          unread=[f'slide {n}: {LOW}' for n in (1, 2, 3)])
        self.correct(unit_id='slide-1', content=text)
        self.correct(unit_id='slide-2', content=shape)
        self.correct(unit_id='slide-3', content=shape, method='ocr',
                     warnings=['ai_image_recovery_candidate_manual_review_required'])
        markdown, report = self.frozen()
        self.assertIn(text + '\n```\n', markdown)
        self.assertEqual(markdown.count(shape), 2)
        self.assertIn('## 슬라이드 3 · 화면', markdown)
        self.assertEqual(report['wiki_cleanup']['version'], 6)
        self.jobs.claim(self.job_id, **self.scope, expected_job_revision=self.query()['job_revision'],
                        authorize=self.auth, execution_claim_id=self.detail()['execution']['claim_id'])
        args, _, parts = self.prepare('prepare_wiki')
        self.assertEqual(parts['data/registration.md'], markdown)
        self.results.write_wiki(self.job_id, **args, content=markdown, expected_revision=None)
        self.assertEqual(self.store.read('pump.md').content, markdown)

    def test_slide_correction_resolves_only_its_original_range(self):
        original = self.slide_report()
        before = self.original_bytes()
        self.correct(unit_id='slide-122', content='Corrected synthetic slide.')
        markdown, report = self.frozen()
        self.assertIn('Corrected synthetic slide.', markdown)
        self.assertEqual(report['user_input_resolution']['resolved_ranges'], [f'slide 122: {LOW}'])
        self.assertEqual(len(report['user_input_resolution']['remaining_ranges']), 4)
        self.assertEqual(report['effective_units'], original['manifest']['units'])
        self.assertEqual(self.original_bytes(), before)

    def test_slide_gaps_and_ambiguous_locations_cannot_be_marked_usable(self):
        unit = dict(unit_id='custom-id', location=dict(kind='slides', start=121, end=121), content='Retained text.')
        for units, unread, selected in (
                ([dict(unit, content='')], [f'slide 121: {LOW}'], dict(unit_id='custom-id')),
                ([unit], ['slide 121: ocr_engine_failed'], dict(whole_document=True)),
                ([unit], ['slide 121: unsupported_picture_format'], dict(unit_id='custom-id')),
                ([dict(unit, location=dict(kind='slides', start=122, end=122))],
                 [f'slide 121: {LOW}'], dict(whole_document=True)),
                ([dict(unit, location=dict(kind='slides', start=121, end=122))],
                 [f'slide 121: {LOW}'], dict(whole_document=True)),
                ([unit, dict(unit, unit_id='overlap', location=dict(kind='slides', start=120, end=122))],
                 [f'slide 121: {LOW}'], dict(whole_document=True)),
                ([unit], [f'slide 121: {LOW}', 'remaining source: conversion_checkpoint_read_failed'],
                 dict(whole_document=True))):
            with self.subTest(unread=unread, units=units):
                self.slide_report(units=units, unread=unread)
                self.assertEqual([corrections.target(item) for item in self.detail()['pages']], [selected])
                with self.assertRaises(JobConflictError) as error:
                    self.mutate('pages', PageDecisions, decisions=[dict(**selected, state='usable')])
                self.assertEqual(error.exception.code, 'content_input_required')
        with self.assertRaisesRegex(ValueError, 'locations must be distinct'):
            self.slide_report(units=[unit, dict(unit, unit_id='other')], unread=[f'slide 121: {LOW}'])
        report = dict(manifest=dict(complete=False, units=[unit, dict(unit, unit_id='other')],
                                   unread_ranges=[f'slide 121: {LOW}']),
                      components={'custom-id': 'Retained text.', 'other': 'Duplicate text.'})
        self.assertEqual(corrections.review_targets(report['manifest'], report['components']),
                         [dict(whole_document=True)])

    def test_legacy_unjudged_slide_review_is_restored_once_without_reconversion(self):
        with patch('core.modules.notifications.store.review_targets', return_value=[dict(whole_document=True)]):
            self.slide_report()
            prior = self.detail()
        before = self.original_bytes()
        updated = self.service().detail(self.workflow_id)
        self.assertNotEqual(updated['workflow']['revision'], prior['revision'])
        self.assertEqual(len(updated['workflow']['pages']), 5)
        events = [item for item in updated['events'] if item['kind'] == 'review_targets_updated']
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]['details']['previous_pages'], prior['pages'])
        self.assertEqual(self.service().detail(self.workflow_id), updated)
        with self.assertRaises(JobConflictError) as error:
            self.service().mutate(self.workflow_id, 'pages', PageDecisions(request_id=uuid4().hex,
                expected_revision=prior['revision'], decisions=[dict(whole_document=True, state='held')]), self.auth)
        self.assertEqual(error.exception.code, 'conflict')
        self.assertEqual(self.original_bytes(), before)

    def test_legacy_user_decisions_and_whole_corrections_are_not_replaced(self):
        for mode in ('held', 'pending_again', 'corrected', 'approved'):
            with self.subTest(mode=mode):
                with patch('core.modules.notifications.store.review_targets', return_value=[dict(whole_document=True)]):
                    self.slide_report()
                    if mode in ('held', 'pending_again'):
                        self.mutate('pages', PageDecisions, decisions=[dict(whole_document=True, state='held')])
                        if mode == 'pending_again':
                            self.mutate('pages', PageDecisions, decisions=[dict(whole_document=True, state='pending')])
                    else:
                        self.correct(whole_document=True, content='Whole document supplied by the user.')
                        if mode == 'approved':
                            self.approve()
                    prior = self.service().detail(self.workflow_id)
                self.assertEqual(self.service().detail(self.workflow_id), prior)

    def test_review_target_repair_rolls_back_if_history_cannot_be_saved(self):
        from core.modules.notifications.store import NotificationStore
        with patch('core.modules.notifications.store.review_targets', return_value=[dict(whole_document=True)]):
            self.slide_report()
            prior = self.detail()
        with patch.object(NotificationStore, '_event', side_effect=OSError('History write failed')):
            with self.assertRaises(OSError):
                self.detail()
        with self.service().database() as db:
            self.assertEqual(self.service()._get(db, self.workflow_id), prior)
        self.assertEqual(len(self.detail()['pages']), 5)

    def test_frame_confidence_targets_use_preserved_id_and_require_actual_text(self):
        unit = dict(unit_id='retained-image', location=dict(kind='frames', start=2, end=2))
        manifest = dict(complete=False, units=[unit], unread_ranges=[f'frame 2: {LOW}'])
        report = dict(manifest=manifest, components={'retained-image': 'OCR text.'})
        selected = dict(unit_id='retained-image')
        self.assertEqual(corrections.review_targets(manifest, report['components']), [selected])
        self.assertFalse(corrections.needs_input(report, selected))
        report['components']['retained-image'] = ''
        self.assertTrue(corrections.needs_input(report, selected))

    def test_stored_ocr_frames_use_their_physical_page_after_reopening(self):
        units = [dict(self.page(i, text), unit_id=f'frame-{i}') for i, text in
                 enumerate(['Retained first frame.', '접수 번호 2512'], 1)]
        with patch('core.modules.notifications.store.review_targets', return_value=[dict(whole_document=True)]):
            self.report(units=units, unread=[f'frame 2: {LOW}'])
            self.assertTrue(self.detail()['pages'][0]['whole_document'])
        before = self.original_bytes()
        pages = self.detail()['pages']
        self.assertEqual([corrections.target(item) for item in pages], [dict(page=2)])
        self.assertFalse(pages[0]['input_required'])
        self.mutate('pages', PageDecisions, decisions=[dict(page=2, state='usable')])
        markdown, _ = self.frozen()
        self.assertIn('Retained first frame.', markdown)
        self.assertIn('접수 번호 2512', markdown)
        self.assertEqual(self.original_bytes(), before)

    def test_frame_warning_does_not_select_an_unrelated_or_ambiguous_page(self):
        frame = dict(unit_id='frame-1', location=dict(kind='pages', start=1, end=1))
        page = dict(frame, unit_id='page-1')
        for method, units in [('ocr', [page]), ('pdf_text', [frame]), ('ocr', [frame, page])]:
            manifest = dict(method=method, complete=False, units=units, unread_ranges=[f'frame 1: {LOW}'])
            with self.subTest(method=method, units=units):
                self.assertEqual(corrections.review_targets(manifest, {u['unit_id']: 'text' for u in units}),
                                 [dict(whole_document=True)])

    def test_whole_document_replaces_selection_without_rewriting_original(self):
        self.report(units=[self.page(1, 'Original first page.')], unread=['PDF: unsupported embedded content'])
        before = self.original_bytes()
        self.correct(page=1, content='Intermediate page edit.')
        self.correct(whole_document=True, content='Complete user-entered document.')
        self.assertEqual(len(self.detail()['pages']), 1)
        self.assertTrue(self.detail()['pages'][0]['whole_document'])
        markdown, report = self.frozen()
        self.assertIn('Complete user-entered document.', markdown)
        self.assertNotIn('Intermediate page edit.', markdown)
        self.assertNotIn('Original first page.', markdown)
        self.assertEqual(report['effective_units'], [dict(unit_id='user_whole_document', location=dict(kind='whole'))])
        self.assertTrue(report['user_input_resolution']['complete'])
        self.assertEqual(self.original_bytes(), before)

    def test_unlisted_page_unit_and_overlapping_page_are_not_invented(self):
        self.report(units=[self.page(1, 'First page.')], unread=['page 2: no_text_detected_manual_review_required'])
        for selected in (dict(page=3), dict(unit_id='unknown'), dict(unit_id='page1')):
            with self.assertRaises(JobValidationError):
                self.correct(**selected, content='Must not be inserted.')
        self.report(units=[dict(unit_id='range', location=dict(kind='pages', start=1, end=3), content='Combined pages.')],
                    unread=['page 2: no_text_detected_manual_review_required'])
        with self.assertRaises(JobValidationError):
            self.correct(page=2, content='Ambiguous overlap.')

    def test_runtime_or_encrypted_failure_requires_explicit_whole_input(self):
        for code in ('encrypted_pdf_not_read', 'conversion_checkpoint_read_failed', 'dependency_missing:tesseract', 'page_limit'):
            self.report(units=[self.page(1, '')], unread=['whole source: ' + code])
            before = self.original_bytes()
            workflow = self.detail()
            self.assertEqual([corrections.target(item) for item in workflow['pages']], [dict(whole_document=True)])
            self.assertTrue(workflow['pages'][0]['input_required'])
            with self.assertRaises(JobValidationError):
                self.mutate('pages', PageDecisions, decisions=[dict(page=1, state='usable')])
            with self.assertRaises(JobConflictError) as error:
                self.mutate('pages', PageDecisions, decisions=[dict(whole_document=True, state='usable')])
            self.assertEqual(error.exception.code, 'content_input_required')
            with self.assertRaises(JobConflictError):
                self.mutate('approve', Approve, device_id='1' * 32, device_name='PC', target_document='pump.md',
                    corrections_revision=workflow['corrections_revision'])
            self.correct(whole_document=True, content='User explicitly supplied the entire document for ' + code)
            markdown, report = self.frozen()
            self.assertIn('User explicitly supplied the entire document', markdown)
            self.assertFalse(report['complete'])
            self.assertEqual(report['unread_ranges'], ['whole source: ' + code])
            self.assertTrue(report['user_input_resolution']['complete'])
            self.assertEqual(self.original_bytes(), before)

    def test_checkpoint_failure_page_edit_does_not_resolve_unknown_remaining_source(self):
        unread = [f'page 1: {LOW}', 'remaining source: conversion_checkpoint_read_failed']
        self.report(units=[self.page(1, 'Retained first page.')], unread=unread)
        before = self.original_bytes()
        self.correct(page=1, content='A corrected first page still leaves the rest unknown.')
        workflow = self.detail()
        self.assertEqual(len(workflow['pages']), 2)
        whole = next(item for item in workflow['pages'] if item.get('whole_document'))
        page = next(item for item in workflow['pages'] if item.get('page') == 1)
        self.assertTrue(whole['input_required'])
        self.mutate('pages', PageDecisions, decisions=[dict(page=1, state='usable', correction_ref=page['correction_ref'])])
        with self.assertRaises(JobConflictError) as error:
            self.mutate('pages', PageDecisions, decisions=[dict(whole_document=True, state='usable')])
        self.assertEqual(error.exception.code, 'content_input_required')
        with self.assertRaises(JobConflictError):
            self.mutate('approve', Approve, device_id='1' * 32, device_name='PC', target_document='pump.md',
                corrections_revision=self.detail()['corrections_revision'])
        self.assertEqual(self.original_bytes(), before)
        self.correct(whole_document=True, content='Explicit complete replacement after the interrupted conversion.')
        markdown, report = self.frozen()
        self.assertIn('Explicit complete replacement', markdown)
        self.assertNotIn('Retained first page.', markdown)
        self.assertEqual(report['unread_ranges'], unread)
        self.assertFalse(report['complete'])
        self.assertEqual(report['user_input_resolution']['remaining_ranges'], [])
        self.assertEqual(self.original_bytes(), before)

    def test_pending_whole_input_keeps_prior_page_correction_and_decision(self):
        self.report(units=[self.page(1, '첫 쪽'), self.page(2, '둘째 쪽')],
                    unread=['remaining source: conversion_checkpoint_read_failed'])
        self.correct(page=1, content='수정한 첫 쪽')
        first = next(item for item in self.detail()['pages'] if item.get('page') == 1)
        self.mutate('pages', PageDecisions, decisions=[dict(page=1, state='usable',
            correction_ref=first['correction_ref'])])
        self.correct(page=2, content='수정한 둘째 쪽')
        detail = self.service().detail(self.workflow_id)
        pages = detail['workflow']['pages']
        self.assertIn(dict(first, state='usable'), pages)
        self.assertTrue(next(item for item in pages if item.get('whole_document'))['input_required'])
        self.assertEqual([item['page'] for item in detail['corrections']], [1, 2])
        self.assertEqual(detail['corrections_revision'], corrections.selection_revision(detail['corrections']))
        with self.assertRaises(JobConflictError) as error:
            self.mutate('pages', PageDecisions, decisions=[dict(whole_document=True, state='usable')])
        self.assertEqual(error.exception.code, 'content_input_required')

    def test_replaying_page_writes_cannot_adopt_another_devices_revision(self):
        self.conversion()
        for operation in ('corrections', 'pages'):
            with self.subTest(operation=operation):
                fields = dict(request_id=uuid4().hex, expected_revision=self.detail()['revision'])
                if operation == 'corrections':
                    body = PageCorrection(**fields, page=1, method='manual', content='첫 기기에서 수정')
                else:
                    body = PageDecisions(**fields, decisions=[dict(page=1, state='held')])
                saved = self.service().mutate(self.workflow_id, operation, body, self.auth)
                retry = self.service().mutate(self.workflow_id, operation, body, self.auth)
                self.assertEqual(retry, dict(saved, replayed=True))
                other = self.correct(page=2, content='다른 기기에서 수정 ' + operation)['workflow']
                with self.assertRaises(JobConflictError) as error:
                    self.service().mutate(self.workflow_id, operation, body, self.auth)
                self.assertEqual(error.exception.code, 'conflict')
                self.assertEqual(error.exception.details['current_revision'], other['revision'])
                self.assertEqual(self.detail(), other)

    def test_selection_hash_guards_exact_content_and_legacy_clients(self):
        self.conversion()
        old_hash = self.detail()['corrections_revision']
        self.correct(page=1, content='Changed selected text.')
        pages = self.detail()['pages']
        self.mutate('pages', PageDecisions, decisions=[dict(**corrections.target(item), state='usable',
            **({'correction_ref': item['correction_ref']} if item.get('correction_ref') else {})) for item in pages])
        for fields in ({'corrections_revision': old_hash}, {}):
            with self.assertRaises(JobConflictError) as error:
                self.mutate('approve', Approve, device_id='1' * 32, device_name='PC', target_document='pump.md', **fields)
            self.assertEqual(error.exception.code, 'correction_basis_changed')
        self.approve()

    def test_selected_chunks_include_page_edits_and_manually_supplied_pages(self):
        self.report(units=[self.page(1, '첫 쪽'), self.page(2, '둘째 쪽')],
                    unread=['page 3: no_text_detected_manual_review_required'])
        self.correct(page=1, content='수정한 첫 쪽')
        self.correct(page=3, content='입력한 셋째 쪽')
        workflow = self.detail()
        first = next(item for item in workflow['pages'] if item.get('page') == 1)
        for variant, target, expected, reference in (
                ('selected', dict(whole_document=True), '수정한 첫 쪽\n\n둘째 쪽\n\n입력한 셋째 쪽', None),
                ('original', dict(whole_document=True), '첫 쪽\n\n둘째 쪽', None),
                ('selected', dict(unit_id='page1'), '수정한 첫 쪽', first['correction_ref']),
                ('original', dict(unit_id='page1'), '첫 쪽', None)):
            with self.subTest(variant=variant, target=target):
                offset, chunks = 0, []
                while offset is not None:
                    query = ContentQuery(**target, expected_revision=workflow['revision'], variant=variant,
                                         offset=offset, limit=3)
                    result = self.service().content(self.workflow_id, query)
                    self.assertEqual(result['target'], target)
                    self.assertEqual(result['correction_ref'], reference)
                    self.assertEqual(result['content_sha256'], sha256(expected.encode()).hexdigest())
                    self.assertEqual(result['size_bytes'], len(expected.encode()))
                    self.assertEqual(result['total_characters'], len(expected))
                    chunks.append(result['content'])
                    offset = result['next_offset']
                self.assertEqual(''.join(chunks), expected)

    def test_large_text_summary_and_chunks_are_exact_and_revision_bound(self):
        text = ('한😀\n' * 9000) + 'end'
        self.report(units=[self.page(1, text)], unread=[f'page 1: {LOW}'])
        updated = text + '\nUser edit.'
        self.correct(page=1, content=updated)
        summary = self.service().detail(self.workflow_id, include_content=False)
        self.assertEqual(summary['conversion']['components'], {})
        self.assertNotIn('content', summary['corrections'][0])
        self.assertFalse(summary['content_included'])
        revision = summary['workflow']['revision']
        offset, chunks = 0, []
        while offset is not None:
            result = self.service().content(self.workflow_id, ContentQuery(page=1, expected_revision=revision, offset=offset, limit=1000))
            chunks.append(result['content']); offset = result['next_offset']
        self.assertEqual(''.join(chunks), updated)
        original = self.service().content(self.workflow_id, ContentQuery(page=1, expected_revision=revision, variant='original'))
        self.assertEqual(original['content'], text)
        self.correct(page=1, content='New version.')
        with self.assertRaises(JobConflictError):
            self.service().content(self.workflow_id, ContentQuery(page=1, expected_revision=revision))

    def test_full_response_limit_does_not_block_summary_or_losslessly_saved_text(self):
        large = '"' * (2 * 1024 * 1024)
        self.report(units=[self.page(1, large)], unread=[f'page 1: {LOW}'])
        self.correct(page=1, content=large + 'changed')
        with self.assertRaises(InputLimitError):
            self.service().detail(self.workflow_id)
        summary = self.service().detail(self.workflow_id, include_content=False)
        self.assertEqual(summary['corrections'][0]['total_characters'], len(large) + 7)

    def test_preserved_registration_over_one_megabyte_uses_existing_input_limit(self):
        text = 'x' * (1024 * 1024 + 1)
        self.report(units=[self.page(1, 'Small original.')], unread=[f'page 1: {LOW}'])
        self.correct(whole_document=True, content=text)
        markdown, report = self.frozen()
        self.assertIn(text, markdown)
        self.assertTrue(report['user_input_resolution']['complete'])


class RegistrationContentAPITests(unittest.IsolatedAsyncioTestCase):
    asyncSetUp = previous.PageCorrectionAPITests.asyncSetUp
    fixture = previous.PageCorrectionAPITests.fixture

    async def test_multipart_summary_and_correction_fit_without_expanded_units(self):
        base = f'/api/v1/tenants/{self.tenant}'
        source = {key: self.source[key] for key in ('source_id', 'source_version', 'source_sha256')}
        source['registration_revision'] = self.query['registration_revision']
        report = dict(source_ref=source, method='ocr', complete=False, unread_ranges=['whole: no_text'])
        request_id, parts = uuid4().hex, []
        for index in range(2):
            units = [RegistrationContentTests.page(number, '원문') for number in range(100 * index + 1, 100 * index + 101)]
            response = await self.http.post(base + '/analysis-conversion-parts', json=dict(report, units=units,
                request_id=uuid4().hex, conversion_request_id=request_id, part_index=index))
            self.assertEqual(response.status_code, 201, response.text)
            part = response.json()['data']
            parts.append(dict(part_id=part['manifest']['id'], part_revision=part['revision']))
        response = await self.http.post(base + '/analysis-conversions/complete-parts',
                                        json=dict(report, request_id=request_id, parts=parts))
        self.assertEqual(response.status_code, 201, response.text)
        stored = response.json()['data']
        endpoint = base + '/notification-workflows/' + stored['manifest']['id']
        summary = endpoint + '?include_content=false'
        legacy = (await self.http.get(summary)).json()['data']
        self.assertEqual(len(legacy['conversion']['manifest']['units']), 200)
        headers = {'Prefer': 'conversion-parts'}
        compact = (await self.http.get(summary, headers=headers)).json()['data']
        self.assertEqual(compact['conversion']['manifest'], stored['manifest'])
        self.assertEqual(compact['conversion']['revision'], stored['revision'])
        self.assertEqual(compact['workflow'], legacy['workflow'])
        # 작은 실제 보고로도 단위 목록만으로 응답 한도를 넘는 경우를 재현한다.
        with patch('core.modules.notifications.store.MAX_DETAIL_BYTES', 16384):
            for path in (endpoint, summary):
                self.assertEqual((await self.http.get(path)).status_code, 413)
            response = await self.http.post(endpoint + '/corrections', json=dict(request_id=uuid4().hex,
                expected_revision=compact['workflow']['revision'], whole_document=True, method='manual', content='전체 수정'))
            self.assertEqual(response.status_code, 200, response.text)
            updated = (await self.http.get(summary, headers=headers)).json()['data']
            self.assertEqual(updated['conversion'], compact['conversion'])
            self.assertEqual(updated['corrections'][0]['content_sha256'], sha256('전체 수정'.encode()).hexdigest())
            self.assertNotIn('content', updated['corrections'][0])

    async def test_plan_api_passes_normalized_command_without_profile(self):
        workflow, _ = self.fixture()
        scope = self.policy.authorize(self.user['token'], self.tenant, 'source_write')
        base = f'/api/v1/tenants/{self.tenant}'
        conversion = await self.http.post(base + '/analysis-conversions', json=dict(
            request_id=uuid4().hex, profile=scope.profile_id, source_ref=workflow['source_ref'],
            method='ocr', complete=True, units=[dict(unit_id=f'p{page}',
                location=dict(kind='pages', start=page, end=page), content=f'Ready synthetic page {page}.')
                for page in (1, 2)]))
        self.assertEqual(conversion.status_code, 201, conversion.text)
        converted = conversion.json()['data']
        body = dict(request_id=uuid4().hex, profile=scope.profile_id,
            source_ref=workflow['source_ref'], conversion_ref=dict(conversion_id=converted['manifest']['id'],
                conversion_revision=converted['revision']),
            outputs=[dict(document='api-plan.md', title='Synthetic plan', purpose='Normalized input', outputs=['wiki'])])
        expected = CreatePlan(**body).model_dump(exclude={'profile'})
        endpoint = base + '/analysis-plans'
        response = await self.http.post(endpoint, json=body)
        self.assertEqual(response.status_code, 201, response.text)
        saved = response.json()['data']
        self.assertEqual(saved['manifest']['plan'], expected)
        self.assertEqual(saved['manifest']['payload_hash'], canonical_json_hash(expected))
        self.assertNotIn('profile', saved['manifest']['plan'])
        self.assertIsNone(saved['manifest']['plan']['wiki_ref'])
        self.assertEqual(saved['manifest']['plan']['locations'], [])
        self.assertEqual(saved['manifest']['plan']['outputs'][0]['locations'], [])
        replay = await self.http.post(endpoint, json=body)
        self.assertEqual(replay.status_code, 200, replay.text)
        self.assertEqual(replay.json()['data']['revision'], saved['revision'])

    async def test_summary_and_original_selected_chunks_share_exact_workflow_revision(self):
        workflow, endpoint = self.fixture()
        response = await self.http.get(endpoint, params=dict(include_content='false'))
        self.assertEqual(response.status_code, 200, response.text)
        summary = response.json()['data']
        self.assertFalse(summary['content_included'])
        self.assertEqual(summary['source_format'], 'pdf')
        self.assertEqual(summary['conversion']['components'], {})
        query = dict(expected_revision=workflow['revision'], page='1', variant='original', offset='0', limit='8')
        response = await self.http.get(endpoint + '/content', params=query)
        self.assertEqual(response.status_code, 200, response.text)
        part = response.json()['data']
        self.assertTrue(part['exists'])
        self.assertEqual(part['content'], 'Original')
        self.assertEqual(part['next_offset'], 8)
        whole = await self.http.get(endpoint + '/content', params=dict(expected_revision=workflow['revision'], whole_document='true'))
        self.assertEqual(whole.status_code, 200, whole.text)
        self.assertIn('Unchanged second page.', whole.json()['data']['content'])
        saved = await self.http.post(endpoint + '/corrections', json=dict(request_id=uuid4().hex,
            expected_revision=workflow['revision'], page=1, method='blank', content=''))
        self.assertEqual(saved.status_code, 200, saved.text)
        stale = await self.http.get(endpoint + '/content', params=query)
        self.assertEqual(stale.status_code, 409, stale.text)
        new_revision = saved.json()['data']['workflow']['revision']
        blank = await self.http.get(endpoint + '/content', params=dict(expected_revision=new_revision, page='1'))
        self.assertEqual(blank.status_code, 200, blank.text)
        self.assertEqual(blank.json()['data']['content'], '')
        self.assertTrue(blank.json()['data']['exists'])
        invalid = await self.http.get(endpoint + '/content', params=dict(expected_revision=new_revision, page='1', unit_id='p1'))
        self.assertEqual(invalid.status_code, 422)

    async def test_content_endpoint_denies_unknown_identity(self):
        workflow, endpoint = self.fixture()
        response = await self.http.get(endpoint + '/content', params=dict(expected_revision=workflow['revision'], page=1),
            headers={'Authorization': 'Bearer ' + 'a' * 64})
        self.assertEqual(response.status_code, 401)


if __name__ == '__main__':
    unittest.main()
