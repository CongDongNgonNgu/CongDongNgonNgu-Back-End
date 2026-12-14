#ifndef PHASE30_OWNED_CHILD_CORE_H
#define PHASE30_OWNED_CHILD_CORE_H
/* Sole-thread original-child mechanics shared by closed probes. Not a runtime API. */
#define LIMIT 32u
#define PIDFD_KIND ((idtype_t)3)
_Noreturn static void unknown(const char *reason);
#ifdef PHASE30_RESOURCE_OBSERVATION
#include "resource-observation.h"
#endif
struct child_record {
  pid_t pid;
  int fd;
  bool reaped;
};
static struct child_record children[LIMIT];
static size_t count;
/* Process-private stream identity only; child contents are freshly read every loop. */
static int child_hint_fd = -1;
static pid_t child_hint_owner;
static bool child_hint_closed;
static bool stopped, root_reaped, root_ok;
static int root_code = -1, root_signal;
static const char *root_class = "UNOBSERVED";

static int open_pidfd(pid_t pid) {
  return (int)syscall(SYS_pidfd_open, pid, 0);
}

static int signal_fd(int fd, int sig) {
  return (int)syscall(SYS_pidfd_send_signal, fd, sig, NULL, 0);
}

static void add(pid_t pid) {
  for (size_t i = 0; i < count; i++) if (!children[i].reaped && children[i].pid == pid) return;
  if (count >= LIMIT) unknown("RECORD_CAPACITY");
  int fd = open_pidfd(pid);
  if (fd < 0) unknown("PIDFD_CAPTURE");
  children[count++] = (struct child_record){pid, fd, false};
}

static void discover(void) {
  char data[8192];
  if (child_hint_closed) unknown("HINT_CLOSED");
  pid_t self = getpid();
  if (child_hint_fd < 0) {
    char path[96];
    int n = snprintf(path, sizeof path, "/proc/self/task/%ld/children", (long)self);
    if (n < 0 || (size_t)n >= sizeof path) unknown("HINT_PATH");
    child_hint_owner = self;
    child_hint_fd = open(path, O_RDONLY | O_CLOEXEC);
    if (child_hint_fd < 0) unknown("HINT_OPEN");
  } else if (child_hint_owner != self) unknown("HINT_OWNER");
  ssize_t bytes;
  do {
    bytes = pread(child_hint_fd, data, sizeof data - 1, 0);
  } while (bytes < 0 && errno == EINTR);
  if (bytes < 0 || bytes == (ssize_t)sizeof data - 1) unknown("HINT_READ");
  data[bytes] = '\0';
  char *cursor = data;
  while (*cursor) {
    while (*cursor == ' ' || *cursor == '\n' || *cursor == '\t') cursor++;
    if (!*cursor) break;
    unsigned pid = 0;
    if (*cursor < '0' || *cursor > '9') unknown("HINT_FORMAT");
    do {
      unsigned digit = (unsigned)(*cursor - '0');
      if (pid > (2147483647u - digit) / 10u) unknown("HINT_FORMAT");
      pid = pid * 10u + digit;
      cursor++;
    } while (*cursor >= '0' && *cursor <= '9');
    if (!pid || (*cursor && *cursor != ' ' && *cursor != '\n' && *cursor != '\t')) unknown("HINT_FORMAT");
    add((pid_t)pid);
  }
}

static void reap(void) {
  for (size_t i = 0; i < count; i++) if (!children[i].reaped) {
    siginfo_t info;
    memset(&info, 0, sizeof info);
    int r;
    do {
#ifdef PHASE30_RESOURCE_OBSERVATION
      struct rusage usage;
      memset(&usage, 0, sizeof usage);
      r = (int)syscall(SYS_waitid, PIDFD_KIND, (id_t)children[i].fd, &info, WEXITED | WNOHANG | __WALL, &usage);
      if (r == 0 && info.si_pid && i == 0) {
        root_peak_rss_bytes = resource_bytes(usage.ru_maxrss);
#ifdef PHASE30_ROOT_CPU_OBSERVATION
        capture_root_cpu_usage(&usage);
#endif
      }
#else
      r = waitid(PIDFD_KIND, (id_t)children[i].fd, &info, WEXITED | WNOHANG | __WALL);
#endif
    } while (r < 0 && errno == EINTR);
    if (r < 0) unknown("PIDFD_WAIT");
    if (info.si_pid) {
      if (info.si_pid != children[i].pid) unknown("ORIGINAL_CHILD_MISMATCH");
      children[i].reaped = true;
      if (i == 0) {
        root_reaped = true;
        root_ok = info.si_code == CLD_EXITED && info.si_status == 0;
        if (info.si_code == CLD_EXITED) {
          root_code = info.si_status;
          root_class = "EXITED";
        }
        else if (info.si_code == CLD_KILLED || info.si_code == CLD_DUMPED) {
          root_signal = info.si_status;
          root_class = "SIGNALED";
        }
        else unknown("ROOT_RESULT_CLASS");
      }
      if (close(children[i].fd) != 0) unknown("PIDFD_CLOSE");
    }
  }
}

static bool no_children(void) {
  siginfo_t info;
  memset(&info, 0, sizeof info);
  int r;
  do {
    r = waitid(P_ALL, 0, &info, WEXITED | WNOHANG | WNOWAIT | __WALL);
  } while (r < 0 && errno == EINTR);
  if (r < 0 && errno == ECHILD) {
    for (size_t i = 0; i < count; i++) if (!children[i].reaped) unknown("ECHILD_RECORD_MISMATCH");
    return true;
  }
  if (r < 0) unknown("FINAL_WAIT");
  return false;
  /* si_pid==0 is LIVE children, not ECHILD. */
}

/* Called only by the final terminal branch, after root/EOF/ECHILD qualification. */
static void close_child_hint(void) {
  if (child_hint_fd < 0) return;
  if (child_hint_owner != getpid()) unknown("HINT_OWNER");
  if (!no_children()) unknown("HINT_CLOSE_LIVE");
  int original = child_hint_fd;
  child_hint_fd = -1;
  child_hint_closed = true;
  /* Never retry an uncertain close or reuse its numeric descriptor. */
  if (close(original) != 0) unknown("HINT_READ");
}

static void stop_original(void) {
  stopped = true;
  for (size_t i = 0; i < count; i++) if (!children[i].reaped && signal_fd(children[i].fd, SIGKILL) != 0 && errno != ESRCH) unknown("PIDFD_SIGNAL");
}
#endif
