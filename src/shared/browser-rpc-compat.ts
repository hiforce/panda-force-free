// A tab can remain open across a deployment; accept both generations of hints.
export const BROWSER_STEERING_RECEIPT = "host/thread/steer-receipt";

export function splitBrowserRpcParams(input: Record<string, unknown> | null = {}) {
  const { pandaProjectless, pandaPrepareInput, pandaProjectId, webuiProjectless, webuiPrepareInput, ...params } =
    input || {};
  return {
    params,
    flags: {
      pandaProjectless: pandaProjectless === undefined ? webuiProjectless : pandaProjectless,
      pandaPrepareInput: pandaPrepareInput === undefined ? webuiPrepareInput : pandaPrepareInput,
      ...(pandaProjectId === undefined ? {} : { pandaProjectId }),
    },
  };
}
