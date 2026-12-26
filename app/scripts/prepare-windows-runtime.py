"""해시로 고정한 Windows Python·글자 인식 모델·Office와 개인 소스를 새 설치용 폴더에 조립한다."""

import argparse
from contextlib import contextmanager
import ctypes
import hashlib
import importlib.util
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import struct
import subprocess
import sys
import tempfile
from urllib.parse import urlparse
from urllib.request import urlopen
import zipfile


APP = Path(__file__).resolve().parents[1]
PROJECT = APP.parent
SHA256 = re.compile(r"[0-9a-f]{64}\Z")


def sha256(path):
    """큰 다운로드도 한 번에 메모리에 읽지 않고 검증한다."""
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def safe_relative(name):
    """Windows에서 다른 위치로 해석될 경로와 예약 이름을 거부한다."""
    name = name.replace('\\', '/')
    parts = name.rstrip('/').split('/')
    reserved = {'CON', 'PRN', 'AUX', 'NUL', *(f'COM{i}' for i in range(1, 10)),
                *(f'LPT{i}' for i in range(1, 10))}
    if (not name or name.startswith('/') or any(
            not part or part in {'.', '..'} or ':' in part or '\x00' in part
            or any(ord(char) < 32 for char in part) or part.endswith((' ', '.'))
            or part.split('.')[0].upper() in reserved for part in parts)):
        raise ValueError('unsafe_archive_path')
    return PurePosixPath(*parts)


def normal_file(path):
    """캐시와 준비한 입력에서 링크·특수 파일을 다운로드 성공으로 간주하지 않는다."""
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise ValueError('unsafe_input_file')


def plain_directory(path):
    """사용자가 지정한 출력/캐시의 심볼릭 링크 경계를 따라 쓰지 않는다."""
    for part in (path, *path.parents):
        if part.is_symlink():
            raise ValueError('unsafe_directory')
        if part.exists() and not part.is_dir():
            raise ValueError('not_a_directory')


@contextmanager
def asset_lock(destination):
    """프로세스가 종료되면 풀리는 잠금을 사용하고, 대기자가 있는 잠금 파일은 유지한다."""
    path = destination.with_name('.' + destination.name + '.lock')
    if path.exists() or path.is_symlink():
        normal_file(path)
    with path.open('a+b') as stream:
        normal_file(path)
        if os.name == 'nt':
            import msvcrt
            stream.seek(0)
            msvcrt.locking(stream.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl
            fcntl.flock(stream, fcntl.LOCK_EX)
        yield


def publish_asset(source, target):
    """기존 항목을 교체하거나 임시 하드 링크를 노출하지 않고 한 번에 이름을 바꾼다."""
    if os.name == 'nt':
        os.rename(source, target)
        return
    libc = ctypes.CDLL(None, use_errno=True)
    if sys.platform == 'darwin':
        # renamex_np의 RENAME_EXCL
        result = libc.renamex_np(os.fsencode(source), os.fsencode(target), 0x00000004)
    else:
        # Linux renameat2의 AT_FDCWD, RENAME_NOREPLACE
        result = libc.renameat2(-100, os.fsencode(source), -100, os.fsencode(target), 1)
    if result:
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code), str(target))


def recover_download(destination, digest):
    """이전 버전이 공개 직후 중단한 경우 같은 캐시의 검증된 임시 링크만 해제한다."""
    info = destination.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 2:
        return
    if os.name == 'posix' and (info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) != 0o600):
        return
    for path in destination.parent.glob('.download-*'):
        if path == destination or not re.fullmatch(r'\.download-[a-z0-9_]{8}', path.name):
            continue
        try:
            if not os.path.samestat(info, path.lstat()):
                continue
            if (sha256(destination) == digest and os.path.samestat(info, destination.lstat())
                    and os.path.samestat(info, path.lstat())):
                path.unlink()
            return
        except FileNotFoundError:
            continue


