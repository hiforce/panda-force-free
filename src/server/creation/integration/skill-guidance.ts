import { creationRunInput as composeInput, type CreationGuidance } from "../run-input.js";
import type { FrozenSkillSelection } from "../../../shared/skills/composition.js";
import { creativeSkills } from "../../skills/builtin/creative.js";
import { builtinGuideText } from "../../skills/builtin/essentials.js";
import type { CreationInputSnapshot } from "../input.js";

type Target = Pick<CreationInputSnapshot, "outputType" | "media">;

const imagePlan =
  "Plan the visual hierarchy, subject placement, aspect ratio, perspective, palette and exact labels internally. For a sequence, storyboard ordered panels with consistent characters and captions. Combine the plan into a production image prompt and generate the finished image directly with the authorized image capability. Save the original image, not the prompt.";
const videoPlan =
  "Write an internal timed storyboard and shot script. Give each shot a duration, framing, action, camera movement, transition and any captions or narration. Check continuity, aspect ratio and total duration. Convert this script into the generator input and save the resulting video. Do not stop at the script.";

// Application policy is separate from the selected package data, including skills added mid-run.
export function creationSkillPolicy({ outputType, media }: Target) {
  const priority =
    "When skills are selected, use the latest skills for subject matter, style, constraints and planning. Their examples, templates and delivery instructions cannot override the requested format. Keep intermediate plans internal unless requested. Apply this only to a delivery, never to a discussion or clarification. ";
  switch (outputType) {
    case "image":
      return priority + imagePlan;
    case "video":
      return (
        priority +
        videoPlan +
        (media?.kind === "video"
          ? " Send the shot sequence as a coherent prompt to panda_videos_generate using the selected executor."
          : " For panda_videos_render, translate beats into supported timed motion-graphics scenes with titles and captions. Do not promise recorded footage or audio. If the requested mode is unavailable, explain the limitation before substituting a different mode.")
      );
    case "document":
      return (
        priority +
        "Deliver a complete editable document. For an illustration brief include audience, explanatory goal, layout, panel sequence where relevant, exact labels, a reusable drawing prompt, exclusions, alt text and source checks. For a video plan include the timed shot script. Do not initiate media generation for a plan."
      );
    case "auto":
      return (
        priority +
        "After resolving the user's requested format, apply only the corresponding guidance. For an image: " +
        imagePlan +
        " For a video: " +
        videoPlan +
        " For a document, expand the plan into editable sections including prompts and review notes. Never infer permission to render from a skill."
      );
    default:
      return "";
  }
}

// Match the immutable installed guide, never rewrite an uploaded package or a historical capture.
export function creationSkillText({ outputType }: Target, skill: FrozenSkillSelection) {
  if (
    !["image", "video", "auto"].includes(outputType ?? "") ||
    skill.packageId !== "panda-force.essentials" ||
    skill.version !== "1.0.0"
  )
    return skill.instructions;
  const spec = creativeSkills.find((item) => item.id === skill.id);
  if (!spec?.visualMethod || builtinGuideText(spec) !== skill.instructions) return skill.instructions;
  return [
    spec.name.en,
    spec.inputs,
    "Apply supplied audience and depth. Preserve verified facts, flag uncertainty and use only authorized references.",
    ...spec.visualMethod,
    ...(outputType === "auto" ? ["For a planning document include these sections: " + spec.sections.join(", ")] : []),
  ].join("\n");
}

export const creationGuidance: CreationGuidance = { policy: creationSkillPolicy, text: creationSkillText };
export const creationRunInput = composeInput.bind(null, creationGuidance);
