#!/bin/bash
# AutoLoop 本地可视化看板 停止脚本
set -u
DIR="$(cd "$(dirname "$0")" && pwd)"
PID_FILE="$DIR/server.pid"
PID="$(cat "$PID_FILE" 2>/dev/null || true)"
if [ -z "$PID" ]; then echo "没有 pid 文件（$PID_FILE），看板可能未在运行"; exit 0; fi
if kill -0 "$PID" 2>/dev/null; then
  kill "$PID" 2>/dev/null
  for i in 1 2 3 4 5 6 7 8 9 10; do
    kill -0 "$PID" 2>/dev/null || break
    sleep 0.2
  done
  if kill -0 "$PID" 2>/dev/null; then kill -9 "$PID" 2>/dev/null; fi
  echo "已停止看板进程 pid=$PID"
else
  echo "pid=$PID 已不在运行"
fi
rm -f "$PID_FILE"
