# Authentication Abstraction Layer

Mumbling Mole uses a provider boundary so application code does not depend directly on the browser authentication SDK. The current implementation is the Netlify Identity adapter.

## Current provider

- `NetlifyIdentityAdapter.js` wraps the Netlify Identity widget.
- `AuthFactory.js` creates the configured provider.
- `credentials-service.js` requests server-side credentials after the server validates the Identity JWT. Each connection fetches a fresh, single-use Mumble token and uses the identity-bound username returned by the server.
- The adapter is configured by `app/config.js` and initialized from `app/index.js`.

The current provider configuration uses the Flexpair identity proxy:

The equivalent non-secret configuration is kept in `app/config.js`; do not copy live deployment configuration or credentials into documentation.

`APIUrl` must point to the identity proxy. Do not replace it with a direct cross-origin `/.netlify/identity/` URL: the proxy supplies the CORS behavior required for login, signup, verification, recovery, and invitation requests.

## Token-hash handling

Netlify Identity puts callback tokens in the URL fragment:

- `#recovery_token=...`
- `#confirmation_token=...`
- `#invite_token=...`

The widget script is deferred and can process a hash before the application has initialized the adapter. `app/index.html` therefore saves an Identity hash in `window.__savedIdentityHash` and removes it from the visible URL. `NetlifyIdentityAdapter.init()` restores the saved hash immediately before widget initialization. The application also checks both the live hash and the saved hash before opening another authentication view.

This keeps recovery, confirmation, and invitation flows on the configured identity proxy and prevents the token from being consumed by an unconfigured widget.

## Provider API

All providers implement the contract in [AuthProvider.js](AuthProvider.js). The Netlify adapter also exposes compatibility helpers that are not part of that contract.

### Initialization and identity

- `async init()`
- `async getCurrentUser()`
- `async getAccessToken()`

The base class supplies `async isAuthenticated()` through `getCurrentUser()` and `getProviderName()` through the class name. Adapters may override these defaults. The Netlify adapter accepts configuration through `async init(config)` and returns `Netlify Identity` from `getProviderName()`.

### User actions

- `async login(email, password)`
- `async logout()`
- `async signup(email, password, metadata)`

### UI and events

- `async openAuth(view)`
- `async closeAuth()`
- `on(event, callback)`
- `off(event, callback)`

The Netlify adapter additionally exposes synchronous `currentUser()`, `open(view)`, and `close()` compatibility helpers. `updateUser()`, `refreshToken()`, and `requestPasswordReset()` are not methods of the current provider contract or adapter.

The Netlify adapter forwards widget events such as `login`, `logout`, `signup`, `error`, and `close`. Event listeners may be registered before `init()`; the adapter attaches them once initialization completes.

## Usage

```javascript
import AuthFactory from './auth/AuthFactory.js';

const auth = AuthFactory.create(window.mumbleWebConfig.auth);
await auth.init(window.mumbleWebConfig.auth?.netlify || {});

auth.on('login', (user) => console.log('Logged in:', user.email));
auth.on('logout', () => console.log('Logged out'));
auth.on('error', (error) => console.error('Auth error:', error));

const user = auth.currentUser();
```

## Local and browser tests

The Playwright configuration loads `.env.test` for the local test account and runs against `https://local.flexpair.app:8443` by default. Keep that file untracked and do not copy passwords, tokens, or other credential values into this README, test output, or issue comments.

Run the authentication browser test with:

```bash
npm run build:local
npm run test:auth
```

The Python auth-server tests can be run independently with:

```bash
npm run test:python
```

## Troubleshooting

### Identity requests return 404, 501, or CORS errors

Check that `APIUrl` is the identity proxy and that the browser is using the current application configuration. A direct cross-origin Netlify Identity endpoint is not the supported request path.

### A recovery or invitation link opens the wrong view

Check that the early script in `app/index.html` stores the hash and that `hasIdentityTokenInHash()` checks both the live hash and `window.__savedIdentityHash`. The signup view must not replace a token-triggered Identity view.

### Credentials are not returned after login

The server-side credential endpoint requires a valid Identity JWT and an active Murmur ICE authenticator. Check the authentication-service and Murmur configuration, including private ICE connectivity and the persistent identity database, but do not log or publish the JWT or any returned credential values.

## Adding another provider

Auth0 is the selected target for the Flexpair hub-login migration; support is not implemented in this submodule. The steps below describe the adapter boundary, not the complete migration procedure. Before starting that migration, return to the Flexpair umbrella root and read its `AGENTS.md`, `AUTH0-MIGRATION-RUNBOOK.md`, `AUTH0-MIGRATION-PLAN.md`, and decisions A-12, A-14, and A-15 in `DECISIONS.md`. Preserve the current Netlify identity, invitation, recovery, proxy, and rollback paths until the umbrella acceptance matrix and explicit approval authorize cutover. See [AGENTS.md](../../AGENTS.md) for the current migration boundary.

1. Extend `AuthProvider` in a new adapter.
2. Implement the provider API and event behavior.
3. Register the adapter in `AuthFactory.js`.
4. Add non-secret configuration to `app/config.js`.
5. Add unit and browser coverage.
6. Update this document without including credential values.
