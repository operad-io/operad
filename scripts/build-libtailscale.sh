#!/usr/bin/env bash
# Build the libtailscale shared library the tailscale plugin loads.
#
# It clones the pinned libtailscale commit, builds it for this host and puts it
# under packages/tailscale/native/<os>-<arch>/ with the commit and Go version it
# used. It also builds the test control library the real-library test needs. The
# libraries are not committed.
#
#   bash scripts/build-libtailscale.sh
#
# Set OPERAD_TAILSCALE_LIB to load a library from another path instead.
set -euo pipefail
cd "$(dirname "$0")/.."

# The libtailscale commit this operad release was checked against.
commit="6e39932dde8ba75d13a79281cb0792d78e74e79f"
source_url="https://github.com/tailscale/libtailscale.git"

for program in git go; do
  if ! command -v "$program" >/dev/null 2>&1; then
    echo "build-libtailscale: $program is needed" >&2
    exit 1
  fi
done

goos=$(go env GOOS)
goarch=$(go env GOARCH)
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
    echo "build-libtailscale: $goos is not supported yet; only macOS and Linux build the library here" >&2
    exit 1
    ;;
esac

destination="packages/tailscale/native/${goos}-${goarch}"
mkdir -p "$destination"
temporary=$(mktemp -d)
trap 'rm -rf "$temporary"' EXIT

echo "build-libtailscale: fetching libtailscale $commit"
git init --quiet "$temporary/source"
git -C "$temporary/source" remote add origin "$source_url"
git -C "$temporary/source" fetch --quiet --depth 1 origin "$commit"
git -C "$temporary/source" checkout --quiet FETCH_HEAD
# tsnet's user log is separate from Logf; send both to the file, never stderr.
git -C "$temporary/source" apply --quiet "$PWD/scripts/libtailscale-userlog.patch"

echo "build-libtailscale: building $library for $goos/$goarch"
build=(
  go build
  -buildmode=c-shared
  -trimpath
  -o "$temporary/$library"
  .
)
if [ "$goos" = "darwin" ]; then
  (
    cd "$temporary/source"
    MACOSX_DEPLOYMENT_TARGET="${MACOSX_DEPLOYMENT_TARGET:-15.0}" \
      CGO_ENABLED=1 \
      CGO_CFLAGS="${CGO_CFLAGS:-} -mmacos-version-min=${MACOSX_DEPLOYMENT_TARGET:-15.0}" \
      CGO_LDFLAGS="${CGO_LDFLAGS:-} -mmacos-version-min=${MACOSX_DEPLOYMENT_TARGET:-15.0}" \
      "${build[@]}"
  ) >&2
else
  (cd "$temporary/source" && CGO_ENABLED=1 "${build[@]}") >&2
fi

mv "$temporary/$library" "$destination/$library"

echo "build-libtailscale: building $control_library for the real-library test"
if [ "$goos" = "darwin" ]; then
  (
    cd "$temporary/source/tstestcontrol"
    MACOSX_DEPLOYMENT_TARGET="${MACOSX_DEPLOYMENT_TARGET:-15.0}" \
      CGO_ENABLED=1 \
      CGO_CFLAGS="${CGO_CFLAGS:-} -mmacos-version-min=${MACOSX_DEPLOYMENT_TARGET:-15.0}" \
      CGO_LDFLAGS="${CGO_LDFLAGS:-} -mmacos-version-min=${MACOSX_DEPLOYMENT_TARGET:-15.0}" \
      go build -buildmode=c-shared -trimpath -o "$temporary/$control_library" .
  ) >&2
else
  (cd "$temporary/source/tstestcontrol" && CGO_ENABLED=1 go build -buildmode=c-shared -trimpath -o "$temporary/$control_library" .) >&2
fi
mv "$temporary/$control_library" "$destination/$control_library"

go_version=$(go version | awk '{print $3}')
cat >"$destination/build.json" <<JSON
{
  "commit": "$commit",
  "go": "$go_version",
  "os": "$goos",
  "arch": "$goarch",
  "library": "$library",
  "controlLibrary": "$control_library",
  "patches": ["libtailscale-userlog.patch"]
}
JSON

echo "build-libtailscale: wrote $destination/$library"
