/* Closed source check. Exact GNUtime/native/source descriptors only. */
#define BROKER_SOURCE_COMMAND 1
#define BROKER_KIND "SOURCE_DECODE"
#define BROKER_BYTES 7081296u
#define BROKER_PROGRAM "ffmpeg"
#define BROKER_OUTPUT_BOUND 131072u
#define BROKER_SOURCE_ARGUMENTS "-hide_banner", "-nostdin", "-y", "-v", "error", "-threads", "1", "-filter_threads", "1", "-filter_complex_threads", "1", "-max_alloc", "33554432", "-xerror", "-err_detect", "explode", "-protocol_whitelist", "file,pipe", "-i", source_path, "-map", "0:v:0", "-map", "0:a:0?", "-sn", "-dn", "-threads", "1", "-f", "null", "-"
#include "native-version-core.h"
