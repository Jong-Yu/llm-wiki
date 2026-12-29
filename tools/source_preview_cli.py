"""검증한 PDF·이미지·구형 PPT 사본만 정적 PNG로 렌더한다. Word·Excel·PPTX는 앱이 직접 그린다."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import subprocess
import sys

from core.runtime.client_process import no_window_options
from core.client.office_runtime import find_libreoffice, office_environment

MAX_EDGE = 1600
MAX_PNG = 8 * 1024 * 1024
IMAGES = {"png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff"}


class PreviewError(Exception):
    """본문·파일 경로를 공개하지 않는 오류 코드다."""


def office_binary() -> str:
    """앱 번들 또는 기존 설치를 찾으며 설치·다운로드를 수행하지 않는다."""
    binary = find_libreoffice(platform=sys.platform)
    if binary:
        return binary
    raise PreviewError("legacy_office_preview_unavailable")


def network_guard(work: Path) -> list[str]:
    """격리를 실제 확인한 경우에만 외부 참조를 제거할 수 없는 구형 PPT를 연다."""
    if sys.platform == "darwin" and Path("/usr/bin/sandbox-exec").is_file():
        readable = [str(work), "/Applications/LibreOffice.app", "/System", "/Library",
                    "/usr", "/private/etc", "/private/var/db", "/dev", str(Path.home() / "Library/Fonts")]
        directories = sorted({str(parent) for path in readable for parent in Path(path).parents})
        profile = ('(version 1)(allow default)'
                   '(deny network-outbound (remote ip "*:*"))(deny network-inbound (local ip "*:*"))'
                   '(deny file-read-data (require-all '
                   + " ".join('(require-not (literal ' + json.dumps(path) + '))' for path in directories) + ' '
                   + " ".join('(require-not (subpath ' + json.dumps(path) + '))' for path in readable) + '))'
                   '(deny file-write* (require-all (require-not (subpath ' + json.dumps(str(work)) + ')) (require-not (subpath "/dev"))))')
        command = ["/usr/bin/sandbox-exec", "-p", profile]
        result = subprocess.run([*command, "/usr/bin/true"], stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL, timeout=5, check=False)
        if result.returncode == 0:
            return command
    raise PreviewError("legacy_office_preview_unavailable")


def prepare(work: Path, format: str) -> dict:
    """보호 작업 폴더 안에서만 렌더 파일과 페이지 개수를 만든다."""
    source = work / ("source." + format)
    if format in IMAGES:
        from PIL import Image
        Image.MAX_IMAGE_PIXELS = 40_000_000
        with Image.open(source) as image:
            count = getattr(image, "n_frames", 1)
            if count > 10000:
                raise PreviewError("preview_document_too_complex")
        return {"pageCount": count, "kind": "image", "limited": False}
    if format == "pdf":
        import pypdfium2
        try:
            with pypdfium2.PdfDocument(source) as document:
                count = len(document)
        except pypdfium2.PdfiumError as error:
            raise PreviewError("pdf_preview_failed") from error
        if not 1 <= count <= 100000:
            raise PreviewError("preview_document_too_complex")
        return {"pageCount": count, "kind": "pdf", "limited": False}
    if format != "ppt":
        raise PreviewError("preview_format_unsupported")
    binary = office_binary()
    guard = network_guard(work)
    profile = work / "profile"
    user = profile / "user"
    user.mkdir(parents=True, mode=0o700)
    # 전용 프로필은 기존 사용자 설정·신뢰 위치를 읽지 않는다. 매크로는 전면 금지한다.
    (user / "registrymodifications.xcu").write_text(
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<oor:items xmlns:oor="http://openoffice.org/2001/registry">'
        '<item oor:path="/org.openoffice.Office.Common/Security/Scripting">'
        '<prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop>'
        '<prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item>'
        '<item oor:path="/org.openoffice.Office.Common/Load">'
        '<prop oor:name="UpdateLinks" oor:op="fuse"><value>false</value></prop></item>'
        '<item oor:path="/org.openoffice.Office.Calc/Content/Update">'
        '<prop oor:name="Link" oor:op="fuse"><value>0</value></prop></item>'
        '</oor:items>', encoding="utf-8")
    output = work / "rendered"
    output.mkdir(mode=0o700)
    temporary = work / "temporary"
    temporary.mkdir(mode=0o700)
    result = subprocess.run(
        [*guard, binary, "-env:UserInstallation=" + profile.as_uri(), "--headless", "--nologo",
         "--nodefault", "--norestore", "--convert-to", "pdf", "--outdir", str(output), str(source)],
        # 시간 제한·취소는 main의 같은 프로세스 그룹/Windows Job이 자식까지 회수한다.
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False,
        env={**office_environment(work), "SAL_DISABLE_OPENCL": "1", "SAL_USE_VCLPLUGIN": "svp",
             "TMPDIR": str(temporary), "TEMP": str(temporary), "TMP": str(temporary),
             "XDG_CACHE_HOME": str(work / "cache")},
        **no_window_options())
    pdf = output / "source.pdf"
    if result.returncode != 0 or not pdf.is_file() or pdf.stat().st_size > 128 * 1024 * 1024:
        raise PreviewError("legacy_office_preview_unavailable")
    pdf.rename(work / "preview.pdf")
    import pypdfium2
    with pypdfium2.PdfDocument(work / "preview.pdf") as document:
        count = len(document)
    if not 1 <= count <= 100000:
        raise PreviewError("preview_document_too_complex")
    return {"pageCount": count, "kind": "office", "limited": True}


def render(work: Path, format: str, page: int) -> None:
    """페이지 번호만 받아 네트워크 참조 없는 PNG 한 장을 만든다."""
    from PIL import Image, ImageOps
    Image.MAX_IMAGE_PIXELS = 40_000_000
    if page < 1:
        raise PreviewError("preview_page_not_found")
    if format in IMAGES:
        with Image.open(work / ("source." + format)) as source:
            try:
                source.seek(page - 1)
            except EOFError as error:
                raise PreviewError("preview_page_not_found") from error
            image = ImageOps.exif_transpose(source).convert("RGBA")
            image.thumbnail((MAX_EDGE, MAX_EDGE))
    else:
        import pypdfium2
        with pypdfium2.PdfDocument(work / ("source.pdf" if format == "pdf" else "preview.pdf")) as document:
            if page > len(document):
                raise PreviewError("preview_page_not_found")
            item = document[page - 1]
            try:
                size = item.get_size()
                bitmap = item.render(scale=min(2, MAX_EDGE / max(size)))
                try:
                    image = bitmap.to_pil().copy()
                finally:
                    bitmap.close()
            finally:
                item.close()
    try:
        image.save(work / "page.png", format="PNG")
    finally:
        image.close()
    if (work / "page.png").stat().st_size > MAX_PNG:
        raise PreviewError("preview_image_too_large")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("operation", choices=("prepare", "render"))
    parser.add_argument("--work-dir", type=Path, required=True)
    parser.add_argument("--format", choices=sorted(IMAGES | {"pdf", "ppt"}), required=True)
    parser.add_argument("--page", type=int, default=1)
    args = parser.parse_args()
    try:
        work = args.work_dir.resolve(strict=True)
        if args.operation == "prepare":
            result = prepare(work, args.format)
        else:
            render(work, args.format, args.page)
            result = {"rendered": True}
        print(json.dumps({"ok": True, "data": result}))
        return 0
    except PreviewError as error:
        print(json.dumps({"ok": False, "code": str(error)}))
    except Exception:
        print(json.dumps({"ok": False, "code": "source_preview_failed"}))
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
