# Automation and states

If the [task automation](/help/start) of a project is on, or you chose “Assign to agent” for a card, the card has exactly **one state**. It reads the same on the tile, in the card, under “Needs you” and with the agents. At the bottom of the card one button stands out: that is the next step.

## The states

| State | What is going on | Your main button |
| --- | --- | --- |
| Running | An agent is working. | View run |
| Waiting for a free place | It starts by itself. | – |
| Waiting for the limit | The usage limit is reached. Work goes on by itself afterwards. | – |
| Paused, Scheduled, Waiting for a card | Held back on purpose. | – |
| Being checked | Review and checks are running. | – |
| Ready to merge | Finished, only the merge is missing. | Merge |
| A question for you, Approval needed | The agent waits for you. | Answer or Decide |
| Your turn | Only a person can go on. The sentence says what is missing. | Done |
| Done | Nothing left to do. | – |

Only “Ready to merge”, “A question for you”, “Approval needed” and “Your turn” count as “Needs you”.

## What the automation does by itself

- It starts cards as soon as there is a free place. Work already begun comes before new cards.
- It reworks when the review has serious findings, tests or checks fail or there are conflicts, at most twice.
- It goes on after a usage limit, a restart or a run that broke off.
- It answers a question of the agent once by itself (“decide yourself”) before it asks you.

## Merging by itself

With the project rule “Merge by itself once the agent's tests are green” Runlane merges and completes the card. Without a reviewed result or without tests Runlane never merges by itself: the card then shows “Ready to merge”.

## When it stops

It stops when a person is needed: an account, money, legal matters, a device, deleting, effects outside, or your merge. It also stops after ten automatic runs without any action of yours.

## What the buttons do

- **Done:** The order is finished and the card goes to “Done”. If an agent is still working or the pull request is open, Runlane asks first. An open pull request stays open. The same applies when you drag the card to “Done”.
- **Let the agent go on:** One more run on the same branch. You can add a note. This confirms that you checked what commands of earlier runs may have done outside.
- **Answer, Decide:** The run goes on with your answer.
- **Let the agent decide:** The agent chooses by itself.
- **Merge:** Checks target and checks and asks once.
- **Stop, Cancel:** The card then shows “Your turn”.
- **Carried out, Not carried out:** For an unclear action outside, such as a mail: you say what really happened.

If you drag a card to “Ready” or “In progress”, the agent goes on. If you drag it to “Waiting for you” or “Ideas”, it is put aside. “Review” only changes the view.