def fetch(asset, cache):
    """고정 HTTPS 원본을 검증한 뒤 원자적으로 캐시에 공개한다."""
    name = safe_relative(asset['filename'])
    if len(name.parts) != 1 or not SHA256.fullmatch(asset['sha256']):
        raise ValueError('invalid_asset_lock')
    if urlparse(asset['url']).scheme != 'https':
        raise ValueError('https_asset_required')
    plain_directory(cache)
    cache.mkdir(parents=True, exist_ok=True)
    destination = cache / str(name)
    with asset_lock(destination):
        if destination.exists() or destination.is_symlink():
            recover_download(destination, asset['sha256'])
            normal_file(destination)
            if sha256(destination) != asset['sha256']:
                raise ValueError('cached_asset_hash_mismatch: ' + str(name))
            return destination
    descriptor, temporary_name = tempfile.mkstemp(prefix='.download-', dir=cache)
    temporary = Path(temporary_name)
    try:
        with os.fdopen(descriptor, 'wb') as output, urlopen(asset['url'], timeout=60) as response:
            if urlparse(response.url).scheme != 'https':
                raise ValueError('https_redirect_required')
            shutil.copyfileobj(response, output)
        normal_file(temporary)
        if sha256(temporary) != asset['sha256']:
            raise ValueError('download_hash_mismatch: ' + str(name))
        with asset_lock(destination):
            try:
                publish_asset(temporary, destination)
                temporary = None
            except FileExistsError:
                recover_download(destination, asset['sha256'])
                normal_file(destination)
                if sha256(destination) != asset['sha256']:
                    raise ValueError('concurrent_asset_hash_mismatch')
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    return destination


def extract_zip(source, destination, *, wheel=False):
    """전체 경로를 먼저 검사하고 wheel의 설치 scheme을 앱 전용 Python에 펼친다."""
    with zipfile.ZipFile(source) as archive:
        entries = []
        seen = set()
        for entry in archive.infolist():
            relative = safe_relative(entry.filename)
            mode = entry.external_attr >> 16
            if stat.S_ISLNK(mode) or (stat.S_IFMT(mode) not in (0, stat.S_IFREG, stat.S_IFDIR)):
                raise ValueError('archive_link_or_special_file')
            target = destination / Path(*relative.parts)
            if wheel and relative.parts[0].endswith('.data'):
                if len(relative.parts) < 3:
                    if entry.is_dir():
                        continue
                    raise ValueError('invalid_wheel_data')
                scheme = relative.parts[1]
                roots = {'purelib': destination, 'platlib': destination,
                         'scripts': destination.parents[1] / 'Scripts',
                         'headers': destination.parents[1] / 'Include',
                         'data': destination.parents[1]}
                if scheme not in roots:
                    raise ValueError('unknown_wheel_scheme')
                target = roots[scheme] / Path(*relative.parts[2:])
            key = str(target).casefold()
            if key in seen:
                raise ValueError('duplicate_archive_path')
            seen.add(key)
            if target.exists() and not entry.is_dir():
                raise ValueError('archive_would_overwrite_file')
            entries.append((entry, target))
        for entry, target in entries:
            if entry.is_dir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                with archive.open(entry) as source_stream, target.open('xb') as output:
                    shutil.copyfileobj(source_stream, output)


OCR_MODELS = Path('python/share/llm-wiki-ocr')
# onnxruntime은 Visual C++ 런타임을 쓰지만 embeddable Python에는 msvcp140.dll이 없다. 재배포 패키지를 설치하지 않은
# PC에서도 열리도록 같은 묶음의 Office에 든 Microsoft 서명 DLL을 python.exe 옆에 둔다.
VC_RUNTIME = ('msvcp140.dll', 'msvcp140_1.dll')


