"""자신 없는 그림만 AI로 다시 읽고, AI가 실패해도 PaddleOCR 결과로 변환을 끝낸다(D-198)."""
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from core.client import picture_ai, picture_ocr
from core.client import source_conversion as client
from core.client import source_conversion_formats as formats
from core.client.ai.contracts import AIAdapterError
from core.runtime.client_platform import private_directory

CODE = 'const page = 1;\nreturn { page };\n}'


def lines(text, score=98.0):
    return [{'text': row, 'score': score, 'left': 0, 'top': index * 30, 'right': len(row) * 12,
             'bottom': index * 30 + 20} for index, row in enumerate(text.splitlines())]


class Adapter:
    def __init__(self, answer=None, error=None, wait=None):
        self.answer, self.error, self.wait, self.calls = answer or (lambda index: 'AI 글자'), error, wait, []

    async def run(self, *, prompt, schema, directory, images):
        self.calls.append([path.name for path in images])
        if self.wait:
            self.wait()
        if self.error and len(self.calls) in self.error:
            raise AIAdapterError('ai_execution_failed')
        return {'value': {'images': [{'id': path.stem, 'text': self.answer(index), 'unread': []}
                                     for index, path in enumerate(images)]}}


class SettleTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.directory = private_directory(Path(temporary.name).resolve() / 'pictures')

    def region(self, pictures, text, score=98.0, key='one'):
        from PIL import Image
        with patch.object(picture_ocr, 'read_lines', return_value=lines(text, score)) as read:
            found = formats._region(pictures, key, Image.new('RGB', (300, 200), 'white'), {'engine': None})
        return found, read.call_count

    def answered(self, text, answer, unread=()):
        first = picture_ai.Pictures(self.directory)
        self.region(first, text)
        first.save()
        key = first.pending[0]['id']
        (self.directory / 'answers.json').write_text(json.dumps({key: {'id': key, 'text': answer, 'unread': list(unread)}}))
        (self.directory / 'answers.json').chmod(0o600)
        return self.region(picture_ai.Pictures(self.directory), 'must not be read again')

    def test_only_low_confidence_and_code_pictures_are_kept_for_ai(self):
        pictures = picture_ai.Pictures(self.directory)
        self.region(pictures, '배포 목록과 상태 화면', key='clear')
        self.region(pictures, '배포 목록과 상태 화면', 85.0, key='low')
        self.region(pictures, CODE, key='code')
        self.region(pictures, CODE, key='code')
        self.assertEqual(len(pictures.pending), 2)
        self.assertTrue(all(Path(item['path']).stat().st_size == item['bytes'] for item in pictures.pending))

    def test_ai_text_replaces_ocr_without_reading_again_and_clears_the_flag(self):
        found, calls = self.answered(CODE, 'const page - 1;\nreturn { page };\n}\n')
        self.assertEqual(calls, 0)
        self.assertEqual((found['text'], found['low_confidence'], found['warnings'], found['origin']),
                         ('const page - 1;\nreturn { page };\n}', False, [], picture_ai.ORIGIN))

    def test_different_numbers_or_unread_parts_stay_for_human_check(self):
        found, _ = self.answered(CODE, CODE.replace('1', '7'))
        self.assertEqual((found['low_confidence'], found['warnings']), (True, [picture_ai.NUMBERS_DIFFER]))

    def test_unread_part_reported_by_ai_stays_for_human_check(self):
        found, _ = self.answered(CODE, CODE, ['마지막 줄이 가려짐'])
        self.assertTrue(found['low_confidence'])

    def test_empty_ai_answer_keeps_ocr_text_and_flag(self):
        found, _ = self.answered(CODE, ' ', ['읽을 수 없음'])
        self.assertEqual((found['text'], found['low_confidence']), (CODE, True))

    def test_pictures_beyond_the_limit_keep_ocr_and_are_counted(self):
        with patch.object(picture_ai, 'MAX_PICTURES', 1):
            pictures = picture_ai.Pictures(self.directory)
            self.region(pictures, CODE, key='one')
            found, _ = self.region(pictures, CODE, key='two')
            pictures.save()
        self.assertTrue(found['low_confidence'])
        self.assertEqual(json.loads((self.directory / 'pending.json').read_text())['omitted'], 1)


class ReadPendingTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.directory = private_directory(Path(temporary.name).resolve() / 'pictures')

    def pending(self, count):
        images = []
        for index in range(count):
            key = sha256(str(index).encode()).hexdigest()
            images.append({'id': key, 'path': str(self.directory / f'{key}.png'), 'bytes': 10})
        picture_ai.write_new(self.directory / 'pending.json', json.dumps({'images': images, 'omitted': 0}).encode())

    async def test_failed_batch_does_not_lose_the_other_batch(self):
        self.pending(10)
        summary = await picture_ai.read_pending(self.directory, provider='codex', adapter=Adapter(error={1}))
        self.assertEqual((summary['read'], summary['errors']), (2, ['ai_execution_failed']))
        self.assertEqual(len(json.loads((self.directory / 'answers.json').read_text())), 2)

    async def test_nothing_to_read_never_calls_ai(self):
        self.pending(0)
        adapter = Adapter()
        await picture_ai.read_pending(self.directory, provider='codex', adapter=adapter)
        self.assertEqual(adapter.calls, [])

    async def test_missing_ai_program_leaves_no_answers(self):
        self.pending(1)
        summary = await picture_ai.read_pending(self.directory, provider='codex', cli='/missing/codex')
        self.assertEqual((summary['read'], len(summary['errors'])), (0, 1))
        self.assertFalse((self.directory / 'answers.json').exists())


class RereadingTests(unittest.IsolatedAsyncioTestCase):
    async def reread(self, *, elapsed=0, second=None, timeout=5):
        from PIL import Image
        from core.client import source_image_recovery
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name).resolve()
        original = root / 'original'
        Image.new('RGB', (300, 200), 'white').save(original, 'PNG')
        source = dict(source_id='a' * 32, source_version='b' * 32, source_sha256='c' * 64, registration_revision='d' * 64)
        catalog = dict(source_id=source['source_id'], current_version=source['source_version'],
                       registration_revision=source['registration_revision'], access=dict(user_id='user'),
                       versions=[dict(**source, format='png')])
        budgets = []
        start = 100

        def worker(path, format, result_path, *, pictures, timeout, **options):
            budgets.append(timeout)
            records = picture_ai.Pictures(pictures)
            value = formats.convert_file(path, format, pictures=records)
            records.save()
            if len(budgets) == 1:
                clock.monotonic.return_value = start + 1
            elif second is not None:
                second(value)
            return value

        with patch.object(client, 'time') as clock, patch.object(picture_ai, 'time', clock, create=True), \
                patch.object(client, 'api_call', return_value=catalog), \
                patch.object(client, 'download', return_value=original), patch.object(client, 'run_worker', side_effect=worker), \
                patch.object(formats, 'ocr_engine', side_effect=[None, formats.OcrFailure('ocr_engine_failed')]) as engine, \
                patch.object(picture_ocr, 'upright', return_value=(lines('Ticket 123'), 0)), \
                patch.object(source_image_recovery, '_supervise', wraps=source_image_recovery._supervise) as supervise:
            clock.monotonic.return_value = start
            adapter = Adapter(lambda index: 'Ticket 123 confirmed',
                              wait=lambda: setattr(clock.monotonic, 'return_value', start + 1 + elapsed))
            result = await client.convert_source(base_url='http://127.0.0.1:1', tenant='team', token='x', http=object(),
                source_ref=source, work_dir=root / 'work', timeout=timeout, ai={'provider': 'codex', 'adapter': adapter})
        return result, budgets, supervise.call_args.args[2], engine.call_count

    async def test_ai_and_second_worker_share_the_original_deadline(self):
        result, budgets, limit, _ = await self.reread(elapsed=2)
        self.assertEqual(limit, 4)
        self.assertEqual(budgets, [5, 2])
        result, budgets, _, _ = await self.reread(elapsed=6)
        self.assertEqual(budgets, [5])
        self.assertEqual(result['conversion']['units'][0]['content'], 'Ticket 123')
        self.assertTrue(result['ai_pictures']['errors'])
        self.assertEqual((await self.reread(timeout=900))[2], picture_ai.TOTAL_SECONDS)

    async def test_cached_page_needs_no_second_engine_and_failed_rebuild_keeps_first_text(self):
        result, _, _, calls = await self.reread()
        self.assertEqual(calls, 1)
        self.assertEqual(result['conversion']['units'][0]['content'], 'Ticket 123 confirmed')
        for text, unread in (('', []), ('남은 내장 문자', ['frame 1: ocr_engine_failed'])):
            def fail(value):
                value['units'][0]['content'] = text
                value.update(unread_ranges=unread, state='partial', complete=False)
            result, _, _, _ = await self.reread(second=fail)
            self.assertIn('ai_picture_text_not_applied', result['ai_pictures']['errors'])
            self.assertEqual(json.loads(Path(result['report_file']).read_text())['units'][0]['content'], 'Ticket 123')


