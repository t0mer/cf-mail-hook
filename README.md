# CloudFlare Email Worker Example

This project is a Cloudflare Worker that processes emails and forwards them to a support center.

Medium post: [here](https://medium.com/@agungdarmanto/how-to-set-up-cloudflare-email-worker-e97b65210a23)

## Installation

1. Clone the repository:

   ```sh
   git clone https://github.com/t0mer/cf-mail-hook.git
   cd cf-mail-hook
   ```

2. Install dependencies:
   ```sh
   npm install
   ```

## Setup

The worker reads its configuration from its environment. Set these in the Cloudflare dashboard (Workers & Pages → your worker → Settings → Variables and Secrets), or from the command line with `wrangler secret put <NAME>`. Do not add them to `wrangler.jsonc`: values defined there overwrite dashboard values on every deploy.

| Variable | Required | Description |
|---|---|---|
| `TICKET_API_URL` | Yes | URL that receives each email as a `POST` JSON request. |
| `API_KEY` | No | If set, sent as `Authorization: Basic <API_KEY>`. Use the base64 value of `user:password`. Leave it unset when the API authenticates with headers. |
| `TICKET_API_HEADERS` | No | JSON object of extra request headers, for example `{"X-Api-Key": "value"}`. `Accept` and `Content-Type` are always set by the worker and cannot be overridden. `Authorization` cannot be overridden when `API_KEY` is set. Store it as a secret, since it may contain credentials. |
| `TRUSTED_AUTHSERV_ID` | Recommended | The authserv-id of the receiving mail server, as it appears at the start of its `Authentication-Results` header. Comments and a version number after it are ignored. When set, mail is forwarded only if that server reports a DMARC pass for the sender's domain; otherwise it is rejected. When unset, sender DMARC is not checked and a warning is logged. The worker does not know Cloudflare's authserv-id, so confirm it on a test message before relying on this check. |
| `SAVE_ATTACHMENTS` | No | Set to `true` to save each attachment to an R2 bucket before forwarding the mail. Any other value, or no value, turns this off. Attachments are still included in the API request. |
| `ATTACHMENTS_BUCKET` | If `SAVE_ATTACHMENTS` is `true` | R2 binding to the bucket `mailhook-attachments`. The GitHub Actions deploy creates the bucket and the binding. |
| `LOG_DB` | No | D1 binding for the email log. When it is set, each forwarded email is recorded with its date, time, sender, subject, message ID and attachments. Rejected mail is logged to `rejected_emails`. The GitHub Actions deploy creates the database `email-log` and the binding. See [Logging to D1](#logging-to-d1). |

### Authenticating to the ticket API

- **Basic auth:** set `API_KEY`. The worker sends it as `Authorization: Basic <API_KEY>`.
- **Header auth:** leave `API_KEY` unset and put the headers in `TICKET_API_HEADERS`. For example, Cloudflare Access service tokens use `CF-Access-Client-Id` and `CF-Access-Client-Secret`. Any other scheme, such as `Authorization: Bearer …`, works the same way.


If `TICKET_API_URL` is missing, the worker rejects every email instead of sending a request. If `TICKET_API_HEADERS` is not a valid JSON object of strings, the worker rejects the email and logs a message that does not include the value.

### Logging to D1

When the `LOG_DB` binding is present, each forwarded email is recorded with its date, time, sender, subject, message ID and attachment list, and each rejected email is recorded with the reason it was rejected. A failed D1 write is logged and does not affect the sender.

The GitHub Actions deploy creates the database `email-log` if it does not exist, applies each SQL file in `migrations/`, and binds it as `LOG_DB`. The database ID is looked up at deploy time and is not stored in the repository.

To set it up without the workflow, create the database, apply the schema, and bind it in the dashboard (Settings → Bindings → D1 database):

```sh
npx wrangler d1 create email-log
npx wrangler d1 execute email-log --remote --file migrations/0001_create_email_log.sql
```

Tables:

- `emails` has `id`, `received_date` (`YYYY-MM-DD`), `received_time` (`HH:MM:SS`), `sender_name`, `sender_email`, `subject`, and `message_id`.
- `email_attachments` has `email_id`, `position`, `filename`, `mime_type`, `size_bytes`, and `stored_key` (the R2 key, or `NULL` when `SAVE_ATTACHMENTS` is off).
- `rejected_emails` has `id`, `received_date`, `received_time`, `sender_email`, `subject`, `message_id`, `reason`, and `api_status`. The sender and subject are `NULL` when they could not be read, for example for a message that is too large. `api_status` is set only when the ticket API refused the mail. `reason` is one of:
  - `config_missing`: `TICKET_API_URL` is not set.
  - `too_large`: the message is over 10 MiB.
  - `sender_not_verified`: `TRUSTED_AUTHSERV_ID` is set and the sender's DMARC pass was not found.
  - `no_from`: the message has no usable `From` address.
  - `bucket_missing`: `SAVE_ATTACHMENTS` is `true` but the R2 binding is missing.
  - `api_rejected`: the ticket API returned an error. `api_status` holds its HTTP status.
  - `processing_error`: parsing, saving attachments or contacting the API failed.

The body of a rejected email is never stored.

Dates and times are UTC.

### Saving attachments to R2

The GitHub Actions deploy creates the bucket `mailhook-attachments` if it does not exist and binds it as `ATTACHMENTS_BUCKET`. To set it up without the workflow, create a bucket in the dashboard (R2 Object Storage) and bind it as `ATTACHMENTS_BUCKET` (Settings → Bindings → R2 bucket).

Set `SAVE_ATTACHMENTS` to `true` to turn saving on.

Each attachment is stored at `<sha256 of the raw message>/<index>-<filename>` with its MIME type as the content type. The key comes from the message bytes, not the `Message-ID`, so a sender cannot overwrite another message's attachments. A retry of the same mail overwrites its own copies. If the bucket binding is missing while saving is enabled, the worker rejects the mail. If the mail is rejected after its attachments were saved (for example, the ticket API fails), those attachments are deleted again.

## Behaviour

- Messages larger than 10 MiB are rejected before parsing.
- Mail without a usable `From` address is rejected.
- The body is the plain-text part, or the HTML part converted to text. Only the first 1,000,000 characters of HTML are converted. A message with no body is sent with `"message": ""`.
- Attachment names keep only the last path segment, with control characters removed. Attachment MIME types that are not valid tokens become `application/octet-stream`.
- `message_id` is the `Message-ID` header. If that header is missing, it is `sha256:` followed by a hash of the raw message, so retries of the same mail produce the same ID.
- Requests to the ticket API time out after 10 seconds. Network errors, `429` and `5xx` responses are retried twice, after 500 ms and 1.5 s. Other `4xx` responses are not retried. If the API still fails, the mail is rejected.
- When the ticket API returns an error, the log records the HTTP status only, never the response body.

### Dashboard

The worker also serves a dashboard at its URL. It has an overview with totals, trends and charts, a list of forwarded emails, a list of rejected emails, and downloads for saved attachments. The app is built with React, Tailwind CSS and Recharts from `dashboard/`, and it is served from the worker's static assets.

The dashboard is off until both of these secrets are set on the worker:

| Secret | Value |
|---|---|
| `DASHBOARD_USER` | The username to sign in with. The secret is named `DASHBOARD_USER`, not `DASHBOARD_USERNAME`. |
| `DASHBOARD_PASSWORD` | The password to sign in with. Use a long, unique password. |

Set them from the command line with `npx wrangler secret put DASHBOARD_USER` and `npx wrangler secret put DASHBOARD_PASSWORD`, or in the Cloudflare dashboard under Workers & Pages → your worker → Settings → Variables and Secrets. The deploy workflow does not set them, and a deploy keeps the values already stored. While they are unset, every request to the worker's URL returns `404`.

Signing in is done on the login page, which posts the credentials to `/api/login`. A successful sign-in sets an `HttpOnly`, `Secure`, `SameSite=Strict` session cookie that lasts 12 hours. Sign-out clears it. Changing `DASHBOARD_PASSWORD` ends every existing session.

Screenshots (light and dark themes, desktop and phone widths):

| Overview (light) | Overview (dark) |
|---|---|
| ![Overview in light theme](assets/screenshots/overview-light.png) | ![Overview in dark theme](assets/screenshots/overview-dark.png) |

| Sign in | Forwarded on a phone |
|---|---|
| ![Sign-in page](assets/screenshots/login.png) | ![Forwarded emails on a phone](assets/screenshots/mobile-forwarded.png) |

Endpoints (all but the first two need a session cookie):

| Method and path | Purpose |
|---|---|
| `GET /` and the app's files | The dashboard. Signing in is needed for the data, not for the page. |
| `POST /api/login` | Body `{"username": "...", "password": "..."}` as JSON. Sets the session cookie. |
| `POST /api/logout` | Clears the session cookie. |
| `GET /api/session` | Returns `{"user": "..."}` when signed in, `401` otherwise. |
| `GET /api/summary` | Totals, the same totals for the previous period, a daily series, rejection reasons and top senders. Query: `from`, `to` (`YYYY-MM-DD`, UTC, inclusive; default: the last 30 days, at most 366 days). |
| `GET /api/emails` | Forwarded emails with their attachments. Query: `q`, `from`, `to`, `limit` (max 100), `offset`. |
| `GET /api/rejected` | Rejected emails. Query: `q`, `from`, `to`, `reason`, `limit`, `offset`. |
| `GET /api/emails/{id}/attachments/{position}` | Downloads a saved attachment as `application/octet-stream` with `Content-Disposition: attachment`. |

The overview compares each total with the period of the same length just before the selected range. For rejected mail, a rise is shown in red.

Dates are `YYYY-MM-DD` and match the UTC date in the log. Attachments are always sent as downloads, never rendered in the browser.

Anyone who can open the URL and sign in can read every logged email and attachment. The sign-in form has no rate limit of its own, so use a strong password and add the rate limiting rule below. Also consider Cloudflare Access if the dashboard is reachable from outside your organisation.

#### Rate limiting the sign-in

Cloudflare rate limiting rules apply only to a zone, which is a domain on your Cloudflare account. The `workers.dev` URL is not a zone, so attach a custom domain to the worker first:

1. Make sure the domain's DNS is managed by Cloudflare.
2. Open Workers & Pages → your worker → Settings → Domains & Routes → Add → Custom domain. Enter a host such as `mail.example.com` and save.
3. Open the domain in Cloudflare and go to Security → WAF → Rate limiting rules. Depending on the dashboard version, this may appear as Security → Security rules. Choose Create rule.

Use these values. Replace `mail.example.com` with your host.

| Setting | Value |
|---|---|
| Rule name | `Dashboard sign-in` |
| Expression (custom filter) | `(http.host eq "mail.example.com" and http.request.method eq "POST" and http.request.uri.path eq "/api/login")` |
| Counting characteristics | IP address |
| Period | 1 minute |
| Requests | 5 |
| Action | Block |
| Duration | 10 minutes |

If the dashboard asks for the raw expression, use:

```
(http.host eq "mail.example.com" and http.request.method eq "POST" and http.request.uri.path eq "/api/login")
```

Save and deploy the rule. To test it, submit the sign-in form with a wrong password six times within a minute; the sixth attempt should be blocked. The free plan allows only a limited number of rate limiting rules, and the period and threshold options depend on your plan.

#### Working on the dashboard app

```sh
npm run build:dashboard                 # installs and builds dashboard/dist, which the worker serves
cd dashboard && npm run dev             # Vite dev server on port 5173; proxies /api to wrangler dev on 8787
cd dashboard && npm test                # component and helper tests
```

`npm run deploy` builds the dashboard first (through the `predeploy` script). `wrangler deploy` on its own needs `dashboard/dist` to exist, because the assets directory is part of the worker's configuration.

## Testing

The worker's tests use Vitest and cover the email handler, the D1 log, the dashboard API and its sign-in:

```sh
npm run test
```

The dashboard app has its own tests (sign-in form, formatting helpers):

```sh
cd dashboard && npm test
```

Type checks: `npx tsc --noEmit` for the worker and `cd dashboard && npm run typecheck` for the app.

### Project layout

| Path | Contents |
|---|---|
| `src/index.ts` | Email handler and the HTTP entry point for the dashboard. |
| `src/dashboard.ts`, `src/dashboard-session.ts`, `src/dashboard-summary.ts` | Dashboard API, sign-in sessions and the overview summary. |
| `dashboard/` | React app: sign-in page, overview, Forwarded and Rejected lists. Built to `dashboard/dist`. |
| `migrations/` | D1 schema, applied on each deploy. |
| `scripts/` | Deploy helpers: create the bucket and database, and set worker secrets. |
| `assets/screenshots/` | Screenshots used in this README. |

## Deployment

Deploy the Cloudflare Worker using Wrangler:

```sh
npm run deploy
```

`npm run deploy` builds the dashboard first, so `dashboard/dist` must exist for `wrangler deploy` to upload it. Run `npm run build:dashboard` on its own to build the app without deploying.

### GitHub Actions

The workflow in `.github/workflows/deploy.yml` runs the typecheck, the worker tests, the dashboard build and its tests on every push and pull request. On a push to `main` it also deploys the worker. It can also be started by hand:

- **Actions tab:** open **Test and deploy**, choose **Run workflow**, and select `main`.
- **Command line:** `gh workflow run deploy.yml --ref main`

A manual run from any other branch runs only the tests. The deploy job runs only for `main`, so a feature branch cannot deploy to production.

Each deploy creates the R2 bucket `mailhook-attachments` and the D1 database `email-log` if they are missing, applies the D1 schema, and binds both to the worker (see [Logging to D1](#logging-to-d1) and [Saving attachments to R2](#saving-attachments-to-r2)). A binding with the same name set in the dashboard is replaced on deploy.

The repository needs two secrets (Settings → Secrets and variables → Actions):

| Secret | Description |
|---|---|
| `CLOUDFLARE_API_TOKEN` | API token for the account with **Workers Scripts: Edit**, **Workers R2 Storage: Edit** and **D1: Edit** permissions. |
| `CLOUDFLARE_ACCOUNT_ID` | The account ID shown in the Cloudflare dashboard. |
| `TICKET_API_URL` | Optional. Stored on the worker on each deploy. See [Setup](#setup). |
| `SAVE_ATTACHMENTS` | Optional. Set to `true` to save attachments to R2. Stored on the worker on each deploy. |

If `TICKET_API_URL` or `SAVE_ATTACHMENTS` is not set in the repository, the deploy leaves the value already on the worker unchanged. If one cannot be stored, for example because a plain-text variable with the same name exists, the deploy logs a warning and continues.
