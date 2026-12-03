import type { CreationActivityCapability } from "../../gadget/sdk/client/capabilities.js";
import { CreationActivity } from "./activity.js";

export function createActivityHost(
  identity: string,
  projects: () => { id: string; name: string }[],
  navigate: (path: string) => void,
): CreationActivityCapability {
  return {
    mount(root, t, limit) {
      const activity = new CreationActivity(root, t, identity, projects, navigate, { limit });
      try {
        activity.show();
      } catch (error) {
        activity.dispose();
        throw error;
      }
      return { update: () => activity.show(), dispose: () => activity.dispose() };
    },
  };
}
