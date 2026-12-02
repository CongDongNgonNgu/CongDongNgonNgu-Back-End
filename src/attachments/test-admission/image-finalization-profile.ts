import { ImageProcessor } from "../processing/image-processor";
import type { PinnedDeclarations } from "./pinned-declarations";
import type { LoweredRequestPlan } from "./request-plan-lowering";
import {
  resolveMediaFinalizationData,
  type MediaFinalizationArtifactProfile,
  type MediaFinalizationProfile,
  type ResolvedMediaFinalizationData,
} from "./media-finalization-profile";
export interface ImageFinalizationArtifactProfile extends MediaFinalizationArtifactProfile {}
export interface ImageFinalizationProfile extends MediaFinalizationProfile<"IMAGE"> {}
export interface ResolvedImageFinalizationProfiles extends ResolvedMediaFinalizationData<"IMAGE"> {
  readonly processor: ImageProcessor;
}
/** Preserve the existing genuine ImageProcessor boundary and public error contract. */
export function resolveImageFinalizationProfiles(
  declarations: PinnedDeclarations,
  lowered: LoweredRequestPlan,
  processor: ImageProcessor,
): ResolvedImageFinalizationProfiles {
  try {
    if (!(processor instanceof ImageProcessor)) throw Error();
    return Object.freeze({
      ...resolveMediaFinalizationData(declarations, lowered, "IMAGE"),
      processor,
    });
  } catch {
    throw Error("TEST_ADMISSION_IMAGE_PROFILE");
  }
}
