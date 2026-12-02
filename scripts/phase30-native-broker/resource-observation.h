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
#endif
