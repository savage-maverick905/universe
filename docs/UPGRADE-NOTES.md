# Universe & Orbit upgrade notes (5 phases)

Verified: `npm test` 268/268 pass, `npm run build` and `npm run sw` (cache version `v27-orbit-obsidian`) succeed.
NOT verified here: the Android build. Java 21 and no Android SDK/Gradle were available, so the Java was only syntax-checked.
Run `.github/workflows/android.yml` (or `gradle :app:assembleFinanceDebug`) before shipping the Orbit APK.

## Phase 1: Orbit alert popup (Android, Orbit APK only)
New: `android/.../Overlay.java`, `OverlayWindow.java`, `OverlayService.java`, `OverlayReceiver.java`
Changed: `Capture.java` (add() returns the id, drop/clear forget popup state, find(), prefs()), `BankListener.java`, `Bridge.java` (overlayStatus, overlayOpenSettings, overlayConfig, overlaySetAsides, overlayPending, overlayClear), `src/finance/AndroidManifest.xml` (SYSTEM_ALERT_WINDOW, RECEIVE_BOOT_COMPLETED, service, receiver; `src/main` untouched)
Web: `lib/notice.js` (applyChoices, cleanChoices, cleanOverlayConfig), `lib/capture.js` (bridge wrappers, no-ops in a browser), `views/capture.js` + `views/settings.js` (Alert popup panel), `views/bulk.js` (Set Aside chip, loan pile), `app.js` (#/review deep link)
Tests: `tests/finance-overlay.test.js`

## Phase 2: Set Asides
Design: dedicated `finance_set_asides` collection. A Set Aside never moves cash; spending is an ordinary expense / transfer / decrease-adjustment with `setAsideId`.
available = balance - remaining of ACTIVE Set Asides whose includeInBalance is off. Overspending is refused (409 set_aside_exceeded). Auto-dissolve and wake-up run inside the same storage.transaction.
New: `server/setasides.js`, `server/routes/setasides.js`, `views/setasides.js`
Changed: `ledger.js`, `txn.js` (FIELDS, room check, reconcile on insert/update/void), `store.js`, `manifest.json`, `routes/data.js`, `routes/bulk.js`, `routes/insights.js`, `routes/portability.js`, `lib/forms.js` (nested picker), `views/accounts.js`, `home.js`, `activity.js`
Tests: `tests/finance-setasides.test.js`

## Phase 3: AI monthly loan limit
New: `server/loanlimit.js`, `server/routes/loanlimit.js`; `smart.js` (loanInputs, loanLimitFormula, clampAiLimit), `debts.js` (loanLimitStatus, evaluateNewLoan)
Changed: `debtops.js` (guardrail: block / warn / override), `routes/planning.js`, `views/plan.js`, `views/home.js`, `shared/errors.js` + `http/server.js` (HttpError.details), `shared/ui.js` (error.details)
The AI sees summary figures only and may only choose inside [50%..100%] of the deterministic figure. No limit set for the month = nothing enforced.
Tests: `tests/finance-loanlimit.test.js`

## Phase 4: Pulsar Library Auto-Sync
New: `server/pulsarSync.js`, `server/statements.js`, `server/routes/pulsarsync.js`, `views/pulsarsync.js`
Opt-in (off by default), PIN-gated (every route uses guard()), idempotent by syncKey `orbit:<ownerId>:statement|snapshot:YYYY-MM` plus a content hash.
Tests: `tests/finance-pulsarsync.test.js`

## Phase 5: "Obsidian" design system
`shared/theme.css` (new tokens + a final component layer), every app stylesheet (an Obsidian block at the end of each), Jupiter now uses the shared surfaces, theme-color/manifest/Android colour = #0A0A0C.
Tests: `tests/design-system.test.js` (WCAG AA contrast, token coverage, no external loads, a11y rules); `tests/finance-ui.test.js` extended.

## Things to know
- Fixed along the way: stale `dashboard/sw.js` shell list (the one failing test in the zip), an undefined `--radius` token.
- The popup keeps Set Aside NAMES on the phone (so it works while Orbit is locked), never amounts.
