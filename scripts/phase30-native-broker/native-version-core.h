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
#include <sys/mman.h>
#include <sys/prctl.h>
#include <sys/random.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <sys/types.h>
#include <sys/utsname.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#define PHASE30_RESOURCE_OBSERVATION 1
#define PHASE30_ROOT_CPU_OBSERVATION 1
#include "owned-child-core.h"
#ifndef MFD_EXEC
#define MFD_EXEC 0x0010U
#endif
#ifndef MFD_NOEXEC_SEAL
#define MFD_NOEXEC_SEAL 0x0008U
#endif
#ifndef BROKER_INPUT_BOUND
#define BROKER_INPUT_BOUND 3145728u
#endif
#ifndef BROKER_OUTPUT_BOUND
#define BROKER_OUTPUT_BOUND 8192u
#endif
#ifdef BROKER_SOURCE_COMMAND
#define BROKER_GUARD_US UINT64_C(15000000)
static int time_image, source_image, metric;
#ifdef BROKER_DERIVATIVE_BOUND
static int normalized_output;
#endif
#else
#define BROKER_GUARD_US UINT64_C(15000000)
#endif
#define SAFE_US UINT64_C(9007199254740991)
static char nonce[65];
static uint64_t guard;
static bool forked, stdout_eof, stderr_eof;
static uint64_t scratch_native, scratch_time, scratch_source, scratch_output, scratch_metric;
static uint64_t scratch_file(int fd, uint64_t maximum, bool exact) {
  struct stat info;
  if (fstat(fd, &info) != 0 || !S_ISREG(info.st_mode) || info.st_size < 0 || (uint64_t)info.st_size > maximum || (exact && (uint64_t)info.st_size != maximum)) unknown("SCRATCH_FSTAT");
  return (uint64_t)info.st_size;
}
static uint64_t now_us(void) {
  struct timespec t;
  if (clock_gettime(CLOCK_MONOTONIC, &t) != 0 || t.tv_sec < 0 || (uint64_t)t.tv_sec > SAFE_US / UINT64_C(1000000)) return 0;
  uint64_t n = (uint64_t)t.tv_sec * UINT64_C(1000000) + (uint64_t)t.tv_nsec / 1000u;
  return n <= SAFE_US ? n : 0;
}
_Noreturn static void unknown(const char *reason) {
  printf("{\"kind\":\"" BROKER_KIND "\",\"sequence\":0,\"nonce\":\"%s\",\"status\":\"UNKNOWN\",\"reason\":\"%s\",\"forked\":%s}\n", nonce, reason, forked ? "true" : "false");
  fflush(stdout);
  for (;;) pause();
}
static void fresh(void) {
  uint64_t n = now_us();
  if (!n || n >= guard) unknown("ORIGINAL_GUARD_EXPIRED");
}
static void nonblocking(int fd) {
  int flags = fcntl(fd, F_GETFL);
  if (flags < 0 || fcntl(fd, F_SETFL, flags | O_NONBLOCK) < 0) unknown("FD_NONBLOCK");
}
static void wait_fd(int fd, short event) {
  for (;;) {
    fresh();
    struct pollfd p = {fd, event, 0};
    int r = poll(&p, 1, 2);
    if (r < 0 && errno == EINTR) continue;
    if (r < 0) unknown("FD_POLL");
    if (r > 0) return;
  }
}
static void write_all(int fd, const unsigned char *data, size_t size, bool output) {
  size_t at = 0;
  while (at < size) {
    if (output) {
      uint64_t now = now_us();
      if (!now) unknown("CLOCK_FAILURE");
      if (now >= guard) { stopped = true; return; }
      struct pollfd p = {fd, POLLOUT, 0};
      int ready = poll(&p, 1, 2);
      if (ready < 0 && errno == EINTR) continue;
      if (ready < 0) unknown("OUTPUT_POLL");
      if (!ready) continue;
    } else wait_fd(fd, POLLOUT);
    ssize_t n = write(fd, data + at, size - at);
    if (n < 0 && (errno == EINTR || errno == EAGAIN)) continue;
    if (n <= 0) unknown("FD_WRITE");
    at += (size_t)n;
  }
}
/* Parse decimal components without libc C23 conversion symbol dependencies. */
static bool kernel_component(const char **cursor, unsigned *value) {
  const char *p = *cursor;
  unsigned n = 0;
  if (*p < '0' || *p > '9') return false;
  do {
    unsigned digit = (unsigned)(*p - '0');
    if (n > (UINT_MAX - digit) / 10u) return false;
    n = n * 10u + digit;
    p++;
  } while (*p >= '0' && *p <= '9');
  *cursor = p;
  *value = n;
  return true;
}
static void preflight(void) {
  struct utsname u;
  unsigned major = 0, minor = 0;
  if (uname(&u) != 0) unknown("KERNEL_MINIMUM_6_3");
  const char *release = u.release;
  if (!kernel_component(&release, &major) || *release != '.') unknown("KERNEL_MINIMUM_6_3");
  release++;
  if (!kernel_component(&release, &minor) || major < 6 || (major == 6 && minor < 3)) unknown("KERNEL_MINIMUM_6_3");
  sigset_t mask;
  struct sigaction sa;
  memset(&sa, 0, sizeof sa);
  sa.sa_handler = SIG_DFL;
  if (sigemptyset(&mask) != 0 || sigprocmask(SIG_SETMASK, &mask, NULL) != 0 || sigemptyset(&sa.sa_mask) != 0 || sigaction(SIGCHLD, &sa, NULL) != 0) unknown("SIGCHLD_SETUP");
  sa.sa_handler = SIG_IGN;
  if (sigaction(SIGPIPE, &sa, NULL) != 0) unknown("SIGPIPE_SETUP");
  if (prctl(PR_SET_CHILD_SUBREAPER, 1L) != 0) unknown("SUBREAPER");
  int enabled = 0;
  if (prctl(PR_GET_CHILD_SUBREAPER, &enabled) != 0 || enabled != 1) unknown("SUBREAPER_VERIFY");
  int fd = open_pidfd(getpid());
  if (fd < 0 || signal_fd(fd, 0) != 0 || close(fd) != 0) unknown("PIDFD_UNAVAILABLE");
}
/* Original input fd -> exact sealed readonly audit fd. Regular reads use explicit
 * offsets; a blocked kernel read retains this custodian, never a quiet receipt. */
