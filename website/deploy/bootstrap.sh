#!/usr/bin/env bash
# Run once as root with a directory containing this script, deploy.sh,
# and deploy-key.pub.
set -euo pipefail
umask 022
[[ "$EUID" == 0 ]] || { echo 'Run bootstrap as root.' >&2; exit 1; }
source_dir="$(cd -- "$(dirname -- "$0")" && pwd)"
for command in install flock curl tar sha256sum nginx; do
  command -v "$command" > /dev/null || { echo "Required command missing: $command" >&2; exit 1; }
done
read -r key_type key_data key_comment < "$source_dir/deploy-key.pub"
[[ "$key_type" == ssh-ed25519 && "$key_data" =~ ^[A-Za-z0-9+/=]+$ ]] || { echo 'Invalid deployment public key.' >&2; exit 1; }
install -d -m 0755 /opt/web2term-website /opt/web2term-website/releases
install -m 0755 "$source_dir/deploy.sh" /usr/local/sbin/web2term-website-deploy
install -d -m 0700 /root/.ssh
touch /root/.ssh/authorized_keys
chmod 0600 /root/.ssh/authorized_keys
if ! grep -Fq -- "$key_data" /root/.ssh/authorized_keys; then
  printf 'restrict,command="/usr/local/sbin/web2term-website-deploy" %s %s github-actions-web2term-website\n' "$key_type" "$key_data" >> /root/.ssh/authorized_keys
fi
echo 'Bootstrap complete: website deploy key restricted to deployment.'
