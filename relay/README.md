# PocketPal purchase relay and accounts

A small Cloudflare Worker with one SQLite-backed Durable Object per pairing. It is not deployed yet. The PocketPal app remains a single HTML file and does not need a build step.

## Deploy later

1. Sign in to a Cloudflare account. From this folder, run `npx wrangler login`.
2. Check `ALLOWED_ORIGINS` in `wrangler.jsonc`. It defaults to `https://masdog17.github.io`.
3. Recommended: after the first deployment, set a setup password with `npx wrangler secret put PAIRING_SECRET`. When this secret exists, PocketPal asks for it when creating a new connection. This prevents strangers from creating queues on your relay.
4. Run `npx wrangler deploy`. Cloudflare creates the Durable Object storage from the migration in the config.
5. Copy the deployed `https://…workers.dev` address into PocketPal's **Settings → Account → Change server**, or into **Settings → Automatic purchases → Connect iPhone**. To fill it in automatically for both features for everyone, set `RELAY_DEFAULT` in `index.html` and raise the cache version in `sw.js`.

For local development, run `npx wrangler dev`. Account requests from localhost, 127.0.0.1 and [::1] are allowed while `ALLOW_LOCAL_DEV` is `true`; set it to `false` to allow only the origins in `ALLOWED_ORIGINS`. For automatic purchases during local development, add the local PocketPal origin to `ALLOWED_ORIGINS`.

## How it works

- PocketPal creates a separate connection for each child and generates two random codes.
- The Shortcut receives only the sending code. It can add purchases but cannot read or delete them.
- PocketPal keeps the reading code on the device. Neither code is included in backup files. The relay stores only hashes of the codes.
- The relay keeps purchases until PocketPal saves them and acknowledges their IDs. If acknowledgement fails, PocketPal receives the same IDs again and ignores duplicates.
- A connection can hold up to 200 waiting purchases. Further purchases are rejected with an error rather than deleting older ones.
- Disconnecting or erasing all data deletes the connection and its waiting purchases. If the device is offline, deletion is retried when PocketPal is online again.
- A connection unused for 365 days is deleted automatically.

The free Cloudflare plan should cover normal family use, within its daily limits. If a limit is reached, requests fail until the limit resets.

Restoring an older PocketPal backup restores the data from that backup. Purchases already collected from the relay before the backup was restored cannot be downloaded again.

## Accounts and sync

PocketPal works without an account. An optional account lets a family use the same kids, balances, goals, purchases, allowances, badges and settings on several devices.

- Accounts use a username and password. There is no email and no password reset.
- The browser runs the password through PBKDF2-SHA256 with 600,000 iterations and sends only the resulting key. The Worker stores a salted hash of that key.
- Each account has its own SQLite-backed Durable Object, separate from the purchase relay queues, in the same Worker.
- PocketPal syncs after saving, when it opens or comes back into focus, and when the device comes back online. If two devices changed their data separately, the most recently changed complete copy wins.
- Signing out can keep the data on the device or remove it. **Erase all data** signs the device out and keeps the online account. **Delete account** removes the online account.
- Automatic purchase connections stay on the device where they were connected. Purchases collected by that device sync to the account afterward.
- The stored account data includes the parent PIN so the same PIN works on every device. It is not end-to-end encrypted.
