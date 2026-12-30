"""공개 포터블의 번들 Python/Windows 보호 경계/원본 그리기를 합성 문서로 직접 검증한다."""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
import traceback
from urllib.parse import quote
from urllib.request import urlopen
from zipfile import ZipFile, ZIP_DEFLATED


APP = Path(__file__).resolve().parents[1]
MARKERS = ("VISIBLE FIRST", "HIDDEN SECOND", "VISIBLE THIRD")
EMPTY_SHA256 = hashlib.sha256(b"").hexdigest()
COLORS = ("F3B1AB", "A8D8B9", "A9C9F0")


def digest(path):
    """대형 포터블을 메모리에 적재하지 않고 검사한다."""
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def write_json(path, value):
    """합성 실행의 결과만 아티팩트 폴더에 남긴다."""
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def download(url, target, maximum):
    """공개 HTTPS 릴리스만 사용하고 예상 범위를 넘는 응답은 중단한다."""
    with urlopen(url, timeout=90) as response, target.open("xb") as output:
        if not response.url.startswith("https://"):
            raise ValueError("non_https_release_redirect")
        size = 0
        for block in iter(lambda: response.read(1024 * 1024), b""):
            size += len(block)
            if size > maximum:
                raise ValueError("release_asset_too_large")
            output.write(block)


def extract_archive(archive, destination):
    """배포 도구의 Windows 경로·중복·링크 검사를 재사용한다."""
    script = APP / "scripts/prepare-windows-runtime.py"
    spec = importlib.util.spec_from_file_location("runtime_package", script)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    with ZipFile(archive) as package:
        if len(package.infolist()) > 100000 or sum(item.file_size for item in package.infolist()) > 4 * 1024**3:
            raise ValueError("release_archive_too_large")
    destination.mkdir()
    module.extract_zip(archive, destination)


