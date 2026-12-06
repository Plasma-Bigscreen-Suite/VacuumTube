#!/bin/sh
# Writes the files of a Bigscreen Bridge release into a folder, as CI attaches them:
#
#   sh bigscreen/update/make-release.sh 100.0.0 dist-release
#
#   vacuumtube-bridge-VERSION.tar.gz   the overlay the TV updater builds from, in one top folder:
#       package.json (upstream's, unchanged: its version and dependencies say which VacuumTube the
#       overlay is for), src/, assets/, locale/, scripts/build-bridge-asar.cjs,
#       flatpak/install-bridge.sh, and node_modules/ with the production dependencies of
#       bigscreen/tooling (@electron/asar), which the build needs and the installed app lacks
#   vacuumtube-bridge-update            the TV updater
#   install.sh                          its installer
#   SHA256SUMS                          of the three files above
#
# Needs the tools installed first: npm ci --prefix bigscreen/tooling.
set -eu

usage() { echo 'Usage: make-release.sh MAJOR.MINOR.PATCH output-folder' >&2; exit 1; }
[ $# -eq 2 ] || usage
version=$1
out=$2
case "$version" in
    *[!0-9.]* | .* | *. | *..*) usage ;;
    *.*.*.*) usage ;;
    *.*.*) ;;
    *) usage ;;
esac

root=$(cd "$(dirname "$0")/../.." && pwd -P)
tooling="$root/bigscreen/tooling"
# The production dependency tree as npm resolved it: the first line is the tooling package itself.
modules=$(cd "$tooling" && npm ls --omit=dev --all --parseable) ||
    { echo 'The build tools are not installed: run npm ci --prefix bigscreen/tooling first.' >&2; exit 1; }

name="vacuumtube-bridge-$version"
work=$(mktemp -d "${TMPDIR:-/tmp}/vacuumtube-release.XXXXXX")
trap 'rm -rf "$work"' EXIT
stage="$work/$name"
mkdir -p "$stage/scripts" "$stage/flatpak" "$stage/node_modules"
cp "$root/package.json" "$stage/"
cp -R "$root/src" "$root/assets" "$root/locale" "$stage/"
cp "$root/scripts/build-bridge-asar.cjs" "$stage/scripts/"
cp "$root/flatpak/install-bridge.sh" "$stage/flatpak/"
printf '%s\n' "$modules" | tail -n +2 | while IFS= read -r module; do
    relative=${module#"$tooling/node_modules/"}
    mkdir -p "$stage/node_modules/$(dirname "$relative")"
    cp -R "$module" "$stage/node_modules/$relative"
done

mkdir -p "$out"
# COPYFILE_DISABLE keeps macOS tar from adding ._ files when this runs on a Mac.
COPYFILE_DISABLE=1 tar -czf "$out/$name.tar.gz" -C "$work" "$name"
cp "$root/bigscreen/update/vacuumtube-bridge-update" "$root/bigscreen/update/install.sh" "$out/"
chmod 755 "$out/vacuumtube-bridge-update"
(cd "$out" && sha256sum "$name.tar.gz" vacuumtube-bridge-update install.sh > SHA256SUMS)
echo "Release files of Bigscreen Bridge $version in $out"
