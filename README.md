# TechFest Group Pass

Entry passes read from the TechFest guest-list Google Sheet: sign in with the booking email,
generate the permanent `payment_id` QR, and let friends join the same booking so one QR covers the
whole group.

## Android APK

**Download (public, no sign-in):** https://techfest-group-pass-apk-t3r1z5-preview.freebuff.site
— the page in [`site/`](site/) is deployed to Freebuff Sites and serves the APK with the Android MIME
  type, so phones download and install it.

**Download:** [latest APK release](https://github.com/Vibhav1207/iitb_techfest_hospi-app/releases/latest)
— the CI job attaches `app-debug.apk` as a release asset, which is a normal download (the file view in
the repo shows raw bytes instead).

Other ways to get it:

- from the running server: `http://<your-server>:3000/download/apk`
- the file in this repo: `apk/techfest-group-pass.apk` (use **Raw** on the GitHub page)
- the `techfest-group-pass-apk` artifact of the latest Actions run

Debug-signed, ~3.6 MB, Android 5.1+. The repo is private, so GitHub downloads need a signed-in
account.

1. Copy the APK to the phone and install it (allow "install from unknown sources").
2. Open it and sign in with a booking email — **nothing to configure**. The app ships with the
   hosted API address from [`public/config.js`](public/config.js).
3. Every guest shares that one backend, so nobody types a server URL. There is no server field in
   the app; to change the backend, edit the single line in [`public/config.js`](public/config.js)
   and rebuild.

Rebuild after changing `public/`:

```bash
npm install
npx cap sync android
npm run apk            # android/app/build/outputs/apk/debug/app-debug.apk
```

A local Android build needs JDK 17 + Android SDK 34. GitHub Actions (`.github/workflows/android.yml`)
builds the same APK on every push to `main` and uploads it as the `techfest-group-pass-apk` artifact,
so you can download a fresh APK without a local toolchain. The APK is debug-signed: for Play Store or
wide distribution, build a signed release (`./gradlew assembleRelease`) with your own keystore.

## Backend (two ways to run the same API)

**Hosted — what the APK uses.** [`worker/index.js`](worker/index.js) is the same API on Cloudflare
Workers with D1 for group state:

- API: https://techfest-group-pass-api-x9gfsz-preview.freebuff.site
- Rebuild and redeploy: `npm run build:worker`, then deploy `worker.deploy.json` (Freebuff Sites,
  site `7c4a1f92-3b58-4e07-a9d3-1e9b52c8f604`).
- Sheet write-back needs `GOOGLE_SERVICE_ACCOUNT_JSON` added as a secret to that site's **preview**
  environment (same service-account JSON as below).

**Local.** `server/index.js` is the Express version:

```bash
npm install
npm start                 # http://localhost:3000
```

## Google Sheet

- Spreadsheet: `1yi595VqgXY20ubeW017m1OqWFzXmPeZSmO3cfLfOBFE` (tab gid `0`)
- Columns used: `Payment ID`, `Name`, `Email`, `Team Name`, `Ticket Type`, `Total Males`,
  `Total Females`, `QR Generated`.
- Reading works without credentials through the public CSV export.
- **Writing `QR Generated = Yes` needs a Google service account:**

1. In Google Cloud, create a service account and a JSON key.
2. Share the spreadsheet with the service account's `client_email` as **Editor**.
3. Point the app at the key file:

```bash
GOOGLE_SERVICE_ACCOUNT_JSON=/path/to/service-account.json npm start
# or inline JSON: GOOGLE_SERVICE_ACCOUNT_JSON='{"client_email":...}'
# or GOOGLE_SERVICE_ACCOUNT_EMAIL=... GOOGLE_PRIVATE_KEY='-----BEGIN PRIVATE KEY-----\n...'
```

Optionally `SHEET_ID`, `SHEET_GID`, `QR_COLUMN` (default `L`), `PORT`, `DATA_DIR`, `SESSION_SECRET`.
With Node 24 you can use `node --env-file=.env server/index.js`.

Without a service account the app still works end to end, but the "QR generated" mark is stored in
`data/state.json` and the UI says the sheet was not updated.

## How it works

- `POST /api/login` — checks the email against the sheet, returns a signed session token.
- `GET /api/me` — pass + group state for the signed-in booking.
- `POST /api/pass/generate` — issues the QR (payload is the raw `payment_id`, so it is permanent and
  usable by any external check-in scanner) and sets `QR Generated = Yes`.
- `POST /api/group/join` — joins a booking as leader/friend. Works signed in (roster names come from
  the sheet) or as a guest with name + email. Capacity is `Total Males + Total Females`, leader
  included; duplicates and full groups are rejected.
- `GET /api/group?code=pay_...` — public group summary used by the join screen.

Group rosters live in `data/state.json` (the sheet has no roster column).
