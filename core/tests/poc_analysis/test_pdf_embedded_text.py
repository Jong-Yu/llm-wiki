"""PDF 정상 내장 문자를 유지하고 그림 영역만 따로 읽어 덧붙인다(D-157·D-159)."""
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from core.client import picture_ocr
from core.client import source_conversion_formats as formats

TEXT = 'Readable embedded text CQRS /hmm/-/vessel/1.0/{imoNo}'


def make_pdf(path, pages):
    """pages: (문자 여부, 그림 크기 pt 또는 None, 그림을 서식 묶음에 넣을지)의 목록. 쪽은 200x200pt."""
    from pypdf import PdfWriter
    from pypdf.generic import (ArrayObject, DecodedStreamObject, DictionaryObject, FloatObject, NameObject,
                               NumberObject)
    writer = PdfWriter()
    font = writer._add_object(DictionaryObject({NameObject('/Type'): NameObject('/Font'),
        NameObject('/Subtype'): NameObject('/Type1'), NameObject('/BaseFont'): NameObject('/Helvetica')}))
    image = DecodedStreamObject()
    image.set_data(b'\x00\x00\x00' * 4)
    image.update({NameObject('/Type'): NameObject('/XObject'), NameObject('/Subtype'): NameObject('/Image'),
        NameObject('/Width'): NumberObject(2), NameObject('/Height'): NumberObject(2),
        NameObject('/ColorSpace'): NameObject('/DeviceRGB'), NameObject('/BitsPerComponent'): NumberObject(8)})
    image = writer._add_object(image)
    for text, size, in_form in pages:
        page = writer.add_blank_page(width=200, height=200)
        content, objects = b'', DictionaryObject()
        if text:
            content += b'BT /F1 8 Tf 5 180 Td (' + TEXT.encode() + b') Tj ET\n'
        if size == 'inline':
            content += b'q 100 0 0 50 20 40 cm BI /W 2 /H 2 /CS /RGB /BPC 8 ID ' + bytes(12) + b' EI Q'
        elif size or in_form:
            # 그림이 없는 서식 묶음은 벡터 사각형만 그린다.
            draw = b'q %d 0 0 %d 10 10 cm /Im0 Do Q' % (size, size) if size else b'10 10 150 150 re f'
            if in_form:
                form = DecodedStreamObject()
                form.set_data(draw)
                form.update({NameObject('/Type'): NameObject('/XObject'), NameObject('/Subtype'): NameObject('/Form'),
                    NameObject('/BBox'): ArrayObject([FloatObject(0), FloatObject(0), FloatObject(200), FloatObject(200)]),
                    NameObject('/Resources'): DictionaryObject({NameObject('/XObject'):
                        DictionaryObject({NameObject('/Im0'): image} if size else {})})})
                objects[NameObject('/Fm0')] = writer._add_object(form)
                if isinstance(in_form, tuple):
                    for matrix in in_form[:-1]:
                        outer = DecodedStreamObject()
                        outer.set_data(b'q ' + matrix + b' cm /Fm0 Do Q')
                        outer.update({NameObject('/Subtype'): NameObject('/Form'), NameObject('/BBox'): form['/BBox'],
                                      NameObject('/Resources'): DictionaryObject({NameObject('/XObject'): objects})})
                        objects = DictionaryObject({NameObject('/Fm0'): writer._add_object(outer)})
                    content += b'q ' + in_form[-1] + b' cm /Fm0 Do Q'
                else:
                    content += b'q /Fm0 Do Q'
            else:
                objects[NameObject('/Im0')] = image
                content += draw
        stream = DecodedStreamObject()
        stream.set_data(content)
        page[NameObject('/Contents')] = writer._add_object(stream)
        resources = DictionaryObject({NameObject('/Font'): DictionaryObject({NameObject('/F1'): font})})
        if objects:
            resources[NameObject('/XObject')] = objects
        page[NameObject('/Resources')] = resources
    with path.open('wb') as handle:
        writer.write(handle)


class EmbeddedTextTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.path = Path(temporary.name) / 'original.pdf'

    def convert(self, pages, *, ocr='auto', extracted=None, region=None, engine=None):
        """전체 쪽 OCR(ocr_image)과 그림 영역 OCR(ocr_region_text) 호출을 따로 기록한다."""
        make_pdf(self.path, pages)
        calls, regions = [], []

        def recognize(image, **kwargs):
            calls.append(image.size)
            return 'OCR TEXT'

        def read(image, engine):
            regions.append(image.size)
            return region(image) if region else {'text': 'IMAGE TEXT', 'score': 90.0, 'count': 10, 'weak': 0,
                                                 'low_confidence': False}
        with patch.object(formats, 'ocr_image', side_effect=recognize), \
                patch.object(formats, 'ocr_region_text', side_effect=read), \
                patch.object(formats, 'ocr_engine', side_effect=engine or (lambda: {})):
            if extracted is None:
                value = formats.convert_file(self.path, 'pdf', ocr=ocr, language='kor+eng')
            else:
                # PDFium이 읽지 못한 쪽은 pypdf로 다시 읽는다.
                with patch.object(formats.tables_view, 'page_text', side_effect=ValueError('unreadable')), \
                        patch('pypdf._page.PageObject.extract_text', side_effect=extracted):
                    value = formats.convert_file(self.path, 'pdf', ocr=ocr, language='kor+eng')
        return value, calls, regions

    def test_small_logo_keeps_embedded_text_without_ocr(self):
        # 10pt 그림은 쪽 면적의 0.25%: 바닥글 로고처럼 읽지 않고 정상 내장 문자만 쓴다.
        value, calls, regions = self.convert([(True, 10, False), (True, 10, True)])
        self.assertEqual((calls, regions), ([], []))
        self.assertEqual([unit['content'].strip() for unit in value['units']], [TEXT, TEXT])
        self.assertEqual(value['unit_methods'], {'page-1': 'pdf_text', 'page-2': 'pdf_text'})
        self.assertEqual(value['method'], 'pdf_text')
        self.assertTrue(value['complete'])
        self.assertIn('pages 1,2: pdf_text_kept_small_images_not_ocr', value['warnings'])

    def test_large_image_text_is_added_after_embedded_text_with_location(self):
        # 80pt 그림은 16%: 내장 문자는 그대로 두고 그림만 읽어 위치·OCR 표시와 함께 덧붙인다. 서식 묶음 안도 같다.
        value, calls, regions = self.convert([(True, 80, False), (True, 80, True)])
        self.assertEqual(calls, [])
        self.assertEqual(regions, [(2, 2)])  # 같은 그림은 문서 안에서 한 번만 읽는다.
        for unit in value['units']:
            native, added = unit['content'].split('\n\n[그림 속 글자 1 · ', 1)
            self.assertEqual(native.strip(), TEXT)
            self.assertEqual(added, '쪽 안 위치: 왼쪽 5% 위 55% 크기 40%×40% · OCR]\nIMAGE TEXT\n')
        self.assertEqual(value['method'], 'pdf_text')
        self.assertTrue(value['complete'])
        self.assertIn('pages 1,2: pdf_image_text_added_marked_as_ocr', value['warnings'])

    def test_scaled_and_nested_forms_use_page_coordinates_before_clipping(self):
        value, calls, regions = self.convert([(True, 10, (b'10 0 0 5 0 0',)),
            (True, 10, (b'2 0 0 1 5 0', b'5 0 0 5 25 0'))])
        self.assertEqual((calls, regions), ([], [(2, 2)]))
        for unit, box in zip(value['units'], ('왼쪽 50% 위 50% 크기 50%×25%', '왼쪽 75% 위 50% 크기 25%×25%')):
            self.assertIn(box, unit['content'])
            self.assertIn('IMAGE TEXT', unit['content'])

    def test_inline_image_without_xobject_preserves_embedded_text_and_reads_picture(self):
        value, calls, regions = self.convert([(True, 'inline', False)])
        self.assertEqual((calls, regions), ([], [(2, 2)]))
        self.assertTrue(value['units'][0]['content'].startswith(TEXT))
        self.assertIn('IMAGE TEXT', value['units'][0]['content'])

    def test_image_without_readable_text_adds_nothing(self):
        # 장식 배경처럼 기준 미만인 결과는 버리고 내장 문자만 남긴다.
        value, calls, regions = self.convert([(True, 80, False)], region=lambda image: None)
        self.assertEqual((calls, len(regions)), ([], 1))
        self.assertEqual(value['units'][0]['content'].strip(), TEXT)
        self.assertTrue(value['complete'])
        self.assertIn('pages 1: pdf_images_without_readable_text', value['warnings'])

    def test_low_confidence_image_text_uses_existing_review_mark(self):
        low = {'text': 'blurry', 'score': 55.0, 'count': 9, 'weak': 5, 'low_confidence': True}
        value, _, _ = self.convert([(True, 80, False)], region=lambda image: low)
        self.assertIn('blurry', value['units'][0]['content'])
        self.assertEqual(value['unread_ranges'], ['page 1: ' + formats.LOW_CONFIDENCE])
        self.assertFalse(value['complete'])

    def test_picture_recovery_diagnostics_remain_attached_to_each_page(self):
        recovered = {'text': '배포 생성 화면', 'score': 79.0, 'count': 111, 'weak': 22,
                     'low_confidence': False,
                     'warnings': ['ocr_code_picture_symbols_may_be_missing']}
        value, calls, regions = self.convert([(True, 80, False), (True, 80, False)],
                                            region=lambda image: recovered)
        self.assertEqual(calls, [])
        self.assertEqual(len(regions), 1)
        for index, unit in enumerate(value['units'], 1):
            self.assertIn(TEXT, unit['content'])
            self.assertIn(recovered['text'], unit['content'])
            self.assertIn(f'page {index}: ' + recovered['warnings'][0], value['warnings'])
        self.assertTrue(value['complete'])

    def test_missing_ocr_engine_keeps_embedded_text_and_reports_unread(self):
        def missing():
            raise formats.DependencyMissing('ocr_models_missing')
        value, calls, regions = self.convert([(True, 80, False)], engine=missing)
        self.assertEqual((calls, regions), ([], []))
        self.assertEqual(value['units'][0]['content'].strip(), TEXT)
        self.assertIn('page 1: dependency_missing:ocr_models_missing', value['unread_ranges'])

    def test_form_without_image_is_not_a_reason_to_ocr(self):
        # 이전에는 그림이 아닌 서식 묶음(/XObject)만 있어도 전체 쪽 OCR로 대체했다.
        value, calls, regions = self.convert([(True, None, True)])
        self.assertEqual((calls, regions), ([], []))
        self.assertEqual(value['units'][0]['content'].strip(), TEXT)

    def test_empty_or_unreadable_embedded_text_still_uses_whole_page_ocr(self):
        garbled = '\ue001\ue002\ue003\ue004 \ue005\ufffd'
        value, calls, _ = self.convert([(False, None, False), (True, None, False)], extracted=['', garbled])
        self.assertEqual(len(calls), 2)
        self.assertEqual([unit['content'] for unit in value['units']], ['OCR TEXT', 'OCR TEXT'])
        self.assertIn('page 2: pdf_text_replacement_private_or_control_characters_ocr_used', value['warnings'])
        self.assertNotIn('page 1: pdf_text_empty_ocr_used', value['warnings'])

    def test_unreadable_text_with_ocr_disabled_is_reported_unread(self):
        value, calls, _ = self.convert([(True, None, False)], ocr='never', extracted=['\ue001\ue002\ue003\ue004'])
        self.assertEqual(calls, [])
        self.assertIn('page 1: ocr_required_but_disabled', value['unread_ranges'])
        self.assertFalse(value['complete'])

    def test_explicit_always_still_ocrs_every_page(self):
        value, calls, regions = self.convert([(True, 80, False)], ocr='always')
        self.assertEqual((len(calls), regions), (1, []))
        self.assertEqual(value['units'][0]['content'], 'OCR TEXT')

    def test_unknown_image_position_falls_back_to_whole_page_ocr(self):
        with patch.object(formats, 'pdf_image_regions', side_effect=RuntimeError('broken')):
            value, calls, regions = self.convert([(True, 80, False)])
        self.assertEqual((len(calls), regions), (1, []))
        self.assertIn('page 1: pdf_image_size_unknown_whole_page_ocr_kept', value['warnings'])

    def test_text_readability_signals(self):
        self.assertIsNone(formats.pdf_text_problem('입력 화면(Form) 제출 조건\nAPI 검증 중 (비활성)'))
        self.assertIsNone(formats.pdf_text_problem('Q&A'))
        # 긴 정상 문장 안의 몇 개 사용자 정의 글머리 기호는 깨짐으로 보지 않는다.
        self.assertIsNone(formats.pdf_text_problem('\uf0a7 ' + '정상 문장입니다 ' * 5 + '\uf0a7'))
        self.assertEqual(formats.pdf_text_problem(' \n '), 'pdf_text_empty')
        self.assertEqual(formats.pdf_text_problem('\x01\x02\x03 abc'), 'pdf_text_replacement_private_or_control_characters')
        self.assertEqual(formats.pdf_text_problem('→ ← ↑ ↓ ■ □ ● ○ ◆ ◇ a'), 'pdf_text_mostly_symbols')