static int sealed_image(int input, int audit, size_t maximum, bool executable, bool regular, bool exact) {
  if (regular) {
    struct stat info;
    int access = fcntl(input, F_GETFL);
    if (fstat(input, &info) != 0 || !S_ISREG(info.st_mode) || info.st_size != (off_t)maximum || access < 0 || (access & O_ACCMODE) != O_RDONLY) unknown("BINARY_INPUT_IDENTITY");
  } else nonblocking(input);
  nonblocking(audit);
  unsigned flags = MFD_ALLOW_SEALING | MFD_CLOEXEC | (executable ? MFD_EXEC : MFD_NOEXEC_SEAL);
  int memory = memfd_create("phase30-pinned-image", flags);
  if (memory < 0) unknown("EXEC_MEMFD_UNAVAILABLE");
  size_t copied = 0;
  unsigned char buffer[65536];
  for (;;) {
    fresh();
    if (!regular) wait_fd(input, POLLIN | POLLHUP);
    ssize_t n = regular ? pread(input, buffer, sizeof buffer, (off_t)copied) : read(input, buffer, sizeof buffer);
    if (n < 0 && (errno == EINTR || errno == EAGAIN)) continue;
    if (n < 0) unknown("BINARY_INPUT_READ");
    if (n == 0) break;
    if ((size_t)n > maximum - copied) unknown("BINARY_INPUT_EXTRA");
    size_t at = 0;
    while (at < (size_t)n) {
      fresh();
      ssize_t wrote = write(memory, buffer + at, (size_t)n - at);
      if (wrote < 0 && errno == EINTR) continue;
      if (wrote <= 0) unknown("MEMFD_COPY");
      at += (size_t)wrote;
    }
    copied += (size_t)n;
  }
  if (!copied || (exact && copied != maximum)) unknown("BINARY_INPUT_SHORT");
  if (close(input) != 0) unknown("BINARY_INPUT_CLOSE");
  struct stat before, after;
  if (fstat(memory, &before) != 0 || !S_ISREG(before.st_mode) || before.st_size != (off_t)copied || fchmod(memory, executable ? 0500 : 0400) != 0) unknown("MEMFD_METADATA");
  const int required = F_SEAL_WRITE | F_SEAL_GROW | F_SEAL_SHRINK | F_SEAL_SEAL;
  int applied = required;
#ifdef NATIVE_TIME_TEST_MISSING_SEAL
  applied &= ~F_SEAL_WRITE;
#endif
  fresh();
  if (fcntl(memory, F_ADD_SEALS, applied) != 0) unknown("MEMFD_SEAL");
  int seals = fcntl(memory, F_GET_SEALS);
  if (seals < 0 || (seals & required) != required) unknown("MEMFD_SEAL_VERIFY");
  char held[64];
  int written = snprintf(held, sizeof held, "/proc/self/fd/%d", memory);
  if (written < 0 || (size_t)written >= sizeof held) unknown("MEMFD_FD_PATH");
  int readonly = open(held, O_RDONLY | O_CLOEXEC);
  if (readonly < 0 || fstat(readonly, &after) != 0 || before.st_dev != after.st_dev || before.st_ino != after.st_ino || after.st_size != (off_t)copied) unknown("MEMFD_READONLY_IDENTITY");
  int readonly_seals = fcntl(readonly, F_GET_SEALS);
  if (readonly_seals < 0 || (readonly_seals & required) != required) unknown("MEMFD_READONLY_SEALS");
  if (close(memory) != 0) unknown("MEMFD_WRITABLE_CLOSE");
  size_t offset = 0;
  while (offset < copied) {
    fresh();
    ssize_t n = pread(readonly, buffer, sizeof buffer, (off_t)offset);
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0 || (size_t)n > copied - offset) unknown("MEMFD_AUDIT_READ");
    write_all(audit, buffer, (size_t)n, false);
    offset += (size_t)n;
  }
