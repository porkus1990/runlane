# Notifications

In [Settings](/settings) → Notifications, choose when to receive a message. The message includes the card reference and title. Links use `WERKBANK_PUBLIC_URL`. Use a reachable address for the devices you notify.

- **Push.** Enable it on each device. Push needs HTTPS or localhost. On iPhone and iPad, add Runlane to the Home Screen first.
- **ntfy.** Configure a server, topic and token if required. Anyone who knows a topic on a public server can read its notifications.
- **Email.** Configure an SMTP server, sender and recipient. Unencrypted SMTP is limited to a mail server on the same machine.

Send test message delivers real notifications using the configured methods. To turn delivery off, deselect channels and remove push devices. Open [Approvals](/approvals) to see pending decisions without enabling notifications.
