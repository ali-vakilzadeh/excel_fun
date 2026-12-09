# PortableEDMS2 — Advanced importer (MDR migration) — design

Date: 2026-12-09 · Status: all choices approved by the owner 2026-12-09 · Folder: `portable-edms2/`

## 1. Intent

Projects that move to PortableEDMS2 halfway through usually keep their history in an Excel MDR or transmittal log, written by hand. In that log, one row is one **submission**: a document, a revision, and the transmittal it came in on, followed by the review agent's return and the client's letter and reply. Today's importer only reads one row per document with document fields. The history is lost.

The **advanced importer** is a **one-time migration from Excel into the new EDMS**. The owner ruled:

- **Everything goes in, even messy data.** Adapt values as far as possible and leave missing values blank.
- **Data that does not fit is still imported**, marked with two stars at the start (`**`), so a person can find and fix it later.
- Before building, the owner wanted the plan reviewed by the advisor and checked with them. Approach 1 and choices 1–3 (sections 4 and 6) were approved on 2026-12-09.

The example is the owner's real log (`test.csv`, which stays outside the repo):

- 1,119 rows covering 387 documents, with up to 5 submissions per document.
- Parties: the vendor (Enereco), the review agent (ATLAS = reviewer A) and the client (BOC = reviewer B).

## 2. Goals, non-goals, anti-goals

**Goals**

- The DCC maps the columns of a submission-per-row CSV to:
  - document fields;
  - submission fields (incoming transmittal, revision);
  - reviewer A's return;
  - the letter to reviewer B and B's reply;
  - the return to the originator.
- The DCC translates values: review results, purposes and final status words become the project's codes.
- The DCC sets a default or suggested value for every target that has no column (for example the Originator, or "sent to A on the receipt date").
- A dry run shows counts and a downloadable report of every adaptation, before anything is saved.
- After the import, each document's status, panel history, progress and dashboards look as if the work had been done in the app.
- Nothing is lost. Every source cell is either in a field, in a note, or listed in the report with the reason it was not imported.

**Non-goals**

- Files. Imported revisions and sheets have no files attached.
- Re-importing or syncing an Excel log that is still being kept.
- Importing users or creating parties. The sys admin creates them beforehand, as for the plain import.
- Reading .xlsx. The input is CSV, as today.

**Anti-goals** (failures even if the import "works")

- Weakening core validation. Dates, revision codes and results stay strict, because status and the journal depend on them.
- A half-migrated project. The import saves all of it or none of it.
- Silent guessing. Every guess (a year, a fallback date, a made-up transmittal, a merged duplicate) appears in the report and in a note.
- Real project data committed to the repo.

## 3. Constraints (from the code)

- **Strict fields.** `model.problems` requires and validates:
  - revision `docId`, `rev` (unique per document) and `date` (YYYY-MM-DD);
  - transmittal `number` (unique), `direction`, `date`, from/to and items;
  - comment sheet `reviewer` (A/B), `result` (from `lists.reviewResult`) and `date`.
  - The revision `purpose` must be in `lists.issuePurpose` or blank.
- **Free-text fields today:** `transmittals.notes`, `commentSheets.note` and document `title`. Revisions have no free-text field. `ui/doc-panel.js` shows none of these notes.
- **Status replay** (`core/status.js`):
  - a reviewer only becomes "pending" through an **outgoing** transmittal to that reviewer's party;
  - a return is a comment sheet with a date;
  - a reviewer never reviews documents of its own party.
- **The vendor's view** (`core/scope.js`, WP8 ruling "hide until forwarded"):
  - a vendor sees a comment sheet only once it has a `forwardedTrId`;
  - a `trId` is not needed for that.
- **The plain import:**
  - it runs once (`settings.mdlImportedAt`) and is all-or-nothing on any row error (`ops.importMdl`);
  - parties are never created (`createParties:false`);
  - the Import tab hides once `mdlImportedAt` is set.
- **Server rules:**
  - every write goes through `model.add/update/remove` (the journal);
  - `tests/ops-journal.test.js` fails for a new op without a case;
  - `pb_hooks/lib/core.js` must load `io/*` before `core/ops.js`;
  - the op route runs each op in one transaction;
  - `app.op` refuses a second op while one is saving (BUSY);
  - the request body limit is ~32 MB.