def synthetic_presentation(path):
    """사용자 파일·네트워크 참조가 없는 세 장의 PPTX를 만들고 두 번째 슬라이드를 숨긴다."""
    drawing = "http://schemas.openxmlformats.org/drawingml/2006/main"
    presentation = "http://schemas.openxmlformats.org/presentationml/2006/main"
    relationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    types = ['<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
             '<Default Extension="xml" ContentType="application/xml"/>',
             '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>']
    slides = []
    for number, (marker, color) in enumerate(zip(MARKERS, COLORS), 1):
        types.append(f'<Override PartName="/ppt/slides/slide{number}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>')
        slides.append(f'''<p:sld xmlns:a="{drawing}" xmlns:p="{presentation}" xmlns:r="{relationships}" show="{0 if number == 2 else 1}">
<p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="{color}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>
<p:sp><p:nvSpPr><p:cNvPr id="2" name="Synthetic label"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
<p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="7315200" cy="1828800"/></a:xfrm>
<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>
<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="3600" b="1"><a:solidFill><a:srgbClr val="202020"/></a:solidFill><a:latin typeface="Arial"/></a:rPr><a:t>{marker}</a:t></a:r></a:p></p:txBody>
</p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>''')
    with ZipFile(path, "x", ZIP_DEFLATED) as package:
        package.writestr("[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' + "".join(types) + '</Types>')
        package.writestr("_rels/.rels", f'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{relationships}/officeDocument" Target="ppt/presentation.xml"/></Relationships>')
        package.writestr("ppt/presentation.xml", f'<p:presentation xmlns:p="{presentation}" xmlns:r="{relationships}"><p:sldIdLst>' + "".join(f'<p:sldId id="{255 + number}" r:id="rId{number}"/>' for number in range(1, 4)) + '</p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>')
        package.writestr("ppt/_rels/presentation.xml.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + "".join(f'<Relationship Id="rId{number}" Type="{relationships}/slide" Target="slides/slide{number}.xml"/>' for number in range(1, 4)) + '</Relationships>')
        for number, content in enumerate(slides, 1):
            package.writestr(f"ppt/slides/slide{number}.xml", content)


def synthetic_pdf(path):
    """바탕색이 다른 세 쪽 PDF를 만든다."""
    from PIL import Image
    pages = [Image.new("RGB", (800, 450), "#" + color) for color in COLORS]
    pages[0].save(path, format="PDF", save_all=True, append_images=pages[1:])


def check_color(image, number):
    """그린 쪽의 모서리 색으로 빈 그림과 바뀐 쪽 순서를 찾는다."""
    expected = bytes.fromhex(COLORS[number - 1])
    actual = image.convert("RGB").getpixel((5, 5))
    if any(abs(one - two) > 6 for one, two in zip(actual, expected)):
        raise ValueError(f"page_color_mismatch_{number}")


def slide_reading(application, scratch, output, legacy):
    """실제 앱 실행 파일이 AI에 붙일 PPT 쪽 그림을 숨긴 슬라이드까지 그리는지 확인한다."""
    import asyncio
    from PIL import Image
    from core.client.ai import page_images
    from core.runtime.client_platform import private_directory
    source, directory = scratch / "deck.pptx", scratch / "slides"
    synthetic_presentation(source)
    private_directory(directory, exist_ok=False)
    os.environ["WIKI_OFFICE_PAGES_COMMAND"] = json.dumps([str(application)])
    started = time.monotonic()
    images, omitted, method = asyncio.run(page_images.render_owned(source, "slides", [1, 2, 3], directory))
    # 0.11.0까지의 공개 ZIP은 함께 든 LibreOffice로 그린다.
    expected = "libreoffice_pdf+pdfium" if legacy else "app_viewer"
    if method != expected or omitted or len(images) != 3:
        raise ValueError("slide_images_missing")
    for number, item in enumerate(images, 1):
        with Image.open(item["path"]) as image:
            check_color(image, number)
            # 글자가 없는 그림은 바탕색 하나뿐이다.
            if min(image.convert("L").getextrema()) > 100:
                raise ValueError("slide_text_missing")
        shutil.copyfile(item["path"], output / f"synthetic-slide-{number}.png")
    return {"count": len(images), "hidden_slide_included": True, "seconds": round(time.monotonic() - started, 2)}


def picture_reading(runtime, work):
    """합성 코드 그림을 실제 변환 작업자(Windows Job)로 읽고, 대역 AI의 답이 들어간 둘째 변환까지 확인한다(D-198)."""
    import asyncio
    from PIL import Image, ImageDraw, ImageFont
    import win32api
    from core.client import picture_ocr
    from core.client.source_conversion import read_pictures, run_worker
    from core.runtime.client_platform import private_directory
    state = picture_ocr.diagnostics()
    if not state["ready"]:
        raise ValueError("ocr_not_ready_" + state["status"])
    korean = Path(os.environ["SystemRoot"]) / "Fonts/malgun.ttf"
    lines = ["const page = 1;", "return { page };", "}"] + (["한라호 배포 상태를 확인합니다"] if korean.exists() else [])
    font = ImageFont.truetype(str(korean), 40) if korean.exists() else ImageFont.load_default(40)
    picture = Image.new("RGB", (1000, 360), "white")
    ImageDraw.Draw(picture).multiline_text((20, 20), "\n".join(lines), fill="black", font=font, spacing=20)
    source, pictures = work / "code.png", work / "pictures"
    picture.save(source)
    private_directory(pictures, exist_ok=False)

    class Adapter:
        async def run(self, *, prompt, schema, directory, images):
            return {"value": {"images": [{"id": path.stem, "text": "AI const page = 1;", "unread": []} for path in images]}}

    async def convert():
        options = dict(ocr="auto", language="kor+eng", cancel_file=None)
        first = await run_worker(source, "png", work / "conversion.json", emit=lambda *a, **k: None, pictures=pictures,
            timeout=120, **options)
        second, summary = await read_pictures(source, json.loads(json.dumps(first)), work / "conversion.json", pictures,
            {"provider": "codex", "adapter": Adapter()}, deadline=time.monotonic() + 120,
            idle_timeout=120, **options)
        return first, second, summary
    started = time.monotonic()
    first, second, summary = asyncio.run(convert())
    text = first["units"][0]["content"] if first["units"] else ""
    # 같은 프로세스에서도 모델을 열어 Visual C++ 런타임이 묶음 안의 파일인지 본다.
    picture_ocr.load()
    runtime_dll = Path(win32api.GetModuleFileName(win32api.GetModuleHandle("msvcp140.dll")))
    result = {"text": text, "korean_checked": korean.exists(), "worker_failure": first.get("worker_failure"),
              "ai_summary": summary, "ai_text": second["units"][0]["content"] if second["units"] else "",
              "bundled_cpp_runtime": runtime_dll.is_relative_to(runtime), "seconds": round(time.monotonic() - started, 2)}
    result["ok"] = ("const page" in text and "return" in text and (not korean.exists() or "한라호" in text)
                    and result["ai_text"] == "AI const page = 1;" and summary["errors"] == []
                    and result["bundled_cpp_runtime"] and not pictures.exists())
    return result


def child_environment(runtime):
    """앱과 같은 OS 필수 변수만 보존하고 시스템 Python의 PATH 도움을 제거한다."""
    allowed = {"SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP", "USERPROFILE",
               "APPDATA", "LOCALAPPDATA", "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432"}
    environment = {key: value for key, value in os.environ.items() if key.upper() in allowed}
    system = next((value for key, value in environment.items() if key.upper() == "SYSTEMROOT"), None)
    if not system:
        raise ValueError("windows_systemroot_missing")
    environment["PATH"] = os.pathsep.join((str(runtime / "python"), str(Path(system) / "System32"), system))
    environment.update(PYTHONUNBUFFERED="1", PYTHONUTF8="1")
    return environment


def native(runtime, output, application=None):
    """다운로드한 번들의 Python으로만 probe와 실제 bridge→원본 미리보기를 실행한다."""
    if sys.platform != "win32" or Path(sys.executable).resolve() != (runtime / "python/python.exe").resolve():
        raise ValueError("bundled_windows_python_required")
    from core.runtime.client_platform import private_directory, platform_error_code, _sid
    from core.runtime.desktop_bridge import _probe_job, prepare as prepare_private_execution
    from PIL import Image
    import win32api, win32file, win32security, win32job  # noqa: F401

    evidence = {"ok": False, "platform": sys.platform, "python": sys.version.split()[0], "steps": []}
    started = time.monotonic()
    environment = child_environment(runtime)
    def diagnose(name, operation):
        """합성 경로의 실제 실패 단계만 기록하고 SID·토큰·원시 예외 문구는 공개하지 않는다."""
        item = {"name": name}
        try:
            result = operation()
            item.update(ok=True, details=result if isinstance(result, dict) else None)
        except Exception as error:
            known = platform_error_code(error)
            if known is None and str(error) in {
                "invalid_execution_name", "invalid_token_input", "process_probe_failed",
                "private_file_check_failed", "runtime_probe_cleanup_failed",
            }:
                known = str(error)
            frames = []
            for frame in traceback.extract_tb(error.__traceback__):
                path = Path(frame.filename)
                try:
                    filename = path.relative_to(runtime).as_posix()
                except ValueError:
                    filename = path.name
                frames.append({"file": filename, "function": frame.name, "line": frame.lineno})
            item.update(ok=False, error={"code": known or "unclassified_native_boundary_failure",
                "type": type(error).__name__, "frames": frames,
                **{field: value for field in ("winerror", "errno")
                   if isinstance(value := getattr(error, field, None), int)}})
        evidence.setdefault("diagnostics", []).append(item)
        write_json(output / "native-result.json", evidence)
        return item

    def acl_summary(path):
        """Windows ACL은 주체 이름 대신 현재 사용자·시스템·관리자·기타의 개수로만 표시한다."""
        security = win32security.GetNamedSecurityInfo(str(path), win32security.SE_FILE_OBJECT,
            win32security.OWNER_SECURITY_INFORMATION | win32security.DACL_SECURITY_INFORMATION)
        sid = _sid()
        dacl = security.GetSecurityDescriptorDacl()
        allowed = {"current_user": 0, "system": 0, "administrators": 0, "other": 0}
        roles = {win32security.ConvertSidToStringSid(sid): "current_user",
                 "S-1-5-18": "system", "S-1-5-32-544": "administrators"}
        denied = unsupported = 0
        if dacl is not None:
            for index in range(dacl.GetAceCount()):
                ace = dacl.GetAce(index)
                if ace[0][0] == win32security.ACCESS_ALLOWED_ACE_TYPE:
                    allowed[roles.get(win32security.ConvertSidToStringSid(ace[2]), "other")] += 1
                elif ace[0][0] == win32security.ACCESS_DENIED_ACE_TYPE:
                    denied += 1
                else:
                    unsupported += 1
        control, _ = security.GetSecurityDescriptorControl()
        return {"owner_matches_current_user": security.GetSecurityDescriptorOwner() == sid,
                "dacl_present": dacl is not None, "dacl_protected": bool(control & win32security.SE_DACL_PROTECTED),
                "allowed_aces": allowed, "denied_aces": denied, "unsupported_aces": unsupported}

    def command(name, arguments, *, token=None, bridge=False):
        """launch의 stdin을 종료까지 열어 실제 Electron 연결과 같은 수명으로 실행한다."""
        stdout_path, stderr_path = output / (name + ".stdout"), output / (name + ".stderr")
        with stdout_path.open("wb") as stdout, stderr_path.open("wb") as stderr:
            process = subprocess.Popen([sys.executable, "-B", "-m", "core.runtime.desktop_bridge", *arguments],
                                       cwd=runtime, env=environment, stdin=subprocess.PIPE, stdout=stdout, stderr=stderr,
                                       creationflags=subprocess.CREATE_NO_WINDOW)
            try:
                if token is not None:
                    process.communicate(token, timeout=30)
                elif bridge:
                    process.wait(timeout=180)
                else:
                    process.communicate(timeout=30)
            finally:
                if process.poll() is None:
                    subprocess.run([str(Path(os.environ["SystemRoot"]) / "System32/taskkill.exe"),
                                    "/PID", str(process.pid), "/T", "/F"], capture_output=True, check=False)
                    process.wait(timeout=10)
                process.stdin.close()
        raw = stdout_path.read_text(encoding="utf-8", errors="replace")
        errors = stderr_path.read_text(encoding="utf-8", errors="replace")
        try:
            result = next((json.loads(line) for line in reversed(raw.splitlines()) if line.startswith('{')), {})
        except json.JSONDecodeError:
            result = {"ok": False, "stdout": raw[-4000:]}
        evidence["steps"].append({"name": name, "exit_code": process.returncode, "result": result,
                                  "stderr": errors[-4000:]})
        write_json(output / "native-result.json", evidence)
        stdout_path.unlink()
        stderr_path.unlink()
        if process.returncode != 0 or not result.get("ok"):
            raise RuntimeError("native_step_failed: " + name)
        return result

    try:
        probe = command("probe", ["probe"])
        if not probe["capabilities"].get("runtime_ready") or probe["capabilities"].get("probe") != "private_file_and_process_tree":
            raise ValueError("native_protection_probe_failed")
        with tempfile.TemporaryDirectory(prefix="wiki-native-smoke-") as scratch:
            # stdlib 임시 폴더는 관찰만 하고, 앱처럼 존재하지 않는 전용 자식 root를 bridge가 생성한다.
            diagnose("stdlib-temporary-root-acl", lambda: acl_summary(Path(scratch)))
            diagnose("stdlib-temporary-root-boundary", lambda: private_directory(Path(scratch)))
            diagnose("synchronous-job-probe", _probe_job)
            private_root = Path(scratch) / "private-executions"
            token = b"synthetic-only-runtime-smoke-token-0000000000"
            try:
                prepared = command("private-prepare", ["prepare", "--root", str(private_root), "--name", "exec-windows-smoke"],
                                   token=token)
            except Exception:
                if private_root.exists():
                    diagnose("failed-private-root-acl", lambda: acl_summary(private_root))
                # subprocess 계약에서 실패하면 새 합성 경로로 동일 번들의 정확한 Python 실패 지점을 남긴다.
                diagnose("direct-private-prepare", lambda: prepare_private_execution(
                    Path(scratch) / "diagnostic-executions", "exec-diagnostic-smoke", token))
                raise
            diagnose("created-private-root-acl", lambda: acl_summary(private_root))
            reused = command("private-prepare-reuse", ["prepare", "--root", str(private_root), "--name", "exec-windows-smoke-reuse"],
                             token=token)
            if prepared["directory"] == reused["directory"] or Path(prepared["directory"]).parent != Path(reused["directory"]).parent:
                raise ValueError("private_root_reuse_mismatch")
            evidence["private_root_first_and_reused_prepare"] = True
            work = Path(prepared["work_directory"])
            synthetic_pdf(work / "source.pdf")
            original_hash = digest(work / "source.pdf")
            base = ["launch", "--parent-pid", str(os.getpid()), "--", "-B", "-m", "tools.source_preview_cli"]
            prepared_preview = command("preview-prepare", [*base, "prepare", "--work-dir", str(work), "--format", "pdf"], bridge=True)
            if prepared_preview["data"]["pageCount"] != 3:
                raise ValueError("pdf_page_count_mismatch")
            if json.loads((runtime / "runtime-manifest.json").read_text(encoding="utf-8"))["ocr_version"] == "PP-OCRv5":
                evidence["picture_reading"] = picture_reading(runtime, work)
                write_json(output / "native-result.json", evidence)
                if not evidence["picture_reading"]["ok"]:
                    raise ValueError("picture_reading_failed")
            if application:
                legacy = "office_version" in json.loads((runtime / "runtime-manifest.json").read_text(encoding="utf-8"))
                evidence["slides"] = slide_reading(application, Path(scratch), output, legacy)
                write_json(output / "native-result.json", evidence)
            images = []
            for number in range(1, 4):
                command(f"preview-render-{number}", [*base, "render", "--work-dir", str(work), "--format", "pdf", "--page", str(number)], bridge=True)
                png = work / "page.png"
                with Image.open(png) as image:
                    if image.width < 200 or image.height < 100 or max(image.size) > 1600:
                        raise ValueError("preview_dimensions_invalid")
                    check_color(image, number)
                    images.append({"page": number, "width": image.width, "height": image.height, "sha256": digest(png)})
                shutil.copyfile(png, output / f"synthetic-page-{number}.png")
            if len({item["sha256"] for item in images}) != 3 or digest(work / "source.pdf") != original_hash:
                raise ValueError("preview_changed_source_or_repeated_page")
        evidence.update(ok=True, images=images, source_preserved=True)
    finally:
        evidence["seconds"] = round(time.monotonic() - started, 2)
        write_json(output / "native-result.json", evidence)


def run_bundled(runtime, output, application=None):
    """묶음의 Python으로 이 파일을 다시 실행한다."""
    result = subprocess.run([str(runtime / "python/python.exe"), "-B", str(Path(__file__).resolve()),
                             "--native-runtime", str(runtime), "--output", str(output),
                             *(["--application", str(application)] if application else [])],
                            cwd=runtime, env=child_environment(runtime), timeout=600, check=False)
    if result.returncode != 0:
        raise RuntimeError("native_runtime_smoke_failed")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--release-tag")
    source.add_argument("--archive", type=Path)
    source.add_argument("--native-runtime", type=Path)
    source.add_argument("--prepared-runtime", type=Path, help="Run a runtime folder made by prepare-windows-runtime.py")
    parser.add_argument("--application", type=Path, help="LLM Wiki.exe that draws the slides for a prepared runtime")
    parser.add_argument("--sha256-file", type=Path)
    parser.add_argument("--work-dir", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    application = args.application.resolve(strict=True) if args.application else None
    report = {"ok": False, "synthetic_documents_only": True, "release_tag": args.release_tag}
    try:
        if args.native_runtime:
            native(args.native_runtime.resolve(strict=True), output, application)
            report["ok"] = True
            return 0
        if args.prepared_runtime:
            run_bundled(args.prepared_runtime.resolve(strict=True), output, application)
            report["ok"] = True
            return 0
        if not args.work_dir or (args.archive and not args.sha256_file):
            raise ValueError("work_directory_and_archive_checksum_required")
        work = args.work_dir.resolve()
        work.mkdir(parents=True, exist_ok=False)
        if args.release_tag:
            match = re.fullmatch(r"app-(\d+\.\d+\.\d+(?:-rc\.\d+)?)-portable", args.release_tag)
            if not match:
                raise ValueError("invalid_public_release_tag")
            name = f"LLM-Wiki-{match[1]}-windows-x64-portable.zip"
            base = "https://github.com/Jong-Yu/llm-wiki-releases/releases/download/" + quote(args.release_tag, safe="") + "/"
            archive, checksum = work / name, work / (name + ".sha256")
            download(base + quote(name + ".sha256"), checksum, 1024)
            download(base + quote(name), archive, 2 * 1024**3)
        else:
            archive, checksum = args.archive.resolve(strict=True), args.sha256_file.resolve(strict=True)
        expected = re.fullmatch(r"([a-fA-F0-9]{64})[ \t]+\*?([^\r\n]+)\s*", checksum.read_text(encoding="utf-8").strip())
        if not expected or expected[2] != archive.name or digest(archive) != expected[1].lower():
            raise ValueError("release_checksum_mismatch")
        report.update(archive=archive.name, sha256=expected[1].lower())
        extract_archive(archive, work / "extracted")
        manifests = list((work / "extracted").rglob("resources/personal-runtime/runtime-manifest.json"))
        if len(manifests) != 1:
            raise ValueError("portable_runtime_layout_invalid")
        runtime = manifests[0].parent
        manifest = json.loads(manifests[0].read_text(encoding="utf-8"))
        if manifest.get("platform") != "win32" or manifest.get("arch") != "x64":
            raise ValueError("unexpected_runtime_platform")
        for name, expected_hash in manifest["files"].items():
            relative = Path(name)
            if relative.is_absolute() or ".." in relative.parts or ":" in name or "\\" in name:
                raise ValueError("unsafe_runtime_manifest")
            if relative.name == ".gitkeep" and expected_hash == EMPTY_SHA256 and not (runtime / relative).exists():
                # 앱 포장 도구가 항상 빼는 내용 없는 자리 표시 파일이다.
                report.setdefault("omitted_placeholders", []).append(name)
                continue
            if digest(runtime / relative) != expected_hash:
                raise ValueError("runtime_manifest_hash_mismatch")
        report.update(runtime_files_verified=len(manifest["files"]), python_version=manifest["python_version"])
        write_json(output / "release-result.json", report)
        # 실행 파일은 resources/personal-runtime의 두 단계 위에 있다.
        run_bundled(runtime, output, runtime.parents[1] / "LLM Wiki.exe")
        report["ok"] = True
        return 0
    except Exception as error:
        report["error"] = f"{type(error).__name__}: {error}"
        print(json.dumps(report, ensure_ascii=False))
        return 1
    finally:
        write_json(output / ("native-runner.json" if args.native_runtime else "release-result.json"), report)


if __name__ == "__main__":
    raise SystemExit(main())
