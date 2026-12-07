#!/usr/bin/env bash
set -euo pipefail

echo "🔧 Starting dev server..."
SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# cd "" succeeds without changing directory, so reject an empty path explicitly.
if [[ -z "${SCRIPT_DIR}" ]] || ! cd -- "${SCRIPT_DIR}"; then
    echo "❌ Failed to change to script directory '${SCRIPT_DIR}'" >&2
    exit 1
fi
DEV_URL="${DEV_URL:-https://local.flexpair.app:8443}"

# Check readiness by opening a local TCP connection instead of sending a
# clear-text HTTP request. Both services are intentionally bound to the local
# development network; the browser URL above uses the TLS reverse proxy.
port_is_open() {
    local host="$1"
    local port="$2"
    python3 - "$host" "$port" <<'PY'
import socket
import sys

try:
    with socket.create_connection((sys.argv[1], int(sys.argv[2])), timeout=2):
        pass
except OSError:
    raise SystemExit(1)
PY
}

echo "🛠️ Building development bundle..."
if BUILD_MODE=development node build-esbuild.mjs 2>&1 | tail -10; then
    echo "✅ Development bundle ready."
else
    echo "❌ Failed to build development bundle"
    exit 1
fi

if [[ -f /tmp/entrypoint.pid ]]; then
    PID=$(cat /tmp/entrypoint.pid)
    if ps -p "$PID" > /dev/null 2>&1; then
        echo "✅ Dev server already running with PID $PID"
        
        echo "⏳ Checking if server is ready..."
        for i in {1..10}; do
            if port_is_open localhost 8081 > /dev/null 2>&1; then
                echo "🎯 Server is ready!"
                break
            fi
            sleep 1
        done
        
        echo "🌐 Opening browser..."
        "${BROWSER:-open}" "${DEV_URL}" > /dev/null 2>&1 &
        exit 0
    fi
fi

echo "🚀 Starting websockify..."
nohup ./docker-entrypoint.sh > /tmp/entrypoint.log 2>&1 &
echo "$!" > /tmp/entrypoint.pid

echo "📝 Dev server PID: $(cat /tmp/entrypoint.pid)"
echo "📋 Logs: tail -f /tmp/entrypoint.log"

sleep 2

if ps -p "$(cat /tmp/entrypoint.pid)" > /dev/null 2>&1; then
    echo "✅ Dev server started"
    
    # Get container IP for health checks
    CONTAINER_IP=$(hostname -I 2>/dev/null | awk '{print $1}' || echo "localhost")
    
    echo "⏳ Waiting for websockify..."
    for i in {1..30}; do
        if port_is_open "${CONTAINER_IP}" 8081 > /dev/null 2>&1; then
            echo "🎯 Websockify ready!"
            break
        fi
        sleep 1
    done
    
    echo "⏳ Waiting for auth-server..."
    for _ in {1..10}; do
        if port_is_open "${CONTAINER_IP}" 8082 > /dev/null 2>&1; then
            echo "🔐 Auth-server ready!"
            break
        fi
        sleep 1
    done
    
    echo "🌐 Opening browser..."
    "${BROWSER:-open}" "${DEV_URL}" > /dev/null 2>&1 &
else
    echo "❌ Dev server failed to start"
    tail -20 /tmp/entrypoint.log
    exit 1
fi
