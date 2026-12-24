# Beth Tikvah Congregation Technology Help Desk on Google Apps Script

The whole help desk runs inside your Google Workspace. There are no servers to manage and nothing to pay for.

| Piece | Where it lives |
|---|---|
| Web app (agent console, requester portal, admin) | Apps Script web app, signed in with Google, limited to beth-tikvah.org |
| Mailbox | `helpdesk@beth-tikvah.org`, an alias on the apps account that runs the script. Mail to it is checked every minute and replies are sent from it. |
| Data | A Google Sheet named **Helpdesk Data** in the apps account's Drive (one tab per table) |
| Attachments | A Drive folder named **Helpdesk Attachments** in the same account |
| Chrome extension | `../extension`, force-installed through Google Admin |

## What it does

- **Email is the main channel.** Mail sent to helpdesk@ becomes a ticket.
  - Replies thread back into the same ticket, matched by the `In-Reply-To`/`References` headers, the `[#123]` subject tag or the Gmail thread.
  - Quoted history is stripped from replies.
  - People CC'd on a request become CCs on the ticket.
  - Auto-replies, bounces and mail loops are ignored.
  - Processed mail gets a **Helpdesk/Processed** label and is archived.
- **Keyword auto-assignment.**
  - Rules run in order and can match the subject, the description or both.
  - Keyword types: whole words, `print*` wildcards, phrases and `/regex/`, plus "unless it contains" exclusions.
  - A rule can also be limited to a defined list of requesters (e.g. clergy and office leadership). It can match everything they send, or only certain keywords.
  - A matching rule can set the team, agent, priority, category, tags and **custom SLA hours** that override the priority's targets.
  - Teams hand out tickets **round robin** or to the **least loaded** agent, and skip agents marked away.
  - A **live rule tester** shows which rules a sample subject would match.
- **Tickets.**
  - Fields: statuses, priorities, categories, tags, teams, assignee and CCs.
  - Agents send public replies, which are emailed out, and **internal notes**.
  - Also: canned responses, attachments in both directions, merging, bulk edits and an activity history.
- **SLA.**
  - First-response and resolution targets per priority (Settings).
  - Custom targets for specific people through a rule's requester list (Assignment rules).
  - Overdue tickets are flagged and get one reminder email.
- **Automation.** An acknowledgement email goes out with the ticket number. Resolved tickets reopen when the requester replies and close automatically after N days.
- **Portal.** Staff see their own tickets, open new ones and reply.
- **Agent dashboard.** Workload tiles, a 14-day trend and load per team and per agent.
- **Admin.** Rules, teams, users and roles, categories, canned responses, settings and a mail log.

## Set it up (about 20 minutes)

The script can run in either of two places:
- **A shared apps account** that hosts your organization's Apps Script projects. This is what Beth Tikvah uses. helpdesk@ is an **alias** of that account, and the steps below say "the apps account".
- **The helpdesk@ mailbox itself**, if it's a regular user account. Sign in as helpdesk@ wherever the steps say "the apps account", and set `HELPDESK_ADDRESS` in `Code.js` to `''`.

You also need a Google Workspace admin for the alias and the Chrome extension.

### 0. Let the apps account receive and send as helpdesk@ (shared account only)

1. **Receive.** In **Google Admin → Directory → Users**, open the apps account and choose **User information → Alternate email addresses (email aliases)**. Add `helpdesk`, and remove it from any other user or group first.
   - Mail to helpdesk@ then lands in the apps account's inbox.
   - Forwarding from a separate helpdesk@ mailbox works too.
2. **Send.** Signed in to Gmail as the apps account, go to **Settings → See all settings → Accounts → Send mail as → Add another email address**.
   - Enter `Beth Tikvah Congregation Technology Help Desk` and `helpdesk@beth-tikvah.org`, and keep **Treat as an alias** ticked.
   - Workspace aliases are usually verified right away. If Gmail sends a confirmation email, it arrives in the same inbox.
3. After setup, **Settings** in the help desk shows a ✓ when the apps account can send as helpdesk@.

**Sharing the account with other apps:**
- The help desk only picks up mail addressed to helpdesk@ in the To, Cc or Delivered-To headers. It never reads, labels or archives another app's mail.
- It only sends as helpdesk@.
- See "Sharing the apps account" below for the few things to check in the other apps.

### 1. Create the Apps Script project

