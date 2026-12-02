/* Closed thumbnail command; input is original successfully decoded normalized MP4. */
#define BROKER_SOURCE_COMMAND 1
#define BROKER_DERIVATIVE_BOUND 262144u
#define BROKER_KIND "THUMBNAIL"
#define BROKER_BYTES 7081296u
#define BROKER_PROGRAM "ffmpeg"
#define BROKER_OUTPUT_BOUND 131072u
#define BROKER_SOURCE_ARGUMENTS "-hide_banner", "-nostdin", "-y", "-v", "error", "-threads", "1", "-filter_threads", "1", "-filter_complex_threads", "1", "-max_alloc", "33554432", "-xerror", "-err_detect", "explode", "-protocol_whitelist", "file,pipe", "-i", source_path, "-map", "0:v:0", "-frames:v", "1", "-an", "-map_metadata", "-1", "-vf", "scale=w='min(320,iw)':h='min(320,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2", "-threads", "1", "-c:v", "mjpeg", "-q:v", "4", "-update", "1", "-f", "image2", output_path
#include "native-version-core.h"
