#!/bin/sh
# Resolve the checkchange CLI version at runtime, then run it.
# Order: CHECKCHANGE_VERSION env override -> gh latest GitHub release (any gh
# failure falls through) -> npm registry latest -> hard fail (exit 1).
# Echoes the resolved version + source to stderr; stdout belongs to checkchange.
set -u

version=""
source=""
gh_error=""

if [ -n "${CHECKCHANGE_VERSION:-}" ]; then
  version="${CHECKCHANGE_VERSION#v}"
  source="env"
else
  if command -v gh >/dev/null 2>&1; then
    if raw=$(gh release view -R victor-petropoulos/CheckChange --json tagName -q .tagName 2>&1); then
      raw=$(printf '%s' "$raw" | tr -d '\r\n')
      if [ -n "$raw" ]; then
        version="${raw#v}"
        source="gh"
      else
        gh_error="gh release view returned empty tagName"
      fi
    else
      gh_error="gh release view failed: $raw"
    fi
  else
    gh_error="gh not found on PATH"
  fi

  if [ -z "$version" ]; then
    if raw=$(npm view checkchange version 2>&1); then
      raw=$(printf '%s' "$raw" | tr -d '\r\n')
      if [ -n "$raw" ]; then
        version="${raw#v}"
        source="npm"
      else
        gh_error="$gh_error; npm view checkchange version returned empty output"
      fi
    else
      gh_error="$gh_error; npm view checkchange version failed: $raw"
    fi
  fi
fi

if [ -z "$version" ]; then
  printf 'gate-checkchange: could not resolve checkchange version\n' >&2
  printf 'gate-checkchange: %s\n' "$gh_error" >&2
  exit 1
fi

printf 'gate-checkchange: resolved checkchange@%s (source: %s)\n' "$version" "$source" >&2
exec npx --yes "checkchange@$version" "$@"
