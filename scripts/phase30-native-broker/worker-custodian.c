#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <limits.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/random.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#define PHASE30_RESOURCE_OBSERVATION 1
#include "owned-child-core.h"
/* Fixed descriptors: node3, script4, output5/error6, graph7, input8, broker9.
 * This original custodian is a sibling of command custodians, never their parent. */
#define SAFE_US UINT64_C(9007199254740991)
static char nonce[65];
static uint64_t guard;
static bool out_eof, err_eof;
static uint64_t clock_us(void) {
  struct timespec t;
  if (clock_gettime(CLOCK_MONOTONIC, &t) || t.tv_sec < 0 || (uint64_t)t.tv_sec > SAFE_US / 1000000u) return 0;
  uint64_t result = (uint64_t)t.tv_sec * 1000000u + (uint64_t)t.tv_nsec / 1000u;
  return result <= SAFE_US ? result : 0;
}
_Noreturn static void unknown(const char *reason) {
  printf("{\"kind\":\"NODE_WORKER\",\"sequence\":0,\"nonce\":\"%s\",\"status\":\"UNKNOWN\",\"reason\":\"%s\"}\n", nonce, reason);
  fflush(stdout);
  for (;;) pause();
}
static void nonblock(int fd) {
  int flags = fcntl(fd, F_GETFL);
  if (flags < 0 || fcntl(fd, F_SETFL, flags | O_NONBLOCK)) unknown("FD_NONBLOCK");
}
static bool number(const char *s, uint64_t *value) {
  uint64_t n = 0;
  if (!*s || (*s == '0' && s[1])) return false;
  for (; *s; s++) {
    if (*s < '0' || *s > '9' || n > (SAFE_US - (unsigned)(*s - '0')) / 10u) return false;
    n = n * 10u + (unsigned)(*s - '0');
  }
  *value = n;
  return true;
}
#include "worker-resource-observation.h"
static void send_status(bool no_fork) {
  printf("{\"kind\":\"NODE_WORKER\",\"sequence\":0,\"nonce\":\"%s\",\"status\":\"%s\",\"ok\":%s,\"code\":%d,\"signal\":%d}\n", nonce, no_fork ? "STOPPED_NO_FORK" : "WORKER_CLOSED", !stopped && root_ok ? "true" : "false", root_code, root_signal);
  if (fflush(stdout)) unknown("STATUS_WRITE");
}
static void pump(int fd, int target, size_t *total, size_t maximum, bool *eof) {
  if (*eof) return;
  unsigned char bytes[1024];
  ssize_t n = read(fd, bytes, sizeof bytes);
  if (n < 0 && (errno == EINTR || errno == EAGAIN)) return;
  if (n < 0) unknown("OUTPUT_READ");
  if (!n) { *eof = true; if (close(fd)) unknown("OUTPUT_CLOSE"); return; }
  if ((size_t)n > maximum - *total) unknown("OUTPUT_BOUND");
  *total += (size_t)n;
  size_t at = 0;
  while (at < (size_t)n) {
    uint64_t now = clock_us();
    if (!now) unknown("CLOCK");
    if (now >= guard) { stop_original(); unknown("OUTPUT_GUARD_EXPIRED"); }
    ssize_t done = write(target, bytes + at, (size_t)n - at);
    if (done < 0 && (errno == EINTR || errno == EAGAIN)) {
      struct pollfd p = {target, POLLOUT, 0};
      if (poll(&p, 1, 2) < 0 && errno != EINTR) unknown("OUTPUT_POLL");
      continue;
    }
    if (done <= 0) unknown("OUTPUT_WRITE");
    at += (size_t)done;
  }
}
int main(int argc, char **argv) {
  (void)argv;
  uint64_t initial = clock_us();
  if (argc != 1 || !initial || initial>SAFE_US-UINT64_C(15000000) || getuid()!=geteuid() || getgid()!=getegid()) unknown("PREFLIGHT");
  guard = initial + UINT64_C(15000000);
  sigset_t unblocked;
  if(sigemptyset(&unblocked) || sigprocmask(SIG_SETMASK,&unblocked,NULL))unknown("SIGNAL_MASK");
  struct sigaction action;
  memset(&action, 0, sizeof action);
  action.sa_handler = SIG_DFL;
  if (sigemptyset(&action.sa_mask) || sigaction(SIGCHLD, &action, NULL) || prctl(PR_SET_CHILD_SUBREAPER, 1)) unknown("SUBREAPER");
  int subreaper=0;
  if(prctl(PR_GET_CHILD_SUBREAPER,&subreaper) || subreaper!=1)unknown("SUBREAPER_VERIFY");
  if (signal(SIGPIPE, SIG_IGN) == SIG_ERR) unknown("SIGPIPE");
  struct stat node, script, graph, input, requests, thumbnail;
  if (fstat(3, &node) || !S_ISREG(node.st_mode) || fstat(4, &script) || !S_ISREG(script.st_mode) || fstat(7, &graph) || !S_ISDIR(graph.st_mode) || fstat(8, &input) || !S_ISREG(input.st_mode) || input.st_size < 1 || input.st_size > 3145728) unknown("FD_LAYOUT");
  if (fstat(10, &requests) || !S_ISSOCK(requests.st_mode) || fstat(11, &thumbnail) || !S_ISSOCK(thumbnail.st_mode)) unknown("SESSION_FD_LAYOUT");
  for (int fd = 3; fd <= 8; fd++) {
    if (fd == 5 || fd == 6) continue;
    int access = fcntl(fd, F_GETFL);
    if (access < 0 || (access & O_ACCMODE) != O_RDONLY) unknown("FD_ACCESS");
  }
  unsigned char random[32];
  size_t at = 0;
  while (at < sizeof random) {
    ssize_t n = getrandom(random + at, sizeof random - at, 0);
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) unknown("ENTROPY");
    at += (size_t)n;
  }
  for (size_t i = 0; i < sizeof random; i++) snprintf(nonce + i * 2, 3, "%02x", random[i]);
  uint64_t sample = clock_us();
  printf("{\"kind\":\"NODE_WORKER\",\"sequence\":0,\"nonce\":\"%s\",\"status\":\"CHALLENGE\",\"clockUs\":%" PRIu64 ",\"guardUs\":%" PRIu64 ",\"uid\":%ld,\"gid\":%ld,\"parentPid\":%ld}\n", nonce, sample, guard, (long)getuid(), (long)getgid(), (long)getppid());
  if (fflush(stdout)) unknown("CHALLENGE_WRITE");
  nonblock(0); nonblock(5); nonblock(6);
  char frame[256]; size_t frame_at = 0; bool permitted = false;
  while (!permitted && !stopped) {
    uint64_t now = clock_us();
    if (!now) unknown("CLOCK");
    if (now >= guard) { stopped = true; break; }
    char byte; ssize_t n = read(0, &byte, 1);
    if (!n) { stopped = true; break; }
    if (n < 0 && errno != EAGAIN && errno != EINTR) unknown("CONTROL_READ");
    if (n > 0) {
      if (byte == '\n') {
        frame[frame_at] = '\0';
        if (!strcmp(frame, "STOP")) { stopped = true; break; }
        char expected[96];
        int prefix = snprintf(expected, sizeof expected, "PERMIT 0 %s ", nonce);
        uint64_t deadline;
        if (prefix < 0 || strncmp(frame, expected, (size_t)prefix) || !number(frame + prefix, &deadline) || deadline <= now || deadline > guard) { stopped = true; break; }
        guard = deadline; permitted = true;
      } else {
        if (frame_at + 1 >= sizeof frame || byte < 32 || byte > 126) { stopped = true; break; }
        frame[frame_at++] = byte;
      }
    }
    if (!permitted) { struct pollfd p = {0, POLLIN, 0}; if (poll(&p, 1, 2) < 0 && errno != EINTR) unknown("CONTROL_POLL"); }
  }
  if (!permitted || stopped || clock_us() >= guard) { send_status(true); return 0; }
  int output[2], error[2];
  if (pipe2(output, O_CLOEXEC) || pipe2(error, O_CLOEXEC)) unknown("PIPE");
  /* Last original-channel/clock check: a prior permit is never a dispatch lease. */
  char final_control;
  ssize_t final_read;
