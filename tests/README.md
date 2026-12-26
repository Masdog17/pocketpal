# PocketPal tests

Run from the project folder:

```sh
node tests/run.js
```

These tests are only for developers. PocketPal is still one plain `index.html` file with no build step.

The tests use Node.js and Playwright with Chromium or Google Chrome. Playwright can be installed globally or in a separate folder; set `PLAYWRIGHT_MODULE` to its path if the tests cannot find it. Set `CHROME_PATH` to choose a browser. Set `TEST_FILTER` to part of a test name to run only matching tests.

Each browser test uses a fresh, temporary browser profile and a local web server. The tests do not touch the live site or anyone's saved data.

The account tests start the real Cloudflare Worker runtime with `wrangler dev --local` and temporary storage. Install Wrangler for development, or set `WRANGLER` to the Wrangler executable. The tests look in `relay/node_modules`, the project's `node_modules`, a neighboring `trip-planner` project, and `PATH`.
