# blood-signin

Passwordless email sign-in for a [Blood](https://github.com/anomalyco/blood) HTTP server. Package
and namespace `signin`. The server plugs it in and gets the pages, the mail (through
[blood-smtp](https://github.com/jamesward/blood-smtp)), sessions, and limits on asking and
guessing. It came out of the sign-in code of four servers: partykidsonly, hey3d, rpms and
riverofblood.

- **A link and a code in one mail.** The link works in any browser, after a button on its page:
  opening it signs nobody in, so a mail scanner that opens links can't use it up. The code has 6
  digits and works only in the browser that asked for it (`code_scope: .ThisBrowser`, the
  default) or in any browser that knows the address (`.AnyBrowser`).
- **No signing up.** The app's `signin.Directory` says who may sign in, and is asked again on
  every session lookup, so taking someone off works at once. The library gives back the app's
  own account id.
- **The same answer whether or not the address is someone's.** The same pages, the same cookies
  and the same limits, and the same work: mail goes through `smtp.Outbox`, never in the request.
- **Secrets stored as keyed hashes.** Links, codes, sessions and counters are kept as
  HMAC-SHA256 under a server key, which can be rotated.
- **Limits in the database,** so a restart doesn't reset them: per client, per address (15
  minutes and a day), and tries per code. A wrong guess never locks out the link or the account.
- **Sessions for 30 days,** renewed after a day of use, in a `__Host-` cookie. `signin.end_sessions`
  signs someone out everywhere.
- **Each form posts, then redirects,** so a reload never sends an address or a code again, and
  every `POST` is checked for its origin.
- **Storage** in the app's database through `sql.Db` (Postgres or SQLite), or in memory for tests.

> Blood is pre-alpha, and so is this library.

## Plugging it in

The settings, checked once at start:

```blood
signin.Site.from(signin.Config {
    public_url: "https://example.com",
    key: std.Redacted.new(""),
    app_name: "Example",
    first_route: 100,
}.with_env_keys())?
```

`with_env_keys` reads the key from `SIGNIN_KEY`; the other settings have
[defaults](#settings). `signin.Site.from` fails with `signin.BadConfig`, which names the setting,
when something can't work: no key, a `public_url` with a path, and so on.

In the app's `http.App`, `signin.routes` adds the library's routes to the router, with ids from
`first_route` on (`signin.ROUTE_COUNT` of them): by default `signin.FIRST_ROUTE`, 4,000,000,000,
far above an app's own ids, which count up from 0. `signin.handle` answers a request to one of
them, and `None` to any other. `signin.session` says whose a request is, and `Session.attach` puts a
renewed cookie on the answer:

```blood
pub layer example.Server(s: signin.Site): http.App needs { signin.Directory, signin.Store, signin.Look, signin.Letters, smtp.Outbox, std.Log, std.sys.Clock, std.sys.Random, crypto.Crypto } {
    fn routes(mut b: http.RouterBuilder) fails { http.RouteConflict } {
        b.add(.Get, "/", example.HOME)?
        b.add(.Post, "/note", example.NOTE)?
        signin.routes(s, mut b)?
    }

    fn handle(mut req: http.Request) -> http.Response {
        if http.unmatched_response(req) is .Some(r) { return r }
        // The proxy in front appends the client's address to `X-Forwarded-For`: its last hop.
        let client = example.last_hop(req.header("x-forwarded-for") ?? "")
        if signin.handle(s, req, client) is .Some(r) { return r }
        let who = try signin.session(s, req)
        let .Ok(found) = who else { return http.Response.text(503, "Try again in a minute.") }
        let .Some(se) = found else {
            let path = std.text.from_utf8_lossy(req.path())
            return http.Response { status: 303, content_type: "text/plain", headers: "Location: ${s.sign_in_path(path)}\r\n", body: .Text("") }
        }
        let r = match req.route_id() {
            example.NOTE => if signin.same_origin(s, req) { http.Response.text(200, "Noted.") } else { http.Response.text(403, "Not from here.") },
            _ => http.Response.text(200, "Hello ${se.account}. Sign out: POST ${s.sign_out_path()}"),
        }
        se.attach(move r)
    }
}
```

- `client` is what the limits count by. Only the app knows which proxies it trusts, so it passes
  the client's address: on Heroku, the last hop of `X-Forwarded-For`.
- `s.sign_in_path(next)` is the sign-in page that goes back to `next` afterwards, and
  `s.sign_out_path()` is the `action` of a sign-out form (a `POST`).
- `signin.same_origin(s, req)` is the check the library makes on its own forms: use it on the
  app's.
- `signin.session_of(s, cookie_header)` is `signin.session` for code that has only the request's
  `Cookie` header, such as a service that `@derive(http.Api)` hands it to
  (`@http.headers(who: "Cookie")`). It renews the session the same, but only a handler that has
  the answer can `attach` the new cookie: ask `signin.session` there too.
- Log requests by their route pattern (`req.route_pattern()`), not their path: a link's path
  holds its token.

In `main`, provide the library's services once, with the outbox and its deliverer, then run the
library's migrations beside the app's:

```blood
provide { crypto.awslc.Sys, crypto.awslc.Live, tls.awslc.Sys, tls.awslc.Live, sql.pg.Open(db), signin.Store.Sql, app.People, signin.Look.Plain, signin.Letters.Plain, smtp.Outbox.Memory(1_000), smtp.Mailer.Live(mail), example.Server(site) } {
    let _ = sql.migrate(app.migrations())?
    let _ = signin.migrate()?
    let mailer = fork { smtp.deliver() }
    // ... a ticker that calls signin.tidy(site) every few minutes, and http.serve(port) ...
}
```

`readme_tests.blood` runs this server with `sql.sqlite.Memory` and `smtp.Mailer.Memory`, and
`flow_tests.blood` runs every rule below through it.

### `http.Exchange` and `http.WorkerHandler`

An `http.Exchange` answers with `.Reply(r)` where `signin.handle` gives `.Some(r)`
(`example.Exchanged` in `example_tests.blood`). The library's services aren't `shareable`, as
`sql.Db` isn't, so an `http.WorkerHandler` provides them for each request over a shared pool:
`provide { sql.pg.Pooled(pool), signin.Store.Sql, ... } { signin.handle(s, req, client) }`
(`example.Worker`). The `http.Exchange` in front adds the library's routes so that they run
there: `signin.routes(s, mut b, http.RoutePolicy { body_plan: .Worker {} })`.

## Settings

| `signin.Config` | Default | |
|---|---|---|
| `public_url` | (required) | Scheme and host, no path: `https://example.com`. Links go there, only forms from there are taken, and `https` makes the cookies `__Host-` and `Secure`. `http` is for development. |
| `key` | (required) | At least 32 bytes (`openssl rand -hex 32`). From `SIGNIN_KEY` with `with_env_keys`. |
| `previous_key` | `""` | The key being replaced (`SIGNIN_PREVIOUS_KEY`): its links, codes and sessions still work, and a session moves to `key` the first time it's seen. |
| `app_name` | (required) | For pages and mail. |
| `first_route` | `signin.FIRST_ROUTE` (4,000,000,000) | The first of the `signin.ROUTE_COUNT` (9) route ids the library takes. Set it if the app's ids reach that high. |
| `prefix` | `"/signin"` | Where its pages are. |
| `home` | `"/"` | Where a sign-in goes with no `next`. |
| `code_scope` | `.ThisBrowser` | Where the code works. |
| `cookie` | `"session"` | The session cookie's name; the others are `<cookie>-signin` and `<cookie>-check`. |
| `dev_key` | `""` | Turns on `<prefix>/dev`. |
| `limits.client` | 10 per 15 minutes | Mails asked for from one `client`. |
| `limits.address` | 3 per 15 minutes | Mails asked for to one address, whoever asks. |
| `limits.address_day` | 10 per day | The same, in a day. |
| `limits.tries` | 5 | Codes typed against one mailed code. |
| `lifetimes.login_ms` | 15 minutes | A link and a code. |
| `lifetimes.session_ms` | 30 days | A session since it was last renewed. |
| `lifetimes.renew_after_ms` | 1 day | A session this old gets a new expiry and a new cookie. |

Environment variables: `SIGNIN_KEY` and `SIGNIN_PREVIOUS_KEY`, when the app calls `with_env_keys`.

### Which code scope

`.ThisBrowser` binds the code to a random secret in a 15-minute cookie of the browser that asked,
so someone who sees the mail, or the code over someone's shoulder, can't use it in another
browser. A browser that blocks cookies is told so, and to use the link, which still works. This
is the default. `.AnyBrowser` lets the code work in any browser that knows the address: handier
for someone who reads their mail on their phone and signs in on a computer without opening the
link there, and weaker in the same measure.

## Routes

Under `prefix`:

| Route | |
|---|---|
| `GET /signin` | The address form (`?next=` a same-site path). Signed in already, it goes on to `next`. |
| `POST /signin` | Mails a link and a code, then redirects to `/signin/code`. |
| `GET /signin/code` | The code form, for the address in the step's cookie. |
| `POST /signin/code` | Signs in with the code, or redirects back with what went wrong. |
| `POST /signin/resend` | Mails a new link and code to the address in the step's cookie, in place of the last ones, under the same limits as `POST /signin`, then redirects to `/signin/code`. |
| `GET /signin/link/{token}` | The link's page: a button, and nothing more. |
| `POST /signin/link` | Signs in with the link. |
| `POST /signin/out` | Signs out. |
| `GET /signin/dev?as=<address>&key=<dev_key>` | Signs in without mail, when `dev_key` is set; 404 otherwise. |

They're pages for a browser, with forms: there's no JSON API.

### The code page

The code is one field, labelled "Code", with `autocomplete="one-time-code"` and
`inputmode="numeric"`, and a button: that's the page without script, and what a screen reader
meets. A small inline script (`signin.CODE_SCRIPT`) lays the field, unseen, over six boxes that
show what it holds, so typing fills them from the left, Backspace empties them, and pasting a
whole code ("123 456", "123-456") or the browser's one-time-code autofill fills all six. Once the
field has six digits the form sends itself, once: shown again by Back, the page starts empty.
Under the boxes, **Resend code** posts to `/signin/resend`.

Its style is inline too (`signin.CODE_STYLE`), so `signin.Look.Plain` and the app's look both
have it. Its rules start with `.signin-code`, so that they win over the app's rules for every
`form`, `input` or `button`. To restyle the boxes, write rules at least as specific, after it:
`.signin-code .signin-boxes span` (and `span.next`, the box the next digit goes in) and
`.signin-code .signin-resend button`.

Every page of the library has `Content-Security-Policy: ${signin.page_policy()}`, which allows
the script and the style by their hashes and nothing inline besides. An app that sets its own
policy on these pages adds `signin.script_hash()` to its `script-src` and `signin.style_hash()` to
its `style-src` (each is a quoted `'sha256-...'`):

```blood
let policy = "default-src 'none'; script-src ${signin.script_hash()}; style-src 'self' ${signin.style_hash()}; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
```

After signing in, the browser goes to `next` if it's a path on this site (one `/` first, no `//`,
no backslash, no space or control character), else to `home`. Errors are shown on the page they
redirect to.

## Who may sign in

The app writes a `signin.Directory`: `find` answers the account of an address (trimmed, lower
case and `smtp.is_address` already), `allows` whether an account may still be signed in, and
`signed_in` hears of each sign-in, once, for the app's `last_login_at` or audit log. Over the
app's own table:

```blood
pub layer readme.People: signin.Directory needs { sql.Db } {
    fn find(address: str) -> Option<signin.Account> fails { signin.Unavailable } {
        let p = sql"SELECT id, name FROM people WHERE email = $address AND NOT disabled".query_opt<readme.Person>() catch { e => fail signin.Unavailable { why: "${e}" } }
        p.map { move p => signin.Account { id: p.id, name: p.name } }
    }

    fn allows(id: str) -> bool fails { signin.Unavailable } {
        let n = sql"SELECT count(*) FROM people WHERE id = $id AND NOT disabled".scalar<i64>() catch { e => fail signin.Unavailable { why: "${e}" } }
        n == 1
    }

    fn signed_in(id: str) fails { signin.Unavailable } {
        let _ = sql"UPDATE people SET last_login_at = CURRENT_TIMESTAMP WHERE id = $id".exec() catch { e => fail signin.Unavailable { why: "${e}" } }
    }
}
```

`signin.Account.name` greets them in the mail. `signed_in` is called after a link, a code or the
dev route signs someone in, and before the browser gets its cookie: when it fails, the sign-in
does too, and the browser is told to try again (with a new mail, as the link or code is used).
`signin.Directory.List` takes a list of addresses and names, for tests or an allow-list from a
setting, in any case, and its `signed_in` does nothing. To shut someone out, the app marks them so that
`allows` is `false`, and calls `signin.end_sessions(id)`, which also drops what was mailed.

## Storage

`signin.Store.Sql` keeps everything in the app's database through `sql.Db`, in SQL that Postgres
and SQLite both run. `signin.migrate()` makes its tables, all named `signin_` and keyed by the
app's account id as text, and records them in its own `signin_migrations`, so they never collide
with the versions of the app's `sql.migrate`. `signin.tidy(site)` deletes what expired: call it
from the app's ticker. `signin.Store.Memory` is for tests.

## The look and the wording

A page is the library's content in the app's layout: a `signin.Look` puts it there.
`signin.Look.Plain` is a plain page. The sign-in mail is a `signin.Letters`'s: `signin.Letters.Plain`
writes it as text and as HTML, greeting the account's name. An app's own:

```blood
pub layer readme.Letters: signin.Letters {
    fn letter(l: signin.Letter) -> smtp.Message {
        smtp.Message {
            to: l.to.clone(),
            subject: "Sign in to ${l.app_name}",
            text: "Your code is ${l.code}. Or open ${l.link.as_str()}\n",
        }
    }
}

pub layer readme.Look: signin.Look {
    fn page(p: signin.Page) -> html.Html {
        whatwg.render_page(readme.Layout { title: p.title.clone(), problem: p.problem.clone(), content: p.content.clone() })
    }
}
```

`readme.Layout` is a blood-html `whatwg.Document` with the app's stylesheet and navigation around
`{{content}}`. Whatever a letter says, it goes to the address it was for, with `kind` `"sign-in"`,
which is all that blood-smtp logs of it. Keep the code out of the subject, where a locked screen
shows it.

## Development

Set `dev_key` to a secret made for the run (`signin.new_secret()`), print
`<public_url>/signin/dev?as=<address>&key=<dev_key>`, and use `smtp.Mailer.Console`, which prints
each mail, link and code included. Without a `dev_key` the route answers 404.

## Security

What it defends against:

- **Guessing a code.** 5 tries per mailed code, counted before the code is compared and in one
  statement, so tries sent at once get no more. Only the latest code of an address works. With 10
  mails a day to an address, that's at most 50 guesses a day at 1 in 10⁶ each. A wrong guess
  never locks out the link, and never the account for longer than one code.
- **Mail scanners.** A link's page signs in only when its button is pressed.
- **Finding out who has an account.** The same pages, cookies, limits and work for any address:
  the login is kept for an address that's nobody's too, and can never be used; mail is queued,
  never sent in the request. A full outbox is logged, not shown.
- **Flooding someone with mail.** 3 mails in 15 minutes and 10 a day to an address, 10 in 15
  minutes from a client, all kept in the database.
- **A copy of the database.** It holds only HMAC-SHA256s under the server key: no link, code or
  session can be read from it, nor an address or a client's address from the counters. The code
  is bound to the browser's secret (`.ThisBrowser`) or its login, so it can't be brute-forced from
  a copy without the key.
- **Cross-site requests.** Every `POST` needs `Origin` equal to `public_url`, or, without
  `Origin`, `Sec-Fetch-Site: same-origin`; a request with neither is refused. Cookies are
  `SameSite=Lax` and `HttpOnly`.
- **Cookies set by a subdomain or over plain `http`.** Over `https` the cookies are `__Host-` and
  `Secure`, and only that name is read.
- **Open redirects.** `next` must be a path on this site.
- **Reloads and the back button.** Every form post redirects; the address between the steps is
  in a 15-minute cookie, not the page.
- **Logs.** Nothing secret is logged: no code, token, session or address. Mail is logged by its
  `kind`.

What it doesn't:

- **Whoever reads the mailbox is the account.** Mail isn't a second factor.
- **A link's token is in its path,** where a router in front of the app (Heroku's) logs it. It
  stays there on purpose: in the fragment it would need JavaScript, and in the query it's logged
  all the same. It works once, for 15 minutes, and only through its page's `POST`, so a logged
  token is one that's used or soon dead. The app logs route patterns.
- **The client address is the app's to get right.** Behind a proxy that the app doesn't trust, a
  client can claim any address and dodge the per-client limit (the per-address limits still hold).
- **`Directory.find` runs for every address**, and how long it takes is the app's: a lookup that's
  much slower for a real account shows in the timing.
- **The key.** Anyone with `SIGNIN_KEY` and a copy of the database can try codes offline; rotate it
  with `previous_key` if it leaks, and end sessions with `signin.end_sessions`.
- **Not in scope:** OAuth for agents, roles and invitations (the app's directory decides).

## Testing

```bash
blood pkg fetch && blood check && blood lint
TESTCONTAINERS_REQUIRED=1 blood test   # needs Docker, for Postgres, and Node with Playwright and Chrome
```

`browser_tests.blood` drives the code page in headless Chrome (`browser/code_page_test.mjs`,
through Playwright): Node finds `playwright` or `playwright-core` (`NODE_PATH`), and `CHROME` names
a Chrome or Chromium other than `/usr/bin/google-chrome`. `SIGNIN_SHOTS=<dir>` keeps its
screenshots.
