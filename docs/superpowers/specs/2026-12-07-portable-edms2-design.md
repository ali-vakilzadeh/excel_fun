# PortableEDMS 2 — Design

Date: 2026-12-07. Status: approved by the user on 2026-12-07.
Builds on: `docs/superpowers/specs/2026-12-06-portable-edms-design.md` (v1). Sections of v1
not changed here still apply (workflow §5, status rules §7, register and export §8).

## 1. What it is and why

PortableEDMS 2 is v1 with **named users and a real database**. v1 works well, but it has
one editor and everyone else reads. The team wants each party to record its own work:
- vendors submit their documents;
- the review agent and the client return their own comment sheets;
- the DCC controller forwards transmittals between them;
- a viewer follows progress.

Each user logs in with a user name and a 4-digit PIN and sees a dashboard for their role.

v1 (`portable-edms/`) stays as it is and keeps working. v2 is built in `portable-edms2/`,
which started as a byte copy of v1 on 2026-12-07.

One project per installation. All users are on the office LAN; nothing is reachable from
the internet.

## 2. Goals, non-goals, anti-goals

**Goals**
- PocketBase (one program file, MIT licence) on one host PC holds the data. Users open
  `http://<host>:8090` in any modern browser.
- 13 seeded accounts in 6 roles (§5). Login: user name + 4-digit PIN.
- Each role has a "My dashboard" (§9). Vendors see only their own documents.
- Vendors and the review agent submit documents with files. Safe files (PDF, DWG,
  macro-free DOCX/XLSX/PPTX) are checked and copied to `dcc-files/` on the host. The
  database keeps only the link (§11).
- New review result **Commented** (code CM).
- Man-hours per document and MDL progress weighted by man-hours, using a status → %
  table that the sys admin edits (§8).
- Every user action is recorded in an activity log (§12).
- A daily snapshot of the project data, the newest 7 kept, which the sys admin can
  restore (§13).

**Non-goals**
- Internet access, HTTPS, strong passwords, login lockout. The system is LAN-only, and the
  user accepted a 4-digit PIN with no lockout.
- More than one project per installation.
- Checking that file links still point to files (user: no link validation).
- Importing v1's `data.js`. v2 always starts from an MDL CSV (user, 2026-12-07).
- E-mail notifications.

**Anti-goals (failure even if it "works")**
- A vendor can see another vendor's documents, files or comment sheets by any route: list
  views, the API, file links or exports. This must be enforced on the server.
- A user action that changes data but is missing from the activity log.
- A restore that wipes the activity log, user accounts or PINs.
- Two users acting at once leave the data inconsistent (duplicate numbers, a document
  forwarded twice).
- Losing what you like about v1: the register (grouping, filters, as-of export), the
  derived status with ball-in-court, and the document side panel.

## 3. Constraints

- **Host:** one Windows PC on the LAN that stays on during working hours. A VPS later is
  possible: PocketBase runs on Linux, and moving it means copying the folder. Going on the
  internet would reopen the PIN and HTTPS decisions.
- **No build step, no CDN.** Classic `<script>` files as in v1. The app is served by
  PocketBase from `pb_public/`.
- **PocketBase pinned to v0.40.6** (Windows amd64, SHA-256
  `33a2a1d255cadded77346fc7f5de37dca21ba4bad0d9cae0235a50b3b703d6d9`).
  `pocketbase.exe` (34 MB) is not committed; a script downloads it and checks the hash.
- **Server logic** runs in PocketBase's JavaScript hooks (`pb_hooks/`). These hooks load
  the same `app/js/core/*.js` files the browser uses (proven in a spike, §4).
- **One-time admin step on the host:** a Windows Firewall rule for port 8090 (private
  network) and a scheduled task to start the server at boot.

## 4. Approaches and feasibility

| | Approach | Verdict |
|---|---|---|
| **1 (chosen)** | Each record in its own PocketBase collection. Server-side rules decide who reads what. Every write goes through a few server routes that run one transaction and write the log. The browser keeps v1's status engine and screens, fed with the records the user may see. | Keeps v1's logic and look. Vendor privacy is enforced by the server. |
| 2 | Keep v1's whole database as one JSON blob inside PocketBase. | Rejected. Every vendor would download everyone's data, and two people saving at once would overwrite each other. |
| 3 | Move everything to the server (server computes and renders). | Rejected. Rewrites the status engine and the screens, and throws away what the user likes about v1. |

User picked approach 1 on 2026-12-07.