#ifndef NATIVE_TIME_TEST_AUDIT_NO_EOF
  if (close(audit) != 0) unknown("AUDIT_CLOSE");
#endif
  return readonly;
}
static bool uint_us(const char *text, uint64_t *value) {
  if (!*text || *text == '0' || strlen(text) > 16) return false;
  uint64_t n = 0;
  for (const char *p = text; *p; p++) {
    if (*p < '0' || *p > '9') return false;
    unsigned digit = (unsigned)(*p - '0');
    if (n > (SAFE_US - digit) / 10u) return false;
    n = n * 10u + digit;
  }
  *value = n;
  return true;
}
static void no_fork(void) {
  printf("{\"kind\":\"" BROKER_KIND "\",\"sequence\":0,\"nonce\":\"%s\",\"status\":\"NO_COMMAND_FORK\",\"forked\":false}\n", nonce);
  fflush(stdout);
}
static bool permit(void) {
  char frame[256];
  size_t size = 0;
  nonblocking(0);
  for (;;) {
    fresh();
    struct pollfd p = {0, POLLIN | POLLHUP, 0};
    int r = poll(&p, 1, 2);
    if (r < 0 && errno == EINTR) continue;
    if (r < 0) unknown("CONTROL_POLL");
    if (r == 0) continue;
    char c;
    ssize_t n = read(0, &c, 1);
    if (n < 0 && (errno == EINTR || errno == EAGAIN)) continue;
    if (n < 0) unknown("CONTROL_READ");
    if (n == 0) return false;
    if (c == '\n') break;
    if (c < 0x20 || c > 0x7e || size >= sizeof frame - 1) unknown("CONTROL_FRAME");
    frame[size++] = c;
  }
  frame[size] = '\0';
  char prefix[96];
  int n = snprintf(prefix, sizeof prefix, "PERMIT " BROKER_KIND " 0 %s ", nonce);
  if (n < 0 || (size_t)n >= sizeof prefix || size <= (size_t)n || memcmp(frame, prefix, (size_t)n) != 0) unknown("CONTROL_IDENTITY");
  uint64_t limit;
  if (!uint_us(frame + n, &limit) || limit > guard) unknown("CONTROL_DEADLINE");
  guard = limit; /* Only shorten the ORIGINAL pre-copy guard. */
  uint64_t now = now_us();
  return now && now < guard;
}
_Noreturn static void exec_time(int image, int output[2], int error[2]) {
  int null = open("/dev/null", O_RDONLY | O_CLOEXEC);
  if (null < 0 || dup2(null, 0) < 0 || dup2(output[1], 1) < 0 || dup2(error[1], 2) < 0) _exit(120);
#ifdef BROKER_SOURCE_COMMAND
  /* Fresh copies form the complete native-child inherited allowlist. */
  #ifdef BROKER_DERIVATIVE_BOUND
  int originals[] = {time_image, image, source_image, metric, normalized_output};
  struct rlimit output_limit = {BROKER_DERIVATIVE_BOUND, BROKER_DERIVATIVE_BOUND};
#ifdef NATIVE_NORMALIZE_TEST_OUTPUT_LIMIT
  output_limit.rlim_cur = 8u; output_limit.rlim_max = 8u;
#endif
  if (setrlimit(RLIMIT_FSIZE, &output_limit) != 0) _exit(121);
#else
  int originals[] = {time_image, image, source_image, metric};
  struct rlimit metric_limit = {4096u, 4096u};
  if (setrlimit(RLIMIT_FSIZE, &metric_limit) != 0) _exit(121);
#ifdef NATIVE_SCRATCH_TEST_METRIC_LIMIT
  /* Closed test binary only: observe actual EFBIG without producing a core file. */
  struct sigaction ignored;
  memset(&ignored, 0, sizeof ignored);
  ignored.sa_handler = SIG_IGN;
  if (sigemptyset(&ignored.sa_mask) != 0 || sigaction(SIGXFSZ, &ignored, NULL) != 0) _exit(123);
  unsigned char excess = 1;
  if (pwrite(metric, &excess, 1, 4096) >= 0) _exit(124);
  _exit(errno == EFBIG ? 126 : 125);
#endif
#endif
  const size_t inherited = sizeof originals / sizeof originals[0];
  int held[sizeof originals / sizeof originals[0]];
  for (size_t i = 0; i < inherited; i++) {
    held[i] = fcntl(originals[i], F_DUPFD_CLOEXEC, 40);
    if (held[i] < 0 || (i && held[i] <= held[i - 1])) _exit(121);
  }
  unsigned start = 3;
  for (size_t i = 0; i < inherited; i++) {
    if (start < (unsigned)held[i] && syscall(SYS_close_range, start, (unsigned)held[i] - 1u, 0u) != 0) _exit(121);
    start = (unsigned)held[i] + 1u;
    if (fcntl(held[i], F_SETFD, i == 0 ? FD_CLOEXEC : 0) != 0) _exit(122);
  }
  if (syscall(SYS_close_range, start, UINT_MAX, 0u) != 0) _exit(122);
  char native_path[64], source_path[64], metric_path[64];
  if (snprintf(native_path, sizeof native_path, "/proc/self/fd/%d", held[1]) < 1 || snprintf(source_path, sizeof source_path, "/proc/self/fd/%d", held[2]) < 1 || snprintf(metric_path, sizeof metric_path, "/proc/self/fd/%d", held[3]) < 1) _exit(122);
  #ifdef BROKER_DERIVATIVE_BOUND
  char output_path[64];
  if (snprintf(output_path, sizeof output_path, "/proc/self/fd/%d", held[4]) < 1) _exit(122);
  #endif
  char *const argv[] = {"time", "-q", "-f", "PHASE30_RSS_KIB=%M", "-o", metric_path, "--", native_path, BROKER_SOURCE_ARGUMENTS, NULL};
  char *const environment[] = {"LANG=C", "LC_ALL=C", NULL};
#ifdef NATIVE_TIME_TEST_HOLD_EXEC
  for (;;) pause();
#endif
  fexecve(held[0], argv, environment);
#else
  /* Never blindly close fd3: the retained executable may have reused that slot. */
  if (image > 3 && syscall(SYS_close_range, 3u, (unsigned)image - 1u, 0u) != 0) _exit(121);
  if (syscall(SYS_close_range, (unsigned)image + 1u, UINT_MAX, 0u) != 0 || fcntl(image, F_SETFD, FD_CLOEXEC) != 0) _exit(122);
  char *const argv[] = {BROKER_PROGRAM, BROKER_VERSION_ARGUMENT, NULL};
  char *const environment[] = {"LANG=C", "LC_ALL=C", NULL};
#ifdef NATIVE_TIME_TEST_HOLD_EXEC
  for (;;) pause();
#endif
  fexecve(image, argv, environment);
#endif
  _exit(123);
}
#ifdef BROKER_DERIVATIVE_BOUND
/* All native writers are reaped before sealing this SAME seekable output inode. */
static bool forward_normalized(void) {
  struct stat before, after;
  if (fstat(normalized_output, &before) != 0 || !S_ISREG(before.st_mode)) unknown("NORMALIZED_METADATA");
  if (before.st_size < 1 || before.st_size > BROKER_DERIVATIVE_BOUND) {
    if (close(normalized_output) != 0) unknown("NORMALIZED_WRITABLE_CLOSE");
    return false;
  }
#ifdef NATIVE_THUMBNAIL_TEST_METADATA
  unsigned char original[262144];
  if (before.st_size > (off_t)sizeof original || pread(normalized_output, original, (size_t)before.st_size, 0) != before.st_size) unknown("TEST_THUMB_READ");
  const unsigned char comment[] = {0xff, 0xfe, 0, 8, 'P', 'R', 'I', 'V', 'A', 'T'};
  if (pwrite(normalized_output, comment, sizeof comment, 2) != (ssize_t)sizeof comment || pwrite(normalized_output, original + 2, (size_t)before.st_size - 2, 2 + (off_t)sizeof comment) != before.st_size - 2 || fstat(normalized_output, &before) != 0) unknown("TEST_THUMB_COMMENT");
#endif
#if defined(NATIVE_THUMBNAIL_TEST_EDGE) || defined(NATIVE_THUMBNAIL_TEST_ENTROPY)
  unsigned char original[262144];
  if (before.st_size > (off_t)sizeof original || pread(normalized_output, original, (size_t)before.st_size, 0) != before.st_size) unknown("TEST_THUMB_READ");
  size_t cursor = 2;
  while (cursor + 4 < (size_t)before.st_size) {
    unsigned marker = original[cursor + 1];
    size_t segment = ((size_t)original[cursor + 2] << 8) | original[cursor + 3];
#ifdef NATIVE_THUMBNAIL_TEST_EDGE
    if (marker == 0xc0) { unsigned char width[] = {1, 65}; if (pwrite(normalized_output, width, 2, (off_t)cursor + 7) != 2) unknown("TEST_THUMB_EDGE"); break; }
#else
    if (marker == 0xda) { unsigned char entropy[] = {0xff, 0, 0xff, 0xd9}; off_t start = (off_t)(cursor + 2 + segment); if (pwrite(normalized_output, entropy, sizeof entropy, start) != (ssize_t)sizeof entropy || ftruncate(normalized_output, start + (off_t)sizeof entropy) != 0 || fstat(normalized_output, &before) != 0) unknown("TEST_THUMB_ENTROPY"); break; }
#endif
    if (segment < 2 || segment > (size_t)before.st_size - cursor - 2) unknown("TEST_THUMB_SEGMENT");
    cursor += 2 + segment;
  }
#endif
  const int required = F_SEAL_WRITE | F_SEAL_GROW | F_SEAL_SHRINK | F_SEAL_SEAL;
  if (fchmod(normalized_output, 0400) != 0 || fcntl(normalized_output, F_ADD_SEALS, required) != 0) unknown("NORMALIZED_SEAL");
  int seals = fcntl(normalized_output, F_GET_SEALS);
  if (seals < 0 || (seals & required) != required) unknown("NORMALIZED_SEAL_VERIFY");
  char held[64]; int n = snprintf(held, sizeof held, "/proc/self/fd/%d", normalized_output);
  if (n < 1 || (size_t)n >= sizeof held) unknown("NORMALIZED_FD_PATH");
  int readonly = open(held, O_RDONLY | O_CLOEXEC);
  if (readonly < 0 || fstat(readonly, &after) != 0 || before.st_dev != after.st_dev || before.st_ino != after.st_ino || before.st_size != after.st_size) unknown("NORMALIZED_READONLY_IDENTITY");
  seals = fcntl(readonly, F_GET_SEALS);
  if (seals < 0 || (seals & required) != required || close(normalized_output) != 0) unknown("NORMALIZED_READONLY_SEALS");
  unsigned char bytes[4096]; off_t offset = 0;
  while (offset < before.st_size) {
    ssize_t read_bytes = pread(readonly, bytes, sizeof bytes, offset);
    if (read_bytes < 0 && errno == EINTR) continue;
    if (read_bytes < 1 || read_bytes > before.st_size - offset) unknown("NORMALIZED_READ");
    write_all(13, bytes, (size_t)read_bytes, true);
    offset += read_bytes;
  }
  ssize_t tail; do { tail = pread(readonly, bytes, 1, offset); } while (tail < 0 && errno == EINTR);
  if (tail != 0) unknown("NORMALIZED_READ_EOF");
  if (close(readonly) != 0) unknown("NORMALIZED_READONLY_CLOSE");
  return !stopped;
}
#endif
static void output_read(int fd, int external, bool *eof, unsigned char *bytes, size_t *size) {
  if (*eof) return;
  ssize_t n = read(fd, bytes + *size, BROKER_OUTPUT_BOUND - *size);
  if (n < 0 && (errno == EINTR || errno == EAGAIN)) return;
  if (n < 0) unknown("NATIVE_OUTPUT_READ");
  if (n == 0) {
    *eof = true;
    if (close(external) != 0) unknown("NATIVE_OUTPUT_CLOSE");
    return;
  }
  size_t previous = *size;
  *size += (size_t)n;
  if (*size >= BROKER_OUTPUT_BOUND) unknown("NATIVE_OUTPUT_BOUND");
  write_all(external, bytes + previous, (size_t)n, true);
}
int main(int argc, char **argv) {
  (void)argv;
  if (argc != 1 || getuid() != geteuid() || getgid() != getegid()) return 64;
  uint64_t began = now_us();
  if (!began || began > SAFE_US - BROKER_GUARD_US) return 65;
  guard = began + BROKER_GUARD_US; /* Includes preflight/copy/seal/audit. */
  preflight();
  size_t at = 0;
  unsigned char entropy[32];
  while (at < sizeof entropy) {
    fresh();
    ssize_t n = getrandom(entropy + at, sizeof entropy - at, GRND_NONBLOCK);
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) unknown("NONCE_ENTROPY");
    at += (size_t)n;
  }
  const char hex[] = "0123456789abcdef";
  for (size_t i = 0; i < sizeof entropy; i++) {
    nonce[i * 2] = hex[entropy[i] >> 4];
    nonce[i * 2 + 1] = hex[entropy[i] & 15u];
  }
