import { MediaCommandError, runMediaCommand, type MediaCommandOptions } from "../../../processes/media-command.js";
import { CreationError } from "../../contracts.js";

export async function creationVideoProcess(binary: string, args: readonly string[], options: MediaCommandOptions) {
  try {
    return await runMediaCommand(binary, args, options);
  } catch (error) {
    if (!(error instanceof MediaCommandError)) throw error;
    const failure = new CreationError("unavailable");
    if (Object.hasOwn(error, "cause")) failure.cause = error.cause;
    throw failure;
  }
}
