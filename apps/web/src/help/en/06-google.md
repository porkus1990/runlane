# Google, Gmail and Calendar

In [Settings](/settings) enable the Gmail or Google Calendar plugin and configure your own Google OAuth web application client. In Google Cloud, enable the relevant API, configure the consent screen and add the scopes shown in Runlane. Copy Runlane's exact redirect URI into the OAuth client, enter the client ID and secret, and connect your account. Testing mode requires a test user and authorization can expire after seven days. The flow is unverified with a real Google account.

For an Action card, select only the tools needed, such as `gmail.search`, `gmail.create_draft`, and `gmail.send`. Gmail sends plain text without attachments. Calendar lists and creates events using `google-calendar.list_events` and `google-calendar.create_event`. Updating, deleting and repeating events are unsupported. Reconnect after adding calendar scope.

Sending mail or inviting people has real external effects. Review the recipient, content and schedule in [Approvals](/approvals) using an approval level that requires external action review. To disable access, disable the plugin and remove the connection in Settings. Revoke authorization in Google too if you no longer want the OAuth client to retain access.
