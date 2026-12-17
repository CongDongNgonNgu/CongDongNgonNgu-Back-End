/* Closed pure conversion fixture; no native command or kernel-usage claim. */
#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
_Noreturn static void unknown(const char *reason) { fputs(reason, stderr); exit(77); }
#define PHASE30_ROOT_CPU_OBSERVATION 1
#include "resource-observation.h"
int main(int argc, char **argv) {
  (void)observed_self_peak_bytes; (void)root_peak_rss_bytes;
  if (argc != 2) return 2;
  struct rusage usage;
  memset(&usage, 0, sizeof usage);
  if (strcmp(argv[1], "valid") == 0) {
    capture_root_cpu_usage(&usage);
    if (root_user_cpu_micros || root_system_cpu_micros) return 3;
    usage.ru_utime.tv_sec = 2; usage.ru_utime.tv_usec = 999999;
    usage.ru_stime.tv_usec = 123;
    capture_root_cpu_usage(&usage);
    if (root_user_cpu_micros != UINT64_C(2999999) || root_system_cpu_micros != 123u) return 3;
    usage.ru_utime.tv_sec = 9007199254; usage.ru_utime.tv_usec = 740991; usage.ru_stime.tv_usec = 0;
    capture_root_cpu_usage(&usage);
    return root_user_cpu_micros == UINT64_C(9007199254740991) ? 0 : 3;
  }
  if (strcmp(argv[1], "negative-seconds") == 0) usage.ru_utime.tv_sec = -1;
  else if (strcmp(argv[1], "negative-microseconds") == 0) usage.ru_stime.tv_usec = -1;
  else if (strcmp(argv[1], "invalid-microseconds") == 0) usage.ru_utime.tv_usec = 1000000;
  else if (strcmp(argv[1], "seconds-overflow") == 0) usage.ru_utime.tv_sec = 9007199255;
  else if (strcmp(argv[1], "conversion-overflow") == 0) { usage.ru_utime.tv_sec = 9007199254; usage.ru_utime.tv_usec = 740992; }
  else if (strcmp(argv[1], "sum-overflow") == 0) { usage.ru_utime.tv_sec = 9007199254; usage.ru_utime.tv_usec = 740991; usage.ru_stime.tv_usec = 1; }
  else return 2;
  capture_root_cpu_usage(&usage);
  return 4;
}
