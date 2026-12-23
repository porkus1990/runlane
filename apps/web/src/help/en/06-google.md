# Google and Gmail

The Gmail plugin (search, create a draft, send) needs your **own** OAuth client at Google. The flow has not been tried with a real Google account yet.

1. In [Settings](/settings) → "Plugins", check and enable the Gmail plugin.
2. On console.cloud.google.com create a project and enable the **Gmail API** under "APIs & Services → Library".
3. Under "Google Auth Platform" set up the consent screen (audience "External") and add under "Data access" the scopes Runlane shows under "Google": `gmail.readonly`, `gmail.compose`, `gmail.send`.
4. Under "Clients" create an OAuth client of type **"Web application"**. Enter exactly the address from Runlane as "Authorized redirect URI" (Settings → "Google", ends with `/api/google/callback`).
5. Enter client ID and client secret in Runlane and "Connect". Tick all permissions.

## Having a mail written

Create an "Action" card, enter for example `gmail.search, gmail.create_draft, gmail.send` under "Tools" and move it to "Umsetzung". A separate "email" card type cannot be selected yet.

## Please note

- The redirect URL comes from `RUNLANE_PUBLIC_URL`. Google allows `https` and `http://localhost`, but no IP addresses.
- If the app is in "Testing" at Google, add your account as a test user; the sign-in then expires after 7 days. "Publish app" avoids this, and Google then warns about an "unverified app".
- Runlane stores only client secret and refresh token, encrypted.
- Only plain text mails without attachments are sent. Before sending comes the [approval](/help/freigaben) with a preview.

## Google Calendar

Additionally enable the **Google Calendar API**, add `calendar.events`, enable the Calendar plugin and connect Google in [Settings](/settings) again. Select the needed tools on the Action card. `google-calendar.list_events` lists events. `google-calendar.preview_event` shows time, time zone, duration, attendees and, with write access, conflicts. `google-calendar.create_event` creates a single event after [individual confirmation](/help/freigaben). Google sends invitations to the attendees.

To move or delete, first get the current revision with `google-calendar.read_event`. `google-calendar.move_event` and `google-calendar.delete_event` require this revision and an individual confirmation. For series and single occurrences you can view the event data.

To disconnect the calendar in Runlane, switch off only the Calendar plugin in Settings. Gmail keeps using the existing Google connection.
