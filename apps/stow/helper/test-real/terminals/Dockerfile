# Image of the real-terminal measurement (spec-link S217): Node 24, a virtual X server, the terminals that Debian can install, and two QR decoders.
FROM node:24-bookworm
# xfonts-base is only a Recommends of xterm and xserver-common: without it the image has no X "fixed" font (Xvfb's built-in one has no half-block glyph) and xterm
# draws the code area all white, which a person's xterm (Debian/Ubuntu install it with xterm) never does. Measured 2026-12-01 on a Linux machine with Docker: NO without, yes with.
ENV LANG=C.UTF-8 LC_ALL=C.UTF-8
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      xvfb xterm kitty gnome-terminal dbus-x11 dconf-cli imagemagick x11-utils procps patch python3 python3-pip libgl1-mesa-dri fonts-dejavu-core xfonts-base \
 && (DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends alacritty || echo "alacritty is not in this Debian: its rows say so") \
 && pip3 install --break-system-packages --no-cache-dir zxing-cpp opencv-python-headless numpy pillow \
 && rm -rf /var/lib/apt/lists/*
