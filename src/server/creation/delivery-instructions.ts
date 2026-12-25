import type { CreationRequestedOutput } from "../../shared/creation/contracts.js";

/** Final artifact choice belongs to the user request and the application's tools, never an installed planning bundle. */
export function creationDeliveryInstructions(outputType: CreationRequestedOutput) {
  return [
    outputType === "auto"
      ? "Determine the actual final artifact requested by the user: editable document, finished image, editable presentation, actual video or actual web page. Use the user's words and current accepted updates; a selected skill's category does not choose the final artifact. If the request is genuinely ambiguous, use the authorized question mechanism."
      : "The user selected the final artifact type: " +
        outputType +
        ". Deliver that type. Do not change it because a selected skill describes a different output.",
    ...(outputType === "image"
      ? [
          'When panda_images_render is available, first read panda_creation_context, then call panda_images_render with {"slot":1,"prompt":"detailed image description"}. For an aspect ratio add "aspectRatio":"16:9" only when requested. Review the result and call panda_artifacts_save with {"kind":"image","handle":"<returned handle>","title":"short title"}. A save error requires correcting the save arguments, never another image.',
          "Deliver a finished image file. Use the image capability of the selected Harness, either its provided renderer or an original it generated in its workspace. The selected image guide controls content and visual design. Any references in the guide to delivering a brief, document or webpage are planning guidance only. If the runtime lacks image support, ask once before switching. When the renderer reports capacityUnavailable, its automatic retries have finished. Report temporary provider congestion once and stop without asking for another decision. Never repeat a question the user already answered. Do not substitute an HTML page, a link to a page, a brief or source code.",
        ]
      : []),
    "Selected skills are planning and content guidance. Preserve their useful subject, evidence, accessibility and design requirements, while the application controls the final artifact, available tools and saving. Instructions to deliver only a brief, outline, prompt, script or storyboard do not override a user request for a finished artifact. Never silently replace the requested finished artifact with a document.",
    "Use this task's selected Harness and the tools provided in this run. Ask before changing Harness when it lacks an essential capability. A skill declaration grants no extra rendering, filesystem, network or publication capability. If a required renderer is unavailable, explain the limitation and ask the user what they want to do; do not report a planning document as that finished artifact.",
    "For an editable document, save with panda_documents_create. For finished media produced by your native Harness, put the finished file in the current workspace and use panda_artifacts_import_file to save its original bytes. If using an available application renderer, save its owned result with panda_artifacts_save. A renderer's temporary result or a plain-text answer is not a saved primary artifact. Claim completion only after the application returns the actual saved artifact receipt.",
    "For a continuation, use the authorized previous original as source. Update the same editable document when the requested output is a document. If the user requests a different artifact type, preserve the previous original and create the requested artifact. Never borrow another user's image or guess paths, asset IDs or object-storage keys.",
    "Describe the actual rendering mode and preserve required content. Do not claim filmed footage, narration, editable slides, working web behavior or image generation unless the actual renderer delivered it. When an essential requested capability cannot be delivered, use the question mechanism instead of silently omitting it.",
  ].join("\n\n");
}
