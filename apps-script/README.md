# Beth Tikvah Congregation Technology Help Desk on Google Apps Script

The whole help desk runs inside your Google Workspace. There are no servers to manage and nothing to pay for.

| Piece | Where it lives |
|---|---|
| Web app (agent console, requester portal, admin) | Apps Script web app, signed in with Google, limited to beth-tikvah.org |
| Mailbox | `helpdesk@beth-tikvah.org`. The script runs in this account, checks its inbox every minute and sends replies from it. |
| Data | A Google Sheet named **Helpdesk Data** in the helpdesk account's Drive (one tab per table) |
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

The script runs in the **helpdesk@beth-tikvah.org** account. That account owns the code, the data spreadsheet and the triggers, reads its own inbox and sends replies as itself. You only sign in as helpdesk@ for steps 1–3. After that, owners manage everything from their own accounts (see **Owners** below).

You also need a Google Workspace admin for the Chrome extension.

### 1. Create the Apps Script project

1. In a private/incognito window, sign in to Google as **helpdesk@beth-tikvah.org**.
2. Go to https://script.google.com and click **New project**. Rename it **Help Desk**.
3. Add the code. Use either method:
   - **With clasp (recommended, makes updates one command).** On your computer, with Node.js installed:
     ```bash
     npm install -g @google/clasp
     clasp login                    # sign in as helpdesk@beth-tikvah.org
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
   - **Execute as:** **Me** (helpdesk@beth-tikvah.org)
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

## Owners: manage it without the helpdesk login

Owners are top-level admins. `max.thalhammer@beth-tikvah.org` is set in `SETUP_OWNERS` at the top of `Code.js` and is always an owner. Owners see **System (owners)** in the sidebar of the web app. Everything on that page runs as helpdesk@, so you stay signed in as yourself:

- **Status:** which account it runs as, whether mail checking is on, when it last ran.
- **Run setup / repair:** the same as running `setup()` in the editor. It is safe to run any time.
- **Pause / resume mail checking.**
- **Your access:** one click shares the Apps Script project, the data spreadsheet or the attachments folder with you as an editor, so you can open them from your own account.
- **Owners:** add or remove other owners. Owners are always admins. Nobody can remove themselves, and `SETUP_OWNERS` can't be removed here.

Plain admins (set on the Users page) manage tickets, rules, teams and settings, but not the System page.

**Editing the code from your account.** After sharing the project with yourself, you can edit and save the code. To make changes live, use **Deploy → Manage deployments → edit → New version** on the existing deployment. It keeps running as helpdesk@.
- Don't create a *new* deployment, and don't run `setup()` from the editor while signed in as yourself. Either would run as you.
- The code guards against this. `setup()` refuses to run as anyone but helpdesk@, and a trigger created under the wrong account does nothing.
- Use **Run setup / repair** on the System page instead.

## Ticket numbers

Tickets are numbered **BTC-YY-NNN**, for example BTC-26-001, based on the year the ticket was created. The count restarts at 001 each January. The prefix is the `ticketPrefix` setting.
- Email subjects carry the number as `[BTC-26-001]`, so replies are matched to their ticket.
- Search accepts `BTC-26-1`, `26-1` or just `1` (a ticket from this year).

## Importing from Jira

Use **System (owners) → Import from Jira**. Create an API token at id.atlassian.com → Security → API tokens, paste it with your Atlassian email, then click **Connect** and **Start import**.
- **How it runs:** the import runs as helpdesk@ in the background, a few minutes at a time, and you can leave the page. No emails are sent. The token is deleted when it finishes. Running it again skips anything already imported.
- **Numbering:** every ticket, imported or already here, is numbered by its created date, oldest first. Each imported ticket keeps its Jira key, e.g. "Jira BTC-123". You can search by that key, and replies to old Jira emails that mention it go to the right ticket.
- **Duplicates:** an email that reached both Jira and the new help desk is joined into one ticket. It isn't copied twice.
- **What carries over:**
  - The description and all comments. Internal comments stay internal notes.
  - Attachments up to 25 MB.
  - Priority, status, assignee and labels (as tags).
  - The requester's email. For service desk customers it comes from the service desk API.
- **First run only:** the import needs permission to connect to Atlassian. Once, as helpdesk@, open the script editor, choose `authorize` and click **Run**.
- **Cut over in this order:**
  1. In Jira, turn off the service desk's email channel (Project settings → Email requests). Until then, Jira and the help desk both take mail sent to helpdesk@.
  2. Run the import.
  3. Archive the Jira project when you're happy.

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

## Live deployment

- **Script project** (owned by helpdesk@): https://script.google.com/d/18h2jVngm2tR6Dszgdr2N3biHHpNTTkF84d_CjDPZpolcpJtRF8g1pnua/edit
- **Web app:** https://script.google.com/a/macros/beth-tikvah.org/s/AKfycbxq1dQsHIebA-aOH3n7RMwsmSrRYtEbV-uzyWMVQafKBaep_d7Uau2PFbye_7qLedM/exec
- **To ship an update:**
  1. `cp .clasp.json.example .clasp.json && clasp login`, signed in as helpdesk@.
  2. `npm run deploy`. This runs the tests, uploads the code and moves the same deployment to a new version, so the URL never changes.