#ifdef BROKER_SOURCE_COMMAND
  int image = sealed_image(3, 4, BROKER_BYTES, true, true, true);
  time_image = sealed_image(8, 9, 27384u, true, true, true);
  source_image = sealed_image(10, 11, BROKER_INPUT_BOUND, false, false, false);
  metric = memfd_create("phase30-original-native-metric", MFD_NOEXEC_SEAL | MFD_ALLOW_SEALING | MFD_CLOEXEC);
  if (metric < 0) unknown("METRIC_CREATE");
  nonblocking(12);
#ifdef BROKER_DERIVATIVE_BOUND
  normalized_output = memfd_create("phase30-original-normalized-output", MFD_NOEXEC_SEAL | MFD_ALLOW_SEALING | MFD_CLOEXEC);
  if (normalized_output < 0 || fchmod(normalized_output, 0600) != 0) unknown("NORMALIZED_CREATE");
  nonblocking(13);
#endif
#else
  int image = sealed_image(3, 4, BROKER_BYTES, true, false, true);
#endif
  scratch_native = scratch_file(image, BROKER_BYTES, true);
#ifdef BROKER_SOURCE_COMMAND
  scratch_time = scratch_file(time_image, 27384u, true);
  scratch_source = scratch_file(source_image, BROKER_INPUT_BOUND, false);
  if (!scratch_source || scratch_file(metric, 0, true) != 0) unknown("SCRATCH_EMPTY_INPUT");