# 글자 읽기에 쓰지 않는데 큰 wheel 파일. 우리가 지정한 모델 두 개와 그림 처리만 필요하다.
UNUSED_FILES = (
    'rapidocr/models/PP-OCRv6_det_small.onnx',
    'rapidocr/models/PP-OCRv6_rec_small.onnx',
    'rapidocr/models/ch_ppocr_mobile_v2.0_cls_mobile.onnx',
    'cv2/opencv_videoio_ffmpeg510_64.dll',
)


def remove_unused(packages):
    """이름이 바뀌면 조용히 다시 커지지 않도록 없는 파일은 오류로 알린다."""
    for name in UNUSED_FILES:
        (packages / name).unlink()


def install_ocr(lock, downloads, staging):
    """실행기가 찾는 위치에 고정한 글자 인식 모델과 필요한 DLL을 둔다. 첫 실행 때 내려받지 않는다."""
    models = staging / OCR_MODELS
    models.mkdir(parents=True)
    for asset in lock['ocr']['models']:
        shutil.copyfile(downloads[asset['filename']], models / asset['filename'])
    for name in VC_RUNTIME:
        source, target = staging / 'office/program' / name, staging / 'python' / name
        if target.exists():
            continue
        validate_pe(source)
        shutil.copyfile(source, target)


def extract_office(source, destination, seven_zip, temporary):
    """공식 포터블의 Office 트리만 펼치며 설치 프로그램·시스템 설정을 실행하지 않는다."""
    listing = subprocess.run([str(seven_zip), 'l', '-slt', '-ba', str(source)],
                             check=True, capture_output=True, text=True).stdout
    expected = {}
    total = 0
    for block in listing.split('\n\n'):
        fields = dict(line.split(' = ', 1) for line in block.splitlines() if ' = ' in line)
        name = fields.get('Path', '').replace('\\', '/')
        if not name.startswith('App/libreoffice/'):
            continue
        relative = safe_relative(name)
        if 'Symbolic Link' in fields or 'Hard Link' in fields:
            raise ValueError('office_archive_link')
        if fields.get('Folder') == '+':
            continue
        key = relative.as_posix().casefold()
        if key in expected:
            raise ValueError('duplicate_office_archive_path')
        # NSIS의 일부 생성 문자열 파일은 목록에 크기가 없다. 추출 뒤 실제 크기로 제한한다.
        size = int(fields['Size']) if fields.get('Size') else None
        if size is not None and size < 0:
            raise ValueError('invalid_office_archive_size')
        total += size or 0
        expected[key] = (relative, size)
    if not expected or len(expected) > 50000 or total > 2 * 1024 ** 3:
        raise ValueError('unexpected_office_archive')
    subprocess.run([str(seven_zip), 'x', '-y', '-bd', str(source),
                    'App/libreoffice/*', '-o' + str(temporary)],
                   check=True, capture_output=True)
    root = temporary / 'App/libreoffice'
    files = {}
    for path in temporary.rglob('*'):
        if path.is_symlink():
            raise ValueError('office_archive_link')
        if path.is_dir():
            continue
        normal_file(path)
        relative = path.relative_to(temporary)
        files[relative.as_posix().casefold()] = path
    if set(files) != set(expected):
        raise ValueError('unexpected_office_layout')
    if sum(path.stat().st_size for path in files.values()) > 2 * 1024 ** 3:
        raise ValueError('unexpected_office_archive')
    for key, (_, size) in expected.items():
        if size is not None and files[key].stat().st_size != size:
            raise ValueError('office_file_size_mismatch')
    # 실행에 필요한 전체 필터/공유 자료와 원배포의 라이선스를 함께 보존한다.
    for name in ('program/soffice.exe', 'program/soffice.bin', 'program/mergedlo.dll',
                 'program/sal3.dll', 'program/vcruntime140.dll', 'program/vcruntime140_1.dll',
                 'program/msvcp140.dll'):
        validate_pe(root / name)
    for name in ('program/bootstrap.ini', 'program/fundamental.ini',
                 'program/version.ini', 'share/registry/main.xcd', 'license.txt',
                 'LICENSE.html', 'NOTICE', 'CREDITS.fodt'):
        normal_file(root / name)
    prune_office_languages(root)
    if destination.exists() or destination.is_symlink():
        raise FileExistsError('office_output_exists')
    root.rename(destination)


