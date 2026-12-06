# Orbit — by Universe (`apps/finance`)

Personal finance inside Universe: accounts (cash, banks, OPay, PalmPay, Moniepoint, any custom one), nested categories, income/expense/transfer/refund/adjustment transactions, budgets, debts, goals, bills, net worth, reports, CSV import/export, backup/restore, and an AI assistant, all behind a separate **Finance PIN**.

## Use it
1. Set `KEY_ENCRYPTION_SECRET` on the server (Vercel env). Optional: `FINANCE_SECRET`.
2. Sign in to Universe as admin → **Apps** → **Install** Orbit. By default only admins hold the Orbit permissions. To let someone else use it, grant them `finance.access`, `finance.export` and `finance.ai` (plus `ai.use` for the assistant).
3. Open Orbit, create your PIN, add accounts, start recording.

## How it fits Universe
- Backend `server/index.js` registers under `/api/apps/finance/` (loaded by `core/appLoader.js`); data lives in `finance_*` collections of the existing storage (the single JSON file in your private GitHub repo). No core files were rewritten; the only core change is an optional `finance.secret` entry in `config/env.js`.
- Everything is scoped to the signed-in user (`ownerId`). There is **no** admin or cross-user route: another user's record answers 404.
- Orbit is deliberately **not** registered with Nebula's tools or the core Reports engine, because those run without the unlock cookie. Its dashboard widget shows only "Locked" / "Hidden" unless you are unlocked and switch it on.

## Security model (read this)
- The PIN is verified on the server: scrypt over `HMAC(pepper, pin)`; the pepper comes from the server environment, not the data repo. Wrong guesses are counted **in the database** (works across Vercel instances) with escalating delays: 5 wrong → 30 s, then 1 min, 5 min, 15 min, 1 h, 24 h.
- Unlocking sets an HttpOnly, SameSite=Strict, signed cookie bound to your user **and** your Universe session, with a sliding idle timeout (default 5 min, 1–60) and a hard maximum (default 12 h). Every sensitive request re-checks it. Locking, changing or resetting the PIN revokes every device.
- Forgot the PIN: reset with your Universe password (rate limited). Your records are untouched.
- **Limits:** the PIN is an access gate, not encryption. Data is plain JSON in your private GitHub repo; anyone with that repo, the GitHub token or the Vercel project can read it. Keep them private. Per-IP limits are in memory (per instance); the persisted lockout is the real control. Parallel guessing from many instances is bounded by GitHub's save conflicts, not eliminated.

## Money and accounting rules
Integer minor units everywhere (no floats). Transfers are one document touching both accounts (never half applied) and are not income/expense; fees are expenses. Refunds reduce spending in the original category (not income), capped at the purchase. Loans/borrowing/repayments are not income or expense; repayments cannot exceed what is outstanding. Gifts are ordinary income/expense. Adjustments are separate. Voided items are ignored. Reports bucket by the **local date** in your time zone (default Africa/Lagos). Different currencies are never converted or mixed.

## Nebula (the AI) lives in Universe
Orbit has no chat of its own. Ask **Nebula** in the Universe app (Assistant tab) about your money, or tell it what you spent.
- Reading figures: Nebula asks for your **Finance PIN** in a box (never in the chat). That unlocks Universe for a few minutes; it is a separate unlock from the Orbit app, and locking Orbit locks both.
- Adding transactions: Nebula only **prepares a draft**. Saving needs your PIN typed again, every time. The AI cannot write anything itself.
- Figures come from Orbit's own code (`finance.query`, `finance.recent`), never from the model's arithmetic. Names are resolved to your real accounts and categories by code; ambiguity becomes a question.
- What the AI provider sees: your question and the figures Orbit returns for it (for example a balance), because it must read them to answer. Nothing is sent while Orbit is locked.
- Orbit also appears in the Universe home stats and in Reports, both behind the same PIN. PIN-protected report sections are shown but never saved.

## Storage, concurrency, failure
Each request's writes are one `storage.transaction` and, on Vercel, one GitHub commit before the response is sent. If any step throws, memory rolls back and nothing is saved; if the commit fails the client gets an error (never a false success) and retries are safe thanks to idempotency keys. A concurrent change elsewhere gives HTTP 409 and nothing is overwritten. Edits require `expectedVersion`. Limits: the whole database is one file rewritten per save, so Orbit suits personal scale (roughly tens of thousands of transactions); attachments/receipts are not supported (Cloudinary is public-by-URL, unsuitable for financial documents); there is no offline queue (nothing financial is cached in the browser; the app shell is cached only); bills/subscriptions remind you in-app but are posted by you (no background worker on Vercel).

