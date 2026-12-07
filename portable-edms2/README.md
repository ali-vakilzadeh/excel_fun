# PortableEDMS 2

**Under construction.** PortableEDMS 2 brings the PortableEDMS register, status engine and
screens to a small PocketBase server on one host PC in the office network. It adds named users
who log in with a 4-digit PIN, a dashboard for each role, file uploads into `dcc-files/`,
man-hour weighted MDL progress, an activity log and daily data snapshots. The design is in
`docs/superpowers/specs/2026-12-07-portable-edms2-design.md` and the build plan in
`docs/superpowers/plans/2026-12-07-portable-edms2.json` (both at the repository root).
This README is rewritten in full when the build is finished.

For now: run `powershell -File tools/get-pocketbase.ps1` once to download PocketBase 0.43.0 into
`bin/` (or add `-From <folder>` to copy an already downloaded `pocketbase.exe`; either way its
checksum is checked), then double-click `start-edms.cmd`. The first start asks for an e-mail and password for the
PocketBase maintenance account (the superuser for `http://<host>:8090/_/`); keep them with the
sys admin.

The original PortableEDMS (shared folder, no server) lives in `portable-edms/` and is unchanged.