#ifdef BROKER_DERIVATIVE_BOUND
  scratch_output = BROKER_DERIVATIVE_BOUND;
  scratch_metric = BROKER_DERIVATIVE_BOUND;
  if (scratch_file(normalized_output, 0, true) != 0) unknown("SCRATCH_OUTPUT_INITIAL");
#else
  scratch_metric = 4096u;
#endif
#endif
  if (scratch_native + scratch_time + scratch_source + scratch_output + scratch_metric > UINT64_C(67108864)) unknown("SCRATCH_LIMIT");
  fresh();
  uint64_t sample = now_us();
  printf("{\"kind\":\"" BROKER_KIND "\",\"sequence\":0,\"nonce\":\"%s\",\"status\":\"CHALLENGE\",\"clockUs\":%" PRIu64 ",\"guardUs\":%" PRIu64 ",\"uid\":%lu,\"gid\":%lu,\"parentPid\":%ld}\n", nonce, sample, guard, (unsigned long)getuid(), (unsigned long)getgid(), (long)getppid());
#ifdef NATIVE_SCRATCH_TEST_PROFILE
  scratch_source++;
#endif
  printf("{\"kind\":\"" BROKER_KIND "\",\"sequence\":0,\"nonce\":\"%s\",\"status\":\"SCRATCH\",\"nativeBytes\":%" PRIu64 ",\"timeBytes\":%" PRIu64 ",\"sourceBytes\":%" PRIu64 ",\"outputCapBytes\":%" PRIu64 ",\"metricCapBytes\":%" PRIu64 "}\n", nonce, scratch_native, scratch_time, scratch_source, scratch_output, scratch_metric);
  fflush(stdout);
  if (!permit()) {
    no_fork();
    return 0;
  }
  int output[2], error[2];
  if (pipe2(output, O_NONBLOCK | O_CLOEXEC) != 0 || pipe2(error, O_NONBLOCK | O_CLOEXEC) != 0) unknown("NATIVE_OUTPUT_PIPE");
  nonblocking(5);
  nonblocking(6);
