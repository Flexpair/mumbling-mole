# Testing Mumbling Mole

The repository uses Jest for JavaScript unit tests, Python tests for the authentication service, and Playwright for browser integration tests. The complete local command also runs the dependency audit.

## Prerequisites

The recommended environment is the Dev Container defined in `.devcontainer/`. Its Compose project provides:

- the development container (`mumble`),
- the Murmur server (`murmur`) at `murmur:64738`,
- Murmur's private ICE interface and the auth server's callback endpoint,
- nginx at the browser-facing local URL, and
- the supporting Guacamole services.

The Playwright suite needs the Murmur service and the ICE authenticator to be attached before Mumble credentials can be issued. If `murmur:64738` refuses connections or the auth endpoint returns 503, restart the complete Compose/Codespaces environment rather than trying to start Murmur from inside the development container.

Keep test credentials in the untracked `.env.test` file. The Playwright configuration loads that file but does not provide credential values in the repository.

## Quick start

In the running Dev Container, rebuild and restart the application with `npm run build:local` before testing, as required by [AGENTS.md](../AGENTS.md).

```bash
# Rebuild and restart before tests
npm run build:local

# Full local suite: Jest, Python, Playwright, dependency audit
npm test

# JavaScript unit tests
npm run test:unit
npm run test:unit:coverage

# Authentication service tests
npm run test:python

# Browser tests
npm run test:playwright
npm run test:auth
npm run test:loopback
npm run test:loopback:headed
npm run test:loopback:debug

# Dependency and documentation checks
npm run audit:ci
npm run check:deps
npm run validate:markdown
```

## Jest unit tests

Jest uses the jsdom environment and Node's experimental VM module support. It discovers JavaScript tests matching:

```text
**/__tests__/**/*.test.js
```

The environment is defined in `jest.jsdom-environment.cjs` on top of `@jest/environment-jsdom-abstract`, so it uses the `jsdom` version pinned in `package.json`. Every test runs in it by default; do not add `@jest-environment jsdom` docblocks, because `jest-environment-jsdom` is not installed.

Playwright files under `tests/playwright/` are excluded from Jest. Coverage is collected from `app/**/*.js` with generated files, entry-point barrels, and AudioWorklet processors excluded. The configured global minimums are 80% for statements, branches, functions, and lines.

The unit runner is:

```bash
node --experimental-vm-modules node_modules/jest/bin/jest.js
```

Use the npm scripts instead of invoking the runner directly so the repository configuration remains applied.

## Python authentication tests

`npm run test:python` runs `auth-server/test_server.py`. These tests cover the server-side authentication and credential endpoint without publishing any credential values.

## Playwright browser tests

Playwright is configured in `playwright.config.js` with `testDir: './tests/playwright'` and Chromium as the test browser. The default base URL is:

```text
https://local.flexpair.app:8443
```

Set `PLAYWRIGHT_BASE_URL` when a different test endpoint is intentional. The configuration grants microphone permission, uses a fake microphone, runs audio tests sequentially with one worker, and stores reports and failure artifacts under `test-results/` and `playwright-report/`.

The main scenarios are:

- invalid authentication credentials;
- audio loopback and 440 Hz frequency detection;
- muting in loopback mode and clearing the frequency display.

See [tests/playwright/README.md](playwright/README.md) for the browser-specific workflow.

## Verify ICE authenticator

From the running Dev Container:

1. Run `docker compose up` and confirm Murmur's log contains `Registered authenticator`.
2. Set `IDENTITY_AUTH_HEADER` to an Authorization header containing a valid identity JWT, send it to the credential endpoint, and confirm HTTP 200 with `mumbleUsername` and `mumblePassword`:

   ```bash
   curl -i -X POST https://local.flexpair.app:8443/api/credentials \
    -H "$IDENTITY_AUTH_HEADER"
   ```

3. Connect with the returned username and token in the web client; confirm login succeeds. Retry with that same username and token and confirm the second login is rejected.

## CI gates

`.github/workflows/docker-image.yml` runs these gates before building the production Docker image:

1. dependency installation with `npm ci --ignore-scripts`;
2. `npm run audit:ci`;
3. `npm run check:deps`;
4. Jest coverage tests;
5. Python authentication tests;
6. Jest coverage-threshold reporting;
7. Docker `prod` stage build.

The Docker workflow does not run Playwright because the browser suite requires the Compose Murmur service. Run Playwright in the Dev Container or another environment with the required services.

`.github/workflows/validate-markdown.yml` validates Markdown structure on pull requests that change Markdown files and on relevant pushes to `lite` and `main`.

## Test artifacts and safety

Playwright traces, videos, screenshots, JSON results, HTML reports, Jest coverage, and generated build output are local artifacts. Do not commit them. Do not copy passwords, JWTs, API keys, or returned Mumble/Guacamole credentials into test output, documentation, or issue comments.
