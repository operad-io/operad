#!/usr/bin/env bash
# Publish the packages `bun publish` would publish. With no flag it only packs
# each package as a dry run. With --publish it packs and publishes each in
# dependency order, skipping a version that is already on the registry. It
# never changes a version, and refuses a platform package with no built library.
#
#   bash scripts/publish.sh [--publish] [--otp <one-time password>]
set -euo pipefail
cd "$(dirname "$0")/.."

usage() {
  echo "usage: publish.sh [--publish] [--otp <one-time password>]" >&2
  exit 2
}

publish=false
otp=()
while [ $# -gt 0 ]; do
  case "$1" in
    --publish) publish=true ;;
    --otp)
      [ $# -ge 2 ] || usage
      otp=(--otp "$2")
      shift
      ;;
    --otp=*) otp=("$1") ;;
    -h | --help)
      sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) usage ;;
  esac
  shift
done

# Dependency order: a package comes after every @operad-io package it needs.
packages=(
  engine
  mcp
  access-match
  harness/process
  harness/agy
  harness/grok
  shell
  source-cron
  terminal
  chat
  memory
  usage
  tailscale-darwin-arm64
  tailscale-darwin-x64
  tailscale-linux-x64
  tailscale-linux-arm64
  tailscale
  review-grading
  pool
  dev
  harness/radian
  harness/pi
  harness/claude
  harness/codex
  bot
  telegram
  tui
  cli
)

manifest_field() {
  bun -e 'const p = JSON.parse(await Bun.file(process.argv[1]).text()); process.stdout.write(String(p[process.argv[2]]));' "$1" "$2"
}

tarballs=$(mktemp -d)
trap 'rm -rf "$tarballs"' EXIT

# The commit the build script pins, so a library from another build is refused.
pinned_commit=$(sed -n 's/^commit="\([0-9a-f]*\)"$/\1/p' scripts/build-libtailscale.sh)

# A platform package is checked before the loop publishes anything, so a
# missing or stale library stops the release at once instead of halfway.
publishable=()
for package in "${packages[@]}"; do
  directory="packages/${package}"
  manifest="${directory}/package.json"
  name=$(manifest_field "$manifest" name)
  version=$(manifest_field "$manifest" version)
  if [ "$publish" = false ]; then
    echo "publish: dry run ${name}@${version}"
    (cd "$directory" && bun pm pack --dry-run)
    continue
  fi
  if bun pm view "${name}@${version}" version >/dev/null 2>&1; then
    echo "publish: ${name}@${version} is already on the registry; skipped"
    continue
  fi
  case "$package" in
    tailscale-darwin-arm64 | tailscale-darwin-x64) platform_library=libtailscale.dylib ;;
    tailscale-linux-x64 | tailscale-linux-arm64) platform_library=libtailscale.so ;;
    *) platform_library= ;;
  esac
  if [ -n "$platform_library" ]; then
    build="${directory}/build.json"
    if [ ! -f "${directory}/${platform_library}" ]; then
      echo "publish: ${name}@${version} has no ${platform_library}; run bash scripts/build-libtailscale.sh ${package#tailscale-} first" >&2
      exit 1
    fi
    if [ ! -f "$build" ]; then
      echo "publish: ${name}@${version} has no build.json; run bash scripts/build-libtailscale.sh ${package#tailscale-} first" >&2
      exit 1
    fi
    build_commit=$(manifest_field "$build" commit)
    build_library=$(manifest_field "$build" library)
    build_os=$(manifest_field "$build" os)
    build_arch=$(manifest_field "$build" arch)
    build_glibc=$(manifest_field "$build" glibc)
    if [ "$build_commit" != "$pinned_commit" ]; then
      echo "publish: ${name}@${version} was built from ${build_commit}, not ${pinned_commit}; run bash scripts/build-libtailscale.sh ${package#tailscale-} first" >&2
      exit 1
    fi
    if [ "$build_library" != "$platform_library" ] || [ "${build_os}-${build_arch}" != "${package#tailscale-}" ]; then
      echo "publish: ${name}@${version} has a build.json for ${build_os}-${build_arch} ${build_library}; run bash scripts/build-libtailscale.sh ${package#tailscale-} first" >&2
      exit 1
    fi
    case "$package" in
      tailscale-linux-*)
        maximum="${OPERAD_GLIBC_MAX:-2.17}"
        if [ -z "$build_glibc" ] || [ "$build_glibc" = "undefined" ]; then
          echo "publish: ${name}@${version} has no glibc floor in build.json; run bash scripts/build-libtailscale.sh ${package#tailscale-} first" >&2
          exit 1
        fi
        if [ "$(printf '%s\n%s\n' "$maximum" "$build_glibc" | sort -V | tail -n 1)" != "$maximum" ]; then
          echo "publish: ${name}@${version} needs glibc ${build_glibc}, above the ${maximum} floor; build it on an older distribution or raise OPERAD_GLIBC_MAX" >&2
          exit 1
        fi
        ;;
    esac
  fi
  publishable+=("$package")
done

for package in ${publishable[@]+"${publishable[@]}"}; do
  directory="packages/${package}"
  manifest="${directory}/package.json"
  name=$(manifest_field "$manifest" name)
  version=$(manifest_field "$manifest" version)
  echo "publish: packing ${name}@${version}"
  file=$(cd "$directory" && bun pm pack --destination "$tarballs" --quiet | tail -n 1)
  echo "publish: publishing ${name}@${version}"
  bun publish "$file" --access public "${otp[@]+"${otp[@]}"}"
done