#ifdef WORKER_CUSTODY_TEST_EOF_BARRIER
  printf("{\"status\":\"PREFORK_EOF_READY\"}\n"); fflush(stdout);
  for (;;) {
    final_read=read(0,&final_control,1);
    if(final_read==0)break;
    if(final_read>0 || (errno!=EAGAIN && errno!=EINTR))unknown("TEST_EOF_PROTOCOL");
    if(clock_us()>=guard)unknown("TEST_EOF_TIMEOUT");
    struct pollfd eof_poll={0,POLLIN,0};
    if(poll(&eof_poll,1,2)<0 && errno!=EINTR)unknown("TEST_EOF_POLL");
  }
#endif
  do { final_read=read(0,&final_control,1); } while(final_read<0 && errno==EINTR);
  uint64_t final_now=clock_us();
  if(final_read>=0 || errno!=EAGAIN || !final_now || final_now>=guard){ stopped=true; send_status(true); return 0; }
  pid_t pid = fork();
  if (pid < 0) unknown("FORK");
  if (!pid) {
    if (dup2(output[1], 1) < 0 || dup2(error[1], 2) < 0) _exit(126);
    int empty = open("/dev/null", O_RDONLY | O_CLOEXEC);
    if (empty < 0 || dup2(empty, 0) < 0) _exit(126);
    if (fcntl(3, F_SETFD, FD_CLOEXEC) || fcntl(4, F_SETFD, 0) || fcntl(7, F_SETFD, 0) || fcntl(8, F_SETFD, 0)) _exit(126);
    if (fcntl(10, F_SETFD, 0) || fcntl(11, F_SETFD, 0)) _exit(126);
    if (syscall(SYS_close_range, 5u, 6u, 0u) || close(9) || syscall(SYS_close_range, 12u, UINT_MAX, 0u)) _exit(126);
    char *const args[] = {"node", "--max-old-space-size=64", "--max-semi-space-size=4", "--preserve-symlinks-main", "/proc/self/fd/4", NULL};
    char *const env[] = {"PATH=/usr/bin:/bin", "LANG=C", "LC_ALL=C", "UV_THREADPOOL_SIZE=1", NULL};
    fexecve(3, args, env);
    _exit(126);
  }
  add(pid);
  worker_resource_capture(pid);
  if (close(10) || close(11)) unknown("SESSION_PARENT_CLOSE");
  if (close(output[1]) || close(error[1])) unknown("PIPE_PARENT_CLOSE");
  nonblock(output[0]); nonblock(error[0]);
  size_t output_size = 0, error_size = 0;
  for (;;) {
    uint64_t now = clock_us();
    if (!now) unknown("CLOCK");
    if (now >= guard) stopped = true;
    char control; ssize_t n = read(0, &control, 1);
    if (!n || n > 0 || (n < 0 && errno != EAGAIN && errno != EINTR)) stopped = true;
    worker_resource_sample();
    discover(); reap();
    if (stopped) stop_original();
    pump(output[0], 5, &output_size, 16384, &out_eof);
    pump(error[0], 6, &error_size, 8192, &err_eof);
    if (root_reaped && no_children() && out_eof && err_eof) {
      close_child_hint();
      uint64_t completion_now = clock_us();
      if (!completion_now) unknown("FINAL_CLOCK");
      if (completion_now >= guard) stopped = true;
      worker_resource_finish();
      send_status(false);
      if (close(5) || close(6)) unknown("EXTERNAL_OUTPUT_CLOSE");
      return 0;
    }
    struct pollfd p = {0, POLLIN, 0};
    if (poll(&p, 1, 2) < 0 && errno != EINTR) unknown("DRAIN_POLL");
  }
}
