# Google, Gmail and Calendar

In [Settings](/settings) enable the Gmail or Google Calendar plugin and configure your own Google OAuth web application client. In Google Cloud, enable the relevant API, configure the consent screen and add the scopes shown in Runlane. Copy Runlane's exact redirect URI into the OAuth client, enter the client ID and secret, and connect your account. Testing mode requires a test user and authorization can expire after seven days. The flow is unverified with a real Google account.

For an Action card, select only the tools needed, such as `gmail.search`, `gmail.create_draft`, and `gmail.send`. Gmail sends plain text without attachments.

Sending mail has real external effects. Review the recipient and content in [Approvals](/approvals). You can disable the Gmail plugin in Settings.

## Google Calendar

Reconnect after adding `calendar.events`. Use `google-calendar.list_events` to list events and `google-calendar.preview_event` to check the time, zone, duration, attendees, and conflicts when you have write access. `google-calendar.create_event` creates a standalone event after individual confirmation in [Approvals](/approvals). Google sends invitations to attendees.

To move or delete an event, obtain its current revision with `google-calendar.read_event`. `google-calendar.move_event` and `google-calendar.delete_event` require that revision and individual confirmation. You can inspect series and occurrences.

To disconnect Calendar in Runlane, disable only the Calendar plugin in Settings. Gmail continues to use the existing Google connection.
