"""Windows용 묶음의 실제 파일 경계와 실패 보존을 검증한다."""

from concurrent.futures import ThreadPoolExecutor
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import struct
import tempfile
from threading import Barrier
import unittest
import zipfile
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().parents[2] / 'scripts/prepare-windows-runtime.py'
SPEC = importlib.util.spec_from_file_location('windows_runtime', SCRIPT)
runtime = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(runtime)


def pe():
    """파일 이름이 아닌 PE CPU 검증을 거치는 작은 x64 실행 파일 표본이다."""
    data = bytearray(70)
    data[:2] = b'MZ'
    struct.pack_into('<I', data, 60, 64)
    data[64:68] = b'PE\0\0'
    struct.pack_into('<H', data, 68, 0x8664)
    return bytes(data)


class PictureReaderBundleTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.staging = self.root / 'staging'
        (self.staging / 'python').mkdir(parents=True)
        model = self.root / 'download'
        model.write_bytes(b'model')
        self.lock = {'ocr': {'models': [{'filename': 'korean.onnx'}]},
                     'cpp_runtime': {'filename': 'runtime.whl', 'version': '1.0.0'}}
        self.downloads = {'korean.onnx': model, 'runtime.whl': self.root / 'runtime.whl'}
        self.cpp_runtime()

    def cpp_runtime(self, **contents):
        """필요한 DLL 두 개와 쓰지 않는 파일이 함께 든 wheel 표본이다."""
        with zipfile.ZipFile(self.root / 'runtime.whl', 'w') as archive:
            for name in (*runtime.VC_RUNTIME, 'vcomp140.dll'):
                archive.writestr(f'msvc_runtime-1.0.0.data/data/{name}', contents.get(name, pe()))

    def test_places_model_and_cpp_runtime_beside_bundled_python(self):
        runtime.install_ocr(self.lock, self.downloads, self.staging)
        self.assertEqual((self.staging / runtime.OCR_MODELS / 'korean.onnx').read_bytes(), b'model')
        for name in runtime.VC_RUNTIME:
            self.assertEqual((self.staging / 'python' / name).read_bytes(), pe())
        self.assertFalse((self.staging / 'python/vcomp140.dll').exists())

    def test_keeps_dll_shipped_with_python_and_rejects_wrong_cpu(self):
        kept, wrong = runtime.VC_RUNTIME[:2]
        (self.staging / 'python' / kept).write_bytes(b'python')
        self.cpp_runtime(**{wrong: b'not a PE file'})
        with self.assertRaisesRegex(ValueError, 'windows_executable_required'):
            runtime.install_ocr(self.lock, self.downloads, self.staging)
        self.assertEqual((self.staging / 'python' / kept).read_bytes(), b'python')

    def test_removes_unused_package_files_and_reports_renamed_ones(self):
        packages = self.root / 'site-packages'
        for name in (*runtime.UNUSED_FILES, *(f'{folder}/used.pyd' for folder in runtime.UNUSED_FOLDERS), 'cv2/cv2.pyd'):
            (packages / name).parent.mkdir(parents=True, exist_ok=True)
            (packages / name).write_bytes(b'data')
        runtime.remove_unused(packages)
        self.assertEqual([path.name for path in packages.rglob('*') if path.is_file()], ['cv2.pyd'])
        with self.assertRaises(FileNotFoundError):
            runtime.remove_unused(packages)

    def test_lock_with_other_model_than_reader_is_rejected(self):
        project = SCRIPT.parents[2]
        lock = json.loads((project / 'app/config/windows-runtime.lock.json').read_text(encoding='utf-8'))
        runtime.validate_lock(lock, project)
        lock['ocr']['models'][0]['sha256'] = '0' * 64
        with self.assertRaisesRegex(ValueError, 'ocr_models_changed'):
            runtime.validate_lock(lock, project)


class RuntimePublicationTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.source = self.root / 'tools/question_cli.py'
        self.source.parent.mkdir()
        self.source.write_bytes(b'old')
        (self.root / '.agent').mkdir()
        for name in ('requirements.txt', 'requirements.lock', '.agent/ontology_semantics.md'):
            (self.root / name).write_bytes(b'')
        self.app = self.root / 'app'
        self.app.mkdir()
        (self.app / 'package.json').write_text('{"version":"1.0.0"}')

    def package(self):
        """실제 ZIP 생성기를 임시 프로젝트의 기본 출력에 실행한다."""
        spec = importlib.util.spec_from_file_location('personal', SCRIPT.with_name('package-personal-runtime.py'))
        personal = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(personal)
        with patch.object(personal, '__file__', str(self.app / 'scripts/package-personal-runtime.py')), \
                patch('sys.argv', ['package-personal-runtime.py']), patch('builtins.print'):
            personal.main()

    def test_failed_rebuild_preserves_zip_and_checksum(self):
        self.package()
        archive = self.app / 'release/llm-wiki-personal-runtime-1.0.0.zip'
        checksum = archive.with_suffix('.zip.sha256')
        previous = archive.read_bytes(), checksum.read_bytes()
        write = zipfile.ZipFile.write

        def remove_last(bundle, path, *args):
            if path == self.source:
                path.unlink()
            return write(bundle, path, *args)

        with patch.object(zipfile.ZipFile, 'write', remove_last), self.assertRaises(FileNotFoundError):
            self.package()
        self.assertEqual((archive.read_bytes(), checksum.read_bytes()), previous)
        self.source.write_bytes(b'new')
        replace = os.replace

        def fail_checksum(source, target):
            if Path(target) == checksum:
                raise OSError('체크섬 교체 실패')
            return replace(source, target)

        with patch.object(os, 'replace', fail_checksum), self.assertRaisesRegex(OSError, '체크섬'):
            self.package()
        self.assertEqual((archive.read_bytes(), checksum.read_bytes()), previous)
        self.package()
        self.assertNotEqual(archive.read_bytes(), previous[0])
        self.assertEqual(checksum.read_text(), f'{runtime.sha256(archive)}  {archive.name}\n')

    def test_competing_cache_publications_never_expose_a_second_link(self):
        body = b'asset'
        asset = {'filename': 'input.zip', 'url': 'https://example.invalid/input.zip',
                 'sha256': hashlib.sha256(body).hexdigest()}
        cache = self.root / 'cache'
        start = Barrier(2)
        links = []
        link = os.link

        def download(url, **kwargs):
            response = io.BytesIO(body)
            response.url = url
            start.wait(timeout=5)
            return response

        def observe_link(source, target):
            link(source, target)
            links.append(target.stat().st_nlink)

        with patch.object(runtime, 'urlopen', download), patch.object(os, 'link', observe_link), \
                ThreadPoolExecutor(2) as pool:
            builds = [pool.submit(runtime.fetch, asset, cache) for _ in range(2)]
            for build in builds:
                self.assertEqual(build.result(), cache / 'input.zip')
            self.assertEqual(links, [])
            cached = runtime.fetch(asset, cache)
            self.assertEqual(cached.stat().st_nlink, 1)
            self.assertEqual(cached.read_bytes(), body)
            link(cached, cache / 'other')
            with self.assertRaisesRegex(ValueError, 'unsafe_input_file'):
                runtime.fetch(asset, cache)
            self.assertEqual((cache / 'other').read_bytes(), body)

    def test_recovers_only_matching_interrupted_download(self):
        cache = self.root / 'cache'
        cache.mkdir()
        with tempfile.NamedTemporaryFile(prefix='.download-', dir=cache, delete=False) as stream:
            stream.write(b'asset')
            pending = Path(stream.name)
        cached = cache / 'input.zip'
        os.link(pending, cached)
        unrelated = cache / '.download-abcdefgh'
        unrelated.write_bytes(b'asset')
        asset = {'filename': cached.name, 'url': 'https://example.invalid/input.zip', 'sha256': '0' * 64}
        with patch.object(runtime, 'urlopen', side_effect=AssertionError):
            with self.assertRaisesRegex(ValueError, 'unsafe_input_file'):
                runtime.fetch(asset, cache)
            self.assertTrue(pending.exists())
            asset['sha256'] = runtime.sha256(cached)
            self.assertEqual(runtime.fetch(asset, cache), cached)
            self.assertFalse(pending.exists())
            self.assertEqual(cached.stat().st_nlink, 1)
            self.assertEqual(unrelated.read_bytes(), b'asset')

    def test_source_changed_after_copy_cannot_be_published_or_verified(self):
        lock = self.root / 'lock.json'
        lock.write_text(json.dumps({
            'python': {'filename': 'python.zip', 'version': '3.13.0'},
            'cpp_runtime': {'filename': 'runtime.whl', 'version': '1.0.0'},
            'ocr': {'models': [], 'version': '1'}, 'requirements_sha256': '', 'wheels': [],
        }))
        output = self.root / 'runtime'
        bundle = self.root / 'python.zip'
        with zipfile.ZipFile(bundle, 'w') as archive:
            for name in ('python.exe', 'python313.dll', *runtime.VC_RUNTIME):
                archive.writestr(name, pe())
            for name in (*runtime.UNUSED_FILES, 'pythonwin/win32ui.pyd', 'onnxruntime/capi/onnxruntime.dll', 'pywin32.pth',
                         'pywin32_system32/pywintypes313.dll', 'win32/win32api.pyd', 'win32/win32job.pyd'):
                archive.writestr('Lib/site-packages/' + name, pe())

        install = runtime.install_ocr

        def change_source(*args):
            install(*args)
            self.source.write_bytes(b'new')

        with patch.object(runtime, 'validate_lock'), patch.object(runtime, 'fetch', return_value=bundle), \
                patch.object(runtime, 'install_ocr', side_effect=change_source):
            with self.assertRaisesRegex(ValueError, 'runtime_sources_changed'):
                runtime.prepare(lock, self.root, output, project=self.root)
            self.assertFalse(output.exists())
            runtime.prepare(lock, self.root, output, project=self.root)
            self.assertTrue(runtime.verify(lock, output, project=self.root)['verified'])
            manifest = output / 'runtime-manifest.json'
            info = json.loads(manifest.read_text())
            name = 'tools/question_cli.py'
            (output / name).write_bytes(b'old')
            info['files'][name] = runtime.sha256(output / name)
            manifest.write_text(json.dumps(info))
            with self.assertRaisesRegex(ValueError, 'runtime_sources_changed'):
                runtime.verify(lock, output, project=self.root)


if __name__ == '__main__':
    unittest.main()
