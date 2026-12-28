#!/bin/bash
# macOS Finder에서 더블클릭하거나 터미널에서 실행하는 API/MCP + Quick Tunnel 런처.
# 같은 포트를 이 프로젝트의 이전 런처가 쓰고 있으면 그 런처만 정상 종료(TERM)하고 다시 시작한다.
# --new-window는 새 터미널 창에서 실행해 호출한 세션이 끝나도 서버를 유지하고, 새 주소를 출력한 뒤 돌아온다.
set -euo pipefail
umask 077

project_dir="$(cd -- "$(dirname -- "$0")/.." && pwd)"
cd "$project_dir"
physical_dir="$(pwd -P)"
url_file="$project_dir/.local/last-server-url.txt"
# 최초 색인 대기 30초에 모듈 로딩과 서버 초기화 시간도 더한다.
server_wait=60
tunnel_wait=60

fail() { printf '\n오류: %s\n' "$*" >&2; exit 1; }
if [[ "${1:-}" == "--help" || "${1:-}" == "-h" ]]; then
    printf '사용법: %s [--new-window] [포트: 기본 8766]\n' "$0"
    printf 'API/MCP 서버와 Quick Tunnel을 시작합니다. Ctrl+C 또는 창 닫기로 함께 종료합니다.\n'
    printf '같은 포트에서 이 프로젝트의 이전 런처가 실행 중이면 먼저 정상 종료하고 다시 시작합니다.\n'
    printf '%s\n' '--new-window: 새 터미널 창에서 실행하고 새 주소를 출력한 뒤 돌아옵니다.'
    printf '터널 실행 파일: 프로젝트의 .local/cloudflared\n'
    printf '.local/address-gist-id가 있으면 새 주소를 비공개 GitHub 메모에 올립니다(tools/publish-server-address.sh).\n'
    exit 0
