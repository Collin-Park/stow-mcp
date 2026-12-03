# stow-mcp

The Stow helper: a small program that connects an AI program on this computer (Claude Code, Cursor and others) to the Stow app on your own Android phone, so that the AI can list, read, search and (when you allow it) change the files in the folders you chose in Stow. The computer and the phone talk directly over your Wi-Fi on a link that both sides pin to each other (TLS 1.3, mutual certificates). Nothing goes through a server.

## What you need

The Stow app on your Android phone.

Needs Node 22 or newer. Check with `node --version`.

Your phone and your computer on the same Wi-Fi.

An AI program that can use MCP servers, for example Claude Code, Cursor, Claude Desktop, VS Code, Windsurf, Codex or Zed.

## Install and connect

In Stow, go to the AI tab and tap Connect a computer. The phone then shows the two lines to run. They are the same as the lines below. Run them in your own terminal window, not through your AI, because `connect` shows a code that only you should see.

macOS and Linux:

```
cd ~
npx stow-mcp@0.1.0 connect
```

Windows: open Command Prompt (cmd) and run these two lines. The `npx.cmd` line also works in PowerShell with its default settings, where a plain `npx` can be refused by the script policy.

```
cd /d %USERPROFILE%
npx.cmd stow-mcp@0.1.0 connect
```

Before it installs, `npx` shows the name of the package. It must be the one in this line. If it shows any other name, answer n:

```
npx must say it will install stow-mcp@0.1.0. If it shows any other name, answer n.
```

Then:

1. `connect` may ask which AI client you use and which Wi-Fi address of the computer to use.
2. The terminal shows a QR code. On the phone, tap "The code is showing: scan it" and scan the code on your computer's screen.
3. The phone shows a 6-digit code and an Allow button. Type the 6 digits into the terminal, and tap Allow on the phone. The two can happen in either order. Allow also turns AI mode on.
4. `connect` tests the link. It can then add the Stow entry to your AI client for you; it asks first and shows exactly what it writes.
5. Restart your AI client and ask: what is on my phone?

## Commands

Every command is run as `npx stow-mcp@0.1.0 <command>` (on Windows in Command Prompt: `npx.cmd stow-mcp@0.1.0 <command>`).

- `connect`: pair this computer with your phone (QR code, then a 6 digit code): `npx stow-mcp@0.1.0 connect`. The option `--client claude-code|cursor|claude-desktop|vscode|windsurf|codex|zed|other` picks the AI client (for Claude Code and Cursor `connect` can write the entry after you say y; for Claude Desktop, VS Code, Windsurf, Codex and Zed it writes nothing and prints the block to paste, with the file where it goes; `other` prints the shell line and a JSON block); `--ip <address>` picks the Wi-Fi address of this computer when it has several.
- `install`: copy the helper into its own private folder (also the way to update it): `npx stow-mcp@0.1.0 install`. It prints the command that your AI client runs. `--client <name>` (the same names as for `connect`) also offers to point your AI client at the new copy.
- `run`: the MCP server that your AI client starts: `npx stow-mcp@0.1.0 run`. You do not run it by hand. `--pairing <id>` picks the phone when two are paired.
- `list`: show the paired phones, with their ids: `npx stow-mcp@0.1.0 list`.
- `remove <number or id>`: forget a phone on this computer, and tell the phone: `npx stow-mcp@0.1.0 remove <number or id>`. `--local` skips telling the phone. Also remove this computer in Stow > Computers.
- `set-address <ip>:<port>`: save a new address for the phone when its address changed: `npx stow-mcp@0.1.0 set-address <ip>:<port>` (`--pairing <id>` picks the phone when two are paired). The address must be a private Wi-Fi address (192.168.x.x, 10.x.x.x or 172.16.x.x to 172.31.x.x).
- `doctor`: test the link to the phone and say what is wrong: `npx stow-mcp@0.1.0 doctor` (`--pairing <id>` picks the phone when two are paired).
- `uninstall`: remove the helper files and the pairings from this computer: `npx stow-mcp@0.1.0 uninstall`. It asks before it touches your AI client config.
- `version`: print the helper version: `npx stow-mcp@0.1.0 version` (`--version` does the same).
- `help`: print the list of commands: `npx stow-mcp@0.1.0 help` (`--help` and `-h` do the same).

## What it sends and does not send

- It sends to your phone, over the pinned Wi-Fi link only, the requests of your AI client: list a folder, read, search, write, move, copy or delete a file (a delete moves the file to the trash, after you confirm on the phone). Only the folders and the access you chose in Stow are reachable; "Can view" is the default.
- The answers of your phone go back to your AI client on this computer. If your AI client is a cloud service, what it reads through this helper is part of what that service sees, as with any file you give it.
- It sends nothing to any server of ours: no account, no analytics, no telemetry. The helper never listens on the network except while `connect` waits for your phone.
- It downloads nothing but itself. `npx` downloads this package, in the exact version named in the lines, from the npm package registry; `connect` then copies the helper files into a private folder of their own, and your AI client runs that copy. The helper has no dependencies. Its one vendored file (the QR encoder) is `uqr` 0.1.3 (MIT).
- It keeps the keys and the pairings (for each phone: its name, its Wi-Fi address and the time it was last used) in a folder named `stow-mcp`, readable by you only. On macOS it is `~/Library/Application Support/stow-mcp`. On Linux it is `$XDG_STATE_HOME/stow-mcp`, or `~/.local/state/stow-mcp` when that is not set. On Windows it is `%LOCALAPPDATA%\stow-mcp`.
- `NODE_OPTIONS` must be empty: `connect` and `run` refuse to start when it is set, because it can change what this program runs.
- To remove it, run `uninstall`: it deletes that folder, and asks before it removes the Stow entry from your AI client config. `remove` deletes the keys of one phone only. `npx` also keeps its own download cache, which npm manages and `uninstall` does not touch. If you allowed Node in your firewall for Stow, remove that rule in your firewall settings. Also remove the computer in Stow, on the Computers screen.

## Source and problems

The source is at https://github.com/Collin-Park/stow-mcp and problems go to https://github.com/Collin-Park/stow-mcp/issues. Licensed under the MIT license, see `LICENSE`.
