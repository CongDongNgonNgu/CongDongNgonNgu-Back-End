import { resolve } from "node:path";
import { ControlledVideoProcessor } from "../../src/attachments/video-processing/controlled-video-processor";
import { WHOLE_VIDEO_WORKER_GRAPH } from "../../src/attachments/video-processing/controlled-video-worker-custody";
import type { WholeVideoJobStartup } from "../../src/attachments/video-processing/whole-video-job";
/** Genuine private processor identity, cold synthetic startup pins; never Linux/runtime evidence. */
export function createColdVideoProcessor() {
  const pin="a".repeat(64);
  return new ControlledVideoProcessor({worker:{workerRoot:resolve("/owned/compiled"),brokerDirectory:resolve("/owned/brokers"),temporaryRoot:resolve("/owned/temp"),nodeSha256:pin,workerSha256:pin,brokerSha256:pin,
    graphSha256:Object.fromEntries(WHOLE_VIDEO_WORKER_GRAPH.map(name=>[name,pin]))},native:{processorsDirectory:resolve("/owned/processors"),brokerDirectory:resolve("/owned/brokers"),
      ...Object.fromEntries(["timeBrokerSha256","ffmpegVersionBrokerSha256","ffprobeVersionBrokerSha256","sourceProbeBrokerSha256","sourceDecodeBrokerSha256","normalizeBrokerSha256","normalizeAudioBrokerSha256","outputProbeBrokerSha256","outputDecodeBrokerSha256","thumbnailBrokerSha256","thumbnailDecodeBrokerSha256"].map(name=>[name,pin]))}} as WholeVideoJobStartup);
}
