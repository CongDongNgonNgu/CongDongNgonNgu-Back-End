/* Closed normalized output command; audio branch follows captured validated source. */
#define BROKER_SOURCE_COMMAND 1
#define BROKER_DERIVATIVE_BOUND 3145728u
#define BROKER_KIND "NORMALIZE"
#define BROKER_BYTES 7081296u
#define BROKER_PROGRAM "ffmpeg"
#define BROKER_OUTPUT_BOUND 131072u
#define BROKER_SOURCE_ARGUMENTS "-hide_banner", "-nostdin", "-y", "-v", "error", "-threads", "1", "-filter_threads", "1", "-filter_complex_threads", "1", "-max_alloc", "33554432", "-xerror", "-err_detect", "explode", "-protocol_whitelist", "file,pipe", "-i", source_path, "-map", "0:v:0", "-map", "0:a:0?", "-map_metadata", "-1", "-map_metadata:s", "-1", "-map_chapters", "-1", "-metadata:s:v:0", "language=und", "-metadata:s:v:0", "handler_name=VideoHandler", "-metadata:s:a:0", "language=und", "-metadata:s:a:0", "handler_name=SoundHandler", "-c", "copy", "-bsf:v", "filter_units=remove_types=6", "-movflags", "+faststart", "-f", "mp4", output_path
#include "native-version-core.h"