#ifdef NATIVE_TIME_TEST_PREFORK_EOF_READY
  /* Test-only barrier: local writer.end is NOT evidence of received EOF.
   * Node's original control descriptor is a socket. Peek waits for actual EOF
   * without consuming it, so the production pre-fork check remains the subject. */
  for (;;) {
    fresh();
    struct pollfd ready = {0, POLLIN | POLLHUP, 0};
    int observed = poll(&ready, 1, 2);
    if (observed < 0 && errno == EINTR) continue;
    if (observed < 0) unknown("TEST_EOF_POLL");
    if (!observed) continue;
    char byte;
    ssize_t n = recv(0, &byte, 1, MSG_PEEK | MSG_DONTWAIT);
    if (n == 0) break;
    if (n < 0 && (errno == EINTR || errno == EAGAIN)) continue;
    unknown("TEST_EOF_NOT_READY");
  }
#endif
  /* A permit never overrides an already-observed original channel seal. */
  struct pollfd before_fork = {0, POLLIN | POLLHUP, 0};
  int pending = poll(&before_fork, 1, 0);
  if (pending < 0) unknown("PREFORK_CONTROL_POLL");
  if (pending > 0) {
    char byte;
    ssize_t n = read(0, &byte, 1);
    if (n == 0) { no_fork(); return 0; }
    if (n > 0) unknown("PREFORK_CONTROL_REPLAY");
    if (errno != EAGAIN && errno != EINTR) unknown("PREFORK_CONTROL_READ");
  }
  uint64_t now = now_us();
  if (!now || now >= guard) {
    no_fork();
    return 0;
  }
