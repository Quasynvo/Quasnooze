/** GitLab tracker adapter (#189). Construction is offline; setup is opt-in. */
export {
  createGitLabTrackerAdapter,
  createGitLabTrackerAdapter as createGitLabAdapter,
  canonicalRemoteRepo,
  normalizeRemoteSetup,
} from "./remote.js";

export { createGitLabTrackerAdapter as default } from "./remote.js";
