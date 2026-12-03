#!/usr/bin/env python3
"""v1.9.2 checker (S197, S198): run a command on a real pseudo terminal whose window can be resized between steps.
A resize is a real TIOCSWINSZ on the terminal, so the kernel sends SIGWINCH to the child and `process.stdout` emits 'resize'.

usage: pty_window.py '<json spec>'
spec: { "cmd": [..], "env": {..}, "cwd": ".", "rows": 24, "cols": 80,
        "steps": [ { "expect": "text", "wait": seconds, "send": "bytes (latin-1)", "resize": [rows, cols] }, ... ],
        "exit_within": 3.0, "timeout": 30 }
Each step waits for its `expect` text in the output after the previous step, then (after 0.15 s, and after `wait` seconds more when given)
resizes and/or sends. `alive[i]` says whether the child was still running just before step i acted (a run that ends by itself is not waiting).
Prints one JSON line: { "exited": bool, "code": int|null, "signal": int|null, "stepsDone": int,
                        "marks": [ { "offset": characters of output before the resize, "rows": r, "cols": c } ], "alive": [bool], "output": text }
"""
import fcntl, json, os, pty, select, signal, struct, sys, termios, time

spec = json.loads(sys.argv[1])
pid, fd = pty.fork()
if pid == 0:
    os.chdir(spec.get("cwd", "."))
    os.execvpe(spec["cmd"][0], spec["cmd"], spec["env"])


def set_size(rows, cols):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))


set_size(spec.get("rows", 24), spec.get("cols", 80))
out = b""
pos = 0
steps = spec.get("steps", [])
marks = []
alive = []
i = 0
t0 = time.time()
last = None
status = None
while True:
    r, _, _ = select.select([fd], [], [], 0.05)
    if r:
        try:
            data = os.read(fd, 65536)
        except OSError:
            data = b""
        out += data
    if i < len(steps):
        want = steps[i]["expect"].encode()
        idx = out.find(want, pos)
        if idx >= 0:
            pos = idx + len(want)
            time.sleep(0.15 + steps[i].get("wait", 0))
            w0, st0 = os.waitpid(pid, os.WNOHANG)
            alive.append(not w0)
            if w0:
                status = st0
                break
            try:
                while True:
                    rr, _, _ = select.select([fd], [], [], 0.01)
                    if not rr:
                        break
                    out += os.read(fd, 65536)
            except OSError:
                pass
            if "resize" in steps[i]:
                nr, nc = steps[i]["resize"]
                marks.append({"offset": len(out.decode("utf-8", "replace")), "rows": nr, "cols": nc})
                set_size(nr, nc)
            if "send" in steps[i]:
                os.write(fd, steps[i]["send"].encode("latin-1"))
            i += 1
            if i == len(steps):
                last = time.time()
    w, st = os.waitpid(pid, os.WNOHANG)
    if w:
        status = st
        try:
            while True:
                r, _, _ = select.select([fd], [], [], 0.05)
                if not r:
                    break
                d = os.read(fd, 65536)
                if not d:
                    break
                out += d
        except OSError:
            pass
        break
    now = time.time()
    if last is not None and now - last > spec.get("exit_within", 3.0):
        break
    if now - t0 > spec.get("timeout", 30):
        break

exited = status is not None
if not exited:
    try:
        os.kill(pid, signal.SIGKILL)
        os.waitpid(pid, 0)
    except OSError:
        pass
print(json.dumps({
    "exited": exited,
    "code": os.WEXITSTATUS(status) if exited and os.WIFEXITED(status) else None,
    "signal": os.WTERMSIG(status) if exited and os.WIFSIGNALED(status) else None,
    "stepsDone": i,
    "marks": marks,
    "alive": alive,
    "output": out.decode("utf-8", "replace"),
}))