1. In a private/incognito window, sign in to Google as **the apps account**.
2. Go to https://script.google.com and click **New project**. Rename it **Help Desk**.
3. Add the code. Use either method:
   - **With clasp (recommended, makes updates one command).** On your computer, with Node.js installed:
     ```bash
     npm install -g @google/clasp
     clasp login                    # sign in as the apps account
     cd apps-script
     cp .clasp.json.example .clasp.json
     # paste the Script ID from Project Settings (gear icon) into .clasp.json
     clasp push                     # answer "yes" to overwrite the manifest
     ```
     If clasp says the Apps Script API is off, turn it on at https://script.google.com/home/usersettings, then run `clasp push` again.
   - **By copy and paste.** In the editor, create one file per file in `src/`, using the same names:
     - Script files: `Api`, `Code`, `Config`, `Db`, `Inbound`, `Mail`, `Notify`, `Rules`, `Services`.
     - HTML files: `App`, `Index`, `Styles`.
     - Delete the default `Code.gs` content first, and paste each file's full contents.
     - For the manifest, open **Project Settings**, tick **Show "appsscript.json" manifest file in editor**, then replace `appsscript.json` with the one from `src/`.
4. Check that **Services** in the left sidebar lists **Gmail API**. The manifest adds it; if it's missing, click **+** and add Gmail API v1.

### 2. Run setup

1. In the editor, choose the **Code.gs** file, pick **setup** in the function dropdown and click **Run**.
2. Approve the permissions when asked (Gmail, Sheets, Drive, triggers). On the "Google hasn't verified this app" screen, click **Advanced**, then **Go to Help Desk**. It's your own script.
3. The execution log prints the link to the **Helpdesk Data** spreadsheet.

Setup does the following:
- Creates the spreadsheet and the attachments folder.
- Creates the Gmail labels.
- Adds sample categories, an **IT Support** team, six starter rules and two canned responses.
- Makes `max.thalhammer@beth-tikvah.org` an admin. To add more always-admins, edit `SETUP_ADMINS` at the top of `Code.js`, or use the Settings page later.
- Starts two triggers: check mail every minute, and maintenance every hour.

You can run `setup()` again at any time. It only adds what's missing.

### 3. Deploy the web app

1. Click **Deploy → New deployment**. Under the gear, choose **Web app**.
2. Fill in the deployment:
   - **Description:** `Help desk`
   - **Execute as:** **Me** (the apps account)
   - **Who has access:** **Anyone within Beth Tikvah Congregation**
3. Click **Deploy** and copy the **Web app URL**. It looks like `https://script.google.com/a/macros/beth-tikvah.org/s/AKfy…/exec`.

This URL is the help desk. Bookmark it, and put it on your intranet or Google Sites.

### 4. First sign-in and team setup

1. Open the web app URL as **max.thalhammer@beth-tikvah.org**. You'll land on the agent dashboard with the admin menu.
2. Go to **Teams → IT Support → Edit** and list the agents' emails, one per line. They become agents automatically.
3. Review **Assignment rules**. Type a sample subject in **Try it** to see what would happen.
4. Under **Settings**:
   - Check the SLA hours and auto-close days.
   - Optionally set **Only accept new email tickets from these domains** to `beth-tikvah.org`.
5. Send a test email to helpdesk@beth-tikvah.org from your own account. Within a minute it shows up as ticket #1, and you get the acknowledgement email from helpdesk@.

Setup records today's date under **Settings → Ignore mail received before**. Older mail to helpdesk@ isn't turned into tickets. Change the date if you want to import some recent requests.

### 5. Chrome extension for everyone

The extension lets staff open a ticket from any page, attach the page URL and a screenshot, and see their tickets. It uses the browser's existing Google sign-in, so there are no OAuth apps to register.

1. Package it from the repository root:
   ```bash
   npm run package:extension          # creates extension/dist/helpdesk-extension-2.1.0.zip
   ```
2. Publish it privately:
   - Go to the Chrome Web Store developer dashboard at https://chrome.google.com/webstore/devconsole. A one-time $5 registration applies.
   - Upload the zip and set **Visibility: Private**, available to beth-tikvah.org only.
   - Private listings for your own domain usually publish quickly.
