/** Removes trailing slashes in linear time (a regular expression backtracks on long runs of `/`). */
export function trimTrailingSlashes(text: string): string {
  let end = text.length;
  while (end > 0 && text[end - 1] === '/') end -= 1;
  return text.slice(0, end);
}