## Tests
`npm test` runs `finance-core.test.js` (maths), `finance.test.js` (API, PIN, access control, idempotency, debts, import/export, AI) and `finance-ui.test.js` (renders every screen against the API with a fake DOM; not a browser test).

## Smart layer (no AI key needed)
`server/smart.js` works out insights from your own transactions with plain maths, behind the PIN: month-end spending forecast, budgets near or over their limit, categories up on last month, unusually large purchases, repeating payments that look like subscriptions, savings rate and uncategorised items (Home > Smart insights). The add-transaction form also suggests the category and usual amount from what you entered for similar descriptions before (only fills empty fields). Endpoints: `/smart/insights`, `/smart/suggest`. Tests: `tests/finance-smart.test.js`.

## Catching up: Add many
For a missed week or month. **Activity > Add many** (or the **Catch up** card on Home, which appears when 4+ days in the last 90 have nothing recorded) opens a sheet where you paste or type your notes, one per line, or start from blank rows. Examples it understands: `Nov 3` on its own line (the lines below use that date), `12/11 data 3k` (day first), `+Salary 150000` (a leading + is money in), `Shoprite groceries 18,400`, `N2500 fuel`. Lines with no amount are listed, not guessed at.
Every row is then editable (date, in/out, amount, category). The server re-checks each row live with the same rules as adding one at a time, adds up the totals itself, flags rows that look like something you already recorded (or an earlier row; those are skipped unless you tap **Add anyway**), and suggests categories from how you labelled similar things before. Save is only enabled when every row passes, and it is all-or-nothing: one request, one storage transaction, one commit on Vercel, up to 300 rows. A retry with the same `batchId` cannot add anything twice. Rows are income or expense only (transfers, loans and refunds are still added one at a time). Saved rows show source `bulk`.
Endpoints: `POST /transactions/bulk` (`dryRun: true` previews, `confirm: true` + `batchId` saves), `GET /smart/gaps`. Tests: `tests/finance-bulk.test.js` and the last test in `finance-ui.test.js`.

### Importing a statement (PDF, Excel, CSV)
In the Add many sheet, **Statement** reads a PDF, .xlsx or CSV statement and fills the same review list, where you pick the category of each row (**Only rows without a category** hides the finished ones; after you categorise a row, Orbit offers the same category for other rows that start with the same two words).
The file is read **on the phone** by `lib/pdftext.js`, `lib/xlsx.js`, `lib/zip.js` and `lib/statement.js` (no libraries; a CDN script would also be blocked by the CSP). Only the rows you review are sent to Orbit. The reader finds the header row (Date, Description/Narration, Debit/Credit or Money in/out or Amount, Balance), works out which column is which (for a PDF, from where the header words sit on the page), joins wrapped description lines, ignores repeated headers, and reports any line it cannot read. A statement with no sign anywhere is assumed to be spending and flagged. Up to 500 rows load at a time; choose the file again for the rest, since rows you already saved are skipped as duplicates. Saved rows have source `statement`.
Not supported: password-protected PDFs, scans or photos (no text to read), old .xls files. If no table is found the text that was read is put in the notes box so you can fix it by hand. Fixtures are fake and made by `tests/fixtures/statements/make.py`.

### Bank and wallet alerts (Android app only)
In the Orbit Android app, Orbit can keep the transaction alerts of **OPay, PalmPay, Moniepoint and MoMo** until you review them. Settings > **Bank and wallet alerts** (or the card on Home) walks you through switching on Notification access. Alerts that mention an amount are kept on the phone for 45 days; Home then shows "N detected from your alerts" and **Review** opens the same sheet as Add many, with an account (matched by name: an account called "OPay" for OPay alerts) and a category on every row.
`lib/notice.js` reads each alert (text only, tested in `tests/finance-notice.test.js` against real wording). A "has sent you", "transfer of ... to", "debited" or "credited" alert becomes a row. **Rewards, adverts and failed payments are never saved as money**: a reward or anything unclear goes in "alerts to check" where you add it as money in or out, or dismiss it. When one app says money went out and another says the same amount came in within 10 minutes (PalmPay to OPay), it is shown as ONE transfer between your accounts, so neither balance is counted twice ("Not a transfer? Split it" undoes that). A row with no matching account is refused, never put in a default one.
Nothing is saved until you press Save. Alerts you saved, skipped as duplicates or dismissed are then forgotten on the phone; alerts you left alone stay pending. An alert with the same account, day and amount as something already recorded (for example the same payment later imported from a statement) is flagged "similar" and skipped unless you say otherwise.
If an alert is read wrongly, send me its wording (blank out account numbers) and the parser gets one more pattern; no app rebuild is needed because only the raw text is captured on the phone.

