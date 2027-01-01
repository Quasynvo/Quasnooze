/** GitHub tracker adapter (#189). Construction is offline; setup is opt-in. */
export {
  createGitHubTrackerAdapter,
  createGitHubTrackerAdapter as createGitHubAdapter,
  canonicalRemoteRepo,
  normalizeRemoteSetup,
} from "./remote.js";

export { createGitHubTrackerAdapter as default } from "./remote.js";