# 문서 변환은 화면 없이 실행하며 맞춤법 검사·메뉴 번역을 쓰지 않는다. 사용하는 영어·한국어만 남겨
# 다국어판의 사전(약 167MB)과 메뉴 번역(약 36MB)을 줄인다. 영어 기본 메뉴는 프로그램에 내장돼 있다.
OFFICE_DICTIONARIES = {'dict-en', 'dict-ko'}
OFFICE_UI_LANGUAGES = {'en_GB', 'ko'}


def prune_office_languages(root):
    """추출·검증을 마친 Office 트리에서 영어·한국어 외의 사전과 메뉴 번역 폴더만 지운다."""
    extensions = root / 'share/extensions'
    resources = root / 'program/resource'
    removed = []
    if extensions.is_dir():
        removed.extend(path for path in extensions.iterdir()
                       if path.is_dir() and path.name.startswith('dict-') and path.name not in OFFICE_DICTIONARIES)
    if resources.is_dir():
        removed.extend(path for path in resources.iterdir()
                       if path.is_dir() and path.name not in OFFICE_UI_LANGUAGES)
    for path in removed:
        if path.is_symlink():
            raise ValueError('office_archive_link')
        shutil.rmtree(path)
    return sorted(path.relative_to(root).as_posix() for path in removed)


def validate_pe(path):
    """다른 OS/CPU 바이너리를 이름만 바꾸어 넣지 않도록 PE x64를 확인한다."""
    with path.open('rb') as stream:
        header = stream.read(64)
        if len(header) != 64 or header[:2] != b'MZ':
            raise ValueError('windows_executable_required')
        stream.seek(struct.unpack_from('<I', header, 60)[0])
        pe = stream.read(6)
        if pe[:4] != b'PE\0\0' or len(pe) != 6 or struct.unpack_from('<H', pe, 4)[0] != 0x8664:
            raise ValueError('windows_x64_required')