def line(text, score=98.0, left=0, top=0, width=None, height=20):
    """엔진이 돌려주는 글자 조각 하나를 만든다."""
    return {'text': text, 'score': score, 'left': left, 'top': top,
            'right': left + (width or len(text) * 12), 'bottom': top + height}


def stacked(*texts, score=98.0):
    return [line(text, score, top=index * 30) for index, text in enumerate(texts)]


class RegionOcrTests(unittest.TestCase):
    """그림 한 장 읽기의 잡음 거르기와 다시 읽어야 할 그림 고르기(D-198)."""

    def read(self, lines):
        from PIL import Image
        with patch.object(picture_ocr, 'read_lines', return_value=lines):
            return formats.ocr_region_text(Image.new('RGB', (200, 100), 'white'), None)

    def test_background_noise_and_empty_picture_are_discarded(self):
        self.assertIsNone(self.read([]))
        self.assertIsNone(self.read(stacked('ie살어6iy', '오늣ㅏ1', score=35.0)))
        self.assertIsNone(self.read(stacked('OTA')))

    def test_confident_screen_text_is_kept_without_review(self):
        found = self.read(stacked('배포 목록과 상태', '한라호 실패 2026-10-28'))
        self.assertEqual((found['text'], found['low_confidence'], found['code'], found['warnings']),
                         ('배포 목록과 상태\n한라호 실패 2026-10-28', False, False, []))

    def test_low_average_or_many_weak_letters_need_review(self):
        self.assertTrue(self.read(stacked('배포 목록과 상태 화면', score=85.0))['low_confidence'])
        mixed = [*stacked('배포 목록과 상태 화면을 엽니다'), line('흐린 글자 여섯', 70.0, top=60)]
        self.assertTrue(self.read(mixed)['low_confidence'])

    def test_confident_code_picture_still_needs_another_reading(self):
        # 실제로 빠진 사례: 원문은 page - 1인데 신뢰도 98로 page 1이 나왔다.
        found = self.read(stacked('toSearchParams.ts', 'export function toSearchParams({ status, page }) {',
                                  'return { status, page: page 1 };', '}'))
        self.assertEqual((found['code'], found['low_confidence']), (True, True))
        self.assertEqual(found['warnings'], [formats.CODE_PICTURE])

    def test_ordinary_sentences_with_code_words_are_not_code(self):
        found = self.read(stacked('import 품목과 class 등급 안내', 'return 화물 접수 절차', '담당자가 확인합니다'))
        self.assertFalse(found['code'])

    def test_engine_error_is_reported_without_its_message(self):
        from PIL import Image
        with patch.object(picture_ocr, 'read_lines', side_effect=RuntimeError('/private/path')), \
                self.assertRaises(formats.OcrFailure) as caught:
            formats.ocr_region_text(Image.new('RGB', (200, 100), 'white'), None)
        self.assertEqual(str(caught.exception), 'ocr_engine_failed')


