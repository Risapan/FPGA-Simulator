#!/usr/bin/env bash
# Serve FPGA WireLab locally and open it in the browser.
cd "$(dirname "$0")"
PORT="${PORT:-8840}"
URL="http://127.0.0.1:$PORT/"
echo "FPGA WireLab → $URL   (Ctrl+C to stop)"
( sleep 1; command -v open >/dev/null && open "$URL" ) &
exec python3 -m http.server "$PORT" --bind 127.0.0.1