def ocr_models(project):
    """실행기가 요구하는 모델 이름과 hash. 다르면 설치판의 글자 읽기가 시작되지 않으므로 묶기 전에 막는다."""
    spec = importlib.util.spec_from_file_location('picture_ocr', project / 'core/client/picture_ocr.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return {name: model['sha256'] for name, model in module.MODELS.items()}


def validate_lock(lock, project):
    """소스의 고정 의존성이 바뀌면 예전 번들을 묵시적으로 재사용하지 않는다."""
    if lock['schema_version'] != 1 or sha256(project / 'requirements.lock') != lock['requirements_sha256']:
        raise ValueError('requirements_lock_changed')
    if not re.fullmatch(r'3\.13\.\d+', lock['python']['version']):
        raise ValueError('unsupported_embedded_python')
    office = lock.get('office', {})
    if (office.get('format') != 'libreoffice-portable-nsis'
            or not re.fullmatch(r'\d+\.\d+\.\d+', office.get('version', ''))
            or urlparse(office.get('source_url', '')).scheme != 'https'):
        raise ValueError('invalid_office_lock')
    models = {asset['filename']: asset['sha256'] for asset in lock['ocr']['models']}
    if models != ocr_models(project):
        raise ValueError('ocr_models_changed')
    names = set()
    for asset in lock['wheels']:
        filename = asset['filename']
        if not filename.endswith('.whl') or not any(tag in filename for tag in ('-win_amd64.whl', '-any.whl')):
            raise ValueError('unsupported_wheel_platform')
        parts = filename[:-4].rsplit('-', 3)
        if len(parts) != 4:
            raise ValueError('invalid_wheel_name')
        _, python_tag, abi, _ = parts
        if abi not in ('none', 'abi3', 'cp313') or (abi == 'cp313' and python_tag != 'cp313'):
            raise ValueError('unsupported_wheel_python')
        distribution, version = parts[0].split('-')[:2]
        names.add((re.sub(r'[-_.]+', '-', distribution).lower(), version))
    for line in (project / 'requirements.lock').read_text().splitlines():
        if not line.strip() or line.startswith('#'):
            continue
        requirement = line.split(';', 1)[0].strip()
        name, version = requirement.split('==')
        if (re.sub(r'[-_.]+', '-', name).lower(), version) not in names:
            raise ValueError('locked_dependency_missing: ' + name)


def source_files(project):
    """기존 ZIP 생성기의 허용 목록을 재사용한다."""
    spec = importlib.util.spec_from_file_location('personal_runtime_sources',
                                                 APP / 'scripts/package-personal-runtime.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.source_files(project)


def check_sources(project, manifest):
    """현재 소스 목록과 해시를 복사한 파일 및 기록된 소스 양쪽에 대조한다."""
    current = {path.relative_to(project).as_posix(): sha256(path) for path in source_files(project)}
    if current != manifest['sources'] or any(
            manifest['files'].get(name) != digest for name, digest in current.items()):
        raise ValueError('runtime_sources_changed')


def verify(lock_path, output, *, project=PROJECT):
    """현재 소스·고정 입력·실제 묶음이 모두 같을 때만 패키징을 허용한다."""
    lock = json.loads(lock_path.read_text())
    validate_lock(lock, project)
    manifest_path = output / 'runtime-manifest.json'
    normal_file(manifest_path)
    manifest = json.loads(manifest_path.read_text())
    if manifest['lock_sha256'] != sha256(lock_path):
        raise ValueError('runtime_asset_lock_changed')
    check_sources(project, manifest)
    files = {}
    plain_directory(output)
    for path in output.rglob('*'):
        if path.is_symlink():
            raise ValueError('runtime_symlink')
        if path.is_file() and path != manifest_path:
            normal_file(path)
            files[path.relative_to(output).as_posix()] = sha256(path)
    if files != manifest['files']:
        raise ValueError('runtime_payload_changed')
    return {'output': str(output), 'verified': True, 'file_count': len(files),
            'windows_execution_verified': False}


def prepare(lock_path, cache, output, seven_zip, *, project=PROJECT):
    """모든 조립·검증이 끝난 새 폴더만 공개하고 기존 출력은 보존한다."""
    if output.exists() or output.is_symlink():
        raise FileExistsError('runtime_output_exists_choose_new_directory')
    plain_directory(output.parent)
    lock = json.loads(lock_path.read_text())
    validate_lock(lock, project)
    sources = source_files(project)
    assets = [lock['python'], lock['office'], *lock['ocr']['models'], *lock['wheels']]
    downloads = {asset['filename']: fetch(asset, cache) for asset in assets}
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.windows-runtime-', dir=output.parent) as scratch:
        staging = Path(scratch) / 'personal-runtime'
        staging.mkdir()
        for path in sources:
            target = staging / path.relative_to(project)
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(path, target)
        python = staging / 'python'
        extract_zip(downloads[lock['python']['filename']], python)
        for asset in lock['wheels']:
            extract_zip(downloads[asset['filename']], python / 'Lib/site-packages', wheel=True)
        remove_unused(python / 'Lib/site-packages')
        # site가 pywin32.pth의 DLL 경로 초기화를 수행한다. 사용자 pip/PYTHONPATH는 쓰지 않는다.
        (python / 'python313._pth').write_text('python313.zip\n.\nLib/site-packages\n..\nimport site\n')
        extract_office(downloads[lock['office']['filename']], staging / 'office', seven_zip,
                       Path(scratch) / 'office-archive')
        install_ocr(lock, downloads, staging)
        for path in ('python/python.exe', 'python/python313.dll',
                     'python/Lib/site-packages/onnxruntime/capi/onnxruntime.dll'):
            validate_pe(staging / path)
        for path in ('python/Lib/site-packages/pywin32.pth',
                     'python/Lib/site-packages/pywin32_system32/pywintypes313.dll',
                     'python/Lib/site-packages/win32/win32api.pyd',
                     'python/Lib/site-packages/win32/win32job.pyd',
                     *(str(OCR_MODELS / asset['filename']) for asset in lock['ocr']['models'])):
            normal_file(staging / path)
        notice = ('LLM Wiki Windows personal runtime\n\n'
                  f"CPython {lock['python']['version']}: python/LICENSE.txt\n"
                  f"{lock['ocr']['version']} text models (PaddleOCR, converted by RapidOCR), Apache License 2.0: "
                  f"{OCR_MODELS.as_posix()}\n"
                  "Microsoft Visual C++ runtime for OCR: python/msvcp140*.dll\n"
                  f"LibreOffice {lock['office']['version']}: office/license.txt, office/LICENSE.html, office/NOTICE\n"
                  f"LibreOffice unmodified source: {lock['office']['source_url']}\n"
                  f"LibreOffice portable distribution: {lock['office']['url']}\n"
                  'Python package licenses: python/Lib/site-packages/*.dist-info/\n\n'
                  'This application-private runtime does not install Office or modify the system Python or PATH.\n'
                  'No account credentials, user documents, history or server are included.\n'
                  'Install Codex CLI or Claude Code separately and sign in with your own account.\n'
                  'Configure the server address and authentication in the application.\n'
                  'Updates replace this bundled runtime with the app; do not run pip/setup_runtime here.\n')
        (staging / 'THIRD_PARTY_NOTICES.txt').write_text(notice, encoding='utf-8')
        manifest = {'schema_version': 1, 'platform': 'win32', 'arch': 'x64',
                    'python_version': lock['python']['version'], 'ocr_version': lock['ocr']['version'],
                    'office_version': lock['office']['version'],
                    'office_source_url': lock['office']['source_url'],
                    'requirements_sha256': lock['requirements_sha256'],
                    'lock_sha256': sha256(lock_path), 'ai_cli_bundled': False,
                    'windows_execution_verified': False,
                    'files': {str(path.relative_to(staging).as_posix()): sha256(path)
                              for path in sorted(staging.rglob('*')) if path.is_file()}}
        # 복사 후 원본이 바뀌면 이전 코드를 새 원본의 해시로 공개하지 않는다.
        names = [path.relative_to(project).as_posix() for path in sources]
        manifest['sources'] = {name: manifest['files'][name] for name in names}
        (staging / 'runtime-manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
        check_sources(project, manifest)
        if output.exists() or output.is_symlink():
            raise FileExistsError('runtime_output_created_concurrently')
        staging.rename(output)
    return {'output': str(output), 'file_count': len(manifest['files']),
            'python': lock['python']['version'], 'ocr': lock['ocr']['version'],
            'office': lock['office']['version'],
            'windows_execution_verified': False}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('--lock', type=Path, default=APP / 'config/windows-runtime.lock.json')
    parser.add_argument('--cache-dir', type=Path, default=APP / 'release/windows-runtime-cache')
    parser.add_argument('--output-dir', type=Path, default=APP / 'release/windows-runtime/personal-runtime')
    parser.add_argument('--seven-zip', type=Path, help='7zz executable supporting NSIS extraction')
    parser.add_argument('--verify-only', action='store_true', help='Check existing payload against current source and lock')
    args = parser.parse_args(argv)
    if args.verify_only:
        result = verify(args.lock.absolute(), args.output_dir.absolute())
    else:
        if args.seven_zip is None:
            parser.error('--seven-zip is required when preparing a new bundle')
        result = prepare(args.lock.absolute(), args.cache_dir.absolute(), args.output_dir.absolute(),
                         args.seven_zip.absolute())
    print(json.dumps(result))


if __name__ == '__main__':
    main()
