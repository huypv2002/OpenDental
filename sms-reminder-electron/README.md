# LUK Dental SMS Electron

Electron is the only maintained SMS client in this repository. **R5 (Windows) is the first rollout target.** FD2 is also Windows; its manual workflow is implemented in source but requires its own workstation acceptance pass later. This is the primary SMS client. Daily Recall uses the Bridge daily Recall calendar-6-month-v2 contract from 82bc316; update SERVER before using this version.

## R5 source checkout — v1.0.7

For a one-click update and launch, close the running SMS Electron app and double-click `sms-reminder-electron/update-and-start.bat`. It runs `git pull --ff-only`, `npm ci`, then `npm start` from its own folder. Git and Node.js must be installed. A failed step stops the sequence and keeps the error visible. This launcher does not enable or disable Windows scheduler tasks.

The primary deployment can run directly from Git source. From the repository root on R5:

```bat
git pull
cd sms-reminder-electron
npm ci
```

The two BAT files are in `sms-reminder-electron/windows/`. Run the new scheduler-on.bat as Administrator while signed in on R5. Select Y to also start daily Appointment + 6M Recall monitoring.

The task runs the local node_modules/electron/dist/electron.exe with the absolute source app path (quoted for spaces). It does not need a packaged LUK Dental SMS Electron.exe or a ZIP. npm ci is only required when dependencies have not been installed or the lockfile changes. Keep the checkout in its installed location; rerun BAT on after moving it. Machine runtime JSON/flags/logs stay beside the BAT, outside node_modules. Existing AppData credentials and ledgers are reused.

The same BAT supports packaged folders too. A local PowerShell harness checks launch planning, but registration/login/Phone Link on real R5 still need workstation verification.

## Packaged alternative on R5

1. Extract the **entire** `LUK-Dental-SMS-Electron-v1.0.6-win-x64.zip` folder to a permanent location, for example `C:\LUK\SMS-Electron`. Keep `resources`, DLLs and other files beside the EXE.
2. Open `LUK Dental SMS Electron.exe`.
3. Open **Settings → Import config** and select R5's existing `sms_config.json`. This explicitly copies known workstation settings and the token into Electron's own settings directory. It does not overwrite the imported file. Templates and review settings come from the same Bridge database.
4. Verify the Bridge URL points to **SERVER**, not R5's loopback address. Click **Test bridge connection**.
5. Choose **R5 — automated reminders**, clinic time zone `America/Chicago`, and the existing daily send time (normally `11:00`). Save settings.
6. Keep Phone Link paired, logged in, and the desktop unlocked. Select a test patient and use **Test selected (no send)**. Verify the recipient and full template in Phone Link before any real sending.
7. Use **Send selected** or **Start Monitoring** only after the no-send check passes. Appointment send attempts remain `needs-review`. Inspect Phone Link, then **Mark sent**.

The package needs no Python or Node installation. Phone Link/Open Dental integrations use Windows PowerShell 5.1, built-in .NET UI Automation and the Windows clipboard. It is an unsigned local build; no signing certificate is configured.

## Scheduler on R5

For **online booking confirmations**, deploy WordPress 0.1.193+ and the matching Bridge and SMS Electron 1.0.21+. Set `BOOKING_SMS_ENABLED=true` on SERVER and enable **Online booking SMS on R5** in Settings on the paired Windows workstation. Confirm the correct sender in Phone Link with an internal test booking before enabling the live worker. Edit the message under **Templates → Online booking confirmation**. R5 reads the saved template before claiming a job, waits for an idle and unlocked desktop for booking SMS, and gives the daily Appointment and Recall batches priority. Keep Windows signed in, unlocked and awake, Phone Link paired, and the app running after reboots. Known focus failures before message entry return to the queue. If the app cannot verify a submission, find it under **Logs → Online booking confirmations**; check Phone Link before using Retry.

Run **scheduler-on.bat** as Administrator on R5, or choose **Monitoring → Set up 24/7 startup**. The installer removes the old Electron restart, lock, auto-login timer and obsolete Recall tasks. It starts the app immediately and registers one startup task for Windows sign-in plus a daily backup time (10:55 by default). The daily reminder and Recall send time remains an app setting, normally 11:00 Houston time. Choose Y to start daily monitoring with the app.

