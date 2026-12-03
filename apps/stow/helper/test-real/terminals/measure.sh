#!/bin/bash
# Runs inside the image of ./Dockerfile (spec-link S217). For each terminal that is installed, each theme and each drawing: opens it under Xvfb at its
# DEFAULT font and size, draws the block, takes a picture and decodes it. Output: /out/terminals.md (the table) and the exit code (1 when the PRESENT drawing is
# not read by zxing-cpp at some terminal at its default size; the lane Q drawing and OpenCV are reported only).
# Env: SRC_PRESENT (default /helper/src), QR_PATCH (a patch file for the lane Q drawing; empty = not measured)
set -u
OUT=${OUT:-/out}; mkdir -p "$OUT" /work/shots
SRC_PRESENT=${SRC_PRESENT:-/helper/src}
declare -A DRAWINGS=([present]="$SRC_PRESENT")
if [ -n "${QR_PATCH:-}" ] && [ -f "$QR_PATCH" ]; then
  rm -rf /work/qr-q && cp -r "$(dirname "$SRC_PRESENT")" /work/qr-q
  for p in 1 2 0; do if (cd /work/qr-q && patch -p$p --dry-run -s < "$QR_PATCH" >/dev/null 2>&1); then (cd /work/qr-q && patch -p$p -s < "$QR_PATCH"); DRAWINGS[laneQ]=/work/qr-q/src; break; fi; done
  [ -n "${DRAWINGS[laneQ]:-}" ] || echo "the lane Q patch did not apply: lane Q not measured"
fi
PAYLOAD=$(node /t/terminals/draw_qr.mjs "$SRC_PRESENT" 24 80 | sed -n 's/^PAYLOAD //p')
{ echo "| terminal | theme | drawing | zxing-cpp | OpenCV |"; echo "|---|---|---|---|---|"; } > "$OUT/terminals.md"
fail=0
launch() { # terminal theme drawing-src  -> starts the terminal on :99, prints its pid
  local term=$1 theme=$2 src=$3 bg fg
  if [ "$theme" = dark ]; then bg='#000000'; fg='#ffffff'; else bg='#ffffff'; fg='#000000'; fi
  case $term in
    xterm) xterm -geometry 80x24 -bg "$bg" -fg "$fg" -e node /t/terminals/draw_qr.mjs "$src" >/dev/null 2>&1 & ;;
    kitty) LIBGL_ALWAYS_SOFTWARE=1 kitty -o "background=$bg" -o "foreground=$fg" -o initial_window_width=80c -o initial_window_height=24c node /t/terminals/draw_qr.mjs "$src" >/dev/null 2>&1 & ;;
    alacritty) LIBGL_ALWAYS_SOFTWARE=1 alacritty -o "colors.primary.background='$bg'" -o "colors.primary.foreground='$fg'" -o window.dimensions.columns=80 -o window.dimensions.lines=24 -e node /t/terminals/draw_qr.mjs "$src" >/dev/null 2>&1 & ;;
    gnome-terminal) gsettings set org.gnome.Terminal.Legacy.Settings theme-variant "$theme" 2>/dev/null; gnome-terminal --wait -- node /t/terminals/draw_qr.mjs "$src" >/dev/null 2>&1 & ;;
  esac
  echo $!
}
for term in xterm kitty alacritty gnome-terminal; do
  if ! command -v "$term" >/dev/null 2>&1; then echo "| $term | - | - | not installed | not installed |" >> "$OUT/terminals.md"; continue; fi
  for theme in dark light; do
    for drawing in "${!DRAWINGS[@]}"; do
      Xvfb :99 -screen 0 1280x800x24 >/dev/null 2>&1 & xpid=$!
      sleep 1.5
      export DISPLAY=:99
      if [ "$term" = gnome-terminal ]; then eval "$(dbus-launch --sh-syntax)"; fi
      pid=$(launch "$term" "$theme" "${DRAWINGS[$drawing]}")
      sleep 6
      if xwininfo -root -tree 2>/dev/null | grep -q '0 children'; then
        echo "| $term | $theme | $drawing | no window opened | no window opened |" >> "$OUT/terminals.md"
        kill "$pid" 2>/dev/null; kill "$xpid" 2>/dev/null; [ -n "${DBUS_SESSION_BUS_PID:-}" ] && kill "$DBUS_SESSION_BUS_PID" 2>/dev/null
        sleep 1; continue
      fi
      shot="/work/shots/$term-$theme-$drawing.png"
      import -window root "$shot" 2>/dev/null
      cp "$shot" "$OUT/" 2>/dev/null
      res=$(python3 /t/terminals/decode_png.py "$shot" "$PAYLOAD" 2>/dev/null || echo '{"zxing": false, "opencv": false}')
      zx=$(echo "$res" | python3 -c 'import json,sys;print("yes" if json.load(sys.stdin)["zxing"] else "NO")')
      cv=$(echo "$res" | python3 -c 'import json,sys;print("yes" if json.load(sys.stdin)["opencv"] else "no")')
      echo "| $term | $theme | $drawing | $zx | $cv |" >> "$OUT/terminals.md"
      if [ "$drawing" = present ] && [ "$zx" != yes ]; then fail=1; fi
      kill "$pid" 2>/dev/null; kill "$xpid" 2>/dev/null; [ -n "${DBUS_SESSION_BUS_PID:-}" ] && kill "$DBUS_SESSION_BUS_PID" 2>/dev/null
      sleep 1
    done
  done
done
cat "$OUT/terminals.md"
exit $fail
