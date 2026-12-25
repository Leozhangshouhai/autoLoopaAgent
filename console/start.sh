#!/bin/bash
# AutoLoop 本地可视化看板 启动脚本（幂等 + 版本自检）
# 用法：bash console/start.sh   → 浏览器打开 http://127.0.0.1:8787
# 行为：
#   - 端口上没有看板 → 启动当前版本 server.mjs
#   - 已有看板且其加载的 server.mjs 指纹与磁盘一致 → 直接复用，打印地址
#   - 已有看板但指纹不一致（磁盘已更新、旧进程还在跑）→ 停掉旧进程并重启为新版，避免“提示已在运行但页面是旧服务”
set -u
DIR="$(cd "$(dirname "$0")" && pwd)"
PORT="${PORT:-8787}"
HOST="127.0.0.1"
URL="http://$HOST:$PORT"
NODE_BIN="${AUTOLOOP_NODE:-/Users/Admin/.nvm/versions/node/v24.24.0/bin/node}"
if [ ! -x "$NODE_BIN" ]; then NODE_BIN="$(command -v node || true)"; fi
if [ -z "$NODE_BIN" ]; then echo "未找到 Node.js（需要 Node 18+，推荐 v24）" >&2; exit 1; fi
PID_FILE="$DIR/server.pid"
LOG_FILE="$DIR/server.log"

sha_of() { if [ -f "$1" ]; then shasum -a 256 "$1" 2>/dev/null | awk '{print $1}'; fi; }
# 从 stdin 的 JSON 里取一个顶层字段（零依赖）
json_field() {
  "$NODE_BIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const v=JSON.parse(s)[process.argv[1]];process.stdout.write(v==null?"":String(v))}catch{}})' "$1" 2>/dev/null
}
stop_pid() {
  local p="$1"
  case "$p" in ''|*[!0-9]*) return 0 ;; esac
  kill -TERM "$p" 2>/dev/null || return 0
  for _ in $(seq 1 30); do
    kill -0 "$p" 2>/dev/null || return 0
    sleep 0.1
  done
  kill -KILL "$p" 2>/dev/null || true
  sleep 0.1
}

DISK_BUILD="$(sha_of "$DIR/server.mjs")"
HEALTH="$(curl -fsS --max-time 2 "$URL/api/health" 2>/dev/null || true)"
if [ -n "$HEALTH" ]; then
  RUN_SERVICE="$(printf '%s' "$HEALTH" | json_field service)"
  RUN_BUILD="$(printf '%s' "$HEALTH" | json_field build)"
  RUN_PID="$(printf '%s' "$HEALTH" | json_field pid)"
  RUN_PORT="$(printf '%s' "$HEALTH" | json_field port)"
  if [ "$RUN_SERVICE" != "autoloop-console" ]; then
    echo "端口 $PORT 已被其他服务占用（不是 autoloop-console）：$URL" >&2
    exit 1
  fi
  if [ -n "$DISK_BUILD" ] && [ "$RUN_BUILD" = "$DISK_BUILD" ]; then
    echo "看板已在运行：$URL （pid ${RUN_PID:-?}，已是当前版本 ${DISK_BUILD:0:12}）"
    echo "${RUN_PID:-?}" > "$PID_FILE" 2>/dev/null || true
    exit 0
  fi
  if [ "$RUN_PORT" = "$PORT" ]; then
    echo "检测到端口 $PORT 上是旧版看板进程（pid ${RUN_PID:-?}，build=${RUN_BUILD:-无}），正在停止并重启为当前版本 ${DISK_BUILD:0:12}…"
    stop_pid "$RUN_PID"
  fi
fi

# 清理残留的 pid 文件（仅当它确实还是本看板进程，且监听的就是目标端口 $PORT——避免用 PORT=xxxx 启动时误杀默认端口的实例）
OLD_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null && ps -p "$OLD_PID" -o command= 2>/dev/null | grep -q "server.mjs"; then
  OLD_PORT="$(lsof -nP -a -p "$OLD_PID" -iTCP -sTCP:LISTEN 2>/dev/null | awk '/LISTEN/{print $9}' | sed 's/.*://' | head -n 1)"
  if [ "$OLD_PORT" = "$PORT" ]; then
    stop_pid "$OLD_PID"
  else
    echo "（pid 文件里的 $OLD_PID 监听端口 ${OLD_PORT:-未知}，不是目标端口 ${PORT}，保留不动）"
  fi
fi

nohup env NODE_NO_WARNINGS=1 PORT="$PORT" "$NODE_BIN" "$DIR/server.mjs" >"$LOG_FILE" 2>&1 &
PID=$!
echo "$PID" > "$PID_FILE"
for _ in $(seq 1 50); do
  H="$(curl -fsS --max-time 1 "$URL/api/health" 2>/dev/null || true)"
  if [ -n "$H" ]; then
    NEW_BUILD="$(printf '%s' "$H" | json_field build)"
    NEW_PID="$(printf '%s' "$H" | json_field pid)"
    if [ -n "$NEW_BUILD" ] && [ "$NEW_BUILD" = "$DISK_BUILD" ]; then
      echo "看板已启动：$URL"
      echo "进程 pid=${NEW_PID:-$PID}，版本 build=${NEW_BUILD:0:12}，日志：${LOG_FILE}"
      exit 0
    fi
  fi
  sleep 0.2
done
echo "启动失败，日志如下：" >&2
tail -n 30 "$LOG_FILE" >&2
exit 1