The task runs under the signed-in Windows account and does not request or configure Windows credentials. If Windows restarts for another reason, the app starts after that user signs in. Setup also disables the known restart and lock tasks from older LUK SMS tools if present. Other legacy schedules should be checked separately to avoid running two daily reminder senders.

Use **scheduler-off.bat** only to remove app startup and stop scheduled daily monitoring. Automatic booking confirmations are controlled separately in **Settings → Online booking SMS on R5**.

Scheduler task diagnostics persist to `scheduler-run.log` beside the EXE. App activity diagnostics persist to a separate `scheduler-run.log` in the settings folder (Settings → Open settings folder). The deployment also includes scheduler-on.bat, scheduler-off.bat and setup-scheduler-tasks.ps1 entrypoints.

## Functionality ported

| Feature | Electron implementation                                                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dashboard           | Appointment date, counts, search, per-row templates, multiselection, preview, no-send test, real test SMS, send selected/all, mark sent, reset, clear dry-run, Open Dental View |
| Patient             | Debounced paged search, exact `#PatNum`, templates, preview, no-send test, sequential manual drafts, per-patient combined SMS history                                           |
| Monitoring          | Explicit Start/Stop, configured offset plus 8 days, 30-minute send window, persisted daily marker, Windows scheduler, activity stream                                           |
| Recall              | Months/codes filters, counts/history, templates, manual drafts, two-or-more reminder warning                                                                                    |
| Treatment           | Days/codes/procedure status filters, shared templates, manual drafts, Open Dental View                                                                                          |
| Review Google       | Shared review link, patient search, template preview/fill only; no automatic send or log                                                                                        |
| Holiday & Birthday  | Campaign/date/filter, birthday candidates, holiday event CRUD, custom recipient add/edit/remove, manual drafts for selected/all                                                 |
| Templates           | Shared Bridge CRUD for all five categories, language/country, initialization, preview placeholders                                                                              |
| Settings            | Connection/token import, clinic data, statuses, schedule, time zone, workstation mode, data folder, UI snapshot                                                                 |
| Logs                | Bridge reminder logs, filter, pending log synchronization; combined history available per patient                                                                               |

Tables virtualize rows and preserve per-patient selection/template choices while scrolling. Column resizing persists by tab. Network and native automation run outside the renderer; no synchronous Bridge call blocks table interactions.

## Reliability differences

- **Stop** allows the current native SMS operation to finish, then starts no further patient.
- Failed/uncertain native attempts stay **needs-review** and are not automatically retried. Inspect Phone Link before resetting them.
- A durable local appointment ledger is written before native automation. A crash or Bridge outage cannot silently make that appointment eligible again.
- Failed Bridge log writes remain in a local **outbox**. Use **Sync pending logs**; this resends log writes, never SMS.
- Staff must confirm **Sent - save log** after a manual draft. Choosing **Not sent** writes no sent log. Open draft state survives restarts.
- Native automation requires verifying the recipient input and the complete compose message. If Phone Link's UIA tree does not expose those fields, it stops rather than declaring an unverified paste successful. Use Settings → Phone Link UI snapshot when adapting a new Phone Link build.
- FD2 blocks automated reminder sending/Monitoring. Manual categories remain available.

Settings and ledger live in `%APPDATA%\LUK Dental SMS Electron\workstation`; the app shows the exact path. The API token is workstation-local; protect the Windows user account and configuration folder. Do not share this folder. The application archive contains no patient data or credentials. The generic v1.0.6 ZIP contains no workstation credentials; retain or import your existing settings.

## Development and validation

```sh
cd sms-reminder-electron
npm ci
npm run demo       # synthetic data, separate config folder, no real Bridge/SMS
npm run check
npm test
npm run test:ui
npm run pack:win   # Windows x64 folder without code-sign/edit dependency
npm run dist:win   # Windows NSIS + portable EXE; preferably build on Windows
```

Demo mode uses synthetic `example.com` patients and a separate data store. It cannot change the real Bridge or send through Phone Link.

