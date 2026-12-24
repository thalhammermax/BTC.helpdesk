# Chrome Web Store — "Privacy practices" tab answers

Paste these into the Developer Dashboard → your item → **Privacy practices**.

## Single purpose
Lets Beth Tikvah Congregation staff and volunteers create and track technology help desk tickets with the congregation's internal help desk, from any page in Chrome.

## Permission justifications
- **storage:** Saves the help desk's address (set by the organization's admin policy or the options page), the signed-in user's name and role, ticket categories, recent ticket statuses for notifications, and an unsent ticket draft. Stored locally in Chrome only.
- **activeTab:** When the user opens the extension, it reads the current tab's address so the user can choose to include it in the ticket. It also takes a screenshot of the tab, but only if the user ticks "Attach a screenshot". Nothing is read unless the user opens the extension or uses its right-click menu.
- **alarms:** Checks every 5 minutes for updates to the user's own tickets, so it can notify them.
- **notifications:** Tells the user when one of their tickets is updated or resolved.
- **contextMenus:** Adds "Report a problem with this page" and "Create help desk ticket from selected text", which pre-fill a new ticket.
- **Host permissions (script.google.com, script.googleusercontent.com):** The congregation's help desk is a Google Apps Script web app. These hosts are the only servers the extension talks to.
- **Remote code:** No. All code is included in the package.

## Data usage (tick these)
- [x] **Personally identifiable information:** name and email address of the signed-in user.
- [x] **Website content:** the page address and/or tab screenshot, only when the user chooses to attach them to a ticket.
- [x] **User activity:** no (it does not record clicks or browsing). Leave unticked.
- [ ] Health, financial, authentication, personal communications, location, web history: **not collected**. Leave unticked.

## Certifications (tick all three)
- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

## Privacy policy URL
The public address where you publish `privacy-policy.html` (see below).
