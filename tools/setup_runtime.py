"""사용자가 선택한 Python으로 프로젝트 전용 환경과 잠긴 의존성을 설치한다."""

import argparse
from contextlib import contextmanager
import errno
from hashlib import sha256
import json
import os
import signal
import subprocess
import sys
import threading
import venv

from core.paths import PROJECT_DIR
from core.runtime.client_platform import project_python


@contextmanager
def _installation_lock():
    """같은 파일을 계속 사용하고 프로세스 종료 시 OS가 잠금을 회수하게 한다."""
    lock = PROJECT_DIR / ".runtime-install.lock"
    descriptor = os.open(lock, os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0), 0o600)
    previous = {}

    def interrupt(signum, _frame):
        # subprocess.run이 실행 중인 자식을 종료하고 회수한 뒤 잠금을 풀도록 한다.
        raise SystemExit(128 + signum)

    try:
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(descriptor, msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            if error.errno in (errno.EACCES, errno.EAGAIN, errno.EDEADLK):
                raise FileExistsError from error
            raise
        if threading.current_thread() is threading.main_thread():
            for name in ("SIGINT", "SIGTERM", "SIGHUP"):
                if sig := getattr(signal, name, None):
                    previous[sig] = signal.signal(sig, interrupt)
        yield
    finally:
        os.close(descriptor)
        for sig, handler in previous.items():
            signal.signal(sig, handler)


def install(*, role, upgrade=False):
    if sys.version_info < (3, 12):
        raise ValueError("python_3_12_required")
    if role == "server" and os.name != "posix":
        raise ValueError("server_requires_posix_use_wsl2")
    if role == "server" and sys.platform == "linux":
        from core.runtime.server_filesystem import check_linux_paths
        check_linux_paths([PROJECT_DIR])
    with _installation_lock():
        directory = PROJECT_DIR / ".venv"
        python = project_python(PROJECT_DIR)
        if directory.exists():
            if directory.is_symlink() or not (directory / "pyvenv.cfg").is_file() or not python.is_file():
                raise ValueError("existing_environment_invalid_preserved")
        else:
            venv.EnvBuilder(with_pip=True).create(directory)
        subprocess.run([str(python), "-c",
            "import sys,pathlib; sys.exit(0 if sys.version_info >= (3,12) and pathlib.Path(sys.prefix).resolve() == pathlib.Path(sys.argv[1]).resolve() else 1)",
            str(directory)], check=True)
        arguments = [str(python), "-m", "pip", "install", "--disable-pip-version-check", "--no-cache-dir", "-r", str(PROJECT_DIR / "requirements.lock")]
        if upgrade:
            arguments.append("--upgrade")
        subprocess.run(arguments, check=True, stdout=sys.stderr)
        subprocess.run([str(python), "-m", "pip", "check"], check=True, stdout=sys.stderr)
        if role == "personal":
            # 그림 글자 읽기 모델은 설치 때만 받고, 문서 변환은 받아 둔 파일만 쓴다(D-198).
            subprocess.run([str(python), "-c", "from core.client.picture_ocr import install_models; install_models()"],
                           check=True, cwd=PROJECT_DIR, stdout=sys.stderr)
        return {"ok": True, "role": role, "python": str(python),
                "requirements_sha256": sha256((PROJECT_DIR / "requirements.lock").read_bytes()).hexdigest(),
                "next": ["-m tools.runtime_doctor", "-m tools.source_conversion_cli --diagnose"] if role == "personal" else ["-m core.runtime.http_cli --help"]}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--role", choices=("personal", "server"), required=True)
    parser.add_argument("--upgrade", action="store_true", help="Reinstall only the versions pinned in requirements.lock.")
    args = parser.parse_args(argv)
    try:
        result = install(role=args.role, upgrade=args.upgrade)
    except FileExistsError:
        result = {"ok": False, "error": {"code": "runtime_install_busy"}}
    except ValueError as error:
        result = {"ok": False, "error": {"code": str(error)}}
    except (OSError, subprocess.SubprocessError):
        result = {"ok": False, "error": {"code": "runtime_install_failed_environment_preserved"}}
    print(json.dumps(result))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
