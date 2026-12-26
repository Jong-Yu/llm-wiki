"""Mac 런처가 같은 포트의 이 프로젝트 이전 런처만 내리고 다른 프로세스는 보존하는지 가짜 실행기로 검사한다."""
from pathlib import Path
import shutil
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
import unittest

SOURCE = Path(__file__).resolve().parents[3] / "tools/start-mac.command"
LISTEN = ("import socket, sys, time\n"
          "s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)\n"
          "s.bind(('127.0.0.1', int(sys.argv[1]))); s.listen(); time.sleep(120)\n")
# 이름에 start-mac.command가 들어간 가짜 이전 런처: 첫 인자 폴더에서 듣는 자식을 띄우고 TERM에 자식과 함께 끝난다.
OLD_LAUNCHER = ('#!/bin/bash\ncd "$1"\n"$2" -c "$4" "$3" &\nchild=$!\n'
                'trap \'kill -TERM "$child"; wait "$child"; printf stopped > "$PWD/old-stopped"; exit 0\' TERM\n'
                'wait "$child"\n')


def free_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def wait_listening(port, process):
    for _ in range(100):
        if process.poll() is not None:
            raise AssertionError("가짜 서버가 시작 전에 끝났습니다.")
        try:
            socket.create_connection(("127.0.0.1", port), timeout=0.2).close()
            return
        except OSError:
            time.sleep(0.05)
    raise AssertionError("가짜 서버가 포트를 열지 않았습니다.")


class MacLauncherRestartTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.base = Path(temporary.name).resolve()
        self.root = self.base / "project with spaces"
        for name in ["tools", ".venv/bin", ".local/tenancy", "old"]:
            (self.root / name).mkdir(parents=True, exist_ok=True)
        self.launcher = self.root / "tools/start-mac.command"
        shutil.copyfile(SOURCE, self.launcher)
        (self.root / ".local/tenancy/access.json").write_text("{}")
        # 사전 검사(-B -)는 통과하고 policy-fails가 있으면 정책 검사만 실패한다. 서버 실행은 인자를 남기고 실패한다.
        python = self.root / ".venv/bin/python"
        python.write_text('#!/bin/bash\nif [[ "${2:-}" == "-" ]]; then cat >/dev/null\n'
                          '  [[ -n "${3:-}" || ! -e "$PWD/policy-fails" ]] || exit 1; exit 0; fi\n'
                          'printf "%s\\n" "$@" > "$PWD/http-argv"\nexit 7\n')
        python.chmod(0o700)
        tunnel = self.root / ".local/cloudflared"
        tunnel.write_text("#!/bin/bash\nexit 99\n")
        tunnel.chmod(0o700)
        self.port = free_port()

    def start(self, command, port):
        process = subprocess.Popen(command, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.addCleanup(self.stop, process)
        wait_listening(port, process)
        return process

    @staticmethod
    def stop(process):
        if process.poll() is None:
            process.kill()
        process.wait(timeout=10)

    def old_launcher(self, folder):
        script = self.root / "old/start-mac.command"
        script.write_text(OLD_LAUNCHER)
        return self.start(["/bin/bash", str(script), str(folder), sys.executable, str(self.port), LISTEN],
                          self.port)

    def run_launcher(self):
        return subprocess.run(["/bin/bash", str(self.launcher), str(self.port)], cwd="/",
                              text=True, capture_output=True, timeout=60)

    def test_restarts_previous_launcher_of_this_project_on_same_port(self):
        old = self.old_launcher(self.root)
        result = self.run_launcher()
        self.assertIn(f"이전 런처를 종료합니다: {old.pid}", result.stdout)
        self.assertEqual(old.wait(timeout=10), 0)
        self.assertEqual((self.root / "old-stopped").read_text(), "stopped")
        self.assertIn("서버가 시작되지 않았습니다", result.stderr)
        args = (self.root / "http-argv").read_text().splitlines()
        self.assertEqual(args[args.index("--port") + 1], str(self.port))

    def test_keeps_other_owners_and_fails_without_starting(self):
        other_project = self.base / "other project"
        other_project.mkdir()
        cases = {
            "plain process": lambda: self.start([sys.executable, "-c", LISTEN, str(self.port)], self.port),
            "other project's launcher": lambda: self.old_launcher(other_project),
        }
        for name, owner in cases.items():
            with self.subTest(owner=name):
                process = owner()
                result = self.run_launcher()
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("이 프로젝트 런처가 아닌 프로세스", result.stderr)
                self.assertNotIn("이전 런처를 종료합니다", result.stdout)
                self.assertIsNone(process.poll())
                self.assertFalse((self.root / "http-argv").exists())
                self.stop(process)

    def test_policy_failure_keeps_previous_launcher(self):
        (self.root / "policy-fails").write_text("")
        old = self.old_launcher(self.root)
        result = self.run_launcher()
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("이전 런처를 종료합니다", result.stdout)
        self.assertIsNone(old.poll())
        self.assertFalse((self.root / "old-stopped").exists())


MEMO = SOURCE.parent / "publish-server-address.sh"
MEMO_ID = "0123456789abcdef0123456789abcdef"
# 가짜 gh: 호출마다 인자를 NUL로 구분해 calls/에 남기고, 새 메모 만들기에는 고정 ID를 돌려준다.
FAKE_GH = ('#!/bin/bash\ncalls="{calls}"\nprintf "%s\\0" "$@" > "$calls/$(ls "$calls" | wc -l | tr -d " ")"\n'
           '[[ ! -e "$calls/../gh-fails" ]] || {{ echo "HTTP 404: Not Found" >&2; exit 1; }}\n'
           'for arg in "$@"; do [[ "$arg" != POST ]] || {{ echo ' + MEMO_ID + '; exit 0; }}; done\n')
SERVE_401 = ("import http.server, sys\n"
             "class Handler(http.server.BaseHTTPRequestHandler):\n"
             "    def do_GET(self):\n        self.send_response(401); self.end_headers()\n"
             "    def log_message(self, *args):\n        pass\n"
             "http.server.HTTPServer(('127.0.0.1', int(sys.argv[1])), Handler).serve_forever()\n")


class AddressMemoTests(unittest.TestCase):
    """새 주소를 비공개 GitHub 메모에 올리는 기능은 켠 경우에만 동작하고 인증 정보는 보내지 않는다."""

    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.base = Path(temporary.name).resolve()
        self.root = self.base / "project with spaces"
        for name in ["tools", ".local/tenancy", ".venv/bin", "bin", "calls"]:
            (self.root / name).mkdir(parents=True, exist_ok=True)
        for source in (SOURCE, MEMO):
            target = self.root / "tools" / source.name
            shutil.copyfile(source, target)
            target.chmod(0o700)
        gh = self.root / "bin/gh"
        gh.write_text(FAKE_GH.format(calls=self.root / "calls"))
        gh.chmod(0o700)
        self.id_file = self.root / ".local/address-gist-id"
        self.env = {"PATH": f"{self.root / 'bin'}:/usr/bin:/bin", "HOME": str(self.base)}

    def publish(self, *args):
        return subprocess.run(["/bin/bash", str(self.root / "tools" / MEMO.name), *args], cwd="/", env=self.env,
                              text=True, capture_output=True, timeout=30)

    def calls(self):
        files = sorted((self.root / "calls").iterdir(), key=lambda path: int(path.name))
        return [path.read_bytes().decode().split("\0")[:-1] for path in files]

    @staticmethod
    def field(call, prefix):
        return next(arg[len(prefix):] for arg in call if arg.startswith(prefix))

    def test_does_nothing_until_enabled(self):
        result = self.publish("https://new-address.trycloudflare.com")
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, "", ""))
        self.assertEqual(self.calls(), [])

    def test_first_run_creates_a_secret_memo_and_remembers_it(self):
        self.id_file.write_text("")
        result = self.publish("https://first-address.trycloudflare.com")
        self.assertEqual(result.returncode, 0, result.stderr)
        [call] = self.calls()
        self.assertEqual(call[:4], ["api", "--method", "POST", "gists"])
        self.assertEqual(call[call.index("-F") + 1], "public=false")
        content = self.field(call, "files[llm-wiki-server-address.md][content]=")
        self.assertIn("앱 서버 주소: https://first-address.trycloudflare.com\n", content)
        self.assertIn("MCP 주소: https://first-address.trycloudflare.com/mcp\n", content)
        self.assertEqual(self.id_file.read_text(), MEMO_ID + "\n")
        self.assertIn(f"https://gist.github.com/{MEMO_ID}", result.stdout)

    def test_later_runs_update_the_same_memo_from_the_saved_address(self):
        self.id_file.write_text(MEMO_ID + "\n")
        (self.root / ".local/last-server-url.txt").write_text("https://second-address.trycloudflare.com\n")
        result = self.publish()
        self.assertEqual(result.returncode, 0, result.stderr)
        [call] = self.calls()
        self.assertEqual(call[:4], ["api", "--method", "PATCH", f"gists/{MEMO_ID}"])
        self.assertNotIn("public=false", call)
        self.assertIn("MCP 주소: https://second-address.trycloudflare.com/mcp\n",
                      self.field(call, "files[llm-wiki-server-address.md][content]="))
        self.assertEqual(self.id_file.read_text(), MEMO_ID + "\n")

    def test_bad_input_is_refused_without_calling_github(self):
        cases = {"bad address": (MEMO_ID, "https://x.example/a?token=1"),
                 "not https": (MEMO_ID, "http://x.trycloudflare.com"),
                 "bad memo id": ("../../user/repos", "https://x.trycloudflare.com")}
        for name, (saved, url) in cases.items():
            with self.subTest(name):
                self.id_file.write_text(saved)
                result = self.publish(url)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("주소 메모를 바꾸지 못했습니다", result.stderr)
                self.assertEqual(self.calls(), [])
                self.assertEqual(self.id_file.read_text(), saved)

    def test_github_failure_is_reported_and_keeps_the_saved_id(self):
        (self.root / "gh-fails").write_text("")
        for saved in ("", MEMO_ID + "\n"):
            with self.subTest(saved=saved):
                self.id_file.write_text(saved)
                result = self.publish("https://x.trycloudflare.com")
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("gh auth status", result.stderr)
                self.assertNotIn("HTTP 404", result.stderr)
                self.assertEqual(self.id_file.read_text(), saved)

    def simulate_launchers(self):
        """포트·터널·새 창은 모형으로 바꾸고 주소 게시와 종료는 런처에서 실행한다."""
        self.launcher = self.root / "tools/start-mac.command"
        self.latest = self.root / ".local/last-server-url.txt"
        (self.root / ".local/tenancy/access.json").write_text("{}")
        self.launcher.write_text(SOURCE.read_text().replace("/usr/sbin/lsof", "lsof")
            .replace("/usr/bin/curl", "curl").replace("/usr/bin/osascript", "osascript")
            .replace("sleep 1", "sleep 0.02"))
        scripts = {
            ".venv/bin/python": 'if [[ "$2" == -m ]]; then [[ ! -f fail-server ]] || exit 7; exec /bin/sleep 30; fi\n'
                'if [[ "$3" == */last-server-url.txt ]]; then exec "' + sys.executable + '" "$@"; fi\n'
                'cat >/dev/null',
            "bin/lsof": '[[ "$2" == -a ]] || exit 1\n'
                'if [[ -f slow ]]; then echo x >> probes; [[ $(wc -l < probes) -gt 31 ]]; fi',
            "bin/curl": 'echo 401',
            "bin/osascript": 'while [[ "$1" == -e ]]; do shift 2; done\n'
                'echo "${3:-}" > "window-$2"',
            ".local/cloudflared": 'while [[ "$1" != --url ]]; do shift; done\n'
                'echo "https://port-${2##*:}.trycloudflare.com"\n'
                'echo "Registered tunnel connection"\nexec /bin/sleep 30',
        }
        for name, script in scripts.items():
            path = self.root / name
            path.write_text("#!/bin/bash\n" + script + "\n")
            path.chmod(0o700)

    def launch(self, *args, window=""):
        process = subprocess.Popen(["/bin/bash", str(self.launcher), *args], cwd=self.root,
            env={**self.env, "WIKI_LAUNCH_WINDOW": window}, text=True,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        self.addCleanup(self.stop_launcher, process)
        return process

    @staticmethod
    def stop_launcher(process):
        if process.poll() is None:
            process.terminate()
        process.communicate(timeout=5)

    def wait_file(self, path, process, expected=None):
        for _ in range(500):
            if path.exists() and path.stat().st_size:
                value = path.read_text().strip()
                if expected is None or value == expected:
                    return value
            if process.poll() is not None:
                self.fail(process.stdout.read())
            time.sleep(0.01)
        self.fail(f"파일 대기 시간 초과: {path}")

    def test_older_launcher_cannot_remove_newer_address(self):
        self.simulate_launchers()
        first = self.launch("8766")
        self.wait_file(self.latest, first, "https://port-8766.trycloudflare.com")
        second = self.launch("8767")
        self.wait_file(self.latest, second, "https://port-8767.trycloudflare.com")
        self.stop_launcher(first)
        self.assertEqual(self.latest.read_text(), "https://port-8767.trycloudflare.com\n")
        self.stop_launcher(second)
        self.assertFalse(self.latest.exists())

    def test_restart_serializes_creation_and_update_of_the_same_memo(self):
        self.simulate_launchers()
        self.id_file.touch()
        gh = self.root / "bin/gh"
        # 첫 요청이 끝나기 전에 두 번 더 시작한다. 대기 중 교체된 주소는 게시하지 않는다.
        gh.write_text("""#!/bin/bash
if [[ "$*" == *port-8766.* ]]; then
    echo started > first-request
    for ((i=0; i<200; i++)); do
        [[ ! -f release ]] || break
        sleep 0.02
    done
fi
""" + gh.read_text())
        first = self.launch("8766")
        self.wait_file(self.root / "first-request", first)
        pending = self.launch("8767")
        self.wait_file(self.latest, pending, "https://port-8767.trycloudflare.com")
        latest = self.launch("8768")
        self.wait_file(self.latest, latest, "https://port-8768.trycloudflare.com")
        first.terminate()
        (self.root / "release").touch()
        self.stop_launcher(first)
        self.wait_file(self.root / "calls/1", latest)
        self.stop_launcher(pending)
        created, updated = self.calls()
        self.assertEqual(created[:4], ["api", "--method", "POST", "gists"])
        self.assertIn("port-8766.", self.field(created, "files[llm-wiki-server-address.md][content]="))
        self.assertEqual(updated[:4], ["api", "--method", "PATCH", f"gists/{MEMO_ID}"])
        self.assertIn("port-8768.", self.field(updated, "files[llm-wiki-server-address.md][content]="))
        self.assertEqual(self.id_file.read_text(), MEMO_ID + "\n")

    def test_new_windows_wait_only_for_their_own_child(self):
        self.simulate_launchers()
        callers = {port: self.launch("--new-window", port) for port in ("8766", "8767")}
        windows = {port: self.wait_file(self.root / f"window-{port}", caller)
                   for port, caller in callers.items()}
        for port in ("8767", "8766"):
            self.launch(port, window=windows[port])
            output, _ = callers[port].communicate(timeout=5)
            self.assertEqual(callers[port].returncode, 0, output)
            self.assertIn(f"https://port-{port}.trycloudflare.com", output)

    def test_slow_initial_index_can_finish_after_thirty_probes(self):
        self.simulate_launchers()
        (self.root / "slow").touch()
        launcher = self.launch("8766")
        self.wait_file(self.latest, launcher, "https://port-8766.trycloudflare.com")

    def test_startup_failure_does_not_wait_for_index_timeout(self):
        self.simulate_launchers()
        (self.root / "fail-server").touch()
        (self.root / "slow").touch()
        launcher = self.launch("8766")
        output, _ = launcher.communicate(timeout=5)
        self.assertNotEqual(launcher.returncode, 0)
        self.assertIn("서버가 시작되지 않았습니다", output)
        self.assertFalse(self.latest.exists())

    def test_launcher_publishes_the_new_address_and_keeps_running(self):
        self.id_file.write_text(MEMO_ID + "\n")
        port = free_port()
        (self.root / ".local/tenancy/access.json").write_text("{}")
        serve = self.base / "serve.py"
        serve.write_text(SERVE_401)
        # 사전 검사(-B -)는 통과하고, 서버 실행은 401을 돌려주는 진짜 HTTP 서버로 바꾼다.
        python = self.root / ".venv/bin/python"
        python.write_text('#!/bin/bash\n'
                          f'if [[ "$3" == */last-server-url.txt ]]; then exec "{sys.executable}" "$@"; fi\n'
                          'if [[ "${2:-}" == "-" ]]; then cat >/dev/null; exit 0; fi\n'
                          f'exec "{sys.executable}" "{serve}" {port}\n')
        python.chmod(0o700)
        tunnel = self.root / ".local/cloudflared"
        tunnel.write_text("#!/bin/bash\nprintf 'INF |  https://memo-test.trycloudflare.com  |\\n"
                          "INF Registered tunnel connection\\n'\nexec sleep 60\n")
        tunnel.chmod(0o700)
        log = (self.base / "launcher.log").open("w")
        self.addCleanup(log.close)
        launcher = subprocess.Popen(["/bin/bash", str(self.root / "tools/start-mac.command"), str(port)], cwd="/",
                                    env=self.env, stdout=log, stderr=subprocess.STDOUT)
        self.addCleanup(lambda: launcher.poll() is not None or (launcher.kill(), launcher.wait()))
        for _ in range(300):
            if self.calls() or launcher.poll() is not None:
                break
            time.sleep(0.1)
        self.assertIsNone(launcher.poll(), (self.base / "launcher.log").read_text())
        [call] = self.calls()
        self.assertEqual(call[:4], ["api", "--method", "PATCH", f"gists/{MEMO_ID}"])
        self.assertIn("앱 서버 주소: https://memo-test.trycloudflare.com\n",
                      self.field(call, "files[llm-wiki-server-address.md][content]="))
        launcher.terminate()
        self.assertEqual(launcher.wait(timeout=30), 143)
        self.assertFalse((self.root / ".local/last-server-url.txt").exists())
        self.assertIn("주소 메모를 새 주소로 바꿨습니다", (self.base / "launcher.log").read_text())


if __name__ == "__main__":
    unittest.main()