- **Snapshots** (`pb_hooks/lib/snapshots.js`): `take(app, kind, user)` knows the kinds `daily` and `before-restore`. Restoring is a sys-admin action in the Admin tab.
- **Process rules:**
  - v1 in `portable-edms/` stays untouched;
  - every new screen needs a Chrome e2e path with rows;
  - `tests/fixtures` stays v1 (never run make-sample.js);
  - user-facing rulings go into WP8's executionLog and the README.

## 4. Approaches (owner picked 1)

1. **One server op that runs the whole migration (chosen).** The browser sends rows, mapping, value map and defaults. The server re-runs the same pure planner and writes everything in the op route's single transaction.
   - All or nothing.
   - Journalled and in the activity log, the same pattern as `importMdl`.
   - The server never trusts records built by the client.
2. **A chain of smaller imports** (documents, then transmittals, then returns). Rejected: a failure leaves a half-migrated project, and the screen would have to queue ops around BUSY.
3. **An offline converter that writes a snapshot to restore.** Rejected: it skips the journal and the activity log, and it duplicates the core rules outside the app.

## 5. What gets built (overview)

| Part | Where | What |
|---|---|---|
| Value parsing | `pb_public/app/js/io/mdr-values.js` (new, pure) | Dates, revision text, Excel noise, multi-line cells, `**` marking |
| Planner | `pb_public/app/js/io/mdr-import.js` (new, pure) | `suggest(db, rows)`, `plan(db, rows, profile)` returning records and a report; `apply` |
| Op | `core/ops.js` `importMdr` (DCC) | Refuses if already imported or if any revision or transmittal exists; runs the plan; sets `mdlImportedAt` |
| Snapshot | `pb_hooks/lib/snapshots.js` + op route | New kind `before-import`, taken just before `importMdr` runs |
| Model | `core/model.js` | New `revisions.note` (text, default ""); `migrated` flag (default absent/false) on records the migration creates |
| Scope | `core/scope.js` | Migrated comment sheets and incoming transmittals count as released (section 6.4) |
| Panel | `ui/doc-panel.js` | Shows revision, transmittal and comment-sheet notes; `**` values highlighted; the DCC can edit a note in place (through `record.update`) to clear it once fixed *(my call)* |
| Screen | `ui/mdr-import-view.js` (new), entered from the Import tab | Wizard (section 8) |
| Tests | unit + ops-journal case + server op + Chrome e2e | Synthetic fixture `tests/fixtures/mdr-messy.csv` |

`io/csv.js` (decode, sniff, parse) is reused. The plain importer stays as it is.

## 6. The owner's rulings (2026-12-09)

