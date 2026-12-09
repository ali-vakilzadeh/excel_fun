# PortableEDMS 2

A small document control system for one project, run from one PC in the office network.
Vendors send their documents, the document controller forwards them to the review agent and
the client, the reviewers send their comments back, and everyone sees where each document is
and how far the project has come.

![The vendor's dashboard](docs/images/vendor-dashboard.png)

## Contents

1. [What it is](#1-what-it-is)
2. [Host PC setup](#2-host-pc-setup)
3. [First-time setup](#3-first-time-setup)
4. [Logging in and working](#4-logging-in-and-working)
5. [Daily use by role](#5-daily-use-by-role)
6. [What the states mean](#6-what-the-states-mean)
7. [Files](#7-files)
8. [Progress](#8-progress)
9. [Snapshots and restore](#9-snapshots-and-restore)
10. [Disaster copy](#10-disaster-copy)
11. [Moving to a VPS later](#11-moving-to-a-vps-later)
12. [Troubleshooting](#12-troubleshooting)
13. [Acceptance check on the host PC](#13-acceptance-check-on-the-host-pc)
14. [For developers](#14-for-developers)
15. [Versions](#15-versions)

## 1. What it is

PortableEDMS 2 keeps the register, the status rules and the screens of the original
PortableEDMS (in `portable-edms/`, which is unchanged), but it runs as a small server
(PocketBase 0.43.0, one program file) on one host PC instead of from a shared folder. What
that adds:

- **Named users with a 4-digit PIN.** Each person logs in as themselves, and each role has its
  own dashboard: vendor, review agent, client, document controller (DCC), viewer and sys admin.
- **Vendors work in the system.** They send their documents with the files attached, read the
  comments forwarded to them and answer them. A vendor sees only its own company's documents.
- **Reviewers work in the system.** The review agent and the client return their results and
  comment sheets from their dashboards.
- **Files are kept by the server** in `dcc-files/`, in one folder per company, document and
  revision.
- **Progress** is weighted by man-hours, from a percentage per stage that the sys admin sets.
- **An activity log** records who did what, and **daily snapshots** let the sys admin put the
  data back as it was on an earlier day.

Everyone uses a web browser (Edge or Chrome) on their own PC. Nothing is installed on those PCs.

## 2. Host PC setup

The host is any Windows PC that stays on during working hours. Everything lives in the
`portable-edms2` folder: the program, the data (`pb_data/`), the files (`dcc-files/`) and the
snapshots (`snapshots/`). Put the folder on a local disk of the host (not on a network share),
in a place the account that runs the server can write to.

### 2.1 Get PocketBase

Open PowerShell in the `portable-edms2` folder and run:

```
powershell -File tools/get-pocketbase.ps1
```

It downloads PocketBase 0.43.0 into `bin/` and checks its checksum. If the host has no internet
access, download the Windows zip on another PC, copy `pocketbase.exe` to a folder on the host and
run `powershell -File tools/get-pocketbase.ps1 -From <that folder>`: the checksum is checked
the same way.

### 2.2 First start

Double-click `start-edms.cmd`. The first time, it asks for an e-mail and a password (at least
10 characters) for the **PocketBase maintenance account**, the superuser of the server's own
admin screen at `http://<host>:8090/_/`. Write them down and keep them with the sys admin: they
are only for maintenance (see 2.5), never for daily work. After that the server starts and the
window stays open. Closing the window stops the server.

From any PC in the office, open `http://<host>:8090` in the browser, where `<host>` is the host
PC's name or IP address (for example `http://office-pc:8090`).

### 2.3 Firewall

Windows blocks other PCs until you allow the port. In an administrator PowerShell window, run:

```
netsh advfirewall firewall add rule name="PortableEDMS 2" dir=in action=allow protocol=TCP localport=8090 profile=private
```

This allows the port on **private** networks only. Check in Windows Settings > Network that the
office network is set to Private; on a network marked Public the other PCs still cannot reach
the server.

### 2.4 Start with Windows (Task Scheduler)

Start `start-edms.cmd` by hand once first: the first start asks questions, and a missing
`bin/pocketbase.exe` makes it wait for a key press. Then, in Task Scheduler:

1. **Create Task...** Name it "PortableEDMS 2".
2. **General:** choose an account that can write to the `portable-edms2` folder, tick **Run
   whether user is logged on or not**.
3. **Triggers:** New > **At startup**.
4. **Actions:** New > Start a program > browse to `start-edms.cmd` in the `portable-edms2`
   folder. Set **Start in** to that folder.
5. **Settings:** untick **Stop the task if it runs longer than...**

Restart the PC and check that `http://<host>:8090` opens from another PC.

### 2.5 The maintenance account

`http://<host>:8090/_/` is PocketBase's own admin screen. Do not change data there: it bypasses
the rules of the application. It is useful for one thing, a **locked-out sys admin** (all sys
admins forgot their PIN): log in with the maintenance account, open the `users` collection, open
the sys admin's record, set the password to 4 digits (for example 0000), tick `mustChangePin`
and save. The sys admin then logs in with that PIN and chooses a new one.

### 2.6 Rules for the host admin

- Never edit, move or rename files inside `dcc-files/` by hand. The server keeps a link to each
  file; files placed there by hand are not linked and cannot be opened from the app.
- `dcc-files/.incoming/` holds uploads in progress and is emptied after each upload. Files left
  there after a crash or a power cut are harmless and can be deleted while the server is
  stopped.
- Back up the whole folder regularly (section 10).

## 3. First-time setup

### 3.1 The sys admin

The server starts with these accounts, all with the PIN **0000**: `admin1`, `admin2`, `dcc1`,
`dcc2`, `vendor1` to `vendor5`, `agent` (the review agent), `client` and `viewer`.

1. Log in as `admin1` with 0000 and choose your own PIN.
2. **Admin > Project:** type the project name (1 to 120 characters) and press Save.
3. **Admin > Companies:** give each vendor company its name and code, and name the review agent
   and the client. A change is saved when you leave the box. The code is the company's folder
   name under `dcc-files/`: 1 to 20 characters of A-Z, a-z, 0-9 and hyphen, unique, and never a
   Windows device name (CON, PRN, AUX, NUL, COM1 to COM9, LPT1 to LPT9). A code cannot be left
   blank; a company added without one gets a code made from its name. Set the codes before the
   first upload: after a change, new files go into a folder with the new code, while earlier
   files stay in the old folder (they still open from the app). The document controller can do
   the same in Settings.

   ![Companies](docs/images/admin-companies.png)

4. **Admin > Users:** rename the accounts to your people, add the ones you need and disable the
   ones you do not.
   - User names are 2 to 30 characters of a-z, 0-9, dot, underscore or hyphen, kept in lower
     case. A renamed user logs in with the new name at once; the old name stops working and can
     be given to someone else.
   - Every vendor user needs a company, chosen when the account is added. A vendor without one
     sees no documents. When you add a vendor you can create its company in the same step ("New company..." with a name and a
     code). Review agent, client and DCC accounts are linked to their company automatically.
   - **Reset PIN** sets any 4 digits (0000 is allowed). The user must change it at the next login,
     and the reset logs that user out everywhere.
   - At least one active sys admin must remain, and you cannot disable your own account or take
     away your own sys admin role. Disabling an account ends its open sessions too.

   ![Users](docs/images/admin-users.png)

5. **Admin > Progress map:** check the percentage for each stage (section 8) and press Save.
6. Tell each person their user name and that their first PIN is 0000.

The sys admin can rename companies and reviewers but cannot edit documents or the DCC's other
settings.

### 3.2 The document controller

1. Log in as `dcc1` with 0000 and choose your own PIN.
2. **Settings:** check the reviewers, the code lists, custom fields and numbering patterns (a
   numbering pattern needs exactly one `{0000}` counter). Companies cannot be deleted: a company's
   records keep its name.
3. **Upload the MDL once** (My dashboard > Upload MDL, or the Import tab). The import is all or
   nothing: one bad row refuses the whole file and the errors are listed by row.
   - Every originator must be an existing vendor company or the review agent, matched by name or
     code. A blank originator is an error. The import does not create companies.
   - A man-hours column is recognised as Man-hours, Man Hours, MH or Manhours (a number of 0 or
     more). A blank cell leaves the man-hours empty; change them later by editing the document.
   - After the MDL is imported, the Import tab stays only for the MDR migration (3.3), and only
     while the project has no revisions or transmittals. Once the project has history the tab
     goes away. New documents are added one at a time (Add document).

![MDL import preview](docs/images/dcc-import.png)

### 3.3 MDR migration (bringing in an existing log)

If the project already has a history kept in a spreadsheet (an MDR or document log with
revisions, transmittals and review results), the DCC can bring it in once: **Import tab > MDR
migration**. Save the sheet as CSV first.

**When:** only while the project has no revisions and no transmittals. The migration may follow
the plain MDL import; the documents already there are then updated, not added twice. After the
migration has run, neither import can run again.

**The five steps:**

1. **File:** choose the CSV. The encoding and separator are guessed; change them if the preview
   looks wrong.
2. **Columns:** each column of the sheet is matched to a field (Doc No, Title, Rev, the dates,
   transmittal numbers, review results, notes and so on). The wizard suggests a match from the
   header. A header it does not know is suggested as a revision note, so its text is kept.
   **Skip this column** leaves a column out entirely.
3. **Values:** match the words used in the sheet to the project's lists (originator, class,
   final status, review results). Choose `**` to keep a value as it is but marked. For review
   results you can add new codes to the list, and set the order "worst first" with Up/Down: when
   one cell holds several results, the worst one counts. New codes that approve go to the end of
   that order; the others go to the top. Here you also say how dates are written (day first or
   month first) and which issue purpose each revision code means. Without an issue-purpose column,
   D* revisions are IFR, C* are IFA and digit revisions are AFC unless you change it, so progress
   counts the imported work.
4. **Defaults:** the originator used where a row names none (required; if the project has only
   one possible originator it is chosen for you), a class and final status, and what to use when
   a date is blank or unreadable. By default a blank receipt date leaves that submission out
   (its cells are listed in the report), a blank revision, sent-to-A or letter date takes the
   receipt date, a blank return date means no comment sheet, and the forward date is the later
   return date. Untick "Create sent to A transmittals" if the log never recorded them.
5. **Dry run and import:** **Dry run** checks everything and shows what would be created, with
   a list of every cell that did not fit. **Download report (CSV)** saves that list. **Save
   settings** and **Load settings** keep your choices for a second try. **Import** is enabled
   only after a dry run with the current settings and no errors; any change asks for a new dry
   run. It imports exactly what the dry run showed.

![MDR migration dry run](docs/images/dcc-mdr-import.png)

**What the migration does:**

- **A snapshot named `before-import-...` is taken first.** To undo the whole migration, the sys
  admin restores it under **Admin > Snapshots** (it is listed as *Before the MDR migration*).
- **Nothing is dropped.** A cell that does not fit is imported with `**` in front, or kept in a
  note as `** Column: "text"`. Search the register and the document panels for `**` to clean
  up. A problem with a whole row (for example an originator that is not a company of the
  project) is written into that revision's note and listed in the report.
- Transmittals the log did not number are created with the next free number after the highest
  number in the file, and carry the note "Created by the MDR migration". A letter number that is
  a dash, an Excel error or a number already used gets a made-up number, and the text is kept as
  `** Number: "..."` in the transmittal notes. A letter to the client is made only when the row
  has a letter number or date.
- When a result cell says more than the code (for example "NO COMMENTS" read as AP), the text is
  kept in the comment sheet note as `Reviewer Code: NO COMMENTS`.
- Imported revisions have no files. Years missing from dates are guessed from the receipt date
  and listed in the report.
- Revisions now have notes. The notes of revisions, transmittals and comment sheets are shown in
  the document panel; lines starting with `**` are highlighted.
- An Open/Closed column is kept in the revision note and compared with the state the migration
  gives each document. Documents marked closed in the old log but never returned by every
  enabled reviewer (for example no client reply) show **With controller** afterwards; the report
  lists them as "status differs" and the DCC decides each one.
- Imported history counts as already circulated: vendors see all of their imported revisions,
  notes and returns at once. The "hidden until forwarded" rule applies only to returns made
  after the migration.
- The activity log gets two lines: the snapshot taken before the migration, and one line for the
  whole migration (counts and snapshot name). There is no line per imported record.

## 4. Logging in and working

- Open `http://<host>:8090`, choose your name and type your 4-digit PIN. The browser remembers
  the last name chosen.

  ![Login](docs/images/login.png)

- The first login with 0000 asks you to choose your own PIN (not 0000) before anything else.
  **Change PIN** in the header changes it later; **About** shows the version; **Log out** is next
  to it. A login lasts 12 hours.
- The header shows who you are and your role. Each role lands on its own page: My dashboard for
  most roles, the Admin tab for the sys admin.
- **New changes – Reload** appears when someone else saved a change while you have a form open.
  Your form is not replaced under you: finish or cancel it, then press the button.
- If you were logged out before a change reached the server, the app asks you to log in again
  and then says **Not saved**: enter that change again.
- A change to a record someone else changed since you opened it is refused: reload and try
  again.
- Saved register views belong to you in that browser. Another PC or browser does not see them.
  Views saved in the original PortableEDMS are not carried over.

Every dashboard ends with a **summary** (documents by state, by ball in court and by target final
status) and **MDL progress** (section 8). Each person sees only the documents they can read.

## 5. Daily use by role

### 5.1 Vendor

**My dashboard** has four lists:

- **Ball in my court:** your documents waiting for you (not issued yet, to revise, awaiting the
  originator), with the days waiting.
- **Comment sheets for me:** the comment sheets the controller forwarded to you, newest first.
  A sheet is marked New when it was forwarded on or after the day of your previous login (all are
  new on your first login).
- **My submissions:** your transmittals, with each document's state ("Superseded by Rev X" after
  a later issue).
- **My addition requests:** each request's state and, if rejected, the reason.

**Send documents:** tick documents in Ball in my court and press Compose transmittal (or add
documents in the form). For each document give the revision (the next one is suggested), the
issue purpose and at least one file; the first file is the main file. A reply sheet is optional,
and so are a cover file and notes. The server numbers the transmittal and dates it today. If the
server refuses, the form stays open with everything in it.

![Composing a transmittal](docs/images/vendor-submit.png)

- A document cannot be sent while its previous issue is with the controller or under review,
  also for a re-issue of a closed document, or while its comments are back with the controller
  and not yet forwarded.
- A reply sheet can only answer comment sheets the controller has forwarded to you.

**Read comments:** open a sheet from Comment sheets for me.

![Comment sheets for the vendor](docs/images/vendor-comments.png)

**What a vendor sees of a review.** A vendor sees nothing of a reviewer's answer, not even that it
came in, until the controller forwards the comments. Until then the document shows **Under
review** for the vendor.

**Request a document that is not in the MDL** (Request addition): the proposed Doc No (not already
in the register) and a title are required; class, final status, man-hours (0 or more), custom
fields and a reason are optional. The request shows as pending until the controller decides;
the AR number is given by the server.

If the sys admin disables your account while a form is open, Send shows "Your account is
disabled" and nothing is sent.

### 5.2 Review agent and client

**My dashboard** lists in **Ball in my court** the documents sent to you and not yet answered,
most days waiting first. Tick them and press **Return comments**. For each document choose a
result (there is no default), add the comment sheet file and an optional note; a cover file and
notes for the transmittal are optional.

![Returning comments](docs/images/client-return.png)

- An approving result (AP, or any result the DCC marked as approving) needs no comment sheet.
  AN, RJ and CM need one.
- You can only answer the latest revision. A late answer on an older revision is recorded by the
  DCC (Receive comments, on the Transmittals tab).
- **Recently returned** shows the last 20 sheets you returned and whether the controller has
  forwarded each ("Not yet").
- The review agent's dashboard has two groups: **My reviews**, and **My own documents** (its own
  submissions, sent like a vendor's). The agent's own documents go to the client only.
- An agent or client account whose company is not a reviewer sees "Your account is not linked to
  a reviewer": ask the sys admin.

![The review agent's dashboard](docs/images/agent-dashboard.png)

### 5.3 Document controller (DCC)

**My dashboard** has four lists: **From vendors** (with a Forward button), **From review agent**,
**From client**, and **Addition requests** (Approve or Reject). Add document opens a new
document.

![The DCC's dashboard](docs/images/dcc-dashboard.png)

**Forward to the reviewers:** press Forward on a vendor's transmittal, tick the reviewers and
press Forward.

![Forwarding to the reviewers](docs/images/dcc-forward.png)

- Only the latest revision of a document that is with the controller can be forwarded, to each
  reviewer once. A reviewer not sent the revision can still get it after the other has answered.
  A re-issue of a closed document is forwarded like an open one. To send it again to a reviewer,
  use Send to reviewers on the Transmittals tab.
- A reviewer never reviews its own company's documents: the review agent's documents go to the
  client only. If the client is switched off in Settings they stay with the controller and never
  close.

**Forward comments to the vendor:** in From review agent or From client, tick the comment
sheets and press **Forward to originator**. This makes one transmittal per originator and marks
each sheet as forwarded (never twice). The Transmittals tab's form of the same name also
releases the forwarded revision's comment sheets to the document's originator, when the
transmittal goes to that originator; a sheet released this way cannot be forwarded again from
the dashboard.

![Forwarding comments](docs/images/dcc-comments.png)

**Documents:**

- A new document's originator must be a vendor company or the review agent.
- Approving an addition request creates the document with the requesting company as originator
  and today's date. Rejecting needs a reason. A request is decided once.
- **As-Built:** in edit mode, mark a closed AFC, AFD or AFP document "As-Built - Final Book" with
  a date, or clear the mark. The date cannot be set by editing the record directly.
- A transmittal on which comment sheets were forwarded cannot be deleted.
- There is no full-database download. CSV exports remain; backups are the host admin's job
  (section 10).

**The register and the document panel** work as in the original PortableEDMS: filter, sort,
save views, export CSV, and open a document to see its revisions, transmittals and files.

![The register](docs/images/register.png)

![A document](docs/images/document-panel.png)

**Activity log** (bottom of My dashboard): see section 5.5.

### 5.4 Viewer

The viewer lands on a dashboard of the last 50 status changes, the summary, progress and a
monthly progress line (Show as table gives the numbers). On very large registers the line is
replaced by "Monthly line hidden: too many documents" for the rest of the session.

![The viewer's dashboard](docs/images/viewer-dashboard.png)

### 5.5 Sys admin

The sys admin lands on the **Admin** tab: Project, Companies, Users, Progress map, Snapshots
(section 9) and the activity log.

**Activity log** (sys admin and DCC): newest first, 50 rows a page. Filter by dates (whole days),
part of a user name or an action, then press Show. **Export CSV** saves every row that matches
the filters, not only the page shown, as `activity-YYYY-MM-DD.csv`, ready for Excel; a cell
that starts with = + - or @ gets a leading apostrophe so Excel does not run it.

![The activity log](docs/images/dcc-activity.png)

## 6. What the states mean

| State | Meaning | Ball in court |
|---|---|---|
| **Awaiting originator** | No revision received yet | Originator |
| **With controller** | A revision is in, not yet sent to the reviewers | Controller |
| **Under review** | Sent to at least one reviewer who has not answered yet | A, B or A+B |
| **Revise – AN** (RJ, CM) | No reviewer still has it, and at least one did not approve | Originator |
| **Closed – AFC** (AFD, AFP, IFI) | Every reviewer that is switched on has approved | — |

- The review agent (A) and the client (B) review in parallel and independently.
- Approvals carry forward: if A approved Rev A and B returned AN, Rev B only needs to go to B.
- IFI documents need no review: they close as soon as they are received.

## 7. Files

**Accepted types:** PDF, DWG, DOCX, XLSX and PPTX, at most 200 MB each (the DCC can change the
limit in Settings).

- Files are checked by their content, not only their extension ("drawing.pdf is not a real
  PDF").
- Files with macros are refused ("<name> contains macros"), and so are empty files.
- One bad file refuses the whole submission, and nothing is saved.

**File names** are made safe: characters other than letters, digits, space and `. _ ( ) -`
become `_`; names longer than 120 characters are shortened; Windows device names (CON, LPT1...)
and names starting with a dot get a leading `_`; a name already used in the same folder gets
" (2)", " (3)" and so on.

**Where they are kept** (in the `portable-edms2` folder):

```
dcc-files/<company code>/<document no>/<rev>/<file name>
dcc-files/<company code>/<document no>/<rev>/CRS-0001 comments.pdf   (comment and reply sheets start with their number)
dcc-files/transmittals/<TR number>/<cover file>
```

**Opening files:** a file opens through a link that is valid for 3 minutes; after that the
browser shows "Please log in again": open it again from the app. A vendor opens only files of
its own documents, and a comment sheet only after the controller forwarded it. Other roles open
any file linked from a record.

A file link entered in a record as a path inside the file store opens in a new tab, and a web
address opens directly. Windows paths (a drive letter path, a network share path or a `file:`
link) are shown as text, because browsers do not open them from a web page: open those from
Windows Explorer.

## 8. Progress

Each document earns a percentage of its man-hours, by the stage it has reached. The sys admin
sets the percentages in **Admin > Progress map** (whole numbers 0 to 100; Save stores them all
at once). The starting map:

| Stage | % |
|---|---|
| Not issued | 0 |
| IFR | 30 |
| IFA | 60 |
| AFC, AFD, AFP (closed) | 90 |
| IFI | 100 |
| As-Built - Final Book | 100 |

A document's stage on a given day is, in this order:

1. **As-Built - Final Book** if it was marked by that day;
2. else its **target final status** if it is closed;
3. else the **purpose of its latest issue**. An issue for AFC, AFD or AFP counts as IFA until the
   document closes;
4. else **Not issued**.

- An IFI-target document counts 100% on its first IFI issue.
- A closed document without a target final status counts at its last issue purpose's
  percentage.
- Documents without man-hours are counted and named in a line under the progress.

![Progress](docs/images/progress.png)

## 9. Snapshots and restore

- The server saves the project data to `snapshots/edms-YYYYMMDD.json` every day at 23:00 (host
  time), and when it starts if today has none. The newest 7 are kept.
- **Not in a snapshot:** users, PINs, the activity log and the uploaded files.
- **Admin > Snapshots > Restore** puts the project data back as it was in that snapshot, after a
  warning that everything entered since will be lost. Users, PINs and the activity log are kept,
  and transmittal and sheet numbers already given out are never given again.
- Before each restore the server saves the current data as a **Before a restore** snapshot (the
  newest 3 are kept), so you can undo a restore by restoring that one.
- Files uploaded after the snapshot stay in `dcc-files/` but are no longer linked. A vendor
  account added after the snapshot with a new company must be linked to its company again.

![Snapshots](docs/images/admin-snapshots.png)

## 10. Disaster copy

Snapshots live on the same disk as the data. Keep a copy elsewhere too:

1. Stop the server (close its window, or end the task in Task Scheduler). Check in Task Manager
   that `pocketbase.exe` is no longer running: a copy taken while it runs may be damaged.
2. Copy the whole `portable-edms2` folder to another disk or PC. At the least, copy `pb_data/`,
   `dcc-files/` and `snapshots/`.
3. Start the server again.

To bring a copy back, stop the server, put the copied folders back in place and start it. Do it
weekly, and before any Windows reinstall or disk change.

## 11. Moving to a VPS later

The server can run on a rented server later (PocketBase also runs on Linux). It was set up for an
office network, so before you move, decide again on three things:

- **PINs:** 4 digits, with no lockout after wrong attempts. On the internet, use longer
  passwords and a lockout.
- **HTTPS:** the office setup uses plain HTTP. On the internet, use HTTPS (PocketBase can get a
  certificate itself when given a domain name).
- **Backups** of `pb_data/`, `dcc-files/` and `snapshots/` on the new server.

## 12. Troubleshooting

| What you see | What to do |
|---|---|
| The server window closes at once, or says the port is in use | Another program uses port 8090, or the server is already running (check Task Scheduler and Task Manager for pocketbase.exe). Stop the other copy. |
| `bin/pocketbase.exe is missing` | Run `powershell -File tools/get-pocketbase.ps1` (section 2.1). |
| The page opens on the host but not on other PCs | The firewall rule (section 2.3) is missing, or the network is set to Public. Set it to Private. |
| "Please log in again" | Your 12-hour login ended, or a file link was older than 3 minutes. Log in again, or open the file again from the app. |
| "New changes – Reload" | Someone else saved a change. Finish or cancel your form, then press it. |
| "Not saved" | You were logged out before your change reached the server. Enter the change again. |
| "Your account is disabled" | Ask the sys admin. |
| "Your account is not linked to a reviewer" | The sys admin links the account to the review agent's or the client's company. |
| A vendor sees no documents | The vendor's account has no company. The sys admin adds a new account for the vendor with its company (Admin > Users > Add user) and disables the old one. |
| Every sys admin forgot their PIN | Use the maintenance account (section 2.5). |

## 13. Acceptance check on the host PC

The automated tests cannot check the real network. Before daily use, check these by hand:

1. On the host PC, start the server.
2. From two other PCs in the office, log in as `dcc1` and as `vendor1`.
3. The vendor sends a real PDF and a real DWG.
4. The DCC forwards them to the reviewers.
5. The client returns CM with a comment sheet.
6. The DCC forwards the comments.
7. The vendor opens the CM file.
8. The viewer sees the status change and the progress.
9. The next morning, a daily snapshot exists in `snapshots/`.
10. The sys admin restores yesterday's snapshot and checks that logins still work.

## 14. For developers

- `pb_public/app/` is the browser app (plain JavaScript, no build step); `pb_hooks/` holds the
  server rules (PocketBase's JavaScript hooks); `pb_migrations/` sets up the collections.
- The design is in `docs/superpowers/specs/2026-12-07-portable-edms2-design.md` and the build plan
  in `docs/superpowers/plans/2026-12-07-portable-edms2.json`, both at the repository root.
- Tests run with Node 20 or later, from the repository root:

  ```
  node --test "portable-edms2/tests/**/*.test.js"
  ```

  The server and browser tests need `bin/pocketbase.exe` and Google Chrome (set `EDMS_CHROME` to
  its path if it is not in the default place); they are skipped without them unless
  `EDMS_REQUIRE_SERVER=1` and `EDMS_REQUIRE_CHROME=1` are set.
- `node portable-edms2/tools/screenshots.js` runs a demo project on a temporary server and
  writes the pictures in `docs/images/`.

## 15. Versions

The code name is **Zoha**; the major version is 1. Each planned change raises the minor number by
one. The **About** button in the header shows the version and the project name.

| Version | What it added |
|---------|---------------|
| 1.0 Zoha | PortableEDMS 2, as built up to the acceptance check (sections 1-14) |
| 1.1 Zoha | MDR migration: bringing in an existing document log (section 3.3) |

`pb_public/app/js/core/version.js` is the only place the version is set; the browser and the
server both load it.
