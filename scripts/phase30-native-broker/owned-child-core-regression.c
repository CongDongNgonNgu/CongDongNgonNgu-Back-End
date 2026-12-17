#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/syscall.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

/* Actual shared-header regressions over owned Linux PID namespaces. Never a runtime API. */
static const char *scenario;
static unsigned long hint_opens, hint_reads, hint_closes, interrupted;
static int hint_fd = -1;
static bool hint_open, injected;
static int audit_open(const char *path, int flags) {
  hint_opens++;
  if (strcmp(scenario, "open-error") == 0) { errno = EACCES; return -1; }
  int fd = open(path, flags);
  if (fd >= 0) { hint_fd = fd; hint_open = true; }
  return fd;
}
static ssize_t read_hint(int fd, void *data, size_t length, bool positioned, off_t offset) {
  hint_reads++;
  if (fd != hint_fd || !hint_open || !(fcntl(fd, F_GETFD) & FD_CLOEXEC)) _exit(43);
  if (positioned && offset != 0) _exit(43);
  if (strcmp(scenario, "read-eintr") == 0 && !injected) {
    injected = true; interrupted++; errno = EINTR; return -1;
  }
  if (strcmp(scenario, "read-error") == 0) { errno = EIO; return -1; }
  if (strcmp(scenario, "bad-format") == 0) {
    const char text[] = "not-a-pid";
    if (length < sizeof text) _exit(43);
    memcpy(data, text, sizeof text - 1); return sizeof text - 1;
  }
  if (strcmp(scenario, "overflow") == 0) {
    memset(data, '1', length); return (ssize_t)length;
  }
  return positioned ? pread(fd, data, length, offset) : read(fd, data, length);
}
static ssize_t audit_read(int fd, void *data, size_t length) {
  return read_hint(fd, data, length, false, 0);
}
static ssize_t audit_pread(int fd, void *data, size_t length, off_t offset) {
  return read_hint(fd, data, length, true, offset);
}
static int audit_close(int fd) {
  bool hint = fd == hint_fd && hint_open;
  if (hint) { hint_closes++; hint_open = false; }
  int result = close(fd);
  if (hint && (!strcmp(scenario, "close-error") || !strcmp(scenario, "close-eintr"))) { errno = !strcmp(scenario, "close-eintr") ? EINTR : EIO; return -1; }
  return result;
}
static const long original_pidfd_number = SYS_pidfd_open;
#undef SYS_pidfd_open
#define SYS_pidfd_open (!strcmp(scenario, "pidfd-error") ? -1L : original_pidfd_number)
#define open audit_open
#define read audit_read
#define pread audit_pread
#define close audit_close
#include "owned-child-core.h"
#undef open
#undef read
#undef pread
#undef close

