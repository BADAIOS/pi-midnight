#!/usr/bin/env python3
"""Run Pi in a pseudo-terminal of a fixed size and save everything it draws. Test helper only.

usage: pty-run.py AGENT_DIR CWD SESSION_FILE COLS ROWS OUT_RAW [WAIT_SECONDS] [KEYS] [UNTIL]
KEYS is an optional string typed after the first wait (escape sequences allowed via \\x..).
UNTIL is optional JSON: a list with one entry per step, the first for Pi's start and one more for each part of KEYS.
An entry is a list of texts. Its step ends once Pi has drawn every one of them, has drawn something since the
step's keys were typed, and has then drawn nothing more for SETTLE seconds. WAIT_SECONDS, and 2 seconds for a part
of KEYS, stay the longest a step waits. A step with no entry, or a null one, waits that long, as it does without
UNTIL. Each step that reached that time without its texts is named in the last output line.
"""

from __future__ import annotations

import contextlib
import fcntl
import json
import os
import pty
import re
import select
import shutil
import signal
import struct
import sys
import termios
import time

agent, cwd, session, cols_arg, rows_arg, out = sys.argv[1:7]
wait = float(sys.argv[7]) if len(sys.argv) > 7 else 6.0
keys = sys.argv[8].encode().decode("unicode_escape") if len(sys.argv) > 8 else ""
until: list[list[str] | None] = json.loads(sys.argv[9]) if len(sys.argv) > 9 else []
cols, rows = int(cols_arg), int(rows_arg)
# How long Pi must draw nothing before a step that waits for texts counts as drawn.
SETTLE = 0.5
# How long Pi must draw nothing, after it answered a Ctrl-C, before the next one is typed.
ANSWERED = 0.1
# Control sequences, taken out of what Pi drew before a text is looked for: CSI, OSC, the other string kinds, and
# the two-byte escapes.
CONTROL = re.compile(
    r"\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[P^_][^\x1b]*\x1b\\|\x1b[@-Z\\^_=>]"
)

# A folder beside the capture file, inside the runner's own temporary folder, removed at the end.
tmp = out + ".d"
os.makedirs(tmp)
sess_copy = os.path.join(tmp, os.path.basename(session))
shutil.copy(session, sess_copy)

env = {
    "HOME": os.environ["HOME"],
    "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
    "TERM": "xterm-256color",
    "COLORTERM": "truecolor",
    "LANG": "en_US.UTF-8",
    "USER": os.environ.get("USER", "user"),
    "PI_CODING_AGENT_DIR": agent,
    "PI_CODING_AGENT_SESSION_DIR": os.path.join(tmp, "sessions"),
    "PI_OFFLINE": "1",
    "PI_SKIP_VERSION_CHECK": "1",
    "PI_TELEMETRY": "0",
    "OPENAI_API_KEY": "fixture-not-a-real-key",
}
# The test run's temporary folder and cache settings reach Pi too, so the files Pi writes stay in the run's folder
# and under its leftover check (script/test).
for name in ("TMPDIR", "NODE_COMPILE_CACHE", "JITI_FS_CACHE"):
    if name in os.environ:
        env[name] = os.environ[name]

pid, fd = pty.fork()
if pid == 0:
    os.chdir(cwd)
    # The child replaces itself with Pi, with its arguments as a list and no shell. PI_BIN lets the test
    # runner name the Pi to start. This helper runs only in the tests.
    program = os.environ.get("PI_BIN") or shutil.which("pi") or "pi"
    # nosemgrep: python.lang.security.audit.dangerous-os-exec-tainted-env-args.dangerous-os-exec-tainted-env-args
    os.execve(program, ["pi", "--session", sess_copy], env)  # noqa: S606 # nosec

fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
os.kill(pid, signal.SIGWINCH)
buf = bytearray()


def arrived(query: bytes, new: int) -> bool:
    """Whether the buffer holds the query with at least one byte from the last `new` bytes read."""
    return buf.find(query, max(0, len(buf) - new - len(query) + 1)) != -1


def missing(texts: list[str]) -> list[str]:
    """The texts Pi has not drawn yet, looked for in everything it drew with the control sequences taken out."""
    plain = CONTROL.sub("", buf.decode("utf-8", "ignore"))
    return [text for text in texts if text not in plain]


def pump(seconds: float, texts: list[str] | None = None, typed: bool = False, quiet: float = SETTLE) -> bool:
    """Read what Pi draws for `seconds`, answering its terminal queries. False once Pi has closed the terminal.

    With `texts`, return sooner: once every text is drawn, something was drawn during this call when `typed` says
    keys were just typed, and nothing more has been drawn for `quiet` seconds.
    """
    end = time.time() + seconds
    left = texts
    drew = False
    last = time.time()
    while time.time() < end:
        if texts is not None and not left and (drew or not typed) and time.time() - last >= quiet:
            return True
        r, _, _ = select.select([fd], [], [], 0.1 if texts is None else 0.02)
        if fd in r:
            try:
                data = os.read(fd, 65536)
            except OSError:
                return False
            if not data:
                return False
            buf.extend(data)
            drew = True
            last = time.time()
            if left:
                left = missing(left)
            # Answer cursor-position and device-attribute queries so the TUI does not stall. A query can be
            # split across two reads, so look for one that ends in this read.
            if arrived(b"\x1b[6n", len(data)):
                os.write(fd, b"\x1b[%d;1R" % rows)
            if arrived(b"\x1b[c", len(data)) or arrived(b"\x1b[>c", len(data)):
                os.write(fd, b"\x1b[?62;22c")
    return True


late: list[str] = []


def step(index: int, seconds: float, typed: bool) -> None:
    """Wait for one step: for its texts when UNTIL names them, for `seconds` otherwise."""
    texts = until[index] if index < len(until) else None
    pump(seconds, texts, typed)
    if texts is not None and (undrawn := missing(texts)):
        late.append(f"step {index} waited its full {seconds:g} s and never drew {undrawn[0]!r}")


step(0, wait, False)
# A group separator (0x1d) in the keys splits them: each part is typed after Pi has drawn what the last one did.
for number, part in enumerate(keys.split("\x1d") if keys else [], 1):
    os.write(fd, part.encode())
    step(number, 2.0, True)
with open(out, "wb") as f:
    f.write(bytes(buf))
# Each Ctrl-C is typed once Pi has answered the one before, or after 0.4 seconds when it draws nothing.
for _ in range(3):
    try:
        os.write(fd, b"\x03")
    except OSError:
        break
    if not pump(0.4, [], True, ANSWERED):
        break
# Pi leads its own process group (pty.fork starts a session), so one signal ends Pi and every process it started in
# that group. The folder goes only after Pi has exited and been reaped.
with contextlib.suppress(ProcessLookupError, PermissionError):
    os.killpg(pid, signal.SIGKILL)
with contextlib.suppress(ChildProcessError):
    os.waitpid(pid, 0)
shutil.rmtree(tmp, ignore_errors=True)
print(f"{out}: {len(buf)} bytes" + "".join(f"; {note}" for note in late))
