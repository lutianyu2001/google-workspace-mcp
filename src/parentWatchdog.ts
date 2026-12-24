// src/parentWatchdog.ts
//
// Stops a stdio server whose MCP host is gone.
//
// Normally the host's end closes stdin and that stops the server. It does not when
// the host was killed while another of its children still holds the write end of
// the pipe: no end-of-file comes, and the server would stay for good.

/** How often the parent is looked at. */
const CHECK_INTERVAL_MS = 10_000;

/**
 * Calls onExit once this process has another parent than at the start. A process
 * is given a new parent only when its own has exited: init, or the nearest
 * subreaper, such as the `systemd --user` a desktop session runs under. So the new
 * parent's PID need not be 1. The timer does not keep the process alive.
 */
export function watchParent(
  onExit: (parentPid: number) => void,
  readParentPid: () => number = () => process.ppid
): NodeJS.Timeout {
  const parentPid = readParentPid();
  const timer = setInterval(() => {
    if (readParentPid() === parentPid) return;
    clearInterval(timer);
    onExit(parentPid);
  }, CHECK_INTERVAL_MS);
  timer.unref();
  return timer;
}
