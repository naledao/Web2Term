#!/usr/bin/env bash
# Installed root-owned at /usr/local/sbin/web2term-website-deploy.
# The dedicated SSH key is forced to this command and cannot open a shell.
set -euo pipefail
umask 022

[[ "${SSH_ORIGINAL_COMMAND:-deploy}" == deploy ]] || { echo 'Only deployment is allowed for this key.' >&2; exit 1; }
[[ "$EUID" == 0 ]] || { echo 'Deployment requires root.' >&2; exit 1; }
exec 9>/run/lock/web2term-website-deploy.lock
flock -w 60 9

base=/opt/web2term-website
webroot=/var/www/web2term
health_host=web2term.kangnasi.xyz

install -d -m 0755 "$base" "$base/releases"

stage="$(mktemp -d /var/tmp/web2term-website-deploy.XXXXXX)"
cleanup() {
  rm -rf -- "$stage"
}
trap cleanup EXIT

# Reject truncated/oversized bundles before touching the installed release.
head -c 104857601 > "$stage/bundle.tar.gz"
[[ "$(stat -c '%s' "$stage/bundle.tar.gz")" -le 104857600 ]] || { echo 'Bundle too large.' >&2; exit 1; }

members="$(tar -tzf "$stage/bundle.tar.gz" | LC_ALL=C sort)"
[[ "$members" == $'release-id\nsite.tar.gz\nsite.tar.gz.sha256' ]] || { echo 'Unexpected archive members.' >&2; exit 1; }

# Extract outer entries to stdout so archive paths, links and permissions cannot affect the filesystem.
for name in release-id site.tar.gz site.tar.gz.sha256; do
  tar -xOzf "$stage/bundle.tar.gz" "$name" > "$stage/$name"
done

release="$(cat "$stage/release-id")"
[[ "$release" =~ ^[0-9a-f]{40}-[0-9]+-[0-9]+$ ]] || { echo 'Invalid release ID.' >&2; exit 1; }

[[ "$(wc -l < "$stage/site.tar.gz.sha256")" -eq 1 ]] || { echo 'Invalid checksum file.' >&2; exit 1; }
grep -Eq '^[0-9a-f]{64}  site\.tar\.gz$' "$stage/site.tar.gz.sha256"
(cd "$stage" && sha256sum --strict -c site.tar.gz.sha256)

# Reject absolute paths, parent traversals, symlinks, hardlinks and special files in site.tar.gz.
while IFS= read -r entry; do
  [[ "$entry" != /* && ! "$entry" =~ (^|/)\.\.(/|$) ]] || { echo "Unsafe path in site archive: $entry" >&2; exit 1; }
done < <(tar -tzf "$stage/site.tar.gz")

while IFS= read -r line; do
  mode_char="${line:0:1}"
  [[ "$mode_char" == '-' || "$mode_char" == 'd' ]] || { echo "Unsupported entry type in site archive: $line" >&2; exit 1; }
done < <(tar -tvzf "$stage/site.tar.gz")

install -d -m 0755 "$stage/site"
tar -xzf "$stage/site.tar.gz" -C "$stage/site" --no-same-owner --no-same-permissions
[[ -s "$stage/site/index.html" && -d "$stage/site/_next" ]] || { echo 'Site archive missing index.html or _next.' >&2; exit 1; }
find "$stage/site" -type d -exec chmod 0755 {} +
find "$stage/site" -type f -exec chmod 0644 {} +

destination="$base/releases/$release"
[[ ! -e "$destination" ]] || { echo 'Release already exists; run the workflow again with a new attempt.' >&2; exit 1; }

mv "$stage/site" "$destination"
chmod 0755 "$destination"
previous="$(readlink "$base/current" || true)"
created_webroot_backup=""

switch_release() {
  ln -s "$1" "$base/.current-$release"
  mv -Tf "$base/.current-$release" "$base/current"
}

ensure_webroot_symlink() {
  if [[ -L "$webroot" ]]; then
    local target
    target="$(readlink "$webroot" || true)"
    if [[ "$target" == "$base/current" ]]; then
      return 0
    fi
    ln -s "$base/current" "/var/www/.web2term-link-$release"
    mv -Tf "/var/www/.web2term-link-$release" "$webroot"
    return 0
  fi

  if [[ -e "$webroot" ]]; then
    local backup="/var/www/web2term-backup-$(date -u +%Y%m%dT%H%M%SZ)"
    mv "$webroot" "$backup"
    created_webroot_backup="$backup"
  fi
  ln -s "$base/current" "$webroot"
}

rollback() {
  trap - ERR
  echo 'Deployment failed; restoring previous website release.' >&2
  if [[ -n "$previous" ]]; then
    switch_release "$previous"
  else
    [[ ! -L "$base/current" ]] || unlink "$base/current"
    if [[ -n "$created_webroot_backup" && -e "$created_webroot_backup" ]]; then
      rm -f "$webroot"
      mv "$created_webroot_backup" "$webroot"
    fi
  fi
  rm -rf -- "$destination"
  exit 1
}
trap rollback ERR

switch_release "releases/$release"
ensure_webroot_symlink

# Avoid curl | grep -q under pipefail: write to a file before checking content.
curl --noproxy '*' --fail --silent --insecure --max-time 5 \
  --resolve "${health_host}:443:127.0.0.1" \
  "https://${health_host}/" -o "$stage/health.html"
grep -q 'Web2Term' "$stage/health.html"

trap - ERR

# Keep the 10 most recent releases (plus current/previous) to avoid unbounded disk growth.
keep=10
count=0
while IFS= read -r rel_dir; do
  [[ -d "$rel_dir" ]] || continue
  count=$((count + 1))
  if (( count > keep )); then
    rel_name="$(basename "$rel_dir")"
    if [[ "releases/$rel_name" != "releases/$release" && "releases/$rel_name" != "$previous" ]]; then
      rm -rf -- "$rel_dir"
    fi
  fi
done < <(ls -1dt "$base/releases"/* 2>/dev/null || true)

echo "Deployed website $release to $webroot."