class PageOcrTests(unittest.TestCase):
    """스캔한 쪽 전체 읽기의 방향과 확인 표시."""

    def read(self, *readings):
        from PIL import Image
        notes, sizes, answers = [], [], list(readings)

        def lines(engine, image):
            sizes.append(image.size)
            return answers.pop(0)
        with patch.object(formats, 'ocr_engine', return_value=None), \
                patch.object(picture_ocr, 'read_lines', side_effect=lines):
            text = formats.ocr_image(Image.new('RGB', (200, 100), 'white'),
                                     note=lambda code, **kwargs: notes.append((code, kwargs['unread'])))
        return text, notes, sizes

    def test_confident_page_is_read_once_without_review(self):
        text, notes, sizes = self.read(stacked('선박 장비 점검 기록입니다', '담당자 확인을 마쳤습니다'))
        self.assertEqual(text, '선박 장비 점검 기록입니다\n담당자 확인을 마쳤습니다')
        self.assertNotIn((formats.LOW_CONFIDENCE, True), notes)
        self.assertEqual(sizes, [(200, 100)])

    def test_short_page_is_kept_for_review_even_when_confident(self):
        text, notes, _ = self.read(stacked('접수 번호 2512'))
        self.assertEqual(text, '접수 번호 2512')
        self.assertIn((formats.LOW_CONFIDENCE, True), notes)

    def test_sideways_page_uses_the_angle_that_reads_across(self):
        sideways = [line('선박 장비 점검 기록', 97.0, left=30 * index, width=20, height=180) for index in range(3)]
        upright = stacked('선박 장비 점검 기록', '선박 장비 점검 기록', '선박 장비 점검 기록', score=97.0)
        text, notes, sizes = self.read(sideways, upright, stacked('뒤집힌 글자', score=30.0))
        self.assertEqual(text.splitlines()[0], '선박 장비 점검 기록')
        self.assertIn(('ocr_orientation_corrected_manual_review_required', False), notes)
        self.assertEqual(sizes, [(200, 100), (100, 200), (100, 200)])

    def test_upside_down_retry_keeps_first_text_unless_clearly_better(self):
        first = stacked('흐린 선박 장비 점검 기록입니다', score=60.0)
        for candidate in (stacked('뒤집은 결과도 여전히 흐립니다요', score=62.0), stacked('짧음', score=99.0), []):
            with self.subTest(candidate=candidate):
                text, notes, _ = self.read(first, candidate)
                self.assertEqual(text, '흐린 선박 장비 점검 기록입니다')
                self.assertIn((formats.LOW_CONFIDENCE, True), notes)


