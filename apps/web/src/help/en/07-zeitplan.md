# Scheduling

In the card field "Schedule" you say when a card should run.

- **In words:** for example "jeden Montag um 8", "werktags um 9:30", "morgen um 14 Uhr", "in 2 Stunden". The parser understands **German phrases only**; for English use a date or a cron expression. Runlane shows how it understood the sentence; only "Apply" saves it. Unknown words are rejected, nothing is guessed. No language model is used.
- **Once:** date and time. At that moment the card moves to the column that starts runs. The schedule is then used up.
- **Recurring:** cron expression (minute, hour, day, month, weekday), time zone and optionally an end. The card stays as a template; each occurrence creates a new card that runs.

A card with a schedule does **not** start when moved to "Umsetzung", only at its time (or by hand). "Every N minutes" only works if N divides the hour (for example 5, 15, 30), "every N hours" only if N divides the day.

## Missed occurrences

If Runlane was off at the time, it catches up on the **last** missed occurrence once (an occurrence counts as missed from 5 minutes of delay). This can be switched off in [Settings](/settings) → "Schedule"; then there is only a comment.

If automation is paused (emergency stop), the cards are still created and their runs wait.

With "Unscheduled" you remove the schedule of a card.
