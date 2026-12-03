#!/usr/bin/env python3
"""Checker v1.5: run a command on a real pseudo terminal, type to it, and report whether it exits in time.

usage: pty_run.py '<json spec>'
spec: { "cmd": [..], "env": {..}, "cwd": ".", "rows": 50, "cols": 100,
        "steps": [ { "expect": "text", "send": "bytes (JSON escapes ok)" }, ... ],
        "exit_within": 2.0, "timeout": 20 }
After the last step is sent the child must exit within exit_within seconds. Prints one JSON line:
{ "exited": bool, "code": int|null, "signal": int|null, "after": seconds from the last step to the exit, "output": text }
"""
import fcntl, json, os, pty, select, signal, struct, sys, termios, time

spec = json.loads(sys.argv[1])
pid, fd = pty.fork()
if pid == 0:
    os.chdir(spec.get("cwd", "."))
    os.execvpe(spec["cmd"][0], spec["cmd"], spec["env"])
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", spec.get("rows", 50), spec.get("cols", 100), 0, 0))

out = b""
pos = 0
steps = spec.get("steps", [])
i = 0
t0 = time.time()
last = None
result = None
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
            time.sleep(0.15)
            os.write(fd, steps[i]["send"].encode("latin-1"))
            i += 1
            if i == len(steps):
                last = time.time()
    w, st = os.waitpid(pid, os.WNOHANG)
    if w:
        status = st
        # drain what is left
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
    if last is not None and now - last > spec.get("exit_within", 2.0):
        break
    if now - t0 > spec.get("timeout", 20):
        break

exited = status is not None
if not exited:
    try:
        os.kill(pid, signal.SIGKILL)
        os.waitpid(pid, 0)
    except OSError:
        pass
res = {
    "exited": exited and (last is not None or len(steps) == 0),
    "code": os.WEXITSTATUS(status) if exited and os.WIFEXITED(status) else None,
    "signal": os.WTERMSIG(status) if exited and os.WIFSIGNALED(status) else None,
    "after": (time.time() - last) if last else None,
    "stepsDone": i,
    "output": out.decode("utf-8", "replace"),
}
print(json.dumps(res))
