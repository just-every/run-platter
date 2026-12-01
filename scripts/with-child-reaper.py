"""Run a foreground command under a Linux child subreaper."""

import ctypes
import os
import signal
import subprocess
import sys


def main(command):
    if not command or sys.platform != "linux":
        raise SystemExit("Usage on Linux: python3 scripts/with-child-reaper.py COMMAND [ARG ...]")

    libc = ctypes.CDLL(None, use_errno=True)
    # PR_SET_CHILD_SUBREAPER makes orphaned descendants reparent here.
    if libc.prctl(36, 1, 0, 0, 0) != 0:
        raise SystemExit(f"Cannot set child subreaper: {os.strerror(ctypes.get_errno())}")

    child = subprocess.Popen(command, start_new_session=True)

    def forward(signum, _frame):
        try:
            os.killpg(child.pid, signum)
        except ProcessLookupError:
            pass

    for signum in (signal.SIGINT, signal.SIGTERM):
        signal.signal(signum, forward)

    while True:
        pid, status = os.waitpid(-1, 0)
        if pid == child.pid:
            child.returncode = os.waitstatus_to_exitcode(status)
            return child.returncode if child.returncode >= 0 else 128 - child.returncode


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
