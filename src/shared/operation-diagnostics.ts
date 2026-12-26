import { reportDiagnostic as reportFailure } from "./diagnostics.js";
export { reportFailure };
export function recover<T = undefined>(operation: string, fallback?: T) {
  return (error: unknown) => {
    reportFailure(operation, error);
    return fallback as T;
  };
}
