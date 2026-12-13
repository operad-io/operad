#!/usr/bin/env bash
# Build the libtailscale shared library the tailscale plugin loads.
#
# It clones the pinned libtailscale commit and builds one platform package for
# each target, or this host when no target is given, putting the library and the
# commit and Go version it used into packages/tailscale-<os>-<arch>/. It also
# builds the test control library the real-library test needs. The libraries are
# not committed.
#
#   bash scripts/build-libtailscale.sh [darwin-arm64|darwin-x64|linux-x64|linux-arm64]...
#
# A target other than this host needs CC naming a C compiler for that platform,
# such as `CC='zig cc -target x86_64-linux-gnu'`.
#
# A Linux library must not need a newer glibc than OPERAD_GLIBC_MAX (default
# 2.17), so it loads on an older distribution; build it there or with a newer
# floor to raise it.
#
# Set OPERAD_TAILSCALE_LIB to load a library from another path instead.
set -euo pipefail
cd "$(dirname "$0")/.."

# The libtailscale commit this operad release was checked against.
commit="6e39932dde8ba75d13a79281cb0792d78e74e79f"
source_url="https://github.com/tailscale/libtailscale.git"
supported=(darwin-arm64 darwin-x64 linux-x64 linux-arm64)

usage() {
  echo "usage: build-libtailscale.sh [darwin-arm64|darwin-x64|linux-x64|linux-arm64]..." >&2
  echo "       with no target, it builds for this host" >&2
  exit 2
}

for program in git go; do
  if ! command -v "$program" >/dev/null 2>&1; then
    echo "build-libtailscale: $program is needed" >&2
    exit 1
  fi
done

host_goarch=$(go env GOARCH)
case "$host_goarch" in
  amd64) host_arch=x64 ;;
  *) host_arch=$host_goarch ;;
esac
host="$(go env GOOS)-$host_arch"
targets=("$@")
if [ ${#targets[@]} -eq 0 ]; then targets=("$host"); fi
for target in "${targets[@]}"; do
  case " ${supported[*]} " in
    *" $target "*) ;;
    *) usage ;;
  esac
done

temporary=$(mktemp -d)
trap 'rm -rf "$temporary"' EXIT

echo "build-libtailscale: fetching libtailscale $commit"
git init --quiet "$temporary/source"
git -C "$temporary/source" remote add origin "$source_url"
git -C "$temporary/source" fetch --quiet --depth 1 origin "$commit"
git -C "$temporary/source" checkout --quiet FETCH_HEAD
# tsnet's user log is separate from Logf; send both to the file, never stderr.
git -C "$temporary/source" apply --quiet "$PWD/scripts/libtailscale-userlog.patch"
go_version=$(go version | awk '{print $3}')

for target in "${targets[@]}"; do
  goos=${target%-*}
  goarch=${target#*-}
  case "$goarch" in
    x64) goarch_go=amd64 ;;
    *) goarch_go=$goarch ;;
  esac
  destination="packages/tailscale-${target}"
  if [ ! -f "$destination/package.json" ]; then
    echo "build-libtailscale: $destination/package.json is missing" >&2
    exit 1
  fi
  case "$goos" in
    darwin)
      library="libtailscale.dylib"
      control_library="libtstestcontrol.dylib"
      ;;
    linux)
      library="libtailscale.so"
      control_library="libtstestcontrol.so"
      ;;
    *)
      echo "build-libtailscale: $goos is not supported" >&2
      exit 1
      ;;
  esac
  if [ "$target" != "$host" ] && [ -z "${CC:-}" ]; then
    echo "build-libtailscale: cross-building $target needs CC, a C compiler for $goos/$goarch_go" >&2
    exit 1
  fi

  build_env=(CGO_ENABLED=1 GOOS="$goos" GOARCH="$goarch_go")
  if [ -n "${CC:-}" ]; then build_env+=(CC="$CC"); fi
  cflags=${CGO_CFLAGS:-}
  ldflags=${CGO_LDFLAGS:-}
  if [ "$goos" = "darwin" ]; then
    deployment="${MACOSX_DEPLOYMENT_TARGET:-13.0}"
    build_env+=(MACOSX_DEPLOYMENT_TARGET="$deployment")
    cflags="$cflags -mmacos-version-min=$deployment"
    ldflags="$ldflags -mmacos-version-min=$deployment"
    case "$goarch" in
      arm64) cflags="$cflags -arch arm64"; ldflags="$ldflags -arch arm64" ;;
      x64) cflags="$cflags -arch x86_64"; ldflags="$ldflags -arch x86_64" ;;
    esac
  fi
  if [ -n "${cflags// /}" ]; then build_env+=(CGO_CFLAGS="$cflags"); fi
  if [ -n "${ldflags// /}" ]; then build_env+=(CGO_LDFLAGS="$ldflags"); fi

  echo "build-libtailscale: building $library for $goos/$goarch_go"
  (
    cd "$temporary/source"
    env "${build_env[@]}" go build -buildmode=c-shared -trimpath -o "$temporary/$library" .
  ) >&2
  mv "$temporary/$library" "$destination/$library"

  glibc_floor=""
  if [ "$goos" = "linux" ]; then
    signature=$(head -c 4 "$destination/$library" | od -An -tx1 | tr -d ' \n')
    if [ "$signature" = "7f454c46" ]; then
      readelf_command="${READELF:-}"
      if [ -z "$readelf_command" ]; then
        if command -v readelf >/dev/null 2>&1; then
          readelf_command=readelf
        elif command -v llvm-readelf >/dev/null 2>&1; then
          readelf_command=llvm-readelf
        fi
      fi
      if [ -z "$readelf_command" ] || ! command -v "$readelf_command" >/dev/null 2>&1; then
        echo "build-libtailscale: cannot check $library's glibc floor without readelf; install readelf or set READELF to one" >&2
        rm -f "$destination/$library"
        exit 1
      fi
      glibc_floor=$("$readelf_command" --version-info "$destination/$library" 2>/dev/null |
        sed -n 's/.*Name: GLIBC_\([0-9][0-9.]*\).*/\1/p' | sort -V | tail -n 1)
      maximum="${OPERAD_GLIBC_MAX:-2.17}"
      if [ -n "$glibc_floor" ] && [ "$(printf '%s\n%s\n' "$maximum" "$glibc_floor" | sort -V | tail -n 1)" != "$maximum" ]; then
        echo "build-libtailscale: $library needs glibc $glibc_floor, above the $maximum floor; build it on an older distribution or raise OPERAD_GLIBC_MAX" >&2
        rm -f "$destination/$library"
        exit 1
      fi
    fi
  fi

  echo "build-libtailscale: building $control_library for the real-library test"
  (
    cd "$temporary/source/tstestcontrol"
    env "${build_env[@]}" go build -buildmode=c-shared -trimpath -o "$temporary/$control_library" .
  ) >&2
  mv "$temporary/$control_library" "$destination/$control_library"

  cat >"$destination/build.json" <<JSON
{
  "commit": "$commit",
  "go": "$go_version",
  "os": "$goos",
  "arch": "$goarch",
  "library": "$library",
  "controlLibrary": "$control_library",
  "glibc": "$glibc_floor",
  "patches": ["libtailscale-userlog.patch"]
}
JSON

  echo "build-libtailscale: wrote $destination/$library"
done
