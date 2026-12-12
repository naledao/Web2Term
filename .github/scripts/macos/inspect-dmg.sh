#!/bin/bash
set -euo pipefail

dmg="release/Web2Term-Setup-$VERSION.dmg"
for file in "$dmg" "$dmg.blockmap"; do
  [[ -f "$file" && ! -L "$file" && -s "$file" ]] || { echo "::error::Missing or invalid $file"; exit 1; }
done

hdiutil verify "$dmg"
mount="$(mktemp -d "$RUNNER_TEMP/web2term.XXXXXX")"
hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$mount" "$dmg"
trap 'hdiutil detach "$mount"' EXIT

app="$mount/Web2Term.app"
contents="$app/Contents"
framework="$contents/Frameworks/Sparkle.framework"
bridge="$contents/Frameworks/SparkleBridge.node"
marker="$contents/Resources/manual-mac-updates"
[[ -d "$app" && ! -L "$app" && ! -e "$marker" && ! -L "$marker" ]] ||
  { echo "::error::Expected a Sparkle-enabled Web2Term.app"; exit 1; }

check_plist() {
  local actual
  actual="$(plutil -extract "$1" raw -expect "$2" "$contents/Info.plist")"
  [[ "$actual" == "$3" ]] || { echo "::error::Invalid $1 in the packaged application"; exit 1; }
}

check_plist CFBundleIdentifier string com.example.gptweb2codexterminal
check_plist CFBundleShortVersionString string "$VERSION"
check_plist CFBundleVersion string "$MAC_BUILD"
check_plist SUPublicEDKey string "$SPARKLE_PUBLIC_KEY"
check_plist SURequireSignedFeed bool true
check_plist SUVerifyUpdateBeforeExtraction bool true
check_plist SUSignedFeedFailureExpirationInterval integer 0
check_plist SUEnableAutomaticChecks bool false
check_plist SUAllowsAutomaticUpdates bool false

[[ -s "$bridge" && ! -L "$bridge" && -s "$framework/Sparkle" ]]
[[ "$(plutil -extract CFBundleShortVersionString raw "$framework/Resources/Info.plist")" == "2.10.1" ]] ||
  { echo "::error::Unexpected embedded Sparkle version"; exit 1; }
lipo "$contents/MacOS/Web2Term" -verify_arch arm64
lipo "$bridge" -verify_arch arm64
lipo "$framework/Sparkle" -verify_arch arm64
otool -L "$bridge" | grep -F 'Sparkle.framework/' >/dev/null
codesign --verify --deep --strict --verbose=2 "$framework"
codesign --verify --strict --verbose=2 "$bridge"
codesign --verify --deep --strict --verbose=2 "$app"