Local validation covers JavaScript syntax, domain/service tests and the running Electron UI in demo mode. A Windows package build is **not** proof of live Phone Link delivery. Before enabling real sending on R5, verify its actual Phone Link layout, no-send test, one approved test send, Bridge log sync, daily scheduler startup and locking. FD2 remains a later acceptance target.

## Files

- `main.cjs` / `preload.cjs`: Electron lifecycle, restricted IPC, settings import, scheduler entrypoint.
- `renderer/`: ten-tab interface and virtual tables.
- `shared/model.mjs`: Dates, templates, phone targets and log payloads.
- `lib/service.cjs`: sequential SMS, manual confirmation, local ledger/outbox, monitoring.
- `windows/automation.ps1`: Phone Link/Open Dental native UIA worker.
- `windows/scheduler.ps1`: R5 Windows task setup/removal.

Electron renderer isolation follows the [official IPC/context-isolation guidance](https://www.electronjs.org/docs/latest/tutorial/context-isolation). The renderer has no Node integration, cannot make network requests, and receives only the app's explicit IPC methods.

Detailed source comparison and pending R5 acceptance: [DOI-CHIEU-PYTHON.md](DOI-CHIEU-PYTHON.md).

## Unified daily Monitoring — v1.0.6

Use only `scheduler-on.bat` / `scheduler-off.bat` for daily automation. One Start Monitoring and one configured send time run the existing Appointment reminders followed by the exact-date six-month Recall batch for D1110, D4341 or D4342. Stop Monitoring stops both after the current native SMS operation. Each batch keeps its own progress and retry state so an error does not replay the completed batch.

Recall uses the existing DB templates named `6M RECALL - EN`, `6M RECALL - ES`, `6M RECALL - VI` in category `appointment` (or named equivalents in `recall` when absent from appointment). English/blank language maps to EN, Spanish to ES, Vietnamese to VI. Missing/ambiguous 6M templates stop Recall with an explicit error; ordinary appointment/generic Recall templates are never substituted. Automatic Appointment template selection excludes the 6M keys. Templates remain in the DB; no copy/recreation is required.

The target service date is exactly six calendar months earlier: October 23 selects April 23. Each patient/service date gets at most one Recall attempt even with multiple qualifying codes. Existing appointments and newer services do not exclude the patient. Bridge reservation, local ledger and pending log sync preserve duplicate protection.

Upgrade: close the old app, extract the full v1.0.6 ZIP into a permanent folder, run the current scheduler-on.bat as Administrator under the R5 account. It removes the obsolete separate Daily Recall task and migrates the former restart/lock schedules. Old AppData settings and dispatch ledgers are preserved; the deprecated Recall-only send time is ignored. The package contains no Recall-only scheduler BAT files. Bridge needs calendar-6-month-v2 (82bc316 or later).

Default Windows tasks open the app at 10:55 for the configured 11:00 clinic send time. Windows task times follow the workstation zone; sending follows America/Chicago by default. The app sends within 30 minutes of the send time, with no late catch-up. R5 must be signed in/unlocked with Phone Link ready. The 24/7 scheduler removes the legacy Electron auto-login timer, restart and lock tasks. FD2 stays manual.

Source/unit/demo UI and package validation do not prove native Windows task execution or actual SMS delivery on R5.

## Simple ZIP auto update — v1.0.8

The packaged Windows app checks the `sms-electron-latest` GitHub Release at startup.
A newer version offers **Update & restart**; **Settings → Check for updates** retries manually.
An active SMS operation or pending draft blocks installation. Downloads are checked by SHA256;
the Windows helper waits for the app to exit, replaces app files in the same directory and restarts it.
Monitoring resumes if it was enabled. AppData settings/history and the config beside the EXE are preserved.
If file replacement fails, the helper restores overwritten files. Diagnostics are in
`update-*/install.log` inside the settings folder. The app folder must be writable by the current user.

To publish a version: bump package.json and package-lock.json, run checks/tests and `pack:win`, then
`python3 scripts/package-update.py`. Upload only the ZIP and update.json from `dist/update-release`
to the `sms-electron-latest` GitHub release (upload the ZIP before update.json).
Never upload the private R5 ZIP: it contains the clinic API token.
Use `package-r5.py --config ...` afterward for the private first-install ZIP.
