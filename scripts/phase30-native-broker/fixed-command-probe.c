#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/random.h>
#include <sys/syscall.h>
#include <sys/types.h>
#include <sys/utsname.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

/* Closed research self-command. No exec, arbitrary argv, native worker or runtime bridge. */
#define LIMIT 32u
#define MAX_SAFE_US UINT64_C(9007199254740991)
#define PIDFD_KIND ((idtype_t)3)
struct child_record {
  pid_t pid;
  int fd;
  bool reaped;
};
static struct child_record children[LIMIT];
static size_t count;
static bool stopped, root_reaped, root_ok, out_eof, err_eof;
static char nonce[65];
static int root_code = -1, root_signal;
static const char *root_class = "UNOBSERVED";
static const char *mode;
static uint64_t now_us(void) {
  struct timespec t;
  if (clock_gettime(CLOCK_MONOTONIC, &t) != 0 || t.tv_sec < 0 || (uint64_t)t.tv_sec > MAX_SAFE_US / UINT64_C(1000000)) return 0;
  uint64_t value = (uint64_t)t.tv_sec * UINT64_C(1000000) + (uint64_t)t.tv_nsec / UINT64_C(1000);
  return value <= MAX_SAFE_US ? value : 0;
}
_Noreturn static void unknown(const char *reason) {
  printf("{\"status\":\"UNKNOWN\",\"reason\":\"%s\",\"records\":%zu,\"sequence\":0,\"nonce\":\"%s\"}\n", reason, count, nonce);
  fflush(stdout);
  /* Last original observer remains until its private namespace owner tears down. */
  for (;;) pause();
}
static bool allowed(const char *name) {
  const char *names[] = {"normal", "nonzero-root", "held-stdout", "closed-stdio", "parent-eof", "expired-permit", "delayed-reply", "starved-parent", "delayed-transit", "wrong-nonce", "worker-done", "fork-unknown", "pidfd-unknown", "pipe-unknown"};
  for (size_t i = 0; i < sizeof names / sizeof names[0]; i++) if (strcmp(name, names[i]) == 0) return true;
  return false;
}
static int open_pidfd(pid_t pid) {
  return (int)syscall(SYS_pidfd_open, pid, 0);
}
static int signal_fd(int fd, int sig) {
  return (int)syscall(SYS_pidfd_send_signal, fd, sig, NULL, 0);
}
static void preflight(void) {
  struct utsname u;
  unsigned major = 0, minor = 0;
  if (uname(&u) != 0 || sscanf(u.release, "%u.%u", &major, &minor) != 2 || major < 5 || (major == 5 && minor < 4)) unknown("KERNEL_MINIMUM");
  sigset_t empty;
  struct sigaction sa;
  memset(&sa, 0, sizeof sa);
  sa.sa_handler = SIG_DFL;
  if (sigemptyset(&empty) != 0 || sigprocmask(SIG_SETMASK, &empty, NULL) != 0 || sigemptyset(&sa.sa_mask) != 0 || sigaction(SIGCHLD, &sa, NULL) != 0) unknown("SIGCHLD_SETUP");
  if (prctl(PR_SET_CHILD_SUBREAPER, 1L) != 0) unknown("SUBREAPER_UNAVAILABLE");
  int enabled = 0;
  if (prctl(PR_GET_CHILD_SUBREAPER, &enabled) != 0 || enabled != 1) unknown("SUBREAPER_UNCONFIRMED");
  int fd = open_pidfd(getpid());
  if (fd < 0 || signal_fd(fd, 0) != 0 || close(fd) != 0) unknown("PIDFD_UNAVAILABLE");
}
static void add(pid_t pid) {
  for (size_t i = 0; i < count; i++) if (!children[i].reaped && children[i].pid == pid) return;
  if (count >= LIMIT) unknown("RECORD_CAPACITY");
  int fd = open_pidfd(pid);
  if (fd < 0) unknown("PIDFD_CAPTURE");
  children[count++] = (struct child_record){pid, fd, false};
}
static void discover(void) {
  char path[96], data[8192];
  int n = snprintf(path, sizeof path, "/proc/self/task/%ld/children", (long)getpid());
  if (n < 0 || (size_t)n >= sizeof path) unknown("HINT_PATH");
  int fd = open(path, O_RDONLY | O_CLOEXEC);
  if (fd < 0) unknown("HINT_OPEN");
  ssize_t bytes;
  do {
    bytes = read(fd, data, sizeof data - 1);
  } while (bytes < 0 && errno == EINTR);
  if (close(fd) != 0 || bytes < 0 || bytes == (ssize_t)sizeof data - 1) unknown("HINT_READ");
  data[bytes] = '\0';
  char *cursor = data;
  while (*cursor) {
    while (*cursor == ' ' || *cursor == '\n' || *cursor == '\t') cursor++;
    if (!*cursor) break;
    char *end;
    errno = 0;
    long pid = strtol(cursor, &end, 10);
    if (end == cursor || errno || pid < 1 || pid > 2147483647L || (*end && *end != ' ' && *end != '\n' && *end != '\t')) unknown("HINT_FORMAT");
    add((pid_t)pid);
    cursor = end;
  }
}
static void reap(void) {
  for (size_t i = 0; i < count; i++) if (!children[i].reaped) {
    siginfo_t info;
    memset(&info, 0, sizeof info);
    int r;
    do {
      r = waitid(PIDFD_KIND, (id_t)children[i].fd, &info, WEXITED | WNOHANG | __WALL);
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
static void stop_original(void) {
  stopped = true;
  for (size_t i = 0; i < count; i++) if (!children[i].reaped && signal_fd(children[i].fd, SIGKILL) != 0 && errno != ESRCH) unknown("PIDFD_SIGNAL");
}
static void result(const char *label) {
  printf("{\"status\":\"%s\",\"records\":%zu,\"rootReaped\":%s,\"stdoutEof\":%s,\"stderrEof\":%s,\"sequence\":0,\"nonce\":\"%s\",\"rootResult\":\"%s\",\"rootCode\":%d,\"rootSignal\":%d}\n", label, count, root_reaped ? "true" : "false", out_eof ? "true" : "false", err_eof ? "true" : "false", nonce, root_class, root_code, root_signal);
  fflush(stdout);
}
static bool uint_us(const char *text, uint64_t *value) {
  if (!text[0] || text[0] == '0' || strlen(text) > 16) return false;
  uint64_t n = 0;
  for (const char *p = text; *p; p++) {
    if (*p < '0' || *p > '9') return false;
    unsigned digit = (unsigned)(*p - '0');
    if (n > (MAX_SAFE_US - digit) / 10u) return false;
    n = n * 10u + digit;
  }
  *value = n;
  return true;
}
static uint64_t permit(uint64_t sampled, const char *nonce) {
  uint64_t guard = sampled + UINT64_C(1000000);
  char frame[256];
  size_t length = 0;
  while (true) {
    uint64_t now = now_us();
    if (!now || now >= guard) {
      result("DENIED_UNDISPATCHED");
      exit(0);
    }
    struct pollfd control = {STDIN_FILENO, POLLIN | POLLHUP, 0};
    int r;
    do {
      r = poll(&control, 1, 5);
    } while (r < 0 && errno == EINTR);
    if (r < 0) unknown("CONTROL_POLL");
    if (r == 0) continue;
    char byte;
    ssize_t n;
    do {
      n = read(STDIN_FILENO, &byte, 1);
    } while (n < 0 && errno == EINTR);
    if (n == 0) {
      result("DENIED_UNDISPATCHED");
      exit(0);
    }
    if (n < 0 || byte < 0x20 || byte > 0x7e) {
      if (n == 1 && byte == '\n') break;
      unknown("CONTROL_FRAME");
    }
    if (length >= sizeof frame - 1) unknown("CONTROL_FRAME_BOUND");
    frame[length++] = byte;
  }
  frame[length] = '\0';
  char received[65], text[24], tail;
  if (sscanf(frame, "PERMIT 0 %64s %23s%c", received, text, &tail) != 2 || strcmp(received, nonce) != 0) unknown("CONTROL_IDENTITY");
  char canonical[256];
  int canonical_size = snprintf(canonical, sizeof canonical, "PERMIT 0 %s %s", nonce, text);
  uint64_t deadline;
  if (canonical_size < 0 || strcmp(canonical, frame) != 0 || !uint_us(text, &deadline)) unknown("CONTROL_CANONICAL");
  if (deadline > guard) unknown("DEADLINE_RENEWAL");
  uint64_t now = now_us();
  if (!now || now >= deadline) {
    result("DENIED_UNDISPATCHED");
    exit(0);
  }
  return deadline;
}
_Noreturn static void command(int out[2], int err[2]) {
  close(STDIN_FILENO);
  close(out[0]);
  close(err[0]);
  if (dup2(out[1], STDOUT_FILENO) < 0 || dup2(err[1], STDERR_FILENO) < 0) _exit(90);
  close(out[1]);
  close(err[1]);
  if (write(STDOUT_FILENO, "O", 1) != 1 || write(STDERR_FILENO, "E", 1) != 1) _exit(91);
  if (strcmp(mode, "held-stdout") == 0 || strcmp(mode, "closed-stdio") == 0 || strcmp(mode, "parent-eof") == 0) {
    pid_t child = fork();
    if (child < 0) _exit(92);
    if (child == 0) {
      close(STDERR_FILENO);
      if (strcmp(mode, "held-stdout") != 0) close(STDOUT_FILENO);
      for (;;) pause();
    }
  }
  _exit(strcmp(mode, "nonzero-root") == 0 ? 7 : 0);
}
static void pipe_read(int fd, bool *eof, size_t *total) {
  if (*eof) return;
  char data[64];
  ssize_t n = read(fd, data, sizeof data);
  if (n == 0) {
    *eof = true;
    return;
  }
  if (n < 0) {
    if (errno == EINTR || errno == EAGAIN) return;
    unknown("COMMAND_PIPE_READ");
  }
  *total += (size_t)n;
  if (*total > 256) unknown("COMMAND_PIPE_BOUND");
}
int main(int argc, char **argv) {
  if (argc != 2 || !allowed(argv[1])) return 64;
  if (getuid() != 0 || getppid() != 1) return 65;
  mode = argv[1];
  preflight();
  unsigned char entropy[32];
  size_t acquired = 0;
  while (acquired < sizeof entropy) {
    ssize_t n = getrandom(entropy + acquired, sizeof entropy - acquired, 0);
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) unknown("NONCE_ENTROPY");
    acquired += (size_t)n;
  }
  for (size_t i = 0; i < sizeof entropy; i++) {
    static const char hex[] = "0123456789abcdef";
    nonce[i * 2] = hex[entropy[i] >> 4];
    nonce[i * 2 + 1] = hex[entropy[i] & 15u];
  } nonce[64] = '\0';
  uint64_t sampled = now_us();
  if (!sampled || sampled > MAX_SAFE_US - UINT64_C(1000000)) unknown("CLOCK_BOUND");
  printf("CHALLENGE 0 %s %" PRIu64 "\n", nonce, sampled);
  fflush(stdout);
  uint64_t deadline = permit(sampled, nonce);
  int out[2], err[2];
  if (pipe2(out, O_CLOEXEC | O_NONBLOCK) != 0 || pipe2(err, O_CLOEXEC | O_NONBLOCK) != 0) unknown("COMMAND_PIPE");
  if (strcmp(mode, "pipe-unknown") == 0) unknown("SCRIPTED_PIPE_ACK_UNKNOWN");
  uint64_t now = now_us();
  if (!now || now >= deadline) {
    result("DENIED_UNDISPATCHED");
    return 0;
  }
  /* No blocking work between this last immutable clock check and actual fork. */
  pid_t root = fork();
  if (root < 0) unknown("COMMAND_FORK");
  if (root == 0) command(out, err);
  if (strcmp(mode, "fork-unknown") == 0) unknown("SCRIPTED_FORK_ACK_UNKNOWN");
  if (strcmp(mode, "pidfd-unknown") == 0) unknown("SCRIPTED_PIDFD_ACK_UNKNOWN");
  add(root);
  if (close(out[1]) != 0 || close(err[1]) != 0) unknown("COMMAND_PIPE_CLOSE");
  printf("{\"status\":\"STARTED\",\"sequence\":0,\"nonce\":\"%s\"}\n", nonce);
  fflush(stdout);
  bool held = false;
  size_t out_size = 0, err_size = 0;
  uint64_t drain_start = 0;
  for (;;) {
    discover();
    reap();
    pipe_read(out[0], &out_eof, &out_size);
    pipe_read(err[0], &err_eof, &err_size);
    bool empty = no_children();
    if (empty && root_reaped && out_eof && err_eof) {
      if (!stopped && ((!root_ok && strcmp(mode, "nonzero-root") != 0) || out_size != 1 || err_size != 1)) unknown("COMMAND_RESULT_FAILED");
      result(stopped ? "STOPPED_FIXTURE_REAPED" : "FIXED_COMMAND_REAPED");
      return 0;
    }
    struct pollfd control = {STDIN_FILENO, POLLIN | POLLHUP, 0};
    int r = poll(&control, 1, 0);
    if (r < 0 && errno != EINTR) unknown("CONTROL_POLL");
    if (r > 0) {
      char byte;
      ssize_t n = read(STDIN_FILENO, &byte, 1);
      if (n == 0) stopped = true;
      else if (n > 0) unknown("CONTROL_REPLAY_OR_DONE");
      else if (errno != EINTR) unknown("CONTROL_READ");
    }
    now = now_us();
    if (!now) unknown("CLOCK_FAILURE");
    if (!held && root_reaped && count >= 2 && !empty && err_eof && (strcmp(mode, "held-stdout") == 0 ? !out_eof : out_eof) && (strcmp(mode, "held-stdout") == 0 || strcmp(mode, "closed-stdio") == 0)) {
      printf("{\"status\":\"HELD\",\"rootReaped\":true,\"stdoutEof\":%s,\"stderrEof\":true,\"echild\":false,\"records\":%zu,\"sequence\":0,\"nonce\":\"%s\"}\n", out_eof ? "true" : "false", count, nonce);
      fflush(stdout);
      held = true;
    }
    if (now >= deadline) stopped = true;
    if (stopped) {
      if (!drain_start) drain_start = now;
      stop_original();
      if (now - drain_start > UINT64_C(750000)) unknown("ORIGINAL_DRAIN_TIMEOUT");
    }
    usleep(1000);
  }
}