**Spikes run on 2026-12-07** with the real PocketBase 0.40.6 on this Windows PC, in a
throwaway folder:
1. **File copy (user's option B):** a hook route received uploads and wrote them to
   `dcc-files/<docNo>/`. Real PDF, DWG, DOCX and XLSX files were stored byte-identical.
   It refused an `.exe`, a fake `.pdf` and a `.docx` containing `vbaProject.bin`.
2. **4-digit PIN:** an auth collection with password `min = 4`, `max = 4` and pattern
   `^[0-9]{4}$`. Login with user name + PIN worked; a wrong PIN was refused.
3. **Core code on the server:** `require()` loaded v1's `ns`, `model`, `numbering`,
   `status`, `query` and `actions` unchanged. `status.all()` on the 200-document sample
   took about 25 ms.
4. **Found:** PocketBase's built-in `restoreBackup` is documented as "expected to work
   only on UNIX based systems". So v2 makes its own data snapshots (§13). Uploads above
   PocketBase's default request-body limit need the `$apis.bodyLimit` middleware on the
   upload route.

## 5. Roles and accounts

Seeded at first start (user names and display names can be changed by the sys admin):

| Role | Accounts | Linked party |
|---|---|---|
| sys admin | `admin1`, `admin2` | — |
| DCC controller | `dcc1`, `dcc2` | the controller party |
| vendor | `vendor1` … `vendor5` | one vendor company each (an originator party) |
| review agent | `agent` | reviewer A, also an originator party for its own documents |
| client | `client` | reviewer B |
| general viewer | `viewer` | — |

- Every seeded account starts with PIN `0000`. The app asks for a new PIN at first login
  and refuses `0000` *(builder's call)*.
- Users can change their own PIN. The sys admin can change any user name, display name or
  PIN, and can add or disable accounts *(builder's call: adding was not asked for, but it
  costs little and avoids reseeding when a sixth vendor appears)*.
- The login screen lists display names to pick from and has a PIN field *(builder's
  call: LAN-only, so listing names is acceptable)*. Sessions last 12 hours. There is a
  Log out button.
- The sys admin role is not a PocketBase superuser. A separate PocketBase superuser is
  created at setup for maintenance through PocketBase's dashboard `/_/`, and its
  credentials are kept by the sys admin.

**Permissions** (R = read, W = write via the server routes):

| | sys admin | DCC | vendor | review agent | client | viewer |
|---|---|---|---|---|---|---|
| Documents, revisions, statuses | R | R/W | R own | R all | R all | R all |
| Submit transmittal with files | — | — | W own docs | W own docs | — | — |
| Comment sheets: compose | — | — | — | W (as A) | W (as B) | — |
| Comment sheets: see | R | R | R own docs, after forwarding | R | R | R |
| Forward transmittals | — | W | — | — | — | — |
| Addition request | — | decide | W | W | — | — |
| MDL upload (once) | — | W | — | — | — | — |
| Lists, custom fields, numbering, reviewers on/off | — | W | — | — | — | — |
| Project name, users/PINs, status → % map | W | R | — | — | — | — |
| Activity log | R | R | — | status entries | status entries | status entries |
| Snapshots: restore | W | — | — | — | — | — |
| Register, export (within what they can read) | yes | yes | yes | yes | yes | yes |

"R all" for the review agent and client means every document in the register, read-only
*(builder's call: they review the whole project; only vendor-to-vendor privacy was asked
for)*.

The sys admin has no document-editing rights *(builder's call: separation of duties)*.

## 6. Workflow in v2 (who records what)

The v1 cycle (§5 of v1) stays. What changes is who enters each step:

1. **Vendor submits** (dashboard → *Compose transmittal*). The vendor picks their own
   documents from the MDL, and gives each a new revision code, an issue purpose and files
   (at least one, the first being the main file). A reply sheet answering the previous
   revision's comment sheets is optional and can carry its own file. A cover file for the
   transmittal is optional. On *Send*, the server creates in one transaction:
   - a TR-IN from the vendor, numbered by the server;
   - the revisions;
   - the reply sheets.

   The document goes to *With controller*. Dates for vendor and reviewer actions are the
   server's date and cannot be edited *(builder's call)*.

   A vendor can submit a document when the ball is with the originator (including not
   issued yet) or when it is closed (a re-issue). It cannot while the document is with
   the controller or under review *(builder's call)*. The dashboard's "new" comment sheets
   are those forwarded since the user's previous login *(builder's call)*.
2. **DCC forwards to reviewers**. The DCC dashboard lists incoming submissions. *Forward*
   creates the TR-OUT to A and/or B (v1 `sendToReviewers`). No new upload is needed: the
   revision's files are already linked.
3. **Reviewer returns comments** (dashboard → *Ball in my court* → *Compose*). This is
   one form with one row per document:
   - result: AP / AN / RJ / **CM**;
   - a comment sheet file (required unless the result is AP);
   - a note.

   *Send* creates the reviewer's transmittal to the DCC and the comment sheets (v1
   `receiveFromReviewer`), numbered by the server.
4. **DCC forwards comments to the vendor** (v1 `forwardToOriginator`). Only from this
   point can the vendor see those comment sheets.
5. Repeat until closed (v1 status rules, carry-forward included).
6. **As-built:** when an AFC/AFD/AFP document is closed and fully executed, the DCC marks
   it **AB-FB** (As-Built – Final Book) with a date. Only closed AFC/AFD/AFP documents
   can be marked. The mark can be undone, and both actions are logged.

**Review agent as originator:** the agent submits its own documents like a vendor (step
1). For a document whose originator is reviewer A's party, **only the client (B)
reviews**. Status engine change: a reviewer is left out of the enabled reviewers for any
document it originated. The agent can never change a vendor's document, revision or
files; it can only return comment sheets on them.

**Concurrency:** every route runs in one transaction and re-checks the document's state
first. So the DCC who forwards second gets "already forwarded by dcc1 at 10:42", and
numbers never repeat. When the DCC edits document metadata, the edit carries the record's
`updated` time, and the server refuses it if someone changed the record since
*(builder's call)*.

**Corrections:** the DCC can edit or delete records as in v1, logged. Vendors and
reviewers cannot edit anything after *Send*; they ask the DCC *(builder's call)*.

## 7. Setup phase and the MDL

Setup is done once, in this order:
1. The sys admin sets the project name and renames the seeded accounts. They set the
   parties: the five vendor company names, the review agent's name, the client's name.
2. The DCC uploads the MDL once, using v1's import (CSV, column mapping, encodings,
   preview, unknown columns turned into custom fields). It gains a **Man-hours** column.
   Every document's originator must match one of the vendor parties or the review agent
   party.

The server stores `mdlImportedAt` and refuses a second MDL import.

After setup, documents are added only through:
- **Addition requests** (§10), from vendors and the review agent, approved by the DCC;
- **direct add by the DCC** *(builder's call: the DCC approves the requests anyway; this
  was proposed to the user and not objected to)*.

The sys admin is the only one who can rename the project.

## 8. Man-hours and progress

- **Man-hours:** a built-in number field on each document, from the MDL or set by the
  DCC. Documents with no man-hours count as 0, and the dashboards show "N documents have
  no man-hours".
- **Progress stage** of a document (derived, as of any date):
  - **AB-FB** if marked by that date;
  - else its `targetFinal`, if closed (AFC/AFD/AFP/IFI);
  - else its latest revision's issue purpose;
  - else **Not issued**.
- **Status → % map** (`settings.progress`): one percentage (0–100) for each issue purpose
  and each final status, plus `NOT_ISSUED` and `AB_FB`. Edited by the sys admin only;
  every change is logged. The values are not meant to add up to 100%. Each one says how
  far a document has got once it reaches that stage. Preset:

| Stage | % |
|---|---|
| Not issued | 0 |
| IFR (first issue) | 30 |
| IFA (issue for approval) | 60 |
| IFI (issue for information) | 100 |
| AFC / AFD / AFP (approved) | 90 |
| AB-FB (As-Built – Final Book) | 100 |

  Any other code in the lists defaults to 0 until the sys admin sets it.

  **Rule (approved by the user, 2026-12-07):**
  - A revision issued with purpose AFC/AFD/AFP earns that stage's % only once the
    document is closed. Until then it counts as IFA.
  - Purpose IFI earns 100% only when the document's target is IFI. An IFI-purpose
    revision of an AFC/AFD/AFP-target document counts at the previous stage.
  - Without this rule, an unapproved AFC issue would already show 90%.
- **Document progress** = man-hours × % of its stage.
  **MDL progress** = Σ document progress ÷ Σ man-hours, for any filtered or grouped set
  and as of any date (v1's as-of replay).

## 9. Dashboards

Every role lands on *My dashboard*. The v1 tabs (Register, Transmittals, Sheets) stay,
scoped to what the role can read. Import is DCC-only and only until the MDL is loaded;
Settings is split between the DCC and the sys admin as in §5.

**Vendor**
```
My dashboard · Vendor: Acme Valves                     [Compose transmittal] [Request addition]
Ball in my court (12)            docNo · title · state · since · days
Comment sheets for me (5 new)    CRS no · doc · rev · reviewer · result · date · [open file]
My submissions                   TR no · date · docs · state
My addition requests             proposed docNo · title · pending/approved/rejected (+reason)
```

**DCC controller**
```
My dashboard · DCC                                     [Upload MDL]* [Add document]
From vendors (8)        incoming TRs not yet forwarded          → [Forward to A / B / both]
From review agent (3)   returned comment sheets not forwarded   → [Forward to vendor]
From client (2)         returned comment sheets not forwarded   → [Forward to vendor]
Addition requests (1)   from · proposed docNo · title           → [Approve] [Reject]
* only until the MDL is loaded
```
Each list shows the newest first, with age in days.

**Review agent / client**
```
My dashboard · Review agent                            [Compose transmittal]
Ball in my court (6)    docs sent to me and not yet returned (tick rows → Compose)
Recently returned       my last comment sheets
(agent only) My own documents: ball in my court / submissions / addition requests, as for a vendor
```

**General viewer**
```
My dashboard · Viewer
Last status changes     date · doc · from → to · by        (last 50, from the activity log)
Summary                 counts by state · by ball-in-court · by final status
MDL progress            overall %  ·  by vendor  ·  by a chosen field  ·  monthly line
```
The monthly progress line replays as-of month ends *(builder's call; drop it if it is
too slow at 10,000 documents)*. The same summary and progress panels are on every other
dashboard too, scoped to what the user can read.

**Sys admin**
```
My dashboard · Sys admin
Project      name [edit]
Users        name · display name · role · party · active · [rename] [reset PIN] [disable]
Progress map stage · %  [edit]
Snapshots    date · documents · [restore]        (newest 7)
Activity log filter by user / action / date · [export CSV]
```

## 10. Addition requests

A vendor or the review agent fills in a request with:
- the proposed docNo, title, doc class, target final status, man-hours;
- the custom fields;
- a reason.

The request is new data in collection `additionRequests`, with state pending, approved or
rejected. The DCC can edit the fields, then approves (the document is created in the MDL
for the requester's party) or rejects (a reason is required). The requester sees the
outcome on their dashboard, and once approved submits the document normally. Files are
not attached to requests *(builder's call)*.

## 11. Files

**Accepted types.** The server checks each upload by extension **and** content:

| Type | Check |
|---|---|
| `.pdf` | starts with `%PDF-` |
| `.dwg` | starts with `AC10` |
| `.docx` `.xlsx` `.pptx` | a ZIP with `[Content_Types].xml`, no `vbaProject` entry, no `macrosheets/` entry, and no macro-enabled content type (`macroEnabled`) declared |

Everything else is refused:
- macro-enabled formats (`.docm`, `.xlsm`, `.pptm`);
- legacy `.doc` and `.xls`;
- executables.

The maximum size is 200 MB per file, set in settings *(builder's call)*. The upload route
raises PocketBase's body limit to match.

**Layout on the host:**
```
dcc-files/
  <party code>/<docNo>/<rev>/<file name>               revision files
  <party code>/<docNo>/<rev>/CRS-0007 <file name>      comment sheets
  <party code>/<docNo>/<rev>/RPL-0003 <file name>      reply sheets
  transmittals/<TR number>/<file name>                 cover files
```
- Names are sanitised. An existing file is never overwritten: ` (2)` is added to the
  name.
- The database stores the path relative to `dcc-files/`. Files are never deleted by the
  app.
- Files are opened through a server route that checks the same read rules as the records.
  A vendor gets a 403 for another vendor's file. Browser links cannot send the login
  header, so the route needs a short-lived file token. How to issue it is the builder's
  call.
- The DCC may also share `dcc-files/` read-only on the LAN for browsing outside the app.
  That share is the IT setup's business, not the app's.

## 12. Activity log

Collection `activity`. Only server hooks create entries. No one can edit or delete them
through the API. The sys admin and the DCC read all entries. The review agent, client and viewer read only
`status` entries (needed for "Last status changes"). **Vendors read none:** a `status`
entry such as "→ Revise – RJ" is written when the reviewer returns the sheet, before the
DCC forwards it, so it would leak the result early *(builder's call)*.

Entry: `at`, `user`, `role`, `action`, `entity`, `entityId`, `docNo`, `summary`,
`details` (JSON).

Logged:
- login (including failed attempts, with the user name tried) and logout;
- PIN, user-name and account changes;
- every create, update or delete of an EDMS record;
- MDL import, and addition-request decisions;
- settings and progress-map changes;
- AB-FB marks;
- snapshot taken; restore performed, with the before-restore snapshot named.

**Status changes:** each workflow route computes, with the core status engine on the
server, every affected document's state before and after. When they differ, it logs a
`status` entry: `DOC-001: Under review → Revise – AN`. The viewer's "Last status changes"
reads these entries. All entries are written in the same transaction as the change they
describe. The log is kept forever, and restores do not touch it.

## 13. Daily snapshots and restore

- A **snapshot** is a JSON file `snapshots/edms-YYYYMMDD.json`. It holds the project data
  only:
  - settings (incl. the progress map);
  - parties;
  - documents, revisions, transmittals, comment sheets, reply sheets;
  - addition requests.

  It does not hold users, PINs, the activity log or files (the user ruled files out).
- Taken by a `cronAdd` hook (checked: available in 0.40.6) every day at 23:00, and on server start when today has none (the
  host may be off at 23:00). The newest 7 dated files are kept.
- **Restore** (sys admin): pick a snapshot, see its date and counts, then confirm. The
  server first writes a `snapshots/before-restore-YYYYMMDD-HHMMSS.json` (not counted in
  the 7; the newest 3 kept), so a restore can itself be undone. In one transaction, it
  replaces all project data with the snapshot's. Then it logs the restore.
- **Not rolled back by a restore:**
  - users and PINs;
  - the activity log;
  - numbering counters. After a restore each counter becomes the higher of its current
    value and the highest number in the restored data, so a TR number already sent
    out is never reused.
- **Parties** are part of the snapshot (they are project data).
- **Logging:** the restore writes one activity entry (snapshot name, counts before and
  after). It must not trigger the per-record create/update/delete logging.
- Everything entered after the snapshot's date is lost, and users are told so before
  they confirm. Files uploaded since stay in `dcc-files/` unlinked (no link validation).
- **Disaster recovery** (disk failure) is separate: copy the whole host folder to another
  drive regularly, documented in the README. PocketBase's built-in backups stay off
  *(builder's call: their restore is Unix-only and would roll back the log and PINs)*.

## 14. Data model (PocketBase collections)

v1's records become collections with the same fields. Ids stay strings.

| Collection | Notes |
|---|---|
| `users` (auth) | `username`, `name`, `role`, `party`, `active`, `mustChangePin`; password = PIN (`^[0-9]{4}$`) |
| `settings` | one record: v1 `settings` JSON + `projectName`, `progress`, `mdlImportedAt`, `maxUploadMb` |
| `parties` | v1 parties; vendor/agent/client/controller kinds; `code` for folder names |
| `documents` | v1 fields + `manHours`, `asBuiltDate`, `originatorId` (indexed; drives vendor rules) |
| `revisions` | v1 fields; `files: [{path, name, size}]` replaces `file` |
| `transmittals` | v1 fields; `partyIds` (from + to) for read rules; `items` JSON |
| `commentSheets` | v1 fields + `forwardedTrId` (vendor can read once set) + `originatorId` (copied for rules) |
| `replySheets` | v1 fields + `originatorId` |
| `additionRequests` | §10 |
| `activity` | §12 |
| `counters` | per numbering series; incremented inside the route's transaction |

- **Read path:** the browser does not read collections one by one. It calls
  `GET /api/edms/db`, a server route that builds the caller's v1-shaped `db`.
  - DCC, sys admin, review agent, client and viewer get everything.
  - **A vendor** gets:
    - only their own documents and revisions;
    - every transmittal that carries one of their documents, with `items` trimmed to
      their documents. `file` and `notes` are removed unless the transmittal is addressed
      to or from them. The controller's and reviewers' party ids are KEPT (the status
      engine needs them to see a review as pending); other vendors' ids never appear;
    - `settings.parties` trimmed to their own party, the controller and the reviewers;
    - comment sheets for their documents only once forwarded;
    - their reply sheets and their own addition requests.

    Deliberate gap: after a reviewer returns comments and before the DCC forwards them,
    the vendor still sees "Under review" with the ball at that reviewer, while the DCC
    sees "With controller". This is correct, not a bug: the result must not reach the
    vendor before the DCC forwards it.

  This is needed because one TR-OUT to the reviewers carries several vendors'
  documents, and record-level rules cannot cut inside `items`. Checked on 2026-12-07
  with the sample data: hiding the TR-OUTs from a vendor turned VD-BV-1002 from
  "Under review" into "With controller".
- **The generic list/view API is closed to vendors** for every EDMS collection. Other
  roles may keep read access for realtime updates.
- **Acceptance test:**
  - vendor1's `/api/edms/db` payload contains no docNo, party id, file path or comment
    sheet belonging to vendor2;
  - a vendor1 document forwarded to reviewers shows "Under review", with the same ball
    and days as the DCC sees.
- **Write rules:** none. Create, update and delete through the generic API are closed to
  all app roles. All writes go through `/api/edms/*` routes (`submit`, `forward`,
  `returnComments`, `forwardComments`, `additionRequest`, `decideAddition`, `docEdit`,
  `markAsBuilt`, `importMdl`, `settings`, `users`, `restore`).
- **Validation:** each route loads the affected records into a v1-shaped `db` object, runs
  the v1 `actions`/`model` validation on the server, and writes the result in the
  transaction.

## 15. Browser app changes

- **Kept from v1, mostly as is:**
  - `core/*` (extended: CM result, a reviewer never reviews its own document, progress,
    AB-FB);
  - `io/*`;
  - `ui/register`, `ui/doc-panel` (file links go through the file route), `ui/sheets`,
    `ui/dom`, `ui/shell`.
- **Removed:**
  - the file-folder and download adapters;
  - the edit lock;
  - the Read-only/Edit toggle (roles replace it);
  - `data/data.js`.
- **New:**
  - an `HttpAdapter` that loads the records visible to the user into the same v1 `db`
    shape and calls the routes;
  - login and PIN-change screens;
  - one dashboard per role;
  - the compose-transmittal forms for vendors and reviewers;
  - the addition-request forms;
  - the sys admin pages;
  - progress panels.

  The PocketBase JS SDK (one MIT file) may be vendored for login and realtime updates;
  otherwise use plain `fetch` *(builder's call)*.
- **Refresh:** dashboards update when the server reports a change (realtime
  subscription), or by a Reload button if realtime is not used *(builder's call)*.

## 16. Folder layout (`portable-edms2/`)

```
portable-edms2/
  start-edms.cmd            starts pocketbase serve --http=0.0.0.0:8090
  tools/get-pocketbase.ps1  downloads v0.40.6 and checks its SHA-256
  pb_public/                index.html + app/ (served to browsers)
  pb_hooks/                 routes, rules helpers, cron; require()s pb_public/app/js/core
  pb_migrations/            collections, rules, seed accounts, default settings
  tests/                    node:test (core, io, ui) + server tests against a temporary pb_data
  README.md                 host setup, firewall, autostart, first-time setup, daily use
  pb_data/  dcc-files/  snapshots/   (git-ignored, created on the host)
```

Server tests start `pocketbase.exe` on a free port with a temporary data folder, and are
skipped when the program is missing (as v1 skips the Chrome tests).

## 17. Questions answered by the user (2026-12-07)

1. **Existing v1 data:** not imported. v2 always starts from an MDL CSV.
2. **Progress rule** in §8: approved as written.

## 18. Left to the builder

Module split, CSS (keep v1's look), the file-token mechanism, SDK or plain fetch,
realtime vs Reload, the monthly progress line's cost, how the server streams large
uploads, and test structure. Work packages are split one per session, as in v1.

## 19. Decisions log (2026-12-07)

- Host PC on the LAN; a VPS later is possible but reopens security.
- LAN only; 4-digit PIN; no lockout.
- Files: safe types, checked, copied by the server to `dcc-files/`; the database holds
  links (user's option B, proven by spike).
- Progress %: per stage, sys admin edits; the preset is in §8. AB-FB is set by the DCC
  for closed AFC/AFD/AFP documents.
- Snapshots: data only, no files, daily, 7 kept, sys admin restores; no link validation.
- New review result: Commented (CM).
- Vendors: five companies, each sees only its own documents.
- Review agent: can submit its own documents and never changes vendor documents; its own
  documents are reviewed by the client only.
- Single project; name set at setup, sys admin only.
- MDL uploaded once by the DCC at setup; documents not in the MDL need an addition
  request approved by the DCC.
- The status → % map is edited by the sys admin only.
- Approach 1 (collections + server rules + server routes; v1 core reused on both sides).
- MDL only: no import of v1 `data.js`.
- Progress rule: AFC/AFD/AFP count only once closed (until then as IFA); IFI counts 100%
  only for IFI-target documents.
- Design approved by the user.
