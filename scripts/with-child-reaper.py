"""Run a foreground command under a Linux child subreaper."""

import ctypes
import os
import signal
import subprocess
import sys


def main():
    if len(sys.argv) < 2 or sys.platform != "linux":
        sys.exit("On Linux, run: python3 scripts/with-child-reaper.py COMMAND [ARGS]")

    # Adopt orphaned grandchildren while the installer waits for their exit.
    pr_set_child_subreaper = 36
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(pr_set_child_subreaper, 1, 0, 0, 0):
        raise OSError(ctypes.get_errno(), "Could not become a child subreaper")

    child = subprocess.Popen(sys.argv[1:], start_new_session=True)

    def forward(signum, _frame):
        try:
            os.kill(child.pid, signum)
        except ProcessLookupError:
            pass

    for signum in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(signum, forward)

    while True:
        pid, status = os.waitpid(-1, 0)
        if pid == child.pid:
            child.returncode = os.waitstatus_to_exitcode(status)
            return child.returncode if child.returncode >= 0 else 128 - child.returncode


if __name__ == "__main__":
    sys.exit(main())
