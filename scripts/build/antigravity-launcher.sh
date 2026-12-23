#!/bin/bash
set -euo pipefail
original_umask=$(umask)
umask 077
lock=/opt/panda-antigravity/release.json
read -r version url archive_hash binary_hash < <(
  node -e 'const p=require(process.argv[1]);console.log(p.version,p.url,p.sha512,p.binarySha256)' "$lock"
)
dir=/var/lib/panda-force/cache/antigravity/$version
if [[ ${1:-} == --panda-install-image ]]; then dir=/opt/panda-antigravity; fi
bin=$dir/agy
valid() { [[ -x "$bin" ]] && echo "$binary_hash  $bin" | sha256sum --check --status; }
if ! valid; then
  mkdir -p "$dir"
  (
    flock -w 190 9
    if valid; then exit 0; fi
    tmp=$(mktemp -d "$dir/.install.XXXXXXXX")
    trap 'rm -rf "$tmp"' EXIT
    curl -fsSL --proto '=https' --proto-redir '=https' --connect-timeout 10 --max-time 180 "$url" -o "$tmp/cli.tar.gz"
    echo "$archive_hash  $tmp/cli.tar.gz" | sha512sum --check --status
    tar -xOzf "$tmp/cli.tar.gz" antigravity > "$tmp/agy"
    echo "$binary_hash  $tmp/agy" | sha256sum --check --status
    chmod 755 "$tmp/agy"
    mv -fT "$tmp/agy" "$bin"
  ) 9>"$dir/install.lock"
fi
case "${1:-}" in
  --panda-install-image|--panda-prefetch) exit 0 ;;
esac
umask "$original_umask"
exec "$bin" "$@"