#ifndef BROKER_SOURCE_COMMAND
  /* Admission/copy/audit use the existing finite guard; version execution keeps1s. */
  if (guard - now > UINT64_C(1000000)) guard = now + UINT64_C(1000000);
#endif
  pid_t root = fork();
  if (root < 0) unknown("NATIVE_FORK");
  if (root == 0) exec_time(image, output, error);
  forked = true;
#ifdef NATIVE_TIME_TEST_FORK_ACK_UNKNOWN
  unknown("SCRIPTED_FORK_ACK_UNKNOWN");
#endif
  add(root);
  if (close(output[1]) != 0 || close(error[1]) != 0) unknown("NATIVE_OUTPUT_PARENT_CLOSE");
  printf("{\"kind\":\"" BROKER_KIND "\",\"sequence\":0,\"nonce\":\"%s\",\"status\":\"STARTED\"}\n", nonce);
  fflush(stdout);
  unsigned char out[BROKER_OUTPUT_BOUND], err[BROKER_OUTPUT_BOUND];
  size_t out_size = 0, err_size = 0;
  uint64_t stop_began = 0;
  for (;;) {
#ifdef NATIVE_TIME_TEST_LATE_COMPLETION
    if (!stopped) usleep(1100000);
#endif
    discover();
    reap();
    output_read(output[0], 5, &stdout_eof, out, &out_size);
    output_read(error[0], 6, &stderr_eof, err, &err_size);
    struct pollfd control = {0, POLLIN | POLLHUP, 0};
    int polled = poll(&control, 1, 0);
    if (polled < 0 && errno != EINTR) unknown("CONTROL_POLL");
    if (polled > 0) {
      char c;
      ssize_t n = read(0, &c, 1);
      if (n == 0) stopped = true;
      else if (n > 0) unknown("CONTROL_REPLAY");
      else if (errno != EINTR && errno != EAGAIN) unknown("CONTROL_READ");
    }
    now = now_us();
    if (!now) unknown("CLOCK_FAILURE");
    if (now >= guard) stopped = true;
    if (no_children() && root_reaped && stdout_eof && stderr_eof) {
      close_child_hint();
#ifdef BROKER_SOURCE_COMMAND
      (void)scratch_file(metric, scratch_metric, false);
#ifdef BROKER_DERIVATIVE_BOUND
      (void)scratch_file(normalized_output, scratch_output, false);
#endif
      unsigned char observed[129];
      ssize_t measured;
      do { measured = pread(metric, observed, sizeof observed, 0); } while (measured < 0 && errno == EINTR);
      if (measured < 0 || measured > 128 || close(metric) != 0) unknown("METRIC_READ_CLOSE");
      if (measured) write_all(12, observed, (size_t)measured, true);
      if (close(12) != 0 || close(image) != 0 || close(time_image) != 0 || close(source_image) != 0) unknown("ORIGINAL_IMAGE_CLOSE");
#ifdef BROKER_DERIVATIVE_BOUND
      bool normalized_ok = false;
      if (!stopped && root_ok && err_size == 0) normalized_ok = forward_normalized();
      else if (close(normalized_output) != 0) unknown("NORMALIZED_FAILURE_CLOSE");
#ifdef NATIVE_NORMALIZE_TEST_OUTPUT_NO_EOF
      unknown("SCRIPTED_NORMALIZED_OUTPUT_NO_EOF");
#endif
      if (close(13) != 0) unknown("NORMALIZED_OUTPUT_CLOSE");
      bool ok = !stopped && root_ok && err_size == 0 && normalized_ok;
#else
      bool ok = !stopped && root_ok && err_size == 0;
#endif
#else
      const char prefix[] = BROKER_VERSION_PREFIX;
      bool ok = !stopped && root_ok && err_size == 0 && out_size >= sizeof prefix - 1 && memcmp(out, prefix, sizeof prefix - 1) == 0;
#endif
      uint64_t self_peak = observed_self_peak_bytes();
#ifdef NATIVE_RESOURCE_TEST_ZERO_ROOT
      root_peak_rss_bytes = 0;
#endif
      printf("{\"kind\":\"" BROKER_KIND "\",\"sequence\":0,\"nonce\":\"%s\",\"status\":\"RESOURCES\",\"selfPeakBytes\":%" PRIu64 ",\"rootPeakBytes\":%" PRIu64 ",\"rootUserCpuMicros\":%" PRIu64 ",\"rootSystemCpuMicros\":%" PRIu64 "}\n", nonce, self_peak, root_peak_rss_bytes, root_user_cpu_micros, root_system_cpu_micros);
#ifdef NATIVE_RESOURCE_TEST_DUPLICATE
      printf("{\"kind\":\"" BROKER_KIND "\",\"sequence\":0,\"nonce\":\"%s\",\"status\":\"RESOURCES\",\"selfPeakBytes\":%" PRIu64 ",\"rootPeakBytes\":%" PRIu64 ",\"rootUserCpuMicros\":%" PRIu64 ",\"rootSystemCpuMicros\":%" PRIu64 "}\n", nonce, self_peak, root_peak_rss_bytes, root_user_cpu_micros, root_system_cpu_micros);
#endif
      printf("{\"kind\":\"" BROKER_KIND "\",\"sequence\":0,\"nonce\":\"%s\",\"status\":\"COMMAND_CLOSED\",\"commandOk\":%s,\"rootCode\":%d,\"rootSignal\":%d,\"rootResult\":\"%s\",\"stdoutEof\":true,\"stderrEof\":true,\"records\":%zu}\n", nonce, ok ? "true" : "false", root_code, root_signal, root_class, count);
      fflush(stdout);
      return 0;
    }
    if (stopped) {
      if (!stop_began) stop_began = now;
      stop_original();
      if (now - stop_began > UINT64_C(750000)) unknown("ORIGINAL_DRAIN_TIMEOUT");
    }
    usleep(1000);
  }
}
