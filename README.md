# CloudFlare Email Worker Example

This project is a Cloudflare Worker that processes emails and forwards them to a support center.

Medium post: [here](https://medium.com/@agungdarmanto/how-to-set-up-cloudflare-email-worker-e97b65210a23)

## Installation

1. Clone the repository:

   ```sh
   git clone https://github.com/adarmanto/cloudflare-email-worker-example.git
   cd cloudflare-email-worker-example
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
| `API_KEY` | Yes | Sent as `Authorization: Basic <API_KEY>`. Use the base64 value of `user:password`. |
| `TICKET_API_HEADERS` | No | JSON object of extra request headers, for example `{"X-Api-Key": "value"}`. The `Authorization`, `Accept` and `Content-Type` headers are always set by the worker and cannot be overridden. Store it as a secret, since it may contain credentials. |

If `TICKET_API_URL` or `API_KEY` is missing, the worker rejects every email instead of sending a request. If `TICKET_API_HEADERS` is not a valid JSON object of strings, the worker rejects the email and logs a message that does not include the value.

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