1. **Where `**` values go.**
   - **Text targets** (title, text custom fields, transmittal and revision numbers, notes): the value is kept. If it does not fit (an Excel error such as `#N/A` or `#VALUE!`, `FALSE`, or a value the value map marks as misfit), it is stored with `**` in front, for example `**#N/A`.
   - **Optional typed targets** (custom date, number or list fields; docClass; targetFinal; manHours; purpose; a reviewer's result or date): left **blank**, and the original text goes into the note of the record it belongs to, as `** <Column>: "<original>"`.
   - **Required typed targets** (a revision's date, a transmittal's date, a comment sheet's date): get the fallback the DCC chose in the defaults step, plus a note.
     - When no fallback can be found, the record is not created. Its cells go into the revision note and the report.
     - A return with an unreadable result is not created either. Its text goes into the revision note as `** Reviewer A result: "..."`.
2. **A home for notes.**
   - `revisions` gets a `note` text field.
   - The document panel shows the notes of revisions, transmittals and comment sheets. Lines starting with `**` are styled as misfits.
   - Columns that change per row and have no field (Duration, planned and forecast dates, BOC Expected, Effect Days, EN–BOC, Action By, STATUS, reviewer names…) are mapped to **"Add to revision note"**. They are written as `Label: value` lines.
   - Every imported revision's note ends with `MDR row N`.
3. **Steps the file never records.** Two made-up transmittals are created, each with the note `Created by the MDR migration`. "Sent to A" can be switched off. "Returned to the originator" is always made (see 6.4).
   - **Sent to reviewer A:**
     - one outgoing transmittal to A per incoming transmittal, dated the receipt date by default (or a mapped column), carrying the same items;
     - only for documents that are not A's own;
     - made only if the DCC leaves the switch on.
   - **Returned to the originator:**
     - for each document revision with at least one imported return, an outgoing transmittal to the originator, dated the later of the A and B return dates;
     - its comment sheets get `forwardedTrId`, so the vendor sees them;
     - made-up transmittals are grouped by date and originator, one per group.

   Made-up numbers use the project's numbering patterns (`TR-OUT-{0000}`), continuing after the highest imported number. A transmittal to B whose letter number is mapped (BOC LTR NO) uses that number. When it has no number, one is made up in the same way.

4. **Imported data counts as already circulated** (owner, 2026-12-09). The visibility rules apply only to new data created after the migration. Imported data is never hidden.
   - Every record the migration creates carries `migrated: true`. That covers documents, revisions, transmittals and comment sheets, made-up ones included.
   - `core/scope.js` treats migrated comment sheets, and migrated incoming transmittals, as released. A vendor sees them whether or not a "returned to originator" transmittal exists.
   - Revision notes are visible to everyone who can see the revision, vendors included.
   - Migrated transmittals also show their notes to the vendor. Today a vendor sees a transmittal's notes only if it sent or received it.
   - **"Returned to originator" is always made, with no switch** *(my call, from this ruling)*. The status engine does not read forwards, so this is not about status. But the screens do:
     - the DCC's "comments to forward" list holds every sheet without `forwardedTrId` (`ui/dashboard.js`);
     - the vendor's comment lists and compose form show only forwarded sheets (`ui/dashboard.js`, `ui/compose.js`).

     Without the forward, about 1,000 old returns would flood the DCC's queue and be missing from the vendor's lists.
   - Other roles already read everything (`roles.readsAll`), so only the vendor's scope changes.
   - New returns on imported revisions follow the normal rules, because they are not migrated.
   - A server test checks both cases: a vendor sees a migrated return that was never forwarded, and does not see a new, unforwarded return on the same document.

5. **No change to the review rules for documents that never went to the client** (owner, 2026-12-09, option b).
   - Closure still needs an approving return from every enabled reviewer, as today.
   - In the owner's file, about 200 documents have no client (BOC) data but are marked Closed. After migration they will show "With controller".
   - **The document controller reviews and decides about each one.** The importer does not invent client returns, and does not add a per-document exemption.
   - The dry run's status cross-check (section 8) lists these documents as `status differs` lines, so the report is the DCC's worklist. A column such as "EN - BOC" can be added to the revision note so the reason is visible in the panel.

## 7. Targets the DCC can map

Every column gets one target. The suggestions come from header aliases; the DCC can change any of them.

**Document** (once per document; rows are grouped by the normalised Doc No):

- Doc No (required), Title, Originator, Class, Final status, Man-hours, an existing custom field, a new custom field, or Skip.
- When rows of one document disagree, **the latest submission's non-blank value wins**. Each differing earlier value is listed in the report.

**Submission** (one per row):

- Incoming transmittal number and receipt date.
- Revision.
- Revision date. Default: the receipt date.
- Issue purpose.
- Add to revision note.

**Reviewer A return:**

- Sent-to-A date. Default: the receipt date.
- Result.
- Return date.
- Add to A's note. For example the reviewer names, with lines joined by " / ".

**Reviewer B:**

- Letter-to-B number.
- Letter-to-B date.
- Result.
- Reply date.
- Add to B's note.

**Return to originator:** the forward date. Default: the later of the two return dates.

**Defaults step** (targets without a column):

- Originator: a pick-list of the originator parties and the review agent's party. The plain importer's rules apply.
  - This default is required.
  - A mapped Originator cell that names no such party (a typo, or the client on a TQ row) does not stop the import. The row takes the default, gets `** Originator: "<text>"` in the revision note, and is listed in the report. *(my call: this follows the "everything goes in" ruling)*
- Class and Final status: one value each, or blank.
- Issue purpose, when no column is mapped to it: **taken from the revision code** (owner, 2026-12-09). Step 3 lists every revision code found, with a pre-filled purpose, and the DCC can change any of them:
  - `D` followed by digits → IFR;
  - `C` followed by digits → IFA;
  - digits only (0, 00, 1, 01, 02…) → AFC;
  - any other code → blank, listed in the report.

  Only codes found in the purpose list are offered. This keeps progress meaningful after the migration.
- Each date fallback: "same as receipt date", "same as another mapped date", or "leave the record out".
- The "sent to A" switch.

## 8. The screen (wizard, DCC only)

The Import tab gets a choice at the top: **Plain MDL (one row per document)** | **MDR with history (one row per submission)**. Both disappear once either import has run.

```
1. File         [choose CSV] encoding [Auto ▾] delimiter [Auto ▾]   1,119 rows, 24 columns
2. Columns      Column              Sample                  Maps to
                Document No.        P25EI00106-GEN-RE-…     Doc No            ▾
                Enereco Transmittal P25EI00106-T-ENBM-0039  Incoming TR number ▾
                Reviewer Code       B                       Reviewer A result ▾
                Duration            -46                     Add to revision note ▾ …
3. Values       Reviewer A result:  A → [AP ▾]  B → [AN ▾]  C → [CM ▾]  D → [RJ ▾]
                                    E → [** keep as misfit ▾]  COMMENTED → [CM ▾] …
                [ ] Add A–E to the review-result list instead (tick "approves" per code)
                Dates: Reviewer Date read as [Month first ▾] (found 7/19/2026)
4. Defaults     Originator [Enereco ▾]  Class [VD ▾]  Final [AFC ▾]
                [x] Create "sent to A" transmittals
5. Dry run      387 documents · 1,104 revisions · 512 incoming TR · 1,020 returns ·
                618 made-up TR · 241 ** values · 37 guessed years · 15 rows left out
                [Download report (CSV)]  [Save settings…]  [Load settings…]
                [Import]   (a snapshot is taken first)
```

- **Step 3** lists the distinct values of every mapped result, purpose and final-status column, most frequent first, with a pre-filled suggestion from fixed word lists ("NO COMMENTS" → an approving code, and so on). Up to 100 values are shown per column; the rest default to `**` misfit. Multi-line cells are split, and each line is translated separately.
  - **Add the letters to the review-result list:** the DCC can choose to add a source code (such as A–E) to the list as a new result, with the original code and a label the DCC types, and ticks the codes that count as approving.
  - Because this changes the project's settings, the op does it inside the same transaction.
- **Save and Load settings** write and read a JSON profile: mapping, value map, defaults, date orders and switches. It can be rehearsed on a copy of the project.
- **Status cross-check** *(my call)*: after planning, the dry run runs `status.all` on the planned project. If a column is mapped to "File status (Open/Closed)", each document's latest-row value is compared with the computed closed state, for example "340 agree, 46 differ". Each disagreement is a report line, `status differs`. This is how a wrong value map (for example A–E) is caught before Import.
- **Report CSV** columns: `Row, Doc No, What, Column, Original, Imported as, Reason`. The "What" values are: `misfit (**)`, `guessed year`, `fallback date`, `left out`, `merged duplicate`, `made-up transmittal`, `differing document value`, `date out of order`.
- After the import, the result panel repeats the counts, links the snapshot name, and offers the report again.

## 9. Value rules (mdr-values.js)

- **Trim everything.** That includes leading tabs (`"\tP25…-0032"`) and doubled inner spaces in names.
- **Excel noise:** `#N/A`, `#VALUE!`, `#REF!`, `#DIV/0!`, `#NAME?`, `FALSE` and `TRUE` in a non-boolean target are misfits. `-`, `N/A` and `N\A` count as **blank** in date and result targets, and are kept as `**` text in note targets.
- **Dates.** Accepted forms:
  - `21-Oct-2025` and `21-Oct-25`;
  - `11/6/2025` (day or month first, per column);
  - `2025-11-06`;
  - Excel serial numbers 20000–80000;
  - `21-Jan` (no year).

  How each is resolved:
  - **Day or month first:** each column is scanned. If any value has its first part above 12, the column reads day-first; if any has its second part above 12, it reads month-first. Otherwise the default is day-first, and the DCC can change it in step 3.
  - **Missing year:** the year of the row's receipt date is used. If that gives a date before the receipt, the next year is used. Reported as `guessed year`.
  - **Out of order:** a return before its receipt, or a reply before its letter, is kept as written and reported as `date out of order`.
- **Revision codes** are kept as written after trimming (`0` and `00` stay different revisions; the owner can merge later by editing). A blank revision becomes `**row N`, which is unique, and is reported.
- **Multi-line cells:**
  - Results: each line is translated; **the worst one wins**. `NOT YET` and similar map to "no return" and are dropped before the comparison. The full cell goes into the note.
    - Step 3 shows the result codes as a list ordered worst first. The DCC can reorder it, including any codes being added.
    - Pre-filled order: RJ, CM, AN, then the approving codes. Added codes go in at the position of the code they replace, or else last among the non-approving codes.
    - The order is part of the saved profile. *(my call)*
  - Names and other text are joined with " / ".
  - A BOC reply cell whose first line looks like a letter number (for example `LT-AM-BOC-26-105`) goes **whole into B's note**. The later lines are not parsed; no structure is guessed.
- **Doc No** keys are trimmed and normalised as `model.normDocNo`. The original text of the first row is kept. Non-MDR numbers (TQ-…, CRS_…, RFC-…) are imported as ordinary documents. A row with a blank Doc No is **left out** and reported.

## 10. How rows become records (plan)

The rows are processed in file order, grouped by document.

1. **Document**:
   - created with the merged document fields, the originator (mapped or default), and `createdAt` = the earliest receipt date;
   - **updated** if the Doc No already exists. That can only be a document added by hand, since the plain import also sets `mdlImportedAt` (section 11).
2. **Incoming transmittal**: one per distinct normalised number.
   - `fromId` = the document's originator, `toId` = the controller.
   - Its date is the first row's receipt date; any different receipt date on later rows goes into its notes and the report.
   - Items are added per row.
   - A blank number takes a made-up `TR-IN` number, one per (date, originator).
   - **So does a number that does not fit** (`#N/A`, `FALSE`, …). It is never used as a grouping key, and the original text goes into the transmittal's notes as `** Number: "#N/A"`. The same rule applies to B's letter numbers. *(my call)*
3. **Revision**: one per (document, revision).
   - A repeat of the same revision on another transmittal **reuses** the revision and adds an item to that transmittal, reported as `merged duplicate`.
   - The repeat row's returns **still become comment sheets** (a second return on the same revision is history, and it can change the status). Its other cells go into the existing revision's note under `MDR row N`. *(my call)*
   - `trInId` = the first transmittal.
4. **Sent to A**: per incoming transmittal, when switched on (section 6.3).
5. **A's return**: a comment sheet with `reviewer: "A"`, `revId`, the result and date, the note, and `trId` null. It is made only when both a result and a date can be resolved.
   - If A has no sent-transmittal, because the switch is off, the return still counts. Status then reads it as an answer without a send, which `status.js` accepts.
6. **Letter to B**: one outgoing transmittal to B's party per distinct letter number (dated by the mapped letter date), carrying the row's document and revision. Same rules as step 2.
7. **B's return**: as step 5, with `reviewer: "B"`.
8. **Returned to the originator**: section 6.3.

**Order.** The records are added in date order, so `created` order matches history (WP2 note: `status.of` ties on one date follow array order).
- Within each date: revisions are added first, with `trInId` null. Then the transmittals that carry them. Then each revision's `trInId` is set by update. Then the comment sheets.
- This is needed because a transmittal's items must point to existing revisions. *(my call)*

## 11. The op `importMdr` (DCC)

**Arguments:** `{ rows, profile }`. The profile holds the mapping, value map, list additions, defaults, date orders and switches.

**Refuses:**

- `MDL_DONE` if the **MDR migration** already ran (a new `settings.mdrImportedAt`). A plain MDL import before it is allowed (owner, 2026-12-09): `NOT_EMPTY` is the real guard, and the migration then updates the existing documents.
  - The Import tab stays visible to the DCC, offering only the MDR migration, while there are no revisions and no transmittals. Once either import adds history, or the migration runs, it hides.
- `NOT_EMPTY` if any revision or transmittal exists. Existing documents (added by hand) are allowed and get **updated**, as the plain import does.
- `BAD_VALUE` for a profile that does not parse.
- A **fatal** plan error:
  - no Doc No column;
  - no Originator default is set (a default is required, because unknown originators fall back to it);
  - an unknown reviewer party;
  - more custom fields than `MAX_CUSTOM_FIELDS`;
  - nothing to import.

Row problems never refuse; they go into the report.

**Runs:**

- the `before-import` snapshot (taken by the op route before the transaction; a failed snapshot refuses the import);
- the plan, then the writes, in `model.batch` inside the route's transaction;
- sets `mdlImportedAt`.

**Returns** the counts and the report (the browser builds the CSV). One activity row reads "MDR migration: N documents, … (snapshot <name>)".

**Size:** 1,119 rows produce about 4,000 records, well inside the body limit. The builder measures the time on the 10k fixture data and the synthetic file. A budget of **under 10 s on the host PC** for 2,000 rows is proposed.

## 12. Tests

- `tests/fixtures/mdr-messy.csv`: **synthetic**, ~40 rows with made-up names, reproducing every quirk in section 9:
  - repeated documents, a repeated revision on two transmittals;
  - mixed date styles, no-year dates, serial numbers;
  - `#N/A`, `#VALUE!`, `FALSE`;
  - multi-line reviewers, results and BOC letters;
  - a leading tab in a transmittal number;
  - TQ, CRS and RFC numbers;
  - a blank Doc No, and a blank last row.
- **Unit tests:**
  - mdr-values: every rule in section 9;
  - mdr-import plan: counts, notes, `**` marking, made-up transmittals, worst-result-wins, report rows, the "latest wins" merge;
  - after apply, `status.all` gives the expected state for chosen documents.
- **`ops-journal.test.js` case** for `importMdr`.
- **Server test:**
  - the op refuses `MDL_DONE` and `NOT_EMPTY`, and runs after a plain MDL import;
  - the snapshot is taken;
  - a vendor's `/api/edms/db` shows migrated returns even when unforwarded, and hides a new unforwarded return (section 6.4).
- **Chrome e2e:** the DCC chooses MDR mode, loads the fixture, changes one mapping and one value, downloads the report, imports, and opens a document panel that shows a `**` note.
- `node --test` stays green; the screenshots for the README are updated.

## 13. Decisions left to the builder (marked as my calls)

- File and function names in section 5.
- The exact alias and value-word lists.
- Style of `**` lines in the panel.
- How made-up numbers continue after imported ones: the existing number floor, if it applies.
- Whether the value step caps at 100 distinct values.
- The duration budget figure.
- Report wording.
- Grouping made-up transmittals by date.
- Storage keeps each record as a JSON `data` blob (`pb_hooks/lib/store.js`), so `note` and `migrated` need no PocketBase migration. Check that `withDefaults`, `record.update`, `validateDb` and snapshot restore keep these keys.
- Measure `importMdr` inside PocketBase on the synthetic data **as the first task**, before any UI. `revTaken` and `numberTaken` scan whole lists on each add, which is O(n²) in goja; build lookup maps in the planner if needed.
- **Status-change log** *(my call)*: the migration seeds each document's `lastState` without writing one "status changed" activity row per document. This matters when a plain import ran first, and otherwise 387 status moves dated today would flood "recent changes". The single "MDR migration" activity row stands for them.
- `before-import` joins the snapshot kinds and is kept like `before-restore`. The refusal checks (`MDL_DONE`, `NOT_EMPTY`, fatal plan errors) run before the snapshot is taken.

## 14. Rulings to add to the README / WP8 executionLog

- The MDR migration runs once, into a project with no revisions or transmittals yet. It may follow the plain document-list import, and then updates those documents. The Import tab disappears once the project has history.
- Without an issue-purpose column, purposes come from the revision codes (D* → IFR, C* → IFA, digits → AFC by default), so progress counts imported work.
- A snapshot named `before-import-…` is taken first. The sys admin can restore it from the Admin tab to undo the migration.
- Cells that do not fit are imported with `**` in front, or kept in a note as `** Column: "text"`. Search the register and the panels for `**` to clean up.
- Made-up transmittals carry the note "Created by the MDR migration".
- Imported revisions have no files. Missing years are guessed from the receipt date and listed in the report.
- Revisions now have a Notes field. Notes of revisions, transmittals and comment sheets are shown in the document panel.
- Documents marked closed in the old log but never returned by every enabled reviewer (for example no client reply) show "With controller" after the migration. The migration report lists them; the DCC decides each one.
- Imported history counts as already circulated: vendors see all of their imported revisions, notes and returns. The "hide until forwarded" rule applies only to returns made after the migration.
