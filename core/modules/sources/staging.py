"""업로드를 공개 전에 제한된 스트림으로 수신하고 UTF-8·hash를 고정한다."""

# staging은 업로드 중인 파일의 임시 보관 단계다. 여기서는 등록 카탈로그나 위키를 갱신하지 않는다.
# 읽은 바이트를 그대로 쓰면서 크기·문자 형식·내용 지문을 함께 계산한다.

import codecs
import fcntl
from hashlib import sha256
import os
import stat
from uuid import uuid4
from weakref import finalize

from core.common.sensitive import mask
from . import contracts as limits
from .contracts import StagedSource, SourceCorruptError, SourceLimitError, SourceTooLargeError, metadata
from . import files
from .formats import validate_binary

_LOCKED_PREFIX = "stage-"


def _reclaim_abandoned(store, root):
    """조정 잠금 안에서 새 수신기가 잠금을 놓고 남긴 공개 전 원본만 회수한다."""
    for name in files.entries(store, root, maximum=limits.MAX_SCAN_ENTRIES):
        # 구버전 수신기는 폴더를 잠그지 않으므로 사용 중인지 판별할 수 없다.
        if not name.startswith(_LOCKED_PREFIX) or not limits.ID.fullmatch(name.removeprefix(_LOCKED_PREFIX)):
            continue
        directory = root / name
        try:
            fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        except (FileNotFoundError, NotADirectoryError):
            continue
        try:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                continue
            names = files.entries(store, directory, maximum=limits.MAX_SCAN_ENTRIES)
            if names == ["original"]:
                original = directory / "original"
                info = original.lstat()
                if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > limits.MAX_SOURCE_BYTES:
                    continue
                original.unlink()
            elif names:
                # manifest나 다른 자료가 있으면 공개 여부를 추측하지 않는다.
                continue
            directory.rmdir()
        except FileNotFoundError:
            # 폴더를 연 직후 소유자가 정리를 마친 경우다.
            continue
        finally:
            os.close(fd)


def discard(self, staged):
    """이 호출이 만든 staging만 지운다. 정리 실패는 원래 저장 결과와 구분한다."""
    try:
        return _discard(self, staged)
    finally:
        if release := getattr(staged, "_release_lock", None):
            release()


def _discard(self, staged):
    failures = []
    if staged.consumed:
        # 이미 공개된 원본은 더 이상 임시 파일이 아니다. 이번 정리 대상에서 제외한다.
        return failures
    directory = staged.directory
    if (directory.parent != self.store.data_dir / "_incoming"
            or not limits.ID.fullmatch(directory.name.removeprefix(_LOCKED_PREFIX))):
        raise SourceCorruptError("The staging reference is invalid.")
    files.checked(self.store, directory)
    for path in (directory / "original", directory / "manifest.json", directory):
        try:
            if path == directory:
                path.rmdir()
            else:
                path.unlink(missing_ok=True)
        except FileNotFoundError:
            pass
        except OSError as error:
            failures.append({"path": path.relative_to(self.store.data_dir).as_posix(),
                             "error_type": type(error).__name__, "errno": error.errno})
    return failures


def _mask(store, staged):
    """글로 된 원본은 공개하기 전에 비밀번호·키·주민등록번호 값을 가린다(D-211). 그 밖의 바이트는 그대로다."""
    path = staged.directory / "original"
    with files.open_regular(store, path) as stream:
        raw = stream.read()
    text, counts = mask(raw.decode("utf-8"))
    if not counts:
        return
    masked = text.encode("utf-8")
    if len(masked) > limits.MAX_SOURCE_BYTES:
        raise SourceTooLargeError(len(masked))
    with open(path, "r+b", opener=lambda name, flags: os.open(name, flags | getattr(os, "O_NOFOLLOW", 0))) as stream:
        stream.write(masked)
        stream.truncate()
        stream.flush()
        os.fsync(stream.fileno())
    staged.size_bytes, staged.source_sha256, staged.masked = len(masked), sha256(masked).hexdigest(), True


def stage(self, stream, *, kind, title, format, filename=None):
    # stream.read(n)으로 조금씩 읽어 메모리에 전체 원본을 올리지 않는다.
    # 성공 시 임시 폴더·크기·지문을 담은 StagedSource를 돌려주며 공개는 commit이 담당한다.
    values = metadata(kind=kind, title=title, format=format, filename=filename)
    if not hasattr(stream, "read"):
        raise limits.SourceValidationError("A binary input stream is required.")
    directory = self.store.data_dir / "_incoming" / (_LOCKED_PREFIX + uuid4().hex)
    staged = StagedSource(directory, values, 0, "")
    created = False
    try:
        with self._coordination_lock(create=True):
            _reclaim_abandoned(self.store, directory.parent)
            used = files.incoming_usage(self.store)
            files.checked(self.store, directory).mkdir(mode=0o700, parents=True)
            created = True
            # stage와 commit 사이에도 폴더를 점유한다. 공개 시 별도 잠금 파일은 남지 않는다.
            fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            staged._release_lock = finalize(staged, os.close, fd)
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            descriptor = os.open(directory / "original", os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
            # 텍스트만 UTF-8로 검사한다. 바이너리는 아래에서 형식 표식을 확인한다.
            decoder = codecs.getincrementaldecoder("utf-8")("strict") if format in {"md", "txt"} else None
            # 한글 한 글자의 바이트가 두 조각에 걸쳐 와도 이 decoder가 이어서 검사한다.
            digest = sha256()
            with os.fdopen(descriptor, "wb") as destination:
                while block := stream.read(limits.CHUNK_BYTES):
                    # :=는 읽은 조각을 block에 담으면서 반복 조건으로도 사용한다. 빈 바이트면 종료한다.
                    if type(block) is not bytes:
                        raise limits.SourceValidationError("The source stream must return bytes.")
                    staged.size_bytes += len(block)
                    if staged.size_bytes > limits.MAX_SOURCE_BYTES:
                        raise SourceTooLargeError(staged.size_bytes)
                    if used + staged.size_bytes > limits.MAX_STAGING_BYTES:
                        raise SourceLimitError("The tenant staging-byte quota was reached.")
                    if decoder is not None:
                        decoder.decode(block)
                    destination.write(block)
                    digest.update(block)
                if decoder is not None:
                    decoder.decode(b"", final=True)
                # 마지막에 미완성 UTF-8 문자가 남았는지도 확인한 뒤 디스크 쓰기를 마무리한다.
                destination.flush()
                os.fsync(destination.fileno())
            staged.source_sha256 = digest.hexdigest()
            if decoder is not None:
                _mask(self.store, staged)
            if decoder is None:
                # 확장자만 바꾼 입력을 거부한다. 원본은 실행/변환/재압축하지 않는다.
                with files.open_regular(self.store, directory / "original") as original:
                    validate_binary(original, format)
        return staged
    except BaseException as error:
        # 취소를 포함해 수신이 중단돼도 이번 임시 파일만 정리하고 원래 오류를 다시 전달한다.
        failures = discard(self, staged) if created else []
        if failures:
            error.cleanup_failures = [*getattr(error, "cleanup_failures", []), *failures]
        raise
