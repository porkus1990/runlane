# Notifications

Runlane reports when something waits for you (approval or question), is done or fails. The message only names the card reference and title.

## Your own notifications

Under [Settings](/settings) → "Account" → "Notifications" everyone chooses for themselves:

- **Only my cards:** cards you are the assignee of and, when nobody is assigned, runs you started. Members begin with this.
- **All my projects:** every card of the projects you have access to. The owner begins with this.
- **Off:** no push messages.

You also choose the events. Without your own choice those of the instance apply. Nothing arrives about projects you have no access to, not even a message that was already waiting.

Give a card to a person of the project with "Assigned to" on the card. This starts no run: whether and with what an agent works is decided by the agent and model of the card. The filter "My cards" shows only yours.

- **Push:** on the device choose "Enable on this device". The browser needs `https` (or `localhost`); on iPhone and iPad add Runlane to the Home Screen first. A device belongs to the account that connected it last.

## Channels of the instance

The owner sets up ntfy and email under [Settings](/settings) → "Notifications". They report all cards to one address.

- **ntfy:** enter server and topic, an access token if needed. Anyone who knows the topic of a public server can read along.
- **Email:** SMTP server, sender and recipient. Without encryption only to a mail server on the same machine.

"Send test message" checks all configured ways. The links in the messages come from `RUNLANE_PUBLIC_URL`; if the phone should open them, it must be an address the phone reaches (for example through Tailscale).

The test message triggers real deliveries. To switch off, remove your push devices under "Account" and disable the configured channels. Open decisions remain in [Approvals](/approvals).

## Language

Under [Settings](/settings) → "Notifications" the owner chooses the "Language of notifications" (German or English). It applies to all messages of the instance.

The interface follows your own language, including what Runlane says on cards and in the log of a run. Texts of people and agents stay as written; older messages and those of an older runner stay German. A new project gets its column names in the language of the person creating it; existing columns are not renamed.
