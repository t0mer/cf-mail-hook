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
| `ATTACHMENTS_BUCKET` | If `SAVE_ATTACHMENTS` is `true` | R2 binding to the bucket. It is set per deployment, not in `wrangler.jsonc`, because the bucket name differs for each account. |
| `LOG_DB` | No | D1 binding for the email log. When it is set, each forwarded email is recorded with its date, time, sender, subject, message ID and attachments. Rejected mail is not logged. It is set per deployment, not in `wrangler.jsonc`, because the database ID differs for each account. See [Logging to D1](#logging-to-d1). |

### Authenticating to the ticket API

- **Basic auth:** set `API_KEY`. The worker sends it as `Authorization: Basic <API_KEY>`.
- **Header auth:** leave `API_KEY` unset and put the headers in `TICKET_API_HEADERS`. For example, Cloudflare Access service tokens use `CF-Access-Client-Id` and `CF-Access-Client-Secret`. Any other scheme, such as `Authorization: Bearer …`, works the same way.


If `TICKET_API_URL` is missing, the worker rejects every email instead of sending a request. If `TICKET_API_HEADERS` is not a valid JSON object of strings, the worker rejects the email and logs a message that does not include the value.

### Logging to D1

When the `LOG_DB` binding is present, each forwarded email is recorded with its date, time, sender, subject, message ID and attachment list. Mail that is rejected is not logged. A failed D1 write is logged and does not affect the sender.

1. Create the database and apply the schema in `migrations/`:

   ```sh
   npx wrangler d1 create email-log
   npx wrangler d1 migrations apply email-log --remote
   ```

2. Bind it as `LOG_DB`, either in the dashboard (Settings → Bindings → D1 database) or in `wrangler.jsonc`:

   ```jsonc
   "d1_databases": [
     { "binding": "LOG_DB", "database_name": "email-log", "database_id": "<database-id>" }
   ]
   ```

Tables:

- `emails` has `id`, `received_date` (`YYYY-MM-DD`), `received_time` (`HH:MM:SS`), `sender_name`, `sender_email`, `subject`, and `message_id`.
- `email_attachments` has `email_id`, `position`, `filename`, `mime_type`, `size_bytes`, and `stored_key` (the R2 key, or `NULL` when `SAVE_ATTACHMENTS` is off).

Dates and times are UTC.

### Saving attachments to R2

1. Create a bucket in the Cloudflare dashboard (R2 Object Storage).
2. Bind it as `ATTACHMENTS_BUCKET`, either in the dashboard (Settings → Bindings → R2 bucket) or in `wrangler.jsonc`:

   ```jsonc
   "r2_buckets": [
     { "binding": "ATTACHMENTS_BUCKET", "bucket_name": "<your-bucket>" }
   ]
   ```

3. Set `SAVE_ATTACHMENTS` to `true`.

Each attachment is stored at `<sha256 of the raw message>/<index>-<filename>` with its MIME type as the content type. The key comes from the message bytes, not the `Message-ID`, so a sender cannot overwrite another message's attachments. A retry of the same mail overwrites its own copies. If the bucket binding is missing while saving is enabled, the worker rejects the mail. If the mail is rejected after its attachments were saved (for example, the ticket API fails), those attachments are deleted again.

## Behaviour

- Messages larger than 10 MiB are rejected before parsing.
- Mail without a usable `From` address is rejected.
- The body is the plain-text part, or the HTML part converted to text. Only the first 1,000,000 characters of HTML are converted. A message with no body is sent with `"message": ""`.
- Attachment names keep only the last path segment, with control characters removed. Attachment MIME types that are not valid tokens become `application/octet-stream`.
- `message_id` is the `Message-ID` header. If that header is missing, it is `sha256:` followed by a hash of the raw message, so retries of the same mail produce the same ID.
- Requests to the ticket API time out after 10 seconds. Network errors, `429` and `5xx` responses are retried twice, after 500 ms and 1.5 s. Other `4xx` responses are not retried. If the API still fails, the mail is rejected.
- When the ticket API returns an error, the log records the HTTP status only, never the response body.

## Testing

Run the tests using Vitest:

```sh
npm run test
```

## Deployment

Deploy the Cloudflare Worker using Wrangler:

```sh
npm run deploy
```

### GitHub Actions

The workflow in `.github/workflows/deploy.yml` runs the typecheck and tests on every push and pull request. On a push to `main` it also deploys the worker. It can also be started by hand:

- **Actions tab:** open **Test and deploy**, choose **Run workflow**, and select `main`.
- **Command line:** `gh workflow run deploy.yml --ref main`

A manual run from any other branch runs only the tests. The deploy job runs only for `main`, so a feature branch cannot deploy to production.

The repository needs two secrets (Settings → Secrets and variables → Actions):

| Secret | Description |
|---|---|
| `CLOUDFLARE_API_TOKEN` | API token with permission to edit Workers scripts for the account. |
| `CLOUDFLARE_ACCOUNT_ID` | The account ID shown in the Cloudflare dashboard. |
