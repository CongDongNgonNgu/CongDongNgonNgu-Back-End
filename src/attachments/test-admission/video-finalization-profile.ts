import {
  ControlledVideoProcessor,
  isControlledVideoProcessor,
} from "../video-processing/controlled-video-processor";
import type { PinnedDeclarations } from "./pinned-declarations";
import type { LoweredRequestPlan } from "./request-plan-lowering";
import {
  resolveMediaFinalizationData,
  type MediaFinalizationProfile,
  type ResolvedMediaFinalizationData,
} from "./media-finalization-profile";
export interface VideoFinalizationProfile extends MediaFinalizationProfile<"VIDEO"> {}
export interface ResolvedVideoFinalizationProfiles extends ResolvedMediaFinalizationData<"VIDEO"> {
  readonly processor: ControlledVideoProcessor;
}
/** Closed data correlation only; the real processor retains execution/resource authority. */
export function resolveVideoFinalizationProfiles(
  declarations: PinnedDeclarations,
  lowered: LoweredRequestPlan,
  processor: ControlledVideoProcessor,
): ResolvedVideoFinalizationProfiles {
  try {
    if (
      !(processor instanceof ControlledVideoProcessor) ||
      !isControlledVideoProcessor(processor)
    )
      throw Error();
    return Object.freeze({
      ...resolveMediaFinalizationData(declarations, lowered, "VIDEO"),
      processor,
    });
  } catch {
    throw Error("TEST_ADMISSION_VIDEO_PROFILE");
  }
}