fi
new_window=0
if [[ "${1:-}" == "--new-window" ]]; then new_window=1; shift; fi
[[ $# -le 1 ]] || fail '포트 번호 하나만 지정하세요. --help로 실행법을 확인하세요.'
port="${1:-8766}"
[[ "$port" =~ ^[1-9][0-9]{0,4}$ ]] && (( port <= 65535 )) || fail '포트는 1~65535의 정수여야 합니다.'
python="$project_dir/.venv/bin/python"
[[ -x "$python" ]] || fail '프로젝트 .venv/bin/python이 없습니다. README의 실행 환경 준비를 확인하세요.'
[[ -f .local/tenancy/access.json ]] || fail '기존 .local/tenancy/access.json이 없습니다. 기존 서버 설정 위치를 확인하세요.'

cloudflared="$project_dir/.local/cloudflared"
[[ -x "$cloudflared" ]] || fail '프로젝트 .local/cloudflared가 없거나 실행 권한이 없습니다. README의 Mac 터널 실행 파일 안내를 확인하세요.'

# 배포자가 명시한 설정만 전달한다. 끊어진 링크도 생략하지 않고 서버 검증에서 거부한다.
server_arguments=(--access-config .local/tenancy/access.json --tenant-root data --port "$port"
    --tracked-read-index --read-metrics)
ruleset_config="$project_dir/.local/server-rulesets.json"
if [[ -e "$ruleset_config" || -L "$ruleset_config" ]]; then
    server_arguments+=(--ruleset-config "$ruleset_config")
fi

# 이전 서버를 내리기 전에 자료를 읽기만 해서 확인한다. 자동 초기화하지 않는다.
"$python" -B - <<'PY'
import sys
from pathlib import Path
from core.modules.access.policy import AccessPolicy, PolicyError

try:
    AccessPolicy(Path('.local/tenancy/access.json'), Path('data')).validate()
except (PolicyError, OSError, ValueError):
    sys.exit('오류: 기존 정책 또는 자료 폴더를 읽을 수 없습니다. 원래 자료 위치를 확인하세요. 자동 초기화하지 않습니다.')
PY

# 포트를 소유한 서버의 부모가 이 프로젝트의 런처일 때만 그 런처를 정상 종료한다.
# 런처의 종료 처리가 서버와 터널을 함께 내린다. 다른 프로세스는 종료하지 않는다.
listeners() { /usr/sbin/lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null || true; }
previous=()
for pid in $(listeners); do
    parent="$(/bin/ps -o ppid= -p "$pid" 2>/dev/null | tr -d ' ' || true)"
    [[ -n "$parent" && "$parent" != 1 && "$parent" != "$$" ]] || continue
    [[ "$(/bin/ps -o args= -p "$parent" 2>/dev/null || true)" == *start-mac.command* ]] || continue
    cwd="$(/usr/sbin/lsof -a -p "$parent" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -1 || true)"
    if [[ "$cwd" == "$physical_dir" || "$cwd" == "$project_dir" ]]; then previous+=("$parent"); fi
done
if (( ${#previous[@]} > 0 )); then
    printf '이전 런처를 종료합니다: %s\n' "${previous[*]}"
    kill -TERM "${previous[@]}" 2>/dev/null || true
    # 이전 런처가 주소 파일까지 정리하고 끝날 때까지 기다려 새 주소를 지우지 않게 한다.
    for _ in $(seq 1 20); do
        alive=0
        for pid in "${previous[@]}"; do
            if kill -0 "$pid" 2>/dev/null; then alive=1; fi
        done
        [[ "$alive" == 0 && -z "$(listeners)" ]] && break
        sleep 1
    done
fi
owners="$(listeners | tr '\n' ' ')"
[[ -z "${owners// /}" ]] || fail "포트 ${port}를 이 프로젝트 런처가 아닌 프로세스(PID ${owners% })가 쓰고 있습니다. 자동으로 종료하지 않으니 직접 확인하거나 다른 포트를 지정하세요."

"$python" -B - "$port" <<'PY'
import socket
import sys

try:
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', int(sys.argv[1])))
except OSError:
    sys.exit('오류: 포트를 사용할 수 없습니다. 기존 서버를 직접 종료하거나 다른 포트를 지정하세요.')
PY

if [[ "$new_window" == 1 ]]; then
    # 다른 창에서 같은 시각에 게시한 주소를 이 창의 시작 결과로 읽지 않는다.
    window_dir="$(mktemp -d "$project_dir/.local/window.XXXXXX")"
    trap 'rm -rf -- "$window_dir"' EXIT
    ready_file="$window_dir/url"
    /usr/bin/osascript \
        -e 'on run argv' \
        -e 'tell application "Terminal"' \
        -e 'activate' \
        -e 'do script "cd " & quoted form of (item 1 of argv) & " && WIKI_LAUNCH_WINDOW=" & quoted form of (item 3 of argv) & " tools/start-mac.command " & (item 2 of argv)' \
        -e 'end tell' \
        -e 'end run' \
        "$project_dir" "$port" "${window_dir##*/}" >/dev/null \
        || fail '터미널 창을 열지 못했습니다. macOS의 터미널 제어 허용을 확인하거나 터미널에서 --new-window 없이 실행하세요.'
    # 서버·터널 대기 외에 새 창과 사전 검사에도 시간을 준다.
    for ((attempt=0; attempt<server_wait+tunnel_wait+30; attempt++)); do
        [[ -s "$ready_file" ]] && break
        sleep 1
    done
    [[ -s "$ready_file" ]] || fail '터널 주소를 확인하지 못했습니다. 새 터미널 창의 메시지를 확인하세요.'
    public_url="$(head -1 "$ready_file")"
    printf '앱 서버 주소: %s\nMCP 주소:     %s/mcp\n' "$public_url" "$public_url"
    printf '서버는 새 터미널 창에서 실행 중입니다. 종료: 그 창에서 Ctrl+C 또는 창 닫기\n'
    exit 0
fi

run_dir="$(mktemp -d "${TMPDIR:-/tmp}/llm-wiki-quick.XXXXXX")"
server_pid=''
tunnel_pid=''
publisher_pid=''
url_owner=''
update_address() {
    # 교체와 소유 확인·삭제를 같은 잠금으로 직렬화한다. 주소가 같아도 파일이 다르면 보존한다.
    "$python" -B - "$url_file" "$url_owner" "$1" <<'PY'
import fcntl
import os
from pathlib import Path
import sys

latest, owner = map(Path, sys.argv[1:3])
with latest.with_suffix(".lock").open("a") as lock:
    fcntl.flock(lock, fcntl.LOCK_EX)
    if sys.argv[3] == "publish":
        pending = Path(str(owner) + ".pending")
        os.link(owner, pending)
        pending.replace(latest)
    elif latest.exists() and latest.samefile(owner):
        latest.unlink()
PY
}
cleanup() {
    trap '' INT TERM HUP
    for pid in $server_pid $tunnel_pid; do kill -TERM "$pid" 2>/dev/null || true; done
    # 정상 종료를 기다리되 멈추지 않는 자식 때문에 창 종료가 무한 대기하지 않게 한다.
    for attempt in 1 2 3 4 5; do
        alive=0
        for pid in $server_pid $tunnel_pid; do
            if kill -0 "$pid" 2>/dev/null; then alive=1; fi
        done
        [[ "$alive" == 1 ]] || break
        sleep 1
    done
    for pid in $server_pid $tunnel_pid; do
        kill -KILL "$pid" 2>/dev/null || true
        wait "$pid" 2>/dev/null || true
    done
    rm -rf -- "$run_dir"
    if [[ -n "$url_owner" ]]; then
        update_address remove || true
        rm -f -- "$url_owner" "$url_owner.pending"
    fi
    # 이미 보낸 생성 요청은 제한 시간 안에 메모 ID까지 저장하도록 기다린다.
    if [[ -n "$publisher_pid" ]]; then wait "$publisher_pid" 2>/dev/null || true; fi
    printf '\n이번 실행에서 시작한 서버와 터널을 종료했습니다.\n'
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

printf 'API/MCP 서버 시작: http://127.0.0.1:%s\n' "$port"
"$python" -B -m core.runtime.http_cli \
    "${server_arguments[@]}" \
    >"$run_dir/server.log" 2>&1 &
server_pid=$!
ready=0
# 응답 확인에 걸린 시간도 새 창의 전체 대기 한도에 포함한다.
deadline=$((SECONDS + server_wait))
while (( SECONDS < deadline )); do
    if ! kill -0 "$server_pid" 2>/dev/null; then
        cat "$run_dir/server.log" >&2
        fail '서버가 시작되지 않았습니다. 위 오류를 확인하세요.'
    fi
    # 이 런처가 시작한 프로세스가 포트를 소유하는지 확인한다.
    if /usr/sbin/lsof -nP -a -p "$server_pid" -iTCP:"$port" -sTCP:LISTEN -t >/dev/null 2>&1; then
        status="$(/usr/bin/curl --noproxy '*' -s -o /dev/null -w '%{http_code}' --max-time 2 "http://127.0.0.1:$port/mcp" || true)"
        if [[ "$status" == 401 ]]; then ready=1; break; fi
    fi
    sleep 1
done
[[ "$ready" == 1 ]] || { cat "$run_dir/server.log" >&2; fail '서버 준비 대기 시간이 초과되었습니다.'; }

# 사용자 Cloudflare 설정을 바꾸지 않고 이번 Quick Tunnel만 설정한다.
printf '{}\n' >"$run_dir/cloudflared.yml"
printf 'Cloudflare Quick Tunnel 연결 중…\n'
# 터널이 로그 파일을 열기 전에 아래 확인이 먼저 읽어도 멈추지 않게 미리 만든다.
: >"$run_dir/tunnel.log"
/usr/bin/env -u TUNNEL_NAME "$cloudflared" tunnel --config "$run_dir/cloudflared.yml" --no-autoupdate \
    --url "http://127.0.0.1:$port" --http-host-header "127.0.0.1:$port" \
    --loglevel info >"$run_dir/tunnel.log" 2>&1 &
tunnel_pid=$!
public_url=''
for ((attempt=0; attempt<tunnel_wait; attempt++)); do
    if ! kill -0 "$server_pid" 2>/dev/null || ! kill -0 "$tunnel_pid" 2>/dev/null; then
        cat "$run_dir/server.log" >&2
        tail -25 "$run_dir/tunnel.log" >&2
        fail '서버 또는 터널이 종료되었습니다.'
    fi
    public_url="$(sed -nE 's@.*(https://[a-z0-9-]+\.trycloudflare\.com).*@\1@p' "$run_dir/tunnel.log" | head -1)"
    if [[ -n "$public_url" ]] && grep -q 'Registered tunnel connection' "$run_dir/tunnel.log"; then break; fi
    sleep 1
done
if [[ -z "$public_url" ]] || ! grep -q 'Registered tunnel connection' "$run_dir/tunnel.log"; then
    tail -25 "$run_dir/tunnel.log" >&2
    fail '터널 연결 대기 시간이 초과되었습니다. 인터넷 연결과 Cloudflare 상태를 확인하세요.'
fi

# 주소는 실행할 때마다 바뀌므로 로컬 파일에 남겨 다른 도구와 세션이 읽게 한다. 인증 정보는 담지 않는다.
url_owner="$(mktemp "$project_dir/.local/launcher-url.XXXXXX")"
printf '%s\n' "$public_url" >"$url_owner"
update_address publish
if [[ "${WIKI_LAUNCH_WINDOW:-}" =~ ^window\.[a-zA-Z0-9]{6}$ ]]; then
    # 호출 창이 이미 닫힌 경우에도 서버와 터널은 유지한다.
    ln "$url_owner" "$project_dir/.local/$WIKI_LAUNCH_WINDOW/url" 2>/dev/null || true
fi
printf '\n앱 서버 주소: %s\nMCP 주소:     %s/mcp\n' "$public_url" "$public_url"
printf '기존 개인 인증을 사용하세요. 주소는 재실행할 때 바뀝니다.\n'
printf '이 창을 열어 두세요. 종료: Ctrl+C 또는 창 닫기\n\n'
# 사용자가 주소 메모를 켰으면(.local/address-gist-id) 새 주소를 비공개 GitHub 메모에 올린다.
# 네트워크를 기다리지 않도록 따로 실행하며, 실패해도 서버와 터널은 계속 실행한다.
if [[ -f "$project_dir/.local/address-gist-id" ]]; then
    WIKI_ADDRESS_OWNER="$url_owner" "$project_dir/tools/publish-server-address.sh" "$public_url" &
    publisher_pid=$!
fi
while kill -0 "$server_pid" 2>/dev/null && kill -0 "$tunnel_pid" 2>/dev/null; do sleep 1; done
cat "$run_dir/server.log" >&2
tail -25 "$run_dir/tunnel.log" >&2
fail '서버 또는 터널이 종료되어 나머지 프로세스도 정리합니다.'