@unittest.skipUnless(picture_ocr.diagnostics()['ready'], 'PaddleOCR models are not installed')
class ConversionTests(unittest.IsolatedAsyncioTestCase):
    """실제 작업자 프로세스와 실제 모델로 두 번 변환한다. AI만 대신한다."""

    def setUp(self):
        from PIL import Image, ImageDraw, ImageFont
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve() / 'work'
        picture = Image.new('RGB', (900, 260), 'white')
        ImageDraw.Draw(picture).multiline_text((20, 20), CODE, fill='black', font=ImageFont.load_default(40), spacing=20)
        buffer = BytesIO()
        picture.save(buffer, format='PNG')
        self.raw = buffer.getvalue()

    async def convert(self, adapter, cancel_file=None):
        import httpx2
        source = {'source_id': 'a' * 32, 'source_version': 'b' * 32, 'source_sha256': sha256(self.raw).hexdigest(),
                  'registration_revision': 'c' * 64}
        catalog = {'source_id': source['source_id'], 'current_version': source['source_version'],
                   'registration_revision': source['registration_revision'], 'access': {'user_id': 'user'},
                   'versions': [{**source, 'format': 'png', 'size_bytes': len(self.raw)}]}

        def respond(request):
            return (httpx2.Response(200, content=self.raw) if request.url.path.endswith('/file')
                    else httpx2.Response(200, json={'data': catalog}))
        async with httpx2.AsyncClient(transport=httpx2.MockTransport(respond)) as http:
            return await client.convert_source(base_url='http://127.0.0.1:1', tenant='team', token='x', http=http,
                source_ref=source, work_dir=self.root, ocr_language='kor+eng', cancel_file=cancel_file,
                ai={'provider': 'codex', 'adapter': adapter})

    def assert_temporary_pictures_removed(self, value):
        self.assertFalse((Path(value['work_dir']) / 'pictures').exists())

    async def test_ai_text_reaches_the_report(self):
        value = await self.convert(Adapter(lambda index: CODE + ' // AI'))
        conversion = value['conversion']
        self.assertEqual(conversion['units'][0]['content'], CODE + ' // AI')
        self.assertEqual((conversion['state'], conversion['unread_ranges']), ('complete', []))
        self.assertEqual(json.loads(Path(value['report_file']).read_text())['units'][0]['content'], CODE + ' // AI')
        self.assertEqual(json.loads(Path(value['result_file']).read_text())['units'], conversion['units'])
        self.assert_temporary_pictures_removed(value)

    async def test_ai_failure_finishes_with_ocr_text_and_review_flag(self):
        value = await self.convert(Adapter(error={1}))
        conversion = value['conversion']
        self.assertTrue(value['ok'])
        self.assertIn('return', conversion['units'][0]['content'])
        self.assertTrue(any(formats.LOW_CONFIDENCE in note for note in conversion['unread_ranges']))
        self.assertIn('pictures: ' + picture_ai.FAILED, conversion['warnings'])
        self.assert_temporary_pictures_removed(value)

    async def test_cancel_during_ai_ends_as_cancelled_and_keeps_text(self):
        cancel = self.root.parent / 'cancel'
        value = await self.convert(Adapter(wait=cancel.touch), cancel)
        self.assertEqual(value['state'], 'cancelled')
        self.assertIn('return', value['conversion']['units'][0]['content'])
        self.assert_temporary_pictures_removed(value)


if __name__ == '__main__':
    unittest.main()
