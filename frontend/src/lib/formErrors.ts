import type { FieldValues, UseFormSetError } from "react-hook-form";

import type { ApiError } from "@/lib/api-client";

/** Maps a field-tagged API error onto the matching form field via react-hook-form's
 * `setError`, so a server-side conflict (e.g. a duplicate name, a scheduling clash) shows up
 * right under the offending input instead of only as a generic banner. Returns `true` when at
 * least one error was attached to a field — the caller should fall back to showing
 * `err.message` in an `Alert` when this returns `false` (an error with no field tag, or one
 * that doesn't match any known form field). */
export function applyFieldErrors<T extends FieldValues>(
  err: ApiError,
  setError: UseFormSetError<T>,
  knownFields: ReadonlySet<string>,
): boolean {
  const fieldErrors = err.errors.filter((e) => e.field && knownFields.has(e.field));
  for (const fieldError of fieldErrors) {
    setError(fieldError.field as never, { message: fieldError.message });
  }
  return fieldErrors.length > 0;
}

/** The full message for a banner or toast: every problem the server reported, each labelled with
 * the field it belongs to (ApiError builds this — see `fullMessage` in api-client.ts), so the person
 * can see exactly what went wrong and where, not just the first problem or a generic headline. */
export function generalErrorMessage(err: ApiError): string {
  return err.message;
}
