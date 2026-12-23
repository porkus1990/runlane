# Notifications

Runlane reports when something waits for you (approval or question), is done or fails. Configure it in [Settings](/settings) → "Notifications". The message only names the card reference and title.

- **Push:** on the device choose "Enable on this device". The browser needs `https` (or `localhost`); on iPhone and iPad add Runlane to the Home Screen first.
- **ntfy:** enter server and topic, an access token if needed. Anyone who knows the topic of a public server can read along.
- **Email:** SMTP server, sender and recipient. Without encryption only to a mail server on the same machine.

"Send test message" checks all configured ways. The links in the messages come from `RUNLANE_PUBLIC_URL`; if the phone should open them, it must be an address the phone reaches (for example through Tailscale).

The test message triggers real deliveries. To switch off, remove the push devices and disable the configured channels. Open decisions remain in [Approvals](/approvals).
