#!/bin/bash
# The container suite of the helper on real computers (spec-link S216 to S217; decisions C7 and C8 of drafts/v200-t3-computer.md).
# NOT part of `npm test`. Runs on a Linux machine with Docker only. One script: packs the checkout, serves it from a local npm registry, runs the first line of
# the app in a pseudo terminal in every image of the matrix, then measures the drawn code in real terminals under Xvfb. Images that did not exist before the run
# are removed at the end (set KEEP_IMAGES=1 to keep them).
#
#   ./run.sh                       the whole matrix
#   IMAGES="node:24-bookworm" ./run.sh      one image (the old-Node images are OLD_IMAGES)
#   SKIP_PM=1 ./run.sh             without pnpm, yarn and bun        SKIP_TERMINALS=1 ./run.sh   without the terminals
#   QR_PATCH=/path/v193-qr.patch ./run.sh   also measure the lane Q drawing in a copy
# Results: ./results/<date>/ (cases-<image>.json, terminals.md and the pictures); exit code 1 when a case failed.
set -uo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
HELPER=$(cd "$HERE/.." && pwd)
command -v docker >/dev/null || { echo "docker is not installed: run this on a Linux machine with Docker" >&2; exit 2; }
[ "$(uname -s)" = Linux ] || [ "${ALLOW_ANY_HOST:-0}" = 1 ] || { echo "the container suite runs on a Linux machine with Docker only, never on the Mac (ALLOW_ANY_HOST=1 to override)" >&2; exit 2; }
IMAGES=${IMAGES-"node:22-bookworm node:24-bookworm node:24-alpine node:26"}
OLD_IMAGES=${OLD_IMAGES-"node:18-bookworm node:20-bookworm"}
RESULTS="$HERE/results/$(date +%Y%m%d-%H%M%S)"; mkdir -p "$RESULTS"
WORK=$(mktemp -d); NET="stow-real-$$"; REGC="stow-real-reg-$$"
declare -A EXISTED
for i in $IMAGES $OLD_IMAGES node:24-bookworm stow-real-terminals; do EXISTED[$i]=$(docker image inspect -f '{{.Id}}' "$i" 2>/dev/null || true); done
cleanup() {
  docker rm -f "$REGC" >/dev/null 2>&1; docker network rm "$NET" >/dev/null 2>&1; rm -rf "$WORK"
  if [ "${KEEP_IMAGES:-0}" != 1 ]; then for i in "${!EXISTED[@]}"; do [ -z "${EXISTED[$i]}" ] && docker rmi "$i" >/dev/null 2>&1; done; fi
}
trap cleanup EXIT

# 1. the tarball of this checkout, without "private": true (it is what a release would publish), served by the static registry
mkdir -p "$WORK/pack" "$WORK/registry"
(cd "$HELPER" && npm pack --pack-destination "$WORK/pack" --silent >/dev/null) || { echo "npm pack failed" >&2; exit 2; }
(cd "$WORK/pack" && tar xzf ./*.tgz && node -e 'const f="package/package.json",j=JSON.parse(require("fs").readFileSync(f));delete j.private;require("fs").writeFileSync(f,JSON.stringify(j,null,2))' \
  && tar czf "$WORK/registry/$(ls ./*.tgz | head -1 | xargs basename)" package)
docker network create "$NET" >/dev/null
docker run -d --name "$REGC" --network "$NET" --network-alias reg -v "$HERE:/t:ro" -v "$WORK/registry:/data:ro" node:24-bookworm node /t/registry.mjs /data 4873 >/dev/null || exit 2
sleep 2

# 2. the matrix
fail=0
for image in $IMAGES $OLD_IMAGES; do
  if [ "$image" = node:26 ] && ! docker manifest inspect node:26 >/dev/null 2>&1; then echo "SKIP $image: the tag does not exist"; continue; fi
  echo "=== $image"
  docker run --rm --network "$NET" -v "$HERE:/t:ro" -v "$HELPER:/helper:ro" -v "$RESULTS:/out" -v "$WORK/registry:/data:ro" \
    -e REGISTRY=http://reg:4873 -e IMAGE="$image" -e HELPER=/helper -e OUT=/out -e SKIP_PM="${SKIP_PM:-0}" -e TARBALL="/data/$(ls "$WORK/registry" | head -1)" \
    "$image" sh /t/in_container/entry.sh || fail=1
done

# 3. real terminals
if [ "${SKIP_TERMINALS:-0}" != 1 ]; then
  echo "=== terminals"
  docker build -q -t stow-real-terminals "$HERE/terminals" >/dev/null || { echo "could not build the terminal image" >&2; fail=1; }
  docker run --rm -v "$HERE:/t:ro" -v "$HELPER:/helper:ro" -v "$RESULTS:/out" ${QR_PATCH:+-v "$QR_PATCH:/work-patch.patch:ro" -e QR_PATCH=/work-patch.patch} stow-real-terminals bash /t/terminals/measure.sh || fail=1
fi
echo "results in $RESULTS"
exit $fail
