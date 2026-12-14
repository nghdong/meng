#!/bin/sh
# Filter stdin to stdout with secrets blanked: Anthropic-style keys, bearer tokens, grant secrets and refresh tokens in JSON.
# drive.ts already prints <device key> in place of its key. This is the second net for anything else that lands in evidence.
exec sed -E \
  -e 's/sk-ant-[A-Za-z0-9_-]+/<redacted key>/g' \
  -e 's/(Bearer )[A-Za-z0-9._~+\/=-]+/\1<redacted>/g' \
  -e 's/("(refresh_token|access_token|secret|guestToken|apiKey)"[[:space:]]*:[[:space:]]*")[^"]*"/\1<redacted>"/g'
