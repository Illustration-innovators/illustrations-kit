#!/usr/bin/env bash
# Installs the Typst program at the version the releases declare (0.15.1) on
# a GitHub Actions Linux x86_64 runner, from Typst's own GitHub release, and
# checks the archive's SHA-256 before unpacking it. Adds it to the PATH of
# the job's later steps.
#
# To change the version: take the new archive's SHA-256 from the release's
# asset list (gh api repos/typst/typst/releases/tags/v<version> --jq
# '.assets[] | select(.name == "typst-x86_64-unknown-linux-musl.tar.xz") | .digest'),
# download it once and check it matches, and change both values below. The
# renderer on staging must move to the same version.
set -euo pipefail

version="0.15.1"
target="x86_64-unknown-linux-musl"
sha256="a6d077d0a95eed5a2eba715b2dae06be954f624ccbf85758a03f389ded33118c"

if [ "$(uname -s)" != "Linux" ] || [ "$(uname -m)" != "x86_64" ]; then
  echo "This script installs the Linux x86_64 build only." >&2
  exit 1
fi

work="${RUNNER_TEMP:?RUNNER_TEMP is not set}/typst-${version}"
archive="${work}/typst.tar.xz"
mkdir -p "${work}/bin"

curl --fail --silent --show-error --location --proto '=https' --tlsv1.2 \
  --retry 3 --output "${archive}" \
  "https://github.com/typst/typst/releases/download/v${version}/typst-${target}.tar.xz"
echo "${sha256}  ${archive}" | sha256sum --check --strict
tar -xJf "${archive}" -C "${work}/bin" --strip-components=1 "typst-${target}/typst"
rm "${archive}"

installed="$("${work}/bin/typst" --version)"
case "${installed}" in
  "typst ${version}"*) echo "Installed ${installed}" ;;
  *) echo "Expected typst ${version}, got: ${installed}" >&2; exit 1 ;;
esac
echo "${work}/bin" >> "${GITHUB_PATH:?GITHUB_PATH is not set}"
