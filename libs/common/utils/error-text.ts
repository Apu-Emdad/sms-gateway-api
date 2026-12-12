// text of anything caught: the Error's message (or stack), else the value as a string
export function errorText(error: unknown, withStack = false): string {
  if (!(error instanceof Error)) return String(error);
  return (withStack ? error.stack : error.message) ?? error.message;
}
