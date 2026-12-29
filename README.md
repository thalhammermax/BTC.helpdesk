# Beth Tikvah Congregation Technology Help Desk

The technology help desk for Beth Tikvah Congregation. It runs entirely on **Google Apps Script** inside our Google Workspace:

- **Email is the primary channel.** Mail sent to helpdesk@beth-tikvah.org becomes a ticket, and replies thread back into it.
- **Keyword auto-assignment.** Rules match words in the subject and/or description and route tickets to a team or agent.
- **Google Workspace sign-in.** Only beth-tikvah.org accounts can open it.
- **A Chrome extension** you force-install for the whole domain from Google Admin.

**Setup and deployment: [`apps-script/README.md`](apps-script/README.md).**

```
apps-script/  The help desk: Apps Script server code, web UI (HtmlService), tests and local preview
extension/    Chrome extension (Manifest V3, no build step), talks to the Apps Script web app
```

Run the tests with `cd apps-script && npm test`. Package the extension with `npm run package:extension`.

---

## Previous version: Node.js + Azure (not deployed)

The first version used Node.js/PostgreSQL on Azure with Microsoft Entra sign-in. Its code is still in `server/`, `web/`, `infra/` and `docs/` for reference. It isn't deployed, and the Chrome extension no longer targets it (extension 2.0 talks to Apps Script). These folders can be deleted once the Apps Script version is in production.

A self-hosted IT help desk with:

- **Email as the primary channel.** Mail to your support mailbox becomes a ticket, and replies thread back into the same ticket.
- **Keyword auto-assignment.** Rules match words in the subject and/or description and route tickets to a team or agent.
- **Microsoft Entra ID single sign-on** for everyone (requesters, agents, admins), with roles from Entra app roles.
- **A Chrome extension** you can force-install for your whole Google Workspace domain.

### Features

| Area | What you get |
|---|---|
| Tickets | Statuses (New, Open, Pending, On hold, Resolved, Closed) · priorities · categories · tags · teams · assignee · CC/watchers · attachments · merge · bulk edit · full history/audit log |
| Conversation | Public replies (emailed to requester and CCs) · **internal notes** (agents only) · canned responses · attachments both ways |
| Email | **Google Workspace / Gmail** mailbox through the Gmail API (also supports Microsoft 365 through Graph, or any IMAP/SMTP mailbox) · threading by `In-Reply-To`/`References` headers and a `[#123]` subject tag · strips quoted history · ignores auto-replies, bounces and loops · CC'd people become watchers · optional sender-domain allow-list · mail log for admins |
| Auto-assign | Ordered rules · match subject, description or both · *any* / *all* keywords · whole-word or substring · `print*` wildcards · phrases · `/regex/` · exclude words · actions: team, agent, priority, category, tags · stop / continue · hit counters · **live rule tester** · team strategies: **round robin** or **least loaded**, skipping agents marked unavailable · default team fallback |
| SLA | First-response and resolution targets per priority · due/overdue indicators · overdue view |
| Portal | Requesters see and reply to their own tickets, can mark them resolved and reopen them |
| Agents | Dashboard (workload, overdue, trends, per-team load) · views: Assigned to me, Unassigned, My teams, Overdue, All · search · filters · sorting |
| Admin | Rules, teams, users, categories, canned responses, SLA and settings, inbound mail log |
| Automation | Acknowledgement email with ticket number · reopen on reply · auto-close resolved tickets after N days |
| Chrome extension | Sign in with Microsoft · create a ticket from any page (page URL and an optional screenshot attached) · right-click a page or selected text to report it · "My tickets" list with unread badge · notifications when a ticket is resolved · agents also get "Assigned to me" · centrally configured by Google Admin policy |

### Architecture

