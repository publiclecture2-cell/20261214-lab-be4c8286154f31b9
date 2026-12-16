#!/usr/bin/env bash
cd -- "$(dirname -- "$0")" || exit 1
exec node ../newsroom-worker/local.mjs >>/tmp/source-watch.log 2>&1