class ReadingOrderTests(unittest.TestCase):
    def test_table_cells_on_one_line_stay_together(self):
        cells = [line(text, left=column * 200, top=row * 30 + column) for row in range(6)
                 for column, text in enumerate((f'ota-{row}', '한라호', '실패'))]
        self.assertEqual(picture_ocr.reading_text(cells).splitlines()[:2], ['ota-0 한라호 실패', 'ota-1 한라호 실패'])

    def test_two_columns_of_sentences_are_read_one_after_another(self):
        page = [line('두 단 전체에 걸친 제목입니다', left=100, top=0, width=700)]
        page += [line(f'{side} 단의 {row}번째 문장이 이어집니다', left=x, top=60 + row * 30, width=400)
                 for side, x in (('왼쪽', 0), ('오른쪽', 500)) for row in range(6)]
        rows = picture_ocr.reading_text(page).splitlines()
        self.assertEqual((rows[0], rows[1][:2], rows[6][:2], rows[7][:3]), ('두 단 전체에 걸친 제목입니다', '왼쪽', '왼쪽', '오른쪽'))


class ModelInstallTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.directory = Path(temporary.name) / 'models'
        raw = b'fixed model'
        self.models = {'one.onnx': {'url': 'https://example.test/one', 'sha256': sha256(raw).hexdigest()}}
        self.raw, self.calls = raw, []

    def fetch(self, raw):
        return lambda url: self.calls.append(url) or BytesIO(raw)

    def test_missing_model_is_fetched_once_and_changed_file_is_replaced(self):
        with patch.object(picture_ocr, 'MODELS', self.models):
            self.assertEqual(picture_ocr.model_problem(self.directory), 'models_missing')
            picture_ocr.install_models(self.directory, fetch=self.fetch(self.raw))
            picture_ocr.install_models(self.directory, fetch=self.fetch(self.raw))
            self.assertEqual(len(self.calls), 1)
            self.assertIsNone(picture_ocr.model_problem(self.directory))
            (self.directory / 'one.onnx').write_bytes(b'changed')
            self.assertEqual(picture_ocr.model_problem(self.directory), 'models_changed')

    def test_wrong_download_is_never_published(self):
        with patch.object(picture_ocr, 'MODELS', self.models), self.assertRaises(ValueError):
            picture_ocr.install_models(self.directory, fetch=self.fetch(b'other bytes'))
        self.assertEqual(list(self.directory.iterdir()), [])


if __name__ == '__main__':
    unittest.main()
