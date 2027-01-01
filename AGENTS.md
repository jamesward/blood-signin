This is a Blood package (`package.blood` + `.blood` files), package and namespace `signin`: passwordless email sign-in (a link and a code) for a Blood HTTP server, with its pages, its mail through blood-smtp, sessions and limits. It consolidates the sign-in of partykidsonly, hey3d, rpms and riverofblood.
Run `blood guide` for syntax/laws, `blood guide std` for typed stdlib signatures, and `blood guide list` for all topics.

## Skills

Follow the `zen-of-projects` Skill (its "Blood Projects" section, and `production-servers.md` for what a server's sign-in must do); this file records only project facts and exceptions. For the Blood language, follow the `blood` Skill; for design, domain modeling, effects and testing strategy, follow `zen-of-james`. They come from the MCP servers in `.mcp.json` and `.kiro/settings/mcp.json`. Read the relevant ones before working.

## MCP

`skills`, and `blood-skill`, which serves the `blood` Skill at the version of the `toolchain:` pin, in `.mcp.json` (enabled in `.claude/settings.json`) and `.kiro/settings/mcp.json`. In Claude Code their tools may be deferred: load them with ToolSearch.

## Build and test

```bash
blood pkg fetch && blood check && blood lint
TESTCONTAINERS_REQUIRED=1 blood test   # needs Docker: postgres_tests.blood runs Postgres
```

`browser_tests.blood` needs Node, Playwright (`playwright` or `playwright-core` where Node finds it: `NODE_PATH`) and Chrome or Chromium (`/usr/bin/google-chrome`, or `CHROME`); `SIGNIN_SHOTS=<dir>` keeps its screenshots. CI installs `playwright-core` and uses the runner's Chrome.

## Layout

- `config.blood`: `signin.Config` (the settings and their defaults), `signin.Site` (the checked form everything takes), `signin.same_site_path` (`next`), `signin.same_origin`.
- `secrets.blood`: secrets, codes, the letters-only link token, and their HMAC-SHA256 hashes (`Site.hash`, `Site.hashes` with the previous key).
- `directory.blood`: `signin.Directory`, which the app writes, `Directory.List`, `signin.address_of`.
- `store.blood`: `signin.Store` and `Store.Memory`; `sql_store.blood`: `Store.Sql` and `signin.migrate` (its own `signin_migrations`).
- `pages.blood`: `signin.Look`, `Look.Plain` and the library's templates; `letters.blood`: `signin.Letters` and `Letters.Plain`.
- `code_page.blood`: the code page's inline script and style (`signin.CODE_SCRIPT`, `signin.CODE_STYLE`), their CSP hashes (`signin.script_hash`, `signin.style_hash`) and `signin.page_policy`, the library pages' Content-Security-Policy. `code_page_tests.blood` checks the page's HTML, that the header's hashes are those of the page's script and style, and Resend code.
- `browser_tests.blood` and `browser/code_page_test.mjs`: the code page in headless Chrome, through `example.Browsed` on a free port.
- `flow.blood`: `signin.routes`, `signin.handle`, `signin.session`, `signin.session_of`, `signin.end_sessions`, `signin.tidy`.
- `example_tests.blood`: `example.Server` (an `http.App` that plugs the library in, the README's), `example.Exchanged`, `example.Worker`, `example.Recorded` (a directory that records `signed_in` in SQLite), and a browser to drive them; `flow_tests.blood` runs each rule through them.
- `store_tests.blood`: `signin.store_rules`, run on `Store.Memory` and SQLite there and on Postgres in `postgres_tests.blood`, which returns early when `testcontainers.should_run()` is `false` and fails instead with `TESTCONTAINERS_REQUIRED=1`, which CI sets.
- `readme_tests.blood`: the README's examples.

## Rules

- Every code example in README.md has a test in `readme_tests.blood` or `example_tests.blood` that runs it (the README's `main` with test layers in place of production's, as it says).
- Each security rule in README.md's "Security" has a test in `flow_tests.blood` or `store_tests.blood`.
- The answer to an address that's nobody's is the same as to one that is: pages, cookies, limits and the work done. Only `smtp.Outbox.put` differs.
- Nothing secret is logged: no code, token, session, address or client address.
- Keep `blood lint` free of findings in this package.

## Maintenance routine

`.factory/MAINTENANCE.md`, run by a scheduled routine.

## Exceptions

- Blood 0.0.30 has no sessions, CSRF or one-time codes (`pkg/http`, `std`): those are this library. It uses `http.Cookie.format`/`get`, `http.Form.parse`, `http.RouterBuilder`, `crypto.hmac.sha256`, `std.crypto.ct_eq`, `std.rand.below`, `std.url.encode_component`, `sql.Db` and `sql.tx_write`.
- `ratelimit` isn't used: its limiters are in memory, and these limits must survive a restart, so they're rows in `signin_counts`, counted in one `INSERT ... SELECT`.
- `sql.migrate` isn't used for the library's tables: it records every version in `schema_migrations`, which the app's migrations use, so `signin.migrate` keeps its own `signin_migrations`.
- `signin.Store` and `signin.Directory` aren't `shareable`: `Store.Sql` needs `sql.Db`, which isn't. A `WorkerHandler` app provides them for each request (`example.Worker`).
- Postgres is `postgres:18-alpine`, the version the servers run.
- `signin.CODE_SCRIPT` (`code_page.blood`) is JavaScript, against zen-of-projects' "Blood, not JavaScript", on purpose, for ease of integration: it's inline in the code page and allowed by its hash, so an app needs no routes, assets or `'wasm-unsafe-eval'` for it. It uses the DOM (`document`, `input`/`keydown`/`pageshow` events, `HTMLFormElement.requestSubmit`, `setSelectionRange`), which Blood 0.0.30 has no binding for outside blood-web. Revisit once blood-web or Blood has a small DOM binding that an inline or same-origin module can use.
- `browser/code_page_test.mjs` is JavaScript: the browser test needs Playwright.
