# PortableEDMS — Design

Date: 2026-12-06 · Status: draft for approval

## 1. Intent

A small, portable Engineering Document Management System for one project team.
One **document controller** records everything that moves between originators
(key vendors, detail designer) and reviewers (A‑Review agent, B‑Client); everyone
else on the LAN can open the register **read-only** to see where each document is.

Why this shape: there is no server and no budget for licences, the team already
shares a LAN folder, and it must be built fast.

## 2. Goals, non-goals, anti-goals

**Goals**
- Master Document List (MDL) imported from CSV, re-importable without duplicates.
- Revisions per document; transmittals in/out carrying one or many documents.
- Comment sheets (from A and B) and reply sheets (from originators), each dated.
- Up to 50 custom fields; filter by any field; group by up to 4 fields (WBS-style tree).
- Export the document list with **latest status** at any time — and *as of* any past date.
- Zero install, zero licence, runs from a shared folder.

**Non-goals (v1)**
- More than one simultaneous editor. Logins/permissions inside the app.
- Storing or versioning the PDF files themselves (the app only links to them).
- E-mail, notifications, mobile layout, approval workflows beyond the one below.

**Anti-goals (failure even if it "works")**
- Losing data: a crash, a stale reader tab, or a second editor overwriting the file.
- Needing an install, a licence, or a running server for option A.
- Status the controller can't explain: every derived status must trace to dated records.

## 3. Constraints

- Runs by opening `index.html` from a Windows shared folder (`file://`, incl. UNC paths).
- **Classic `<script>` tags only — no ES modules** (modules are blocked on `file://`).
- Vanilla HTML/CSS/JS, no build step, no CDN. Same style as `JSONTreeEdit/`.
- Editing requires Chrome or Edge (File System Access API). Reading: any modern browser.
- Real read-only enforcement for other users = Windows share permissions (read for
  team, write for the controller). The app is read-only by default anyway.

## 4. Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | Browser app in shared folder; data in one `data.js` file | No install, fastest build; editor needs Chrome/Edge; readers refresh to see changes |
| B | One LAN PC runs a free single-exe server (PocketBase or Python+SQLite) | Real DB, logins, live updates; PC must stay on, more to build |
| C | Excel .xlsm with VBA | Familiar; gets messy with 50 fields + cycles; clumsy shared read-only |

MS Access (licence) and LibreOffice Base (awkward to share) were ruled out.
**Decision (user):** A now, built so B is a drop-in later — all persistence goes
through one storage adapter; UI, import/export and status logic don't know where data lives.

## 5. Workflow (as decided by the user)

1. Key vendors send **VD** (vendor design) documents; the **detail designer** sends detail design docs.
2. The **controller** receives them on **incoming transmittals**.
3. The controller sends them on **outgoing transmittals** to **A‑Review agent** and **B‑Client**.
   Either reviewer can be switched off in Settings, never both.
4. A and B review **in parallel and independently**; neither supersedes the other.
   Each returns a **comment sheet** with a result: Approved / Approved with notes (AN) / Rejected
   (codes editable).
5. Originator sends an **updated revision with a reply sheet**; back to step 2.
6. Steps 4–5 repeat until **every enabled reviewer approves** → the document reaches the
   **target final status** from the MDL (AFD, AFP or AFC) and its lifecycle closes.
   **AN is a middle state** — it does not close the document.
   **IFI** documents need no approval and close on issue.
   Intermediate issue purposes: IFR, IFA (editable list).

## 6. Data model

One JSON object, persisted as `data/data.js` = `window.EDMS_DATA = {...};`

```
settings
  projectName
  reviewers: { A: {name, enabled}, B: {name, enabled} }      // ≥1 enabled
  parties: [{id, name, kind: originator|reviewer|controller|other}]
  lists:
    finalStatus:  [IFI, AFD, AFP, AFC]
    issuePurpose: [IFR, IFA, IFI, ...]
    reviewResult: [{code:"AP", label:"Approved", approves:true},
                   {code:"AN", label:"Approved with notes", approves:false},
                   {code:"RJ", label:"Rejected", approves:false}]
  numbering: { trIn:"TR-IN-{0000}", trOut:"TR-OUT-{0000}", crs:"CRS-{0000}", rpl:"RPL-{0000}" }
  customFields: [{id:"cf01", label, type: text|list|number|date, options:[]}]   // max 50
  schemaVersion

documents:    [{id, docNo (unique), title, originatorId, docClass: VD|DD,
                targetFinal, custom:{cf01:..}, createdAt}]
revisions:    [{id, docId, rev, purpose, date, trInId, file}]
transmittals: [{id, number, direction: in|out, date, fromId, toId, purpose,
                items:[{docId, revId}], file, notes}]
commentSheets:[{id, number, docId, revId, reviewer: A|B, result, date, trId, file}]
replySheets:  [{id, number, docId, revId (new rev), answersCrsIds:[], date, trId, file}]
```

`file` fields hold a path **relative to the PortableEDMS folder** (e.g.
`files/TR-OUT-0012.pdf`); the app opens it, never copies it.

## 7. Status engine (derived, never stored)

`status(doc, asOf = today)` replays the doc's dated records up to `asOf` and returns:

- `latestRev`, `latestPurpose`
- per enabled reviewer: `not sent` / `pending (sent on TR…, n days)` / result code of the
  latest comment sheet **for the latest revision**
- `state`: `Awaiting originator` · `With controller` · `Under review` · `AN – revise` ·
  `Rejected – revise` · `Closed – <targetFinal>`
