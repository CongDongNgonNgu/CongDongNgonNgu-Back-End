/* Closed source check. Exact GNUtime/native/source descriptors only. */
#define BROKER_SOURCE_COMMAND 1
#define BROKER_KIND "SOURCE_PROBE"
#define BROKER_BYTES 6868128u
#define BROKER_PROGRAM "ffprobe"
#define BROKER_OUTPUT_BOUND 131072u
#define BROKER_SOURCE_ARGUMENTS "-v", "error", "-protocol_whitelist", "file,pipe", "-threads", "1", "-max_alloc", "33554432", "-show_streams", "-show_format", "-show_chapters", "-of", "json", source_path
#include "native-version-core.h"