_Noreturn static void unknown(const char *reason) {
  printf("{\"status\":\"UNKNOWN\",\"reason\":\"%s\",\"hintOpens\":%lu,\"hintReads\":%lu,\"hintCloses\":%lu}\n",
         reason, hint_opens, hint_reads, hint_closes);
  fflush(stdout); _exit(42);
}
static uint64_t clock_ns(void) {
  struct timespec value;
  if (clock_gettime(CLOCK_MONOTONIC, &value)) unknown("AUDIT_CLOCK");
  return (uint64_t)value.tv_sec * 1000000000u + (uint64_t)value.tv_nsec;
}
static uint64_t cpu_us(void) {
  struct rusage value;
  if (getrusage(RUSAGE_SELF, &value)) unknown("AUDIT_CPU");
  return (uint64_t)value.ru_utime.tv_sec * 1000000u + (uint64_t)value.ru_utime.tv_usec +
         (uint64_t)value.ru_stime.tv_sec * 1000000u + (uint64_t)value.ru_stime.tv_usec;
}
static void watchdog(int signal_number) { (void)signal_number; _exit(44); }
static void finish_hint(void) {
#ifdef AUDIT_HAS_HINT_CLOSE
  close_child_hint();
#else
  /* Baseline-only RED run: the old header closes after every read. */
  if (hint_open && audit_close(hint_fd)) unknown("HINT_READ");
#endif
}
static bool found_live(pid_t pid) {
  for (size_t i = 0; i < count; i++) if (children[i].pid == pid && !children[i].reaped) return true;
  return false;
}
static void drain(void) {
  const uint64_t limit = clock_ns() + 2000000000u;
  for (;;) {
    discover(); reap();
    if (no_children()) return;
    if (clock_ns() >= limit) unknown("AUDIT_DRAIN_TIMEOUT");
    usleep(1000);
  }
}
static pid_t direct_child(int hold[2]) {
  if (pipe2(hold, O_CLOEXEC)) unknown("AUDIT_PIPE");
  pid_t pid = fork();
  if (pid < 0) unknown("AUDIT_FORK");
  if (!pid) {
    if (close(hold[1])) _exit(125);
    char byte; ssize_t n;
    do { n = read(hold[0], &byte, 1); } while (n < 0 && errno == EINTR);
    _exit(n == 0 ? 0 : 125);
  }
  if (close(hold[0])) unknown("AUDIT_PIPE_CLOSE");
  return pid;
}
static void ready_read(int fd, pid_t *pid) {
  size_t at = 0;
  while (at < sizeof *pid) {
    ssize_t n = read(fd, (char *)pid + at, sizeof *pid - at);
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) unknown("AUDIT_READY_READ");
    at += (size_t)n;
  }
}
static void adoption_test(void) {
  int hold[2], ready[2];
  if (pipe2(hold, O_CLOEXEC) || pipe2(ready, O_CLOEXEC)) unknown("AUDIT_PIPE");
  pid_t root = fork();
  if (root < 0) unknown("AUDIT_FORK");
  if (!root) {
    if (close(hold[1]) || close(ready[0])) _exit(125);
    pid_t grandchild = fork();
    if (grandchild < 0) _exit(125);
    if (!grandchild) {
      if (close(ready[1])) _exit(125);
      char byte; ssize_t n;
      do { n = read(hold[0], &byte, 1); } while (n < 0 && errno == EINTR);
      _exit(n == 0 ? 0 : 125);
    }
    ssize_t n;
    do { n = write(ready[1], &grandchild, sizeof grandchild); } while (n < 0 && errno == EINTR);
    _exit(n == (ssize_t)sizeof grandchild ? 0 : 125);
  }
  add(root);
  if (close(hold[0]) || close(ready[1])) unknown("AUDIT_PIPE_CLOSE");
  pid_t grandchild = -1;
  ready_read(ready[0], &grandchild);
  if (close(ready[0]) || grandchild <= 1) unknown("AUDIT_READY_PID");
  const uint64_t limit = clock_ns() + 2000000000u;
  while (!found_live(grandchild)) {
    discover(); reap();
    if (no_children()) unknown("FALSE_ECHILD_BEFORE_ADOPTION");
    if (clock_ns() >= limit) unknown("AUDIT_ADOPTION_TIMEOUT");
    usleep(1000);
  }
  discover(); reap();
  if (no_children()) unknown("FALSE_ECHILD_LIVE_GRANDCHILD");
  if (close(hold[1])) unknown("AUDIT_PIPE_CLOSE");
  drain();
  if (count != 2) unknown("AUDIT_ADOPTION_RECORDS");
}
int main(int argc, char **argv) {
  if (argc != 3 || getpid() != 1 || getuid() != 0) return 40;
  char own_namespace[64];
  ssize_t ns_bytes = readlink("/proc/self/ns/pid", own_namespace, sizeof own_namespace - 1);
  if (ns_bytes <= 0 || ns_bytes >= (ssize_t)sizeof own_namespace - 1) return 40;
  own_namespace[ns_bytes] = 0;
  if (!strcmp(own_namespace, argv[2])) return 40;
  scenario = argv[1];
  if (signal(SIGALRM, watchdog) == SIG_ERR || prctl(PR_SET_CHILD_SUBREAPER, 1)) return 40;
  alarm(8);
  /* Keep both wrappers compiled under strict -Werror in either header variant. */
  (void)audit_read; (void)audit_pread;
  discover(); reap();
  if (!no_children()) unknown("AUDIT_NOT_INITIAL_EMPTY");
  if (!strcmp(scenario, "direct-freshness") || !strcmp(scenario, "cancel")) {
    int hold[2]; pid_t pid = direct_child(hold);
    /* The descriptor already existed before this child was created. */
    discover();
    if (!found_live(pid) || no_children()) unknown("STALE_HINT_DIRECT_CHILD");
    if (!strcmp(scenario, "cancel")) stop_original();
    if (close(hold[1])) unknown("AUDIT_PIPE_CLOSE");
    drain();
    discover(); reap();
    if (!no_children() || count != 1 || !root_reaped) unknown("AUDIT_DIRECT_QUIET");
    finish_hint();
    printf("{\"status\":\"PASS\",\"case\":\"%s\",\"records\":%zu,\"hintOpens\":%lu,\"hintReads\":%lu,\"hintCloses\":%lu,\"interrupted\":%lu,\"rootOk\":%s,\"rootCode\":%d,\"rootSignal\":%d,\"rootClass\":\"%s\",\"stopped\":%s}\n",
           scenario,count,hint_opens,hint_reads,hint_closes,interrupted,root_ok?"true":"false",root_code,root_signal,root_class,stopped?"true":"false");
    return 0;
  }
  if (!strcmp(scenario, "adopt-freshness")) {
    adoption_test(); discover(); reap();
    if (!no_children()) unknown("AUDIT_FINAL_ECHILD");
    finish_hint();
    printf("{\"status\":\"PASS\",\"case\":\"adopt-freshness\",\"records\":%zu,\"hintOpens\":%lu,\"hintReads\":%lu,\"hintCloses\":%lu}\n", count,hint_opens,hint_reads,hint_closes);
    return 0;
  }
  if (!strcmp(scenario, "double-close")) {
    finish_hint();
    int sentinel = open("/dev/null", O_RDONLY | O_CLOEXEC);
    if (sentinel < 0 || sentinel != hint_fd) unknown("AUDIT_FD_NOT_RECYCLED");
    finish_hint();
    if (fcntl(sentinel, F_GETFD) < 0 || close(sentinel)) unknown("AUDIT_RECYCLED_FD_CLOSED");
    printf("{\"status\":\"PASS\",\"case\":\"double-close\",\"hintOpens\":%lu,\"hintReads\":%lu,\"hintCloses\":%lu}\n", hint_opens,hint_reads,hint_closes);
    return 0;
  }
  if (!strcmp(scenario, "use-after-close")) {
    finish_hint(); discover(); unknown("AUDIT_MISSING_CLOSED_GUARD");
  }
  if (!strcmp(scenario, "invalidated-fd")) {
    if (hint_open && close(hint_fd)) unknown("AUDIT_INVALIDATE");
    discover(); unknown("AUDIT_MISSING_READ_ERROR");
  }
  if (!strcmp(scenario, "close-while-live") || !strcmp(scenario, "pidfd-error")) {
    int hold[2]; pid_t pid = direct_child(hold); (void)pid;
    discover(); finish_hint(); unknown("AUDIT_MISSING_LIVE_CLOSE_GUARD");
  }
  if (!strcmp(scenario, "capacity")) {
    for (unsigned i = 0; i < 33; i++) { int hold[2]; add(direct_child(hold)); }
    unknown("AUDIT_MISSING_CAPACITY");
  }
  if (!strcmp(scenario, "owner-fork") || !strcmp(scenario, "owner-fork-close")) {
    int capture[2]; if (pipe2(capture, O_CLOEXEC)) unknown("AUDIT_PIPE");
    pid_t pid = fork(); if (pid < 0) unknown("AUDIT_FORK");
    if (!pid) {
      if (close(capture[0]) || dup2(capture[1], STDOUT_FILENO) < 0 || close(capture[1])) _exit(125);
      if (!strcmp(scenario, "owner-fork-close")) finish_hint(); else discover();
      _exit(0);
    }
    add(pid); if (close(capture[1])) unknown("AUDIT_PIPE_CLOSE");
    char data[1024]; size_t at = 0;
    for (;;) { ssize_t n = read(capture[0], data+at, sizeof data-1-at); if (n < 0 && errno == EINTR) continue; if (n < 0 || at >= sizeof data-1) unknown("AUDIT_OWNER_CAPTURE"); if (!n) break; at+=(size_t)n; }
    data[at]=0; if (close(capture[0])) unknown("AUDIT_PIPE_CLOSE"); drain();
    if (!strstr(data, "\"reason\":\"HINT_OWNER\"") || !root_reaped || root_code != 42) unknown("AUDIT_OWNER_NOT_REJECTED");
    finish_hint(); printf("{\"status\":\"PASS\",\"case\":\"%s\",\"records\":%zu,\"hintOpens\":%lu,\"hintReads\":%lu,\"hintCloses\":%lu,\"childRejected\":true}\n",scenario,count,hint_opens,hint_reads,hint_closes); return 0;
  }
  bool live_case = !strcmp(scenario, "bench-live");
  bool empty_case = !strcmp(scenario, "bench-empty");
  if (live_case || empty_case) {
    int hold[2] = {-1, -1};
    if (live_case) { add(direct_child(hold)); discover(); }
    const unsigned iterations = 30000;
    const unsigned long open_before = hint_opens, read_before = hint_reads, close_before = hint_closes;
    const uint64_t start = clock_ns(), cpu = cpu_us();
    for (unsigned i = 0; i < iterations; i++) {
      discover(); reap();
      if (no_children() == live_case) unknown("AUDIT_BENCH_CHILD_STATE");
    }
    const uint64_t elapsed = clock_ns() - start, used = cpu_us() - cpu;
    const unsigned long loop_opens = hint_opens-open_before, loop_reads = hint_reads-read_before, loop_closes = hint_closes-close_before;
    if (live_case) { if (close(hold[1])) unknown("AUDIT_PIPE_CLOSE"); drain(); }
    finish_hint();
    printf("{\"status\":\"PASS\",\"case\":\"%s\",\"iterations\":%u,\"wallNs\":%llu,\"selfCpuMicros\":%llu,\"hotLoopHintOpens\":%lu,\"hotLoopHintReads\":%lu,\"hotLoopHintCloses\":%lu,\"hintOpens\":%lu,\"hintReads\":%lu,\"hintCloses\":%lu}\n",
           scenario,iterations,(unsigned long long)elapsed,(unsigned long long)used,loop_opens,loop_reads,loop_closes,hint_opens,hint_reads,hint_closes);
    return 0;
  }
  if (!strcmp(scenario, "read-eintr")) {
    finish_hint();
    printf("{\"status\":\"PASS\",\"case\":\"read-eintr\",\"interrupted\":%lu,\"hintReads\":%lu,\"hintOpens\":%lu,\"hintCloses\":%lu}\n",interrupted,hint_reads,hint_opens,hint_closes);
    return interrupted == 1 ? 0 : 41;
  }
  if (!strcmp(scenario, "close-error") || !strcmp(scenario, "close-eintr")) { finish_hint(); unknown("AUDIT_MISSING_CLOSE_ERROR"); }
  unknown("AUDIT_UNEXPECTED_SCENARIO");
}