3. In **Google Admin → Devices → Chrome → Apps & extensions → Users & browsers**, choose the organizational unit. Then:
   - Click **+ → Add Chrome app or extension by ID** and paste the extension ID from the dashboard.
   - Set **Installation policy:** Force install (optionally **+ pin to toolbar**).
   - Under **Policy for extensions**, paste the following, using your web app URL:
     ```json
     { "webAppUrl": { "Value": "https://script.google.com/a/macros/beth-tikvah.org/s/AKfy…/exec" } }
     ```
4. Users who are signed in to Chrome or Gmail with their beth-tikvah.org account can use it right away. Anyone who isn't gets a button that opens the help desk so they can sign in.

To try the extension before publishing:
- Open `chrome://extensions`, turn on **Developer mode** and click **Load unpacked**, then pick the `extension` folder.
- Open its **Options** and paste the web app URL.

## Updating

After changing the code:

```bash
cd apps-script && clasp push
```

Then in the editor go to **Deploy → Manage deployments**, click ✏️ on your deployment, set **Version: New version** and click **Deploy**. The URL stays the same. Without this step, users keep running the previous version. Triggers always run the latest code.

## Sharing the apps account

Several Apps Script projects can safely share one account, each with its own alias. They don't share code, data, locks or settings. Things to check:

- **Other apps' Gmail searches.**
  - If another app processes the *whole* inbox, for example `in:inbox` or `is:unread` with no address filter, it would also see help desk mail. It might reply to it, or delete it before the help desk picks it up.
  - Make sure each app searches for its own address, e.g. `to:otherapp@beth-tikvah.org`.
  - Archiving or marking help desk mail as read is fine; the help desk doesn't depend on either.
- **Mail sent to both aliases.** The help desk archives and marks read what it processes. If an app relies on `in:inbox` or `is:unread`, turn off **Settings → Archive processed mail** so a message sent to both addresses stays in the inbox.
- **Mail from the other app to helpdesk@.** It becomes a ticket unless it's marked as automated. That may be what you want, for alerts. Mail from the apps account's own address is always ignored.
- **Shared daily limits.** These are per account, not per app:
  - About 2,000 emails a day.
  - 6 hours of trigger run time a day. The help desk's every-minute check uses roughly an hour.

  For a congregation this leaves plenty of room. If another app is heavy, keep an eye on **Executions** in the Apps Script dashboard.

## Day-to-day notes

- **Data.** The Helpdesk Data sheet is the database.
  - Don't share it beyond the help desk account. Requesters only see their own tickets through the app.
  - You can read it and filter it, and fix a typo in a cell. Don't reorder or delete columns, and don't sort the sheet in place.
- **Agents can reply by email.** An agent's reply to an `[Agent]` notification is posted to the ticket as a **public reply** and goes to the requester. Use the web app for internal notes.
- **Mail check.** Mail is checked every minute, and **Mail log → Check mail now** runs a check right away. Messages that fail get a **Helpdesk/Failed** label and an error entry in the log.
- **Pausing.** To stop mail processing temporarily, run `pauseMailProcessing()`. Run `setup()` to start it again.
- **Limits.** These are generous for a congregation office. If the help desk ever outgrows them, the data can move to a real database.
  - Google Workspace accounts can send about 2,000 emails a day.
  - Triggers get 6 hours of run time a day; checking mail every minute uses around an hour.
  - Google Sheets stays fast to tens of thousands of tickets.
- **Custom address.** Apps Script web apps always live on `script.google.com`. To give people `helpdesk.beth-tikvah.org`, point that name at a Google Sites page that links to the app, or set up a redirect at your DNS provider. Then put the friendly URL in **Settings → Link used in emails**.

## Development

The server code is plain JavaScript in `src/`.
- Files share one global scope, as Apps Script requires.
- Logic lives in namespace objects so the browser can't call it directly. Only the top-level functions in `Code.js` are reachable: `apiCall`, `doGet`, `doPost` and the trigger handlers. `apiCall` checks the caller's role on every call.

```bash
cd apps-script
npm test                     # unit + end-to-end tests against in-memory fakes of Sheets, Gmail, Drive…
node test/dev-server.mjs     # preview the UI at http://localhost:8787/?as=someone@beth-tikvah.org
```

The preview server seeds sample tickets. The `as` parameter picks who you are. `max.thalhammer@beth-tikvah.org` is an admin, `rachel.cohen@beth-tikvah.org` is an agent, and any other address is a requester.
