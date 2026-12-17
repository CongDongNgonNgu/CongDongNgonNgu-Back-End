#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <sys/types.h>
#include <sys/utsname.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

/* SELF-FIXTURE RESEARCH ONLY: no exec, shell, arbitrary command or runtime API. */
#define MAX_RECORDS 32
#define P_PIDFD_VALUE ((idtype_t)3)
struct owned_child { pid_t pid; int fd; bool reaped; };
static struct owned_child children[MAX_RECORDS];
static size_t count;
static volatile sig_atomic_t interrupted;
static const char *mode;
static double clock_ms(void) {
  struct timespec t;
  if (clock_gettime(CLOCK_MONOTONIC, &t) != 0) return -1;
  return (double)t.tv_sec * 1000.0 + (double)t.tv_nsec / 1000000.0;
}
_Noreturn static void unknown(const char *reason) {
  printf("{\"status\":\"UNKNOWN\",\"reason\":\"%s\",\"records\":%zu}\n", reason, count);
  fflush(stdout);
  /* Preserve this original broker until its private namespace owner exits.
     UNKNOWN is not a successful drain, even if namespace teardown later kills it. */
  for (;;) pause();
}
static int open_pidfd(pid_t pid) { return (int)syscall(SYS_pidfd_open, pid, 0); }
static int signal_pidfd(int fd, int sig) { return (int)syscall(SYS_pidfd_send_signal, fd, sig, NULL, 0); }
static void on_alarm(int sig) { (void)sig; interrupted = 1; }
static bool is_mode(const char *s) {
  const char *allowed[] = {"normal", "root-death", "double-fork", "late-child", "missing-hint", "wait-eintr", "parent-eof", "invalid-frame", "capacity", "pidfd-unavailable"};
  for (size_t i = 0; i < sizeof allowed / sizeof allowed[0]; i++) if (strcmp(s, allowed[i]) == 0) return true;
  return false;
}
static void preflight(void) {
  struct utsname u; unsigned major = 0, minor = 0;
  if (uname(&u) != 0 || sscanf(u.release, "%u.%u", &major, &minor) != 2 || major < 5 || (major == 5 && minor < 4)) unknown("KERNEL_MINIMUM_5_4");
  sigset_t empty;
  if (sigemptyset(&empty) != 0 || sigprocmask(SIG_SETMASK, &empty, NULL) != 0) unknown("SIGNAL_MASK_SETUP");
  struct sigaction sa; memset(&sa, 0, sizeof sa); sa.sa_handler = SIG_DFL;
  if (sigemptyset(&sa.sa_mask) != 0 || sigaction(SIGCHLD, &sa, NULL) != 0) unknown("SIGCHLD_SETUP");
  if (prctl(PR_SET_CHILD_SUBREAPER, 1L) != 0) unknown("SUBREAPER_UNAVAILABLE");
  int enabled = 0;
  if (prctl(PR_GET_CHILD_SUBREAPER, &enabled) != 0 || enabled != 1) unknown("SUBREAPER_UNCONFIRMED");
  int fd = open_pidfd(getpid());
  if (fd < 0 || signal_pidfd(fd, 0) != 0) unknown("PIDFD_UNAVAILABLE");
  if (close(fd) != 0) unknown("PIDFD_CLOSE");
}
static void add_child(pid_t pid) {
  for (size_t i = 0; i < count; i++) if (!children[i].reaped && children[i].pid == pid) return;
  size_t limit = strcmp(mode, "capacity") == 0 ? 1u : MAX_RECORDS;
  if (count >= limit) unknown("RECORD_CAPACITY");
  /* Sole single-thread reaper: an owned direct child cannot recycle before us.
     No child is ever reaped before its pidfd is captured. */
  if (count > 0 && strcmp(mode, "pidfd-unavailable") == 0) unknown("SCRIPTED_PIDFD_UNAVAILABLE");
  int fd = open_pidfd(pid);
  if (fd < 0) unknown("CHILD_PIDFD_UNAVAILABLE");
  children[count++] = (struct owned_child){pid, fd, false};
}
static void kill_owned(void) {
  for (size_t i = 0; i < count; i++) if (!children[i].reaped && signal_pidfd(children[i].fd, SIGKILL) != 0 && errno != ESRCH) unknown("PIDFD_SIGNAL_FAILED");
}
static bool reap_one(size_t i, bool nonblock) {
  siginfo_t info; memset(&info, 0, sizeof info);
  int result;
  do { result = waitid(P_PIDFD_VALUE, (id_t)children[i].fd, &info, WEXITED | __WALL | (nonblock ? WNOHANG : 0)); } while (result < 0 && errno == EINTR);
  if (result < 0) unknown("PIDFD_WAIT_FAILED");
  if (!info.si_pid) return false;
  if (info.si_pid != children[i].pid) unknown("ORIGINAL_CHILD_MISMATCH");
  children[i].reaped = true;
  if (close(children[i].fd) != 0) unknown("PIDFD_CLOSE");
  return true;
}
static void discover_hint(void) {
  if (strcmp(mode, "missing-hint") == 0) return; /* Closed test fault; never treated as completeness. */
  char path[96], buffer[8192];
  int n = snprintf(path, sizeof path, "/proc/self/task/%ld/children", (long)getpid());
  if (n < 0 || (size_t)n >= sizeof path) unknown("CHILD_HINT_PATH");
  int fd = open(path, O_RDONLY | O_CLOEXEC);
  if (fd < 0) unknown("CHILD_HINT_OPEN");
  ssize_t bytes; do { bytes = read(fd, buffer, sizeof buffer - 1); } while (bytes < 0 && errno == EINTR);
  if (close(fd) != 0 || bytes < 0 || bytes == (ssize_t)sizeof buffer - 1) unknown("CHILD_HINT_READ");
  buffer[bytes] = '\0'; char *cursor = buffer;
  while (*cursor) {
    while (*cursor == ' ' || *cursor == '\n' || *cursor == '\t') cursor++;
    if (!*cursor) break;
    char *end; errno = 0; long pid = strtol(cursor, &end, 10);
    if (end == cursor || errno || pid < 1 || pid > 2147483647L || (*end && *end != ' ' && *end != '\n' && *end != '\t')) unknown("CHILD_HINT_FORMAT");
    add_child((pid_t)pid); cursor = end;
  }
}
_Noreturn static void forever(void) { for (;;) pause(); }
static void fixture_root(int ready) {
  /* Original fixtures cannot spoof the broker's private status/control channel. */
  close(STDIN_FILENO); close(STDOUT_FILENO); close(STDERR_FILENO);
  if (strcmp(mode, "normal") == 0 || strcmp(mode, "wait-eintr") == 0) {
    if (write(ready, "R", 1) != 1) _exit(90);
    close(ready); if (strcmp(mode, "normal") == 0) _exit(0); forever();
  }
  pid_t child = fork(); if (child < 0) _exit(91);
  if (child == 0) {
    if (strcmp(mode, "double-fork") == 0) {
      pid_t nested = fork(); if (nested < 0) _exit(92);
      if (nested > 0) _exit(0);
    }
    if (write(ready, "R", 1) != 1) _exit(93);
    close(ready);
    if (strcmp(mode, "late-child") == 0) {
      usleep(50000);
      pid_t later = fork(); if (later < 0) _exit(94);
    }
    forever();
  }
  close(ready);
  if (strcmp(mode, "root-death") == 0 || strcmp(mode, "double-fork") == 0 || strcmp(mode, "late-child") == 0) _exit(0);
  forever();
}
int main(int argc, char **argv) {
  if (argc != 2 || !is_mode(argv[1])) return 64;
  /* The reviewed Node namespace-init (PID 1) must be our direct parent. */
  if (getppid() != 1 || getuid() != 0) return 65;
  mode = argv[1]; preflight();
  int ready[2]; if (pipe2(ready, O_CLOEXEC) != 0) unknown("FIXTURE_PIPE");
  pid_t root = fork(); if (root < 0) unknown("FIXTURE_FORK");
  if (root == 0) { close(ready[0]); fixture_root(ready[1]); _exit(95); }
  close(ready[1]); add_child(root);
  struct pollfd p = {ready[0], POLLIN, 0};
  int polled; do { polled = poll(&p, 1, 1000); } while (polled < 0 && errno == EINTR);
  char byte = 0;
  if (polled <= 0 || read(ready[0], &byte, 1) != 1 || byte != 'R' || close(ready[0]) != 0) unknown("FIXTURE_NOT_READY");
  if (strcmp(mode, "wait-eintr") == 0) {
    struct sigaction sa; memset(&sa, 0, sizeof sa); sa.sa_handler = on_alarm;
    if (sigemptyset(&sa.sa_mask) != 0 || sigaction(SIGALRM, &sa, NULL) != 0) unknown("EINTR_SETUP");
    ualarm(10000, 0); siginfo_t info; memset(&info, 0, sizeof info);
    int r = waitid(P_PIDFD_VALUE, (id_t)children[0].fd, &info, WEXITED | __WALL);
    if (r != -1 || errno != EINTR || !interrupted) unknown("EINTR_NOT_OBSERVED");
  }
  if (strcmp(mode, "parent-eof") == 0 || strcmp(mode, "invalid-frame") == 0) {
    struct pollfd control = {STDIN_FILENO, POLLIN | POLLHUP, 0};
    do { polled = poll(&control, 1, 1000); } while (polled < 0 && errno == EINTR);
    char frame[2]; ssize_t length = polled > 0 ? read(STDIN_FILENO, frame, sizeof frame) : -1;
    if (strcmp(mode, "invalid-frame") == 0) unknown("INVALID_CONTROL_FRAME");
    if (length != 0) unknown("CONTROL_EOF_NOT_OBSERVED");
  }
  if (strcmp(mode, "root-death") == 0 || strcmp(mode, "double-fork") == 0 || strcmp(mode, "late-child") == 0) {
    (void)reap_one(0, false);
    if (strcmp(mode, "late-child") == 0) usleep(100000);
  }
  double started = clock_ms(); if (started < 0) unknown("MONOTONIC_UNAVAILABLE");
  for (;;) {
    discover_hint(); kill_owned();
    for (size_t i = 0; i < count; i++) if (!children[i].reaped) (void)reap_one(i, true);
    /* WNOWAIT avoids reaping any newly adopted child before obtaining its pidfd.
       si_pid==0 means live children exist: never confuse it with ECHILD. */
    siginfo_t pending; memset(&pending, 0, sizeof pending);
    int r; do { r = waitid(P_ALL, 0, &pending, WEXITED | WNOHANG | WNOWAIT | __WALL); } while (r < 0 && errno == EINTR);
    if (r < 0 && errno == ECHILD) {
      for (size_t i = 0; i < count; i++) if (!children[i].reaped) unknown("ECHILD_RECORD_MISMATCH");
      printf("{\"status\":\"OWNED_FIXTURE_REAPED\",\"records\":%zu,\"eintr\":%d}\n", count, (int)interrupted); fflush(stdout); return 0;
    }
    if (r < 0) unknown("FINAL_WAIT_FAILED");
    double now = clock_ms(); if (now < 0 || now - started > 750) unknown(strcmp(mode, "missing-hint") == 0 ? "HINT_INCOMPLETE" : "DRAIN_TIMEOUT");
    usleep(1000);
  }
}
