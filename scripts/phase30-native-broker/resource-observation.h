#ifndef PHASE30_RESOURCE_OBSERVATION_H
#define PHASE30_RESOURCE_OBSERVATION_H
/* Original direct-child wait usage and SELF only; never a GNUtime native PID scan. */
#include <sys/resource.h>
static uint64_t resource_bytes(long kib) {
  if (kib < 0 || (uint64_t)kib > UINT64_C(9007199254740991) / 1024u) unknown("RESOURCE_RANGE");
  return (uint64_t)kib * 1024u;
}
static uint64_t observed_self_peak_bytes(void) {
  struct rusage usage;
  memset(&usage, 0, sizeof usage);
  if (getrusage(RUSAGE_SELF, &usage) != 0) unknown("RESOURCE_SELF");
  return resource_bytes(usage.ru_maxrss);
}
static uint64_t root_peak_rss_bytes;
#ifdef PHASE30_ROOT_CPU_OBSERVATION
/* Linux waitid returns root usage including descendants already reaped by it. */
static uint64_t root_user_cpu_micros, root_system_cpu_micros;
static uint64_t resource_cpu_micros(struct timeval value) {
  const uint64_t maximum = UINT64_C(9007199254740991);
  if (value.tv_sec < 0 || value.tv_usec < 0 || value.tv_usec >= 1000000 ||
      (uint64_t)value.tv_sec > maximum / UINT64_C(1000000)) unknown("RESOURCE_CPU_RANGE");
  uint64_t micros = (uint64_t)value.tv_sec * UINT64_C(1000000) + (uint64_t)value.tv_usec;
  if (micros > maximum) unknown("RESOURCE_CPU_RANGE");
  return micros;
}
static void capture_root_cpu_usage(const struct rusage *usage) {
  root_user_cpu_micros = resource_cpu_micros(usage->ru_utime);
  root_system_cpu_micros = resource_cpu_micros(usage->ru_stime);
  if (root_user_cpu_micros > UINT64_C(9007199254740991) - root_system_cpu_micros) unknown("RESOURCE_CPU_RANGE");
}
#endif
#endif