- `ballInCourt`: Originator / Controller / A / B (/A+B) and `daysWaiting`
- `lastEvent` (type, number, date)

Rules (user decisions 2026-12-06, with the builder's reading noted):
- **Results carry forward (user: "AN carries to next version").** Each reviewer's latest
  result stays in force across new revisions until that reviewer returns a new comment
  sheet. So if A approved Rev B and B gave AN, Rev C only needs B; A's AP carries.
  *(Reading: the same carry-forward applies to AP and RJ, so there is one rule.)*
- **Closed** when every enabled reviewer's current (carried) result `approves` **and no
  enabled reviewer still has a newer revision pending** → state = doc's `targetFinal`,
  `finalDate` = date of the closing comment sheet. (Once closed, a re-issue under review
  does not un-close it; only a new AN/RJ does.)
- **IFI is final itself (user):** an IFI document is Closed – IFI as soon as a revision is
  received; no review needed. Distribution is recorded but doesn't affect status.
- **Re-issue after final (user: "can re-issue, new versions optional"):** a closed document
  may receive new revisions. It keeps its final status and `finalDate`; the register shows
  `Closed – AFC · re-issued Rev 2`. If the re-issued revision is sent for review, the
  reviewers' pending/returned results are shown, and a new RJ/AN puts the document back in
  the cycle *(builder's call)*.
- Switching a reviewer off removes them from all rules immediately (status is recomputed).

Because status is derived, export "as of" any date is free.

## 8. Screens

```
┌ PortableEDMS · Project X ─────────── [Read-only ▾ Edit] [Reload] [Export] [Settings] ┐
│ Register | Transmittals | Sheets | Import                                            │
├──────────────────────────────────────────────────────────────────────────────────────┤
│ Group by: [Area ▾][Discipline ▾][Doc type ▾][— ▾]   Filter: [field ▾ = value] [+]  🔍 │
│ ▾ Area 100 (42)                                                                      │
│   ▾ Piping (17)                                                                      │
│      DOC-001  P&ID Unit 100   Rev B  IFA  A:AP  B:AN   AN–revise   Originator  6d    │
│      DOC-002  ...                                                                    │
└──────────────────────────────────────────────────────────────────────────────────────┘
  Click a row → side panel: fields, revision timeline (TRs, CRS, RPL with dates & file links)
```

- **Register** — group (≤4 levels, with counts), filter (any field incl. status columns),
  search, column chooser, as-of date picker. Doc side panel with history timeline.
- **Transmittals** — list; new in/out transmittal: auto number, date, from/to, purpose,
  pick documents (search or from current register selection); for incoming from a
  reviewer, enter comment-sheet results per doc in the same form; for incoming from an
  originator, enter new rev + optional reply sheet per doc.
- **Sheets** — list of comment and reply sheets; open/outstanding filter.
- **Import** — CSV → column mapping → preview → upsert by `docNo`. Unknown columns can be
  turned into custom fields in one click. Encoding picker (UTF-8 / Windows-125x, BOM
  auto-detected) and delimiter sniffing (`,` `;` tab).
- **Settings** — reviewers on/off, parties, code lists, custom fields (≤50), numbering.
- **Export** — CSV (UTF-8 with BOM, Excel-friendly) of the current view: one row per doc,
  latest status columns + all custom fields, honouring filter/grouping/as-of. Also
  transmittal register and sheet register CSV.

## 9. Storage & safety

```
PortableEDMS/
  index.html
  app/ (js, css)
  data/data.js              ← the database
  data/backups/data-YYYYMMDD-HHMMSS.js
  data/edit.lock            ← {user, machine, since}
  files/                    ← user's PDFs (optional, any structure)
```

- **Storage adapter** interface: `load()`, `save(data)`, `acquireLock()`, `releaseLock()`.
  - `FileFolderAdapter` (A): readers load `data/data.js` via a dynamically injected
    `<script>` with a cache-busting query; editor writes via File System Access
    (`showDirectoryPicker`, handle remembered in IndexedDB).
  - `HttpAdapter` (B, later): same interface over REST.
- **Edit mode:** user clicks *Edit* → picks/permits folder → lock check (warn + allow
  override if stale, showing who/when) → lock written. Saves are explicit-or-autosave
  (debounced) with a dirty indicator. Before each save the file's last-modified time is
  checked; if it changed since load, refuse and offer reload (protects against a second editor).
- **Backups:** a timestamped copy on the first save of each session and at least once per
  day; keep last 30 (builder's call).
- **Fallback** if File System Access fails on the share: *Save* downloads `data.js`, the
  controller replaces the file by hand.
- `schemaVersion` + a migration hook, so B can import the same JSON.

## 10. First task: feasibility test (before building anything else)

A one-page test the user opens **from the real shared folder** in Chrome and Edge, confirming:
1. `showDirectoryPicker` accepts the share folder from a `file://` page;
2. `createWritable` can write `data/data.js` there;
3. the folder handle survives a page reload (IndexedDB) and re-permission works;
4. a second PC reading the same `index.html` sees the change after Reload.

If 1–2 fail, use the download fallback (or bring B forward).

## 11. Left to the builder

File/module split, CSS look (plain, dense, table-first), CSV parser (small RFC 4180
implementation), virtualised table if >5k rows is slow, keyboard shortcuts.

## 12. Decisions log

- Q1 approvals across revisions → results carry forward (see §7).
- Q2 IFI → final itself, closed on receipt (see §7).
- Re-issue after final allowed, optional (see §7).
