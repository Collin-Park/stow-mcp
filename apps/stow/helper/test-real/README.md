# test-real: the helper on real computers

Not part of `npm test` and not in the published package (`files` of `package.json` does not list this folder). Spec-link S216 to S218; decisions C7, C8 and C9 of
`drafts/v200-t3-computer.md`. The Node tests of `test/` use fakes; this folder runs the real thing: a real npm, a real pseudo terminal, real terminal
programs, and the real `claude` program.

## Container suite (S216): `./run.sh` on a Linux machine with Docker

One script, Linux with Docker only (never on the Mac). It
1. packs this checkout (`npm pack`) and removes `"private": true` from the copy, as a release would;
2. starts a static registry (`registry.mjs`, about 60 lines, no dependency) in a container: it serves that one tarball and answers 404 for every other name;
3. in each image of the matrix runs `in_container/cases.py` (needs python3; added on Alpine): the exact two lines of the app (`cd ~`, `npx stow-mcp@0.1.0 connect`)
   on a pseudo terminal of 80x24 with a HOME that has a space and a non-ASCII letter;
4. builds `terminals/Dockerfile` and measures the drawn code in real terminals (S217);
5. removes the images that did not exist before the run (`KEEP_IMAGES=1` keeps them), the network and the registry container.

Images: `node:22-bookworm`, `node:24-bookworm`, `node:24-alpine`, `node:26` (skipped with a note when the tag does not exist); `node:18-bookworm` and `node:20-bookworm`
for the old-Node case. Results go to `results/<date>/` (`cases-<image>.json`, `terminals.md`, the pictures). Exit code 1 when a case failed.

| Case (each image of Node 22 and up) | What must be true |
|---|---|
| first line | npx's question names `stow-mcp@0.1.0`; the whole code is drawn in 80x24; the phone double (`in_container/phone_driver.mjs`, which reads the drawn rows and decodes them with the independent decoder of `test/crypto/support/qrdecode.mjs`) pairs; "The link works."; exit 0 |
| the printed entry | an absolute node (the same file as the running node), a copy under HOME and not in `_npx`; `initialize` answers the version that was asked (S215); `tools/list` answers |
| caches | `npm cache clean --force` and the removal of `~/.npm/_npx` do not break the entry |
| Ctrl-C | at the code: exit 1 and nothing listens |
| npm set-ups | `~/.npmrc` with a dead registry: npm says why, the help line `--registry=...` works; `ignore-scripts` works; an offline second run works or npm says why (never a hang) |
| pnpm dlx, yarn dlx, bunx | `version` works or the text is clear; `install` makes a complete private copy (every file of the tarball), the stored "node" is `node`; or a clear text |
| old Node (18 and 20 images) | the fixed text of `env.node_too_old`, exit 4, nothing written |

Facts that depend on npm and not on us are classified (works / npm text / BAD = a hang, a stack trace of ours or no text), and only BAD fails.

Environment: `IMAGES`, `OLD_IMAGES` (an empty value means none), `SKIP_PM=1`, `SKIP_TERMINALS=1`, `QR_PATCH=<file>`, `KEEP_IMAGES=1`.

## Real terminals (S217): `terminals/measure.sh`

Under Xvfb at the default font and the 80x24 window of each terminal, light and dark: xterm, kitty, alacritty, gnome-terminal (what Debian can install in the image).
`terminals/draw_qr.mjs` draws the block of `renderQr` of the checkout under test with a fixed throwaway payload (no pairing, no secret); a picture of the screen is
decoded with zxing-cpp and with OpenCV (`decode_png.py`). The suite FAILS when the PRESENT drawing is not read by zxing-cpp in a terminal that opened a window; the OpenCV column
is a second opinion. With `QR_PATCH=<lane Q patch>` a copy of the checkout gets the patch (`patch -p1`, then `-p2`, then `-p0`) and the second drawing is measured too (it never fails the run).

Result of 2026-12-01 on a Linux machine with Docker (checkout at the T3 checker commit, present drawing; lane Q patch not available yet):

| terminal | theme | drawing | zxing-cpp | OpenCV |
|---|---|---|---|---|
| xterm | dark | present | yes | yes |
| xterm | light | present | yes | yes |
| kitty | dark | present | yes | yes |
| kitty | light | present | yes | yes |
| alacritty | dark | present | no window opened (no OpenGL in the container) | - |
| alacritty | light | present | no window opened (no OpenGL in the container) | - |
| gnome-terminal | dark | present | yes | yes |
| gnome-terminal | light | present | yes | yes |

The first measurement (image without `xfonts-base`) read NO for xterm: that image had only the built-in `fixed` font of Xvfb, which has no half-block glyphs, so the code area was all white. `xfonts-base` is a
Recommends of `xterm` that a normal Debian or Ubuntu install brings, so the image was not a person's xterm; the Dockerfile now installs it and xterm reads (xterm rows above, measured 2026-12-01 with the same checkout).
A person whose xterm lacks every font with half blocks still sees a white area; a bigger font (`-fa`) is the way out.

## The real Claude Code (S218): `node --test test-real/claude_real.test.mjs` on the Mac

Scratch HOME with `CLAUDE_CONFIG_DIR` inside it, never the real `~/.claude.json`; no `connect`, so nothing listens on port 49517 (the test is skipped when that port is busy).
`claude mcp add/get/list/remove` needed no login (Claude Code 2.1.334). Skipped, with the reason, when `claude` is not on PATH.
The steps: `install --client claude-code` with y (the printed add line works), `claude mcp get stow` shows it, a second pairing id replaces it, a removed copy gets the repair sentence of S211
from `list` and the repair line fixes it, `uninstall` removes the entry.
