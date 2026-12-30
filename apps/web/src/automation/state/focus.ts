/** "Answer" on a tile opens the card; the card then puts the cursor into the answer field. */
let wanted: string | null = null;

export const wantAnswer = (ref: string) => void (wanted = ref);

export function takeAnswerWish(ref: string): boolean {
  if (wanted !== ref) return false;
  wanted = null;
  return true;
}

export function focusAnswer() {
  requestAnimationFrame(() => document.getElementById('card-message')?.focus());
}
