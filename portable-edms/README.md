# PortableEDMS

**A document register for engineering projects that runs from a shared folder.**
Nothing to install, no licence, no server. You open `index.html` in a web browser.

PortableEDMS keeps the Master Document List (MDL) for one project and records every document
that moves between the **originators** (vendors, the detail designer) and the **reviewers**
(A – Review agent, B – Client). It records revisions, transmittals, comment sheets and reply sheets.
For every document it works out where it is now and whose turn it is.

One person, the **document controller**, makes the changes. Everyone else on the network opens
the same page **read-only** and sees the current status.

![The register, grouped by Area and Discipline](docs/images/register.png)

---

## Contents

1. [What it does](#1-what-it-does)
2. [Try the demo (1 minute)](#2-try-the-demo-1-minute)
3. [What you need](#3-what-you-need)
4. [Download and set up](#4-download-and-set-up)
5. [For everyone: reading the register](#5-for-everyone-reading-the-register)
6. [For the document controller: daily work](#6-for-the-document-controller-daily-work)
7. [What the states mean](#7-what-the-states-mean)
8. [Backups and restoring](#8-backups-and-restoring)
9. [Troubleshooting](#9-troubleshooting)
10. [First check on your share](#10-first-check-on-your-share)
11. [For developers](#11-for-developers)

---

## 1. What it does

| Feature | What you get |
|---|---|
| **MDL import from Excel** | Save the MDL as CSV and import it. Import it again later: existing documents are updated, never duplicated. Unknown columns can become custom fields in one click. |
| **Register** | Every document with its latest revision, purpose, each reviewer's result, its state, whose turn it is ("ball in court") and how many days it has waited. |
| **Group and filter** | Group by up to **4 levels** (for example Area › Unit › Discipline › State), with counts. Filter on any field, search, choose columns, and save views for the whole team. |
| **Status on any date** | Pick an **As of** date to see the register as it was on that day, and export it. |
| **Transmittals** | Incoming and outgoing transmittals with automatic numbers. One transmittal can carry many documents. |
| **Comment and reply sheets** | Comment sheets (CRS) from reviewers A and B with their result (AP, AN, RJ), and reply sheets (RPL) from the originators. Every record has a date. |
| **Review workflow** | A and B review in parallel. An approval carries forward to later revisions. AN is a middle state. IFI documents close on receipt. Either reviewer can be switched off. |
| **50 custom fields** | Area, Unit, Discipline, Package, WBS… up to 50, each text, list, number or date. |
| **Document history** | Click a document to see its whole timeline: revisions, transmittals and sheets, with links to the PDF files. |
| **Exports for Excel** | Register (the current view, grouped and filtered), transmittal register and sheet register, as CSV files that open correctly in Excel, Persian and Arabic text included. |
| **Safe sharing** | One editor at a time (an edit lock), automatic saves, a refusal instead of an overwrite when the file changed, and dated backups. |

| | |
|---|---|
| ![Document history panel](docs/images/document-panel.png) | ![Transmittal register](docs/images/transmittals.png) |
| *The document panel: fields and the full history* | *The transmittal register and the four entry forms* |

---

## 2. Try the demo (1 minute)

The folder contains a demo project with 200 documents and four months of history.

1. Open the `portable-edms` folder.
2. Double-click **`demo.html`**.

The demo opens read-only, grouped by Area and Discipline. Things to try:

- Click any document row: a panel shows its fields and history.
- Change **Group by**, add a **Filter**, type in **Search**.
- Set **As of** to a date in September and watch the states go back in time.
- Click **Export register** and open the file in Excel.

The demo has no **Edit** button. **Edit** always opens your own project (`data` folder), never the demo.

---

## 3. What you need

- **A shared folder** on your network, or any folder on your PC if you work alone.
- **To read:** any modern browser (Chrome, Edge, Firefox, Safari).
- **To edit (the document controller):** **Google Chrome** or **Microsoft Edge** on a PC.
  Only these browsers can save into a folder.
- Nothing to install. The app has no internet access and sends nothing anywhere.

---

## 4. Download and set up

### 4.1 Get the files

Get a copy of the **`portable-edms`** folder, usually as a ZIP file. If you download it from the
project's GitHub page, click the green **Code** button, then **Download ZIP**. The
`portable-edms` folder is inside the ZIP.

To unpack the ZIP: right-click it, choose **Extract All…**, then **Extract**.

### 4.2 Copy it to the shared folder

Copy these items from `portable-edms` to the shared folder, for example to `\\fileserver\projects\GasPlant\EDMS`:

```
index.html        ← the app (open this)
demo.html         ← the demo (optional)
app\               ← the program files
data\              ← YOUR DATABASE: data.js, plus backups\ and edit.lock
files\             ← optional: put the project's PDFs here
demo\              ← demo data (optional)
docs\              ← pictures for this guide (optional)
README.md         ← this guide
```

You do **not** need `tests` and `tools`: they are for developers.

The `data\data.js` that comes with the download is an **empty project**. Keep a copy of the
untouched folder: to start another project later, copy a fresh folder.

### 4.3 Set the folder permissions (once)

The app is read-only by default. The real protection, though, is the Windows permissions:

- **Everyone in the team:** *Read* (they can open the register but cannot change the file).
- **The document controller:** *Modify* (needed to save).

If you do not manage the file server, send these two lines to your IT department. If you do,
on Windows:

1. Right-click the folder › **Properties** › **Security** tab › **Edit…**
2. Add the team group with **Read & execute** and **Read** ticked.
3. Add the document controller with **Modify** ticked.
4. If the folder is shared through **Sharing › Advanced Sharing › Permissions**, give the
   controller **Change** there too.

### 4.4 Tell the team where it is

Send everyone the address of the page, for example:

```
\\fileserver\projects\GasPlant\EDMS\index.html
```

They paste it into the browser's address bar, or double-click `index.html` in the folder,
and then press **Ctrl+D** to bookmark it.

---

## 5. For everyone: reading the register

Open `index.html`. The header says **Read-only**. You cannot change anything by accident.

- **Reload** (top right) loads the controller's latest changes. The page does not refresh by itself.
- **Register tab:**
  - **Group by:** up to 4 levels. Click a group row to fold it.
  - **Filter › + Add filter:** pick a field and the values to keep. You can filter on the status columns too (State, Ball in court, Review agent, Client…).
  - **Search** looks in Doc No, title and every field.
  - **As of** shows the register as it was on that date.
  - **Columns** chooses what is shown.
  - **Saved views…** applies a view the controller saved for the team.
  - Your browser remembers your last grouping, filters and columns for this page.
- **Click a document** to open its panel: fields, state, and the history by revision. Each revision lists the transmittals in and out, the comment sheets and the reply sheets. A **file** link opens the PDF when the record has one.
- **Transmittals tab:** every transmittal, newest first. Filter by direction (in or out) or by party. Click one to see its documents.
- **Sheets tab:** comment sheets and reply sheets. **Open only** keeps the comment sheets that are *open*: a result that does not count as approval (AN, RJ) and that no reply sheet answers yet.
- **Exports** (Register tab):
  - **Export register:** the documents of the current view, with the grouping columns first, the status columns and all custom fields, *as of* the date shown.
  - **Export transmittals** and **Export sheets:** the full transmittal and sheet registers.

  The files are CSV and open directly in Excel, with Persian and Arabic text intact.

---

## 6. For the document controller: daily work

### 6.1 Start editing

1. Open `index.html` in **Chrome** or **Edge** and click **Edit**.
2. **The first time**, the app asks **your name**. Others see it while you edit. Your browser remembers it.
3. **The first time**, a folder window opens. Select the **`portable-edms` folder** (the one
   that contains the `data` folder) and click **Select Folder**. When the browser asks
   *"Let this site edit files?"*, click **Edit files** (or **Allow**).
   Next time, the browser remembers the folder. It may only ask you to confirm with one click.
4. The header turns yellow: **Editing as *your name***.

While you edit:

- **Changes save automatically** about 3 seconds after each change. The header shows
  **Saved 14:32**. If you are in a hurry, click **Save now**.
- Others still read the file. They see your changes when they click **Reload**.
- When you finish, click **Done editing**. This saves and frees the edit lock for the next person.

### 6.2 Set up the project (Settings tab, once)

![Settings](docs/images/settings.png)

- **Project name**, shown in the header and in export file names.
- **Reviewers A and B:** their names, and whether each one reviews. You can switch one off, for
  example a project without a client review; every status is recomputed at once. You cannot
  switch both off.
- **Parties:** the originators (vendors, the detail designer), the reviewers' parties and the document controller.
- **Code lists:** final statuses (IFI, AFD, AFP, AFC), issue purposes (IFR, IFA, IFI, AFD, AFP,
  AFC) and review results (AP Approved, AN Approved with notes, RJ Rejected). You choose which
  results **count as approval**.
- **Custom fields:** up to 50 (text, list, number or date).
- **Numbering** of transmittals and sheets, for example `TR-OUT-{0000}` gives TR-OUT-0001,
  TR-OUT-0002… A preview shows the next number.
- **Saved views:** rename or delete them.
- **Data and backups:** how many backups there are, and **Download full database**.

Some changes are refused with a message, to protect the data: removing a code that is still in
use, switching off the last reviewer, removing the last result that counts as approval,
or removing the last document controller.

### 6.3 Import the MDL from Excel (Import tab)

![Import wizard](docs/images/import.png)

1. In Excel, use **File › Save As** and choose **CSV UTF-8 (Comma delimited)**. This is the best choice, because it keeps every language.
2. In PortableEDMS, open the **Import** tab and click **Choose File**.
3. **Step 1:** check the preview. If you see strange characters, change **Encoding**:
   - **Auto** reads UTF-8 and Western Excel files.
   - **Windows-1256** is for Persian or Arabic files saved as plain *CSV (Comma delimited)*.
   - **UTF-16LE** is for Excel's *Unicode Text* files.

   The **Delimiter** (comma, semicolon, tab) is detected for you.
4. **Step 2:** check what each column becomes: Doc No, Title, Originator, Final status, an
   existing custom field, **New custom field**, or **Skip**. A **Doc No** column is required.
5. **Step 3:** the summary shows how many documents are new, how many will be updated and which rows have errors.
   Click **Import**.

Good to know:

- Documents are matched by **Doc No**. Differences in capitals or spaces (`doc-001 ` and `DOC-001`) count as the same document.
- **Empty cells never erase** existing values. Import the updated MDL as often as you like.
- New originators are created for you.
- Rows with errors are skipped. **Download rows with errors (CSV)** gives you those rows with the reason. Fix them in Excel and import that file again, with the *Row* and *Import error* columns set to **Skip**.

### 6.4 The review cycle: the four transmittal forms

On the **Transmittals** tab, four buttons cover the whole cycle, in this order:

| Step | Button | What you record | What the app fills in for you |
|---|---|---|---|
| 1 | **Receive from originator** | An incoming transmittal: a new revision of each document, its purpose (IFR, IFA, IFI…), the file, and optionally a **reply sheet** | The next revision letter or number (A → B, 01 → 02); a reply sheet ticked when the document has open comment sheets |
| 2 | **Send to reviewers…** | An outgoing transmittal to A and/or B (one transmittal each) | **Add all with controller** adds every document waiting to be sent; the numbers |
| 3 | **Receive comments** | A transmittal from reviewer A or B, with a comment sheet and its result (AP/AN/RJ) per document | **Add all pending with this reviewer**; the revision the reviewer still has |
| 4 | **Forward to originator** | An outgoing transmittal returning the comments to the originator | Choosing the originator adds all its documents to **revise** |

![Receive comments form](docs/images/form-receive-comments.png)

Then the originator sends the next revision (step 1 again), until every reviewer that is
switched on has approved.

Ways to add documents to a form:

- Type the **Doc No** and press **Enter** (suggestions appear as you type).
- Use the form's **Add all…** button.
- On the **Register**, tick documents in the left column (in edit mode), then use
  **Add selected from register** in a form, or **Send to reviewers…** on the register toolbar.

A mistake? Click the transmittal on the list and use **Delete transmittal**. A transmittal that
already has revisions or sheets recorded against it cannot be deleted; delete those first.
Comment and reply sheets are corrected on the **Sheets** tab: click one to change its date,
result or file, or delete it.

Reply sheets get their file on the **Sheets** tab, after you save the incoming transmittal.

### 6.5 Documents, fields and files

- **New document** (Register tab) adds a single document without an import.
- In edit mode, the document panel lets you change any field. Changes save automatically.
- **Files:** put PDFs in the `files` folder (any sub-folders) and type paths like
  `files/VD/VD-AP-1001_A.pdf` in the file fields. These paths are relative to `index.html`. Full paths
  (`\\server\share\x.pdf`, `C:\x.pdf`) and web links also work. The app links to files; it does not copy or store them.
- **Save view** (Register, edit mode) stores the current grouping, filters and columns under a name, for everyone.

---

## 7. What the states mean

| State | Meaning | Ball in court |
|---|---|---|
| **Awaiting originator** | No revision received yet | Originator |
| **With controller** | A revision is in, not yet sent to the reviewers | Controller |
| **Under review** | Sent to at least one reviewer who has not answered yet | A, B or A+B |
| **Revise – AN** / **Revise – RJ** | No reviewer still has it, and at least one did not approve | Originator |
| **Closed – AFC** (AFD, AFP, IFI) | Every reviewer that is switched on has approved: the document reached its final status | — |
| **Closed – AFC · re-issued Rev C** | A closed document was issued again (optional); a re-review shows as *(under review)* | — |

The rules behind them:

- **A and B review in parallel and independently.** Neither one replaces the other.
- **Approvals carry forward.** If A approved Rev A and B returned AN, then Rev B only needs to go
  to B. When B approves Rev B, the document closes.
- **AN (approved with notes) is a middle state.** It does not close the document. You choose in Settings which results count as approval.
- **IFI documents** (final status IFI in the MDL) need no review. They close as soon as they are received.
- Every state comes from dated records. Use **As of** to see any past day, and the document
  panel to see exactly why a document is in its state.
- **Days waiting** counts the days since the ball moved to the current party.

---

## 8. Backups and restoring

- Each time you start editing, the first save copies the previous `data.js` into
  `data\backups\` as `data-YYYYMMDD-HHMMSS.js`, and at least once a day while you edit.
- The newest **30** backups are kept; older ones are removed.
- **Settings › Data and backups** shows how many there are, and **Download full database**
  saves a copy wherever you like.

**To restore a backup:**

1. Everyone: close the app. You: click **Done editing** first.
2. In `data\`, rename `data.js` to `data-broken.js` (keep it, just in case).
3. Copy the backup you want from `data\backups\` into `data\` and rename the copy to **`data.js`**.
4. Open the app again.

Your Windows file server may keep its own backups too (*Previous Versions*). Ask IT.

---

## 9. Troubleshooting

| You see | What to do |
|---|---|
| **"Someone is editing"** when you click Edit | Another person (named in the message) is editing. Ask them to click **Done editing**. If the lock is **in your own name**, for example a window you closed without Done editing, or if it is **older than 12 hours**, you can click **Take over**. |
| **"data/data.js was changed by someone else"** (a conflict) | Someone else saved the file since you opened it. Nothing was overwritten. To keep your latest changes, first click **Download my version**: this saves your copy to *Downloads*. Then click **Reload**, and enter the changes again. Your downloaded copy shows what they were. |
| **"Wrong folder"** after Edit | The message names the folder you picked. Pick the `portable-edms` folder itself: the one that holds `index.html` and the `data` folder. Do not pick the `data` folder. If the app had remembered a folder that was moved or deleted, it forgets it; press **Edit** again to pick. |
| **"This browser cannot edit the shared folder"** | Open the page in Chrome or Edge. Other browsers can only read. |
| **No Edit button** | You are looking at the demo (`demo.html`, the header says *viewing demo/demo-data.js*). Open `index.html` instead. |
| **"No database found"** | `data\data.js` is missing. Restore a backup (section 8), or copy the empty `data.js` from a fresh download for a new project. |
| **Strange characters after import** | Choose another **Encoding** in step 1 of the import, or save from Excel as **CSV UTF-8**. |
| A button needs a second click | Should not happen any more. If it does, please report it. |
| The register looks old | Click **Reload**. The page only loads data when it opens and when you click Reload. |

**If saving into the shared folder does not work on your network** (Edit fails, or saves are
refused every time), the app can work in **download mode**. A developer sets
`EDMS.config.storageMode = "download-fallback-primary"` in `app\js\app.js`. Then the controller works like this:

1. Click **Edit**, make the changes, and click **Save (download)**. The browser downloads a new `data.js` to your *Downloads* folder.
2. Copy that file over `data\data.js` in the shared folder (replace it).
3. Everyone clicks **Reload**.

Keep a copy of the old `data.js` before replacing it: download mode makes no backups for you.

---

## 10. First check on your share

The app was tested automatically in Chrome, on local folders. Before you rely on it, the
document controller should do these checks **once on the real shared folder**: the network
drive is the one thing the tests could not reach. It takes about 30 minutes.

On the controller's PC, in **Chrome and then Edge**:

- [ ] Click **Edit**, give your name, pick the folder, allow editing. Change a field and wait for **Saved hh:mm**.
- [ ] Change another field and wait for **Saved** again. The second save must **not** report a conflict.
      *(If every second save reports a conflict, the share reports file times unreliably. Tell a developer.)*
- [ ] A file `data-….js` appeared in `data\backups\`, and **Settings › Data and backups** counts it.
- [ ] Reload the page and click **Edit**: the browser uses the remembered folder, at most asking for one confirmation.
- [ ] Close the window **without** Done editing, open the app again, click **Edit**: you can **Take over** your own lock.

With real data:

- [ ] Import your real MDL CSV (saved by Excel). If you have one, also import a Persian or Arabic file saved as plain CSV, using **Windows-1256**.
- [ ] One full cycle for one document: Receive Rev A › Send to A and B › A returns AP › B returns AN ›
      Forward to originator › Receive Rev B with a reply sheet › Send to **B only** › B returns AP.
      The register shows **Closed – *final status***.
- [ ] Receive an **IFI** document: it closes at once.
- [ ] **Settings:** switch reviewer B off and on again (the states change and come back). Try switching A off too: it must be refused.

From a **second PC** (a team member):

- [ ] Open `index.html`: the header says **Read-only**. After the controller saves, **Reload** shows the change.
- [ ] Click **Edit** while the controller is editing: the message names the controller.
      *(Team members have Read permission only, so they cannot save anyway.)*

Exports:

- [ ] Group the register by 4 fields, click **Export register** and open the file in Excel: the columns are right and non-Latin text is readable.
- [ ] Set **As of** to a date last month and export again.

If any check fails, note what you saw (a screenshot helps) and send it to whoever maintains
the app.

---

## 11. For developers

### Layout

```
index.html, demo.html
app/css/edms.css
app/js/core/      model, numbering, actions, status engine, query (no DOM; tested in Node)
app/js/io/        CSV parser/writer, MDL import, exports
app/js/storage/   serialize (data.js text), FileFolderAdapter, DownloadAdapter + select()
app/js/ui/        dom helpers, shell, register, document panel, transmittals, sheets, import, settings
app/js/app.js     controller: modes, autosave, lock, conflicts, boot; EDMS.config.storageMode
data/data.js      the database: window.EDMS_DATA = {...JSON...};
demo/             the demo database (written by tests/fixtures/make-sample.js)
tests/            node:test suites; tests/fixtures; tests/helpers (vm loader, fake folder)
tools/            cdp-eval.js (run an expression in headless Chrome), screenshots.js, fs-test.html
```

Everything uses classic `<script>` tags and one global `EDMS`. There are no modules, no
`fetch()` of local files, no build step and no dependencies, because all of these are blocked
or unavailable on `file://`.

### Tests

From the repository root:

```
node --test "portable-edms/tests/**/*.test.js"
```

- The smoke and end-to-end tests (`smoke.test.js`, `e2e.test.js`) drive headless Chrome. Set
  `EDMS_CHROME` if Chrome is not at its default path; without Chrome they are skipped.
  `e2e.test.js` copies the shipped files to a temporary folder and clicks through import, a full
  review cycle, readers, exports, and folder mode on Chrome's private file system (OPFS) over a
  local http server.
- The performance tests measure CPU time with relaxed 3× budgets by default. Run the strict check once on the target PC:

  ```
  EDMS_PERF_STRICT=1 node --test portable-edms/tests/status.test.js portable-edms/tests/import.test.js portable-edms/tests/transmittals.test.js
  ```

  In PowerShell: `$env:EDMS_PERF_STRICT=1; node --test ...`
- `node portable-edms/tests/fixtures/make-sample.js` regenerates the sample and demo data.
- `node portable-edms/tools/screenshots.js` regenerates the pictures in this guide.

### Storage adapter and upgrading to a LAN server (option B)

All reading and writing goes through one adapter object (`EDMS.app.state.adapter`). The UI,
import/export and the status engine never touch files. An adapter has:

| Member | Contract |
|---|---|
| `load()` | `Promise<{db, info: {source, lastModified}}>` |
| `connect()` | editor only, after a click (pick or permit the folder, or log in) |
| `acquireLock({user, force})` | `Promise<{ok: true} \| {ok: false, holder: {user, machine, since, sessionId}, stale}>` |
| `releaseLock()` | `Promise<void>` |
| `save(db)` | `Promise<{savedAt, backup}>`; rejects with `code: "CONFLICT"` when the data changed since load, `"LOCK_LOST"` when another session took over |
| `listBackups()` | optional; the backup names that Settings shows (folder adapter) |
| `kind` | `"download"` for the download adapter (no autosave); anything else autosaves |

To move to a small LAN server (live data, logins, more than one editor later):

1. Run a free single-file server on one PC that stays on. **PocketBase** (one `.exe`,
   SQLite inside, REST API and logins) is the quickest. A ~100-line **Python + SQLite** script
   (`http.server` or Flask) also works: store the whole database as one JSON row with a
   `version` number, plus a `locks` row.
2. Write `app/js/storage/http.js` with an `HttpAdapter` that has the members above:
   - `load` is `GET /api/db`, which returns the JSON and its version.
   - `save` is `PUT /api/db`, with `If-Match: <version>`. The server answers `409` when the version changed (that is the `CONFLICT`), and keeps old versions as backups.
   - `acquireLock` and `releaseLock` are `POST` and `DELETE /api/lock`.
3. Add it to `index.html` and return it from `EDMS.storage.select()`.
4. **Data moves as-is:** the JSON inside `data/data.js` (everything between `window.EDMS_DATA = `
   and the final `;`) is the database the server stores. `schemaVersion` and
   `EDMS.model.migrate` handle future format changes.

The page must then be served by that server, over http, instead of being opened from the share.
Everything else stays the same.