```
server/     Node.js + TypeScript API (Express, Prisma, PostgreSQL)
            ├─ Entra OIDC sign-in (web) + Entra bearer tokens (extension)
            ├─ Mail poller (Gmail API, Graph or IMAP) → ticket engine → rules engine
            └─ Serves the built web app in production
web/        React single-page app (agent console, requester portal, admin)
extension/  Chrome extension (Manifest V3, no build step)
infra/      Azure infrastructure (Bicep) and deploy scripts
docs/       Setup guides
```

### Quick start (local development)

Requirements: Node 20+ and PostgreSQL 14+.

```bash
cp .env.example .env            # set DATABASE_URL, and DEV_LOGIN=true for local testing
npm install
cd server && npx prisma migrate deploy && npm run db:seed && cd ..
npm run dev                     # API on :4000, web on http://localhost:5173
```

With `DEV_LOGIN=true`, the login page shows a development sign-in form so you can try every role without Entra. That form is always disabled when `NODE_ENV=production`. Leave `MAIL_OUTBOUND=log` to print outgoing email to the console.

Tests:

```bash
npm test                                                        # unit tests
TEST_DATABASE_URL=postgresql://…/helpdesk_test npm test -w server  # plus end-to-end tests (wipes that DB)
```

### Production

The recommended deployment is **Azure**: App Service, PostgreSQL Flexible Server, Blob Storage and Key Vault. It is defined in `infra/main.bicep`, deployed with `./infra/deploy.sh`, and updated automatically by GitHub Actions on every push to `main`.

**→ [docs/AZURE.md](docs/AZURE.md)** is the step-by-step runbook for `helpdesk.beth-tikvah.org`.

Any Docker host also works (`docker compose up -d --build`, attachments on a local volume).

**Product setup** (Entra app registration, the Gmail mailbox, rolling out the Chrome extension through Google Workspace) is in **[docs/SETUP.md](docs/SETUP.md)**.

## Password links (Password Pusher)

On a ticket, agents can click **🔑 Password link** to turn a password into a Password Pusher link that
expires after a few views or days (defaults: 3 views / 2 days, click-to-reveal on). The link is added to the reply;
the password goes straight to Password Pusher from Apps Script and is never stored in the sheet, ticket,
activity log or mail log. The activity log only records that a link was shared and its limits.

Settings → *Password links* sets the server (pwpush.com or a self-hosted copy, https only), the defaults, and an
optional API token. The token is kept in script properties and never sent to the browser; with it, pushes belong
to your pwpush.com account (you can see and expire them there) and are labelled with the ticket number.

## Request types (forms with logic and tasks)

Admin → **Request types** defines forms people pick under **New request** (alongside "Problem or question").
Each request type has:

- **Questions** (short/long text, email, date, number, dropdown, checkboxes, yes/no, section headings). Any question
  or section can be shown only when earlier answers match (is / is not / includes / is filled in / within N days /
  more or less than), combined with all/any.
- **Who can use it**: everyone, or listed emails / `@domain`. Agents and admins can always use every type.
- **The ticket**: subject template using answer codes like `{first_name}`, default priority, category, team, assignee,
  tags and CC, plus "resolve automatically when every task is done".
- **Logic rules**, checked in order (later wins), that set priority, team, assignee, tags or CC from the answers.
- **Tasks** (optionally conditional, optionally pre-assigned) that become a checklist on the ticket.

The person who fills in the form is the ticket's requester and gets the updates; the form can be about someone else
(e.g. a new hire with no account yet). Keyword assignment rules don't run on form tickets; without a team the
default team is used, with round-robin as usual. Agents tick tasks off, add their own, or assign them; the
requester sees only a progress bar. An example "Access request (new account)" is added the first time an admin
opens Request types.

## Microsoft accounts (Entra → Google Workspace)

