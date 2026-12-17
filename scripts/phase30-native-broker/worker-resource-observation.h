#ifndef PHASE30_WORKER_RESOURCE_OBSERVATION_H
#define PHASE30_WORKER_RESOURCE_OBSERVATION_H
/* Capture only the custodian's direct original child before its sole waiter.
 * Retained proc descriptors never follow a reused numeric PID. */
static int worker_status_fd = -1, worker_stat_fd = -1;
static uint64_t worker_live_peak_bytes, worker_self_peak_bytes, worker_sample_at;
static unsigned worker_sample_count;
static bool worker_resource_invalid;
static void worker_resource_capture(pid_t pid) {
  char status_path[96], stat_path[96];
  int a = snprintf(status_path, sizeof status_path, "/proc/%ld/status", (long)pid);
  int b = snprintf(stat_path, sizeof stat_path, "/proc/%ld/stat", (long)pid);
  if (a < 1 || b < 1 || (size_t)a >= sizeof status_path || (size_t)b >= sizeof stat_path) unknown("WORKER_RESOURCE_PATH");
  worker_status_fd = open(status_path, O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
  worker_stat_fd = open(stat_path, O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
  if (worker_status_fd < 0 || worker_stat_fd < 0) unknown("WORKER_RESOURCE_CAPTURE");
}
static ssize_t worker_proc_read(int fd, char *bytes, size_t size) {
  ssize_t count;
  do { count = pread(fd, bytes, size - 1, 0); } while (count < 0 && errno == EINTR);
  if (count < 0) return -1;
  if ((size_t)count == size - 1) { errno = EOVERFLOW; return -1; }
  bytes[count] = '\0'; return count;
}
static bool worker_exiting(const char *status) {
  const char *state = strstr(status, "State:");
  if (state) { state += 6; while (*state == ' ' || *state == '\t') state++; if (*state == 'Z' || *state == 'X') return true; }
  char stat[4096]; if (worker_proc_read(worker_stat_fd, stat, sizeof stat) < 1) return false;
  char *end = strrchr(stat, ')');
  if (!end || end[1] != ' ') return false;
  char *cursor = end + 2, *save = NULL, *field = strtok_r(cursor, " ", &save);
  for (unsigned i = 0; field && i < 6; i++) field = strtok_r(NULL, " ", &save);
  if (!field) return false;
  uint64_t flags; return number(field, &flags) && (flags & 4u) != 0;
}
static int worker_original_exited(void) {
  struct pollfd original = {children[0].fd, POLLIN, 0};
  int result; do { result = poll(&original, 1, 0); } while (result < 0 && errno == EINTR);
  if (result < 0 || (original.revents & (POLLERR | POLLNVAL))) return -1;
  return (original.revents & POLLIN) != 0;
}
static void worker_resource_sample(void) {
  uint64_t now = clock_us();
  if (!now) unknown("WORKER_RESOURCE_CLOCK");
  if (worker_sample_at && now - worker_sample_at < 25000u) return;
  worker_sample_at = now;
#ifdef WORKER_RESOURCE_TEST_PROC_FAILURE
  worker_resource_invalid = true; stopped = true; return;
#endif
  uint64_t self = observed_self_peak_bytes(), root = worker_live_peak_bytes;
  if (!root_reaped) {
    /* An already exited original can use its eventual exact wait usage. No
     * missing sample is recorded as zero or as process/subtree quiescence. */
    int exited = worker_original_exited();
    if (exited < 0) { worker_resource_invalid = true; stopped = true; return; }
    if (!exited) {
      char status[16384];
      ssize_t observed = worker_proc_read(worker_status_fd, status, sizeof status);
      if (observed < 1) {
        int original_error = errno;
        if (observed < 0 && original_error == ESRCH && worker_original_exited() == 1) goto observed_self;
        worker_resource_invalid = true; stopped = true; return;
      }
      const char *line = strstr(status, "\nVmHWM:"); if (line) line++;
      if (!line) { if (!worker_exiting(status) && worker_original_exited() != 1) { worker_resource_invalid = true; stopped = true; } }
      else {
        line += 6; while (*line == ' ' || *line == '\t') line++;
        uint64_t kib = 0; unsigned digits = 0;
        while (*line >= '0' && *line <= '9') {
          if (kib > (SAFE_US / 1024u - (unsigned)(*line - '0')) / 10u) { worker_resource_invalid = true; stopped = true; return; }
          kib = kib * 10u + (unsigned)(*line++ - '0'); digits++;
        }
        while (*line == ' ' || *line == '\t') line++;
        if (!digits || !kib || strncmp(line, "kB\n", 3)) { worker_resource_invalid = true; stopped = true; return; }
        if (kib * 1024u > root) root = kib * 1024u;
      }
    }
  }
observed_self:
  if (self > worker_self_peak_bytes || root > worker_live_peak_bytes) {
    worker_self_peak_bytes = self; worker_live_peak_bytes = root;
    if (++worker_sample_count > 128u) { worker_resource_invalid = true; stopped = true; return; }
#ifdef WORKER_RESOURCE_TEST_EXCESS
    worker_live_peak_bytes = UINT64_C(201326593);
#endif
    printf("{\"kind\":\"NODE_WORKER\",\"sequence\":0,\"nonce\":\"%s\",\"status\":\"WORKER_RESOURCE_SAMPLE\",\"selfPeakBytes\":%" PRIu64 ",\"rootPeakBytes\":%" PRIu64 "}\n", nonce, worker_self_peak_bytes, worker_live_peak_bytes);
    if (fflush(stdout)) unknown("WORKER_RESOURCE_SAMPLE_WRITE");
  }
  if (worker_self_peak_bytes > UINT64_C(201326592) || worker_live_peak_bytes > UINT64_C(201326592) - worker_self_peak_bytes) stopped = true;
}
static void worker_resource_finish(void) {
  if (worker_status_fd < 0 || worker_stat_fd < 0 || close(worker_status_fd) || close(worker_stat_fd)) unknown("WORKER_RESOURCE_CLOSE");
  uint64_t self = observed_self_peak_bytes();
  if (self > worker_self_peak_bytes) worker_self_peak_bytes = self;
  if (root_peak_rss_bytes > worker_live_peak_bytes) worker_live_peak_bytes = root_peak_rss_bytes;
  if (worker_resource_invalid || !worker_self_peak_bytes || !worker_live_peak_bytes ||
      worker_self_peak_bytes > UINT64_C(201326592) || worker_live_peak_bytes > UINT64_C(201326592) - worker_self_peak_bytes) stopped = true;
  printf("{\"kind\":\"NODE_WORKER\",\"sequence\":0,\"nonce\":\"%s\",\"status\":\"RESOURCES\",\"selfPeakBytes\":%" PRIu64 ",\"rootPeakBytes\":%" PRIu64 "}\n", nonce, worker_self_peak_bytes, worker_live_peak_bytes);
  if (fflush(stdout)) unknown("WORKER_RESOURCE_FINAL_WRITE");
}
#endif
