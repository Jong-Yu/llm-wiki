"""앱의 고정 CLI가 보호 실행기를 통과하며 임의 명령은 거부되는지 확인한다."""

import asyncio
import io
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, call, patch

from PIL import Image

from core.runtime import desktop_bridge


@unittest.skipIf(sys.platform == "win32", "POSIX 전용 프로세스 그룹")
class OwnedProcessTests(unittest.IsolatedAsyncioTestCase):
    async def test_cancel_during_creation_reaps_exiting_group_and_drains_output(self):
        started = asyncio.Event()
        child = SimpleNamespace(pid=42, returncode=None, wait=AsyncMock(return_value=0),
                                stdout=SimpleNamespace(read=AsyncMock(side_effect=[b"output", b""])), stderr=None)

        async def create(*args, **kwargs):
            started.set()
            await asyncio.sleep(0)
            return child

        def signal_group(pid, number):
            if number:
                raise PermissionError()
            child.wait.assert_awaited()
            raise ProcessLookupError()

        with patch.object(sys, "platform", "darwin"), patch.object(asyncio, "create_subprocess_exec", create), \
                patch.object(os, "killpg", side_effect=signal_group) as kill:
            task = asyncio.create_task(desktop_bridge.start_owned_process(["fixture"]))
            await started.wait()
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            self.assertEqual(kill.call_args_list, [call(42, signal.SIGKILL), call(42, 0)])
            self.assertEqual(child.stdout.read.await_count, 2)

    async def test_reap_checks_disappearance_on_either_signal(self):
        for results in ([PermissionError(), ProcessLookupError(), ProcessLookupError()],
                        [None, PermissionError(), ProcessLookupError()]):
            child = SimpleNamespace(pid=42, returncode=None, wait=AsyncMock(return_value=0))
            with self.subTest(results=results), patch.object(sys, "platform", "darwin"), \
                    patch.object(os, "killpg", side_effect=results) as kill:
                await desktop_bridge._reap(child)
                self.assertIn(call(42, 0), kill.call_args_list)
                self.assertIn(call(42, signal.SIGKILL), kill.call_args_list)
                child.wait.assert_awaited()

    async def test_reap_preserves_denial_for_live_leader_or_remaining_group(self):
        for waiting, probe in ((True, ProcessLookupError()), (False, None), (False, PermissionError())):
            denied = PermissionError("종료 거부")
            child = SimpleNamespace(pid=42, returncode=None, wait=asyncio.Event().wait if waiting else AsyncMock())
            with self.subTest(waiting=waiting, probe=probe), patch.object(sys, "platform", "darwin"), \
                    patch.object(os, "killpg", side_effect=[denied, probe]) as kill:
                with self.assertRaises(PermissionError) as error:
                    await asyncio.wait_for(desktop_bridge._reap(child), 2)
                self.assertIs(error.exception, denied)
                self.assertEqual(kill.call_count, 1 if waiting else 2)

    async def test_non_macos_denial_does_not_wait_or_probe(self):
        child = SimpleNamespace(pid=42, wait=AsyncMock())
        with patch.object(sys, "platform", "linux"), patch.object(os, "killpg", side_effect=PermissionError) as kill:
            with self.assertRaises(PermissionError):
                await desktop_bridge._reap(child)
            child.wait.assert_not_awaited()
            kill.assert_called_once_with(42, signal.SIGTERM)


class DesktopBridgeCommandTests(unittest.TestCase):
    """운영 자료나 외부 AI 없이 실제 bridge→CLI→PNG 경계를 검사한다."""

    def test_local_prepare_checks_job_and_private_file_without_creating_token(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve() / "private"
            args = ["prepare", "--root", str(root), "--name", "exec-local-test", "--local"]
            with (patch.object(desktop_bridge, "_probe_job") as job,
                  patch.object(desktop_bridge, "read_private", wraps=desktop_bridge.read_private) as read,
                  patch("sys.stdin", io.TextIOWrapper(io.BytesIO())),
                  patch("sys.stdout", new_callable=io.StringIO) as output):
                self.assertEqual(desktop_bridge.main(args), 0)
            job.assert_called_once_with()
            read.assert_called_once()
            result = json.loads(output.getvalue())
            self.assertIsNone(result["token_file"])
            work = root / "exec-local-test/work"
            self.assertEqual(Path(result["work_directory"]), work)
            self.assertEqual(list(work.parent.iterdir()), [work])
            self.assertEqual(list(work.iterdir()), [])
            for token in (b"", b"unused"):
                with self.assertRaisesRegex(ValueError, "invalid_token_input"):
                    desktop_bridge.prepare(root, "exec-auth-test", token)
            authenticated = desktop_bridge.prepare(root, "exec-auth-test", b"a" * 32)
            self.assertEqual(Path(authenticated["token_file"]).read_bytes(), b"a" * 32)

    def test_every_app_cli_is_allowed_without_enabling_arbitrary_modules(self):
        root = Path(__file__).resolve().parents[3]
        commands = set()
        for path in (root / "app/src/main/backend").glob("*.ts"):
            commands.update(re.findall(r"['\"](tools\.[a-z_]+_cli)['\"]", path.read_text()))
        self.assertTrue(commands)
        self.assertEqual(commands, desktop_bridge.MODULES)
        for arguments in (["-B", "-m", "os"], ["-c", "print('unexpected')"],
                          ["-B", "-m", "tools.source_preview_cli.evil"]):
            with self.subTest(arguments=arguments), patch.object(desktop_bridge, "_parent_watch") as parent:
                with self.assertRaisesRegex(ValueError, "unsupported_personal_command"):
                    asyncio.run(desktop_bridge.launch(os.getpid(), arguments))
                parent.assert_not_called()

    def _run(self, module, *arguments):
        """stdin 수명을 유지해 Electron의 실제 launch 계약으로 CLI를 실행한다."""
        child = subprocess.Popen(
            [sys.executable, "-B", "-m", "core.runtime.desktop_bridge", "launch",
             "--parent-pid", str(os.getpid()), "--", "-B", "-m", module, *arguments],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            cwd=Path(__file__).resolve().parents[3],
        )
        try:
            code = child.wait(timeout=15)
            output = child.stdout.read().decode("utf-8")
            error = child.stderr.read().decode("utf-8")
            self.assertEqual(code, 0, (output, error))
            return output
        finally:
            if child.poll() is None:
                child.kill()
                child.wait(timeout=5)
            for stream in (child.stdin, child.stdout, child.stderr):
                stream.close()

    def test_image_preview_reaches_real_cli_through_bridge(self):
        with tempfile.TemporaryDirectory(prefix="wiki-bridge-preview-") as directory:
            root = Path(directory)
            Image.new("RGB", (40, 30), "red").save(root / "source.png", format="PNG")
            arguments = ("--work-dir", directory, "--format", "png")
            prepared = json.loads(self._run("tools.source_preview_cli", "prepare", *arguments))
            self.assertTrue(prepared["ok"])
            self.assertEqual(prepared["data"]["pageCount"], 1)
            rendered = json.loads(self._run("tools.source_preview_cli", "render", *arguments,
                                            "--page", "1"))
            self.assertTrue(rendered["ok"])
            with Image.open(root / "page.png") as image:
                self.assertEqual(image.size, (40, 30))
                self.assertEqual(image.convert("RGB").getpixel((20, 15)), (255, 0, 0))

    def test_image_recovery_entrypoint_reaches_parser_without_ai_or_credentials(self):
        output = self._run("tools.source_image_recovery_cli", "--help")
        self.assertIn("--request-file", output)
        self.assertNotIn("desktop_runtime_boundary_failed", output)
