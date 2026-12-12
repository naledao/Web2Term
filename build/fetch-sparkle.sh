#!/bin/bash
set -euo pipefail
sdk="$(mktemp -d "$RUNNER_TEMP/sparkle.XXXXXX")"
cd "$sdk"
curl -fsSL https://github.com/sparkle-project/Sparkle/releases/download/2.10.1/Sparkle-2.10.1.tar.xz -o sdk.tar.xz
printf '%s\n' '1a856d2a9edb8e628de88121d7be04cf0e2167f8641650b78fca00b14244cf27  sdk.tar.xz' | shasum -a 256 -c -
tar -xf sdk.tar.xz
printf 'SPARKLE_SDK=%s\n' "$sdk" >> "$GITHUB_ENV"
