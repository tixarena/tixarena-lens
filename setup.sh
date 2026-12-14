#!/bin/bash
# The real installer lives in ClaudeVision/setup.sh (this older copy was out of date).
exec "$(cd "$(dirname "$0")" && pwd)/ClaudeVision/setup.sh" "$@"
