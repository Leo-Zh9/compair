#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 1 ]]; then
  printf 'Usage: bash docs/integrations/install-step-cli.sh NEW_DIRECTORY\n' >&2
  exit 2
fi
root="$(cd -- "$(dirname -- "$0")/../.." && pwd -P)"
python=${PYTHON:-python3.12}
go=${GO:-go}
if ! "$python" -I -c 'import sys; assert sys.version_info[:2] == (3, 12)'; then
  printf 'Install Python 3.12 or set PYTHON to its executable.\n' >&2
  exit 2
fi
version=$(git -C "$root" rev-parse HEAD)
native_status=$(git -C "$root" status --porcelain --untracked-files=all -- services/api workers/geometry)
if [[ -n "$native_status" ]]; then
  printf 'Native source differs from checked-out commit. Use a clean source checkout.\n' >&2
  exit 2
fi
required_go=$(git -C "$root" show "$version:services/api/go.mod" | awk '$1 == "go" { print "go" $2; exit }')
# The checkout's Go module, not a caller's workspace or flags, defines the build.
run_go() {
  env GOWORK=off GOFLAGS= GOENV=off GOTOOLCHAIN=local "$go" "$@"
}
if ! actual_go=$(run_go env GOVERSION) || [[ "$actual_go" != "$required_go" ]]; then
  printf 'Use %s for this checkout (or set GO to its executable).\n' "$required_go" >&2
  exit 2
fi
host_os=$(run_go env GOHOSTOS)
host_arch=$(run_go env GOHOSTARCH)

# Do not overwrite an existing installation or leave executable launchers from
# an incomplete build. The virtual environment records its final location.
umask 077
if ! mkdir -- "$1"; then
  printf 'Choose a new installation directory with an existing parent.\n' >&2
  exit 2
fi
prefix="$(cd -- "$1" && pwd -P)"
trap 'status=$?; if (( status != 0 )); then printf "Installation incomplete at %s. Choose a new directory to retry.\n" "$prefix" >&2; fi' EXIT
mkdir "$prefix/bin" "$prefix/libexec" "$prefix/build-source"
printf '%s\n' "$version" > "$prefix/source-revision.txt"

# Build only committed native sources. Even locally ignored source files and
# build metadata cannot enter the installation or change the recorded commit.
git -C "$root" archive --format=tar "$version" services/api workers/geometry | tar -xf - -C "$prefix/build-source"
source="$prefix/build-source"
"$python" -I -m venv "$prefix/worker"
"$prefix/worker/bin/python" -I -m pip install --no-deps -r "$source/workers/geometry/requirements.lock"
"$prefix/worker/bin/python" -I -m pip install --no-deps "$source/workers/geometry"
"$prefix/worker/bin/python" -I -m pip check
(cd "$source/services/api" && GOOS="$host_os" GOARCH="$host_arch" run_go build -mod=readonly -buildvcs=false -o "$prefix/libexec/compair" ./cmd/compair)
"$prefix/worker/bin/compair-geom" version > "$prefix/worker-version.json"
"$prefix/worker/bin/python" -I -m pip freeze --all > "$prefix/python-versions.txt"
rm -rf -- "$prefix/build-source"

# Keep the installed CLI and its worker paired even when invoked from another
# repository. Neither system PATH nor shell initialization files are changed.
cat > "$prefix/bin/compair" <<'WRAPPER'
#!/usr/bin/env bash
set -euo pipefail
prefix="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
export COMPAIR_GEOM="$prefix/worker/bin/compair-geom"
exec "$prefix/libexec/compair" "$@"
WRAPPER
chmod 700 "$prefix/bin/compair"
printf '\nInstalled. Add this directory to PATH:\n  %s/bin\n' "$prefix"