On an access-request ticket, agents see an **Accounts** card with **Create Microsoft account…**. The dialog is filled in from the form (sign-in address `firstname.lastname@`, with a number added after the last name if it's taken). Creating it:

1. creates the user in Entra with a temporary password they must change at first sign-in (no license);
2. adds them to the group assigned to the Google Workspace provisioning app;
3. puts the password in a Password Pusher link (or shows it once), never saved in the help desk;
4. runs **provision on demand**, so the Google account follows within a minute, and ticks the "Create … account" task.

Setup (Settings → Microsoft accounts, steps included there): an app registration with Graph application permissions `User.ReadWrite.All`, `GroupMember.ReadWrite.All`, `Synchronization.ReadWrite.All` (admin consent), a client secret (kept in script properties), the group's object ID and the Google Workspace enterprise app's object ID.

**Protected accounts:** before any change to an account (password, MFA, sign-out, reactivate, Google groups/OU), the help desk checks it itself, because Microsoft does *not* stop the app from resetting admins. It refuses only:
- Microsoft **Global Administrators**: assigned directly, PIM-eligible, or through a role-assignable group;
- Google **super admins** (delegated/custom-role Google admins are not protected).

If it can't run the checks, it refuses everyone. This needs the Graph permission `RoleManagement.Read.Directory`.

**SSO menu:** the 🔐 **SSO ▾** menu in the reply box (and on the Accounts card) holds both resets.

**MFA resets:** lists the person's registered sign-in methods (phone numbers partly hidden) and removes the ones you tick, removing the default method last, then signs them out everywhere. They register Microsoft Authenticator again at next sign-in. It can also issue a **Temporary Access Pass** (10–480 minutes, one use by default), shared as a Password Pusher link and never stored. This needs the Graph permission `UserAuthenticationMethod.ReadWrite.All`, and the Temporary Access Pass policy turned on in Entra if you want to use passes.

**Password resets:** the 🔁 **Reset password** button in the reply box (and on the Accounts card) sets a new temporary password in Entra for the requester or any address you enter. The new password goes into a Password Pusher link that you can add to the reply. You can also make them choose a new password at next sign-in, or sign them out everywhere. This needs the extra Graph permission `User-PasswordProfile.ReadWrite.All`. Microsoft refuses admin accounts and accounts synced from on-premises AD.

**Answer codes in the builder:** the ticket's subject, description, tags, always-CC, the rules' "add tags" and "also CC", and task names can all use answer codes such as `{first_name}`. There are also built-in codes: `{form_name}`, `{submitter_name}`, `{submitter_email}`, `{today}` and `{answers}` (every answer as a list). Click a code to insert it into the box you last clicked. A multiple-choice answer used in tags makes one tag per choice.

**CC on the ticket:** email questions have a "CC this address on the ticket" option. The example access request uses it for *Personal email*, so the new person gets every update and can reply.

**Existing accounts are checked first:** on a request with a first and last name, the Accounts card first searches Microsoft for accounts with the same name, a sign-in address starting `firstname.lastname`, or the personal email. Matches are listed with *This is them* (links that account to the ticket and can add it to the Google group) and *None of these — create a new account*. A link made by mistake can be undone ("not them?"). Same-last-name-only matches are shown as weak.

**Google Workspace is checked too:** the Accounts card also searches the Google Workspace directory (People API, as helpdesk@; needs directory sharing on, not admin rights). People who exist only in Google are listed as "Google only" with *Create in Microsoft…*, which creates the Microsoft account with the same address so provisioning attaches to the existing Google account. New addresses skip any address a Google account already uses, and creating one is refused unless the agent chose to attach to it. After deploying this, run `authorizeGoogleDirectory` once in the Apps Script editor as helpdesk@ to approve the permission.

**Reactivate, Google groups and OU** (needs helpdesk@ to have a limited Google admin role, see Settings → Microsoft accounts → Google admin role, then run `authorizeGoogleAdmin` once):
- The Accounts card shows accounts blocked in Microsoft or suspended in Google, on matches and on the linked account, with Reactivate. Linking or creating can reactivate at the same time.
- The SSO menu has *Google groups, OU & status…*: see the person's OU and groups, move OU, add/remove groups, unsuspend. Changes are noted on the ticket.
- Guardrails: Google super admins and Microsoft Global Administrators are refused; groups and OUs listed in Settings are off-limits (sub-OUs included).

**Sign out everywhere:** SSO menu → *Sign out everywhere…* ends the person's Microsoft sign-in sessions (Graph `revokeSignInSessions`) and resets their Google sign-in cookies (signs them out of Google on every device). Both are ticked by default, because Google sign-in goes through Microsoft and a live Microsoft session could sign them back in to Google. Their password and sign-in methods don't change. Same safeguard as resets (Global Administrators and Google super admins refused, fails closed); noted on the ticket and in the Activity log. Google side needs the *User Security Management* privilege on helpdesk@'s admin role, then run `authorizeGoogleSignOut` once.

**SSO apps (e.g. Amazon Business):** list apps that sign in through Entra in Settings → Microsoft accounts → *SSO apps*, one per line: `Name | group object ID | enterprise app object ID`. The group is the one assigned to the app in Entra. Agents use *🧩 App access…* (SSO menu on a ticket, or the Accounts page) to see who has each app and to give or remove access: the help desk adds them to / removes them from the group, and if the enterprise app's object ID is given and the app has automatic provisioning, provisions them on demand so the account exists in the app straight away (otherwise Entra does it at its next cycle, or the app creates the account at first SSO sign-in). Same Global Administrator safeguard; noted on the ticket or in the Activity log. Uses the existing `GroupMember.ReadWrite.All` and `Synchronization.ReadWrite.All` permissions.

**Accounts & sign-in page (agents):** left menu → *Accounts & sign-in*. Search by name or email across Microsoft and Google, open a person to see their Microsoft and Google status, and use the same tools as the SSO menu without a ticket: reset password, reset MFA, sign out everywhere, Google groups & OU, reactivate. Same safeguards (protected accounts are view only). Actions taken here aren't on any ticket, so they're recorded in the Activity log ("no ticket") and in the person's *Recent account actions*; password/TAP results show a ready-to-copy message instead of adding to a reply.

**Automations (admins):** Admin → *Automations*, run by the hourly job. (1) *Ask for an update*: a ticket that has been Pending with no activity for N days (default 5) gets a reply from the help desk asking the requester for an update (editable message, codes `{name}` `{subject}` `{ticket}` `{resolve_days}`), emailed to them and anyone CC'd. (2) *Resolve*: if nothing happens on the ticket for M more days (default 3), it's resolved and the requester gets the usual resolved email. (3) *Close*: resolved tickets close after K days (default 7). Any activity restarts the count; a requester reply moves the ticket back to Open. Quiet days are counted from when the update request was switched on at the earliest, so existing Pending tickets aren't all chased at once. The page shows what the next run would do and recent automatic actions; each action is noted on the ticket.

**Your own automations:** on the same page, *+ New automation* builds a rule: **when** a ticket matches conditions (status, priority, category, team, request type, assigned or not, who replied last, a tag) **and** it has been N hours/days since its last activity (or since it was created), **then** do one or more actions: set status or priority, assign, move team, add tags, reply to the requester (emailed), add an internal note, or email the assigned agent/team. Messages take `{name}` `{subject}` `{ticket}` `{assignee}` `{status}`. *Preview* lists the tickets it would act on now, and saving asks for confirmation if it would act on any. A rule acts on a ticket once, then waits until something else happens on it (rules timed from creation run once per ticket); at most 100 tickets per rule per hourly run. Each run is noted on the ticket; the list shows how often each rule ran and its last problem. Rules live in the *Automations* sheet.

**Activity log (admins):** Admin → Activity log lists everything the help desk records across all tickets, newest first: SSO and account actions (password/MFA resets, account creation and linking, reactivation, Google groups/OU changes, password links) and ticket changes. Filter by kind, person, dates or text; export to CSV. Secrets (passwords, links, access passes) are never recorded.
