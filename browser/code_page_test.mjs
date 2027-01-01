// Drives the code page in headless Chromium, against the example server that
// `browser_tests.blood` starts: the six boxes, typing, Backspace, pasting, sending itself once,
// Resend code, Back, and the page without script. Prints "ok" and nothing else when it all holds.
// Arguments: the server's URL; then, optionally, a directory for screenshots.
// JavaScript because Playwright is (`AGENTS.md`, "Exceptions").
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = (() => { try { return require("playwright"); } catch { return require("playwright-core"); } })();

const [url, shots] = process.argv.slice(2);
const executablePath = [process.env.CHROME, "/usr/bin/google-chrome", "/usr/bin/chromium"].find(p => p && existsSync(p));
const browser = await chromium.launch({ headless: true, executablePath });
const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); };

/** A browser of its own, and the page's problems: console errors and refusals of its policy. */
async function open(options = {}) {
  const context = await browser.newContext({ viewport: { width: 700, height: 460 }, colorScheme: "light", ...options });
  const page = await context.newPage();
  const problems = [], codePosts = [];
  // A wrong code's page is a 400 and there's no favicon: those aren't problems of the page.
  page.on("console", m => { if (m.type() === "error" && !m.text().startsWith("Failed to load resource")) problems.push(m.text()); });
  page.on("pageerror", e => problems.push(`${e}`));
  page.on("request", r => { if (r.method() === "POST" && new URL(r.url()).pathname === "/signin/code") codePosts.push(r.postData()); });
  await page.addInitScript(() => document.addEventListener("securitypolicyviolation", e => console.error(`CSP: ${e.violatedDirective} ${e.blockedURI}`)));
  return { context, page, problems, codePosts };
}

/** The latest mailed code, from the example server. */
const mailed = async () => (await (await fetch(`${url}/test/code`)).text()).trim();

async function ask(page, address) {
  await page.goto(`${url}/`);
  await page.fill("#signin-address", address);
  await Promise.all([page.waitForURL(/\/signin\/code/), page.click("button[type=submit]")]);
}

const boxes = page => page.$$eval(".signin-boxes span", s => s.map(b => b.textContent).join(""));
const nextBox = page => page.$$eval(".signin-boxes span", s => s.findIndex(b => b.classList.contains("next")));
const value = page => page.$eval("#signin-code", f => f.value);
const settle = page => page.waitForTimeout(300);
/** Does `action`, and waits for the code's POST that it sends and the page that answers it: the URL may be
 * the same as before, after a wrong code. */
async function sends(page, action) {
  await Promise.all([page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === "/signin/code"), action]);
  await page.waitForLoadState("load");
}

/** Pastes `text` into the focused field, as the system's clipboard would. */
async function paste(page, text) {
  await page.evaluate(t => navigator.clipboard.writeText(t), text);
  await page.keyboard.press("Control+V");
}

// With script: the boxes over one field.
{
  const { context, page, problems, codePosts } = await open();
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: url });
  await ask(page, "ann@example.com");
  const first = await mailed();
  check(await page.$$eval(".signin-boxes span", s => s.length) === 6, "six boxes");
  check(await page.$eval(".signin-boxes > div", d => d.getAttribute("aria-hidden")) === "true", "the boxes are hidden from screen readers");
  check(await page.$$eval("input:not([type=hidden])", f => f.length) === 1, "one field");
  check(await page.$eval("#signin-code", f => f.labels.length === 1 && f.labels[0].textContent === "Code"), "the field keeps its label");
  check(await page.$eval("#signin-code", f => f.getAttribute("autocomplete") === "one-time-code" && f.inputMode === "numeric"), "the field's autocomplete and inputmode");
  check(await page.evaluate(() => document.activeElement?.id) === "signin-code", "the field has the focus");
  check(!(await page.isVisible(".signin-submit")), "the button is hidden: the form sends itself");
  check(await page.isVisible("text=Resend code"), "Resend code");
  if (shots) await page.screenshot({ path: `${shots}/blood-signin-code-light.png`, fullPage: true });

  // Typing fills the boxes from the left; what isn't a digit is dropped; Backspace takes the last.
  await page.keyboard.type("1a2-");
  check(await boxes(page) === "12" && await value(page) === "12", `typing: ${await boxes(page)}`);
  check(await nextBox(page) === 2, "the next box is marked");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.type("3");
  check(await boxes(page) === "123", "the caret stays at the end");
  if (shots) await page.screenshot({ path: `${shots}/blood-signin-code-typing.png`, fullPage: true });
  for (let i = 0; i < 3; i++) await page.keyboard.press("Backspace");
  check(await boxes(page) === "" && await nextBox(page) === 0, "Backspace empties the boxes");
  // Part of a code, pasted, waits for the rest.
  await paste(page, "12 34");
  await settle(page);
  check(await boxes(page) === "1234" && codePosts.length === 0, "a part of a code waits");
  for (let i = 0; i < 4; i++) await page.keyboard.press("Backspace");
  check(await boxes(page) === "", "and Backspace takes it out");

  // A whole code pasted with a space fills all six and sends itself, once.
  const wrong = first === "123456" ? "654 321" : "123 456";
  await sends(page, paste(page, wrong));
  await settle(page);
  check(codePosts.length === 1 && codePosts[0] === `code=${wrong.replace(" ", "")}`, `sent once: ${JSON.stringify(codePosts)}`);
  check((await page.textContent("[role=alert]"))?.includes("That code doesn't work"), "a wrong code is told");
  // More than six digits: six are taken. It's the wrong code, so the page comes back.
  await sends(page, paste(page, "9-8-7-6-5-4-3-2"));
  check(page.url().includes("e=wrong"), `more than six, then: ${page.url()}`);
  check(codePosts.length === 2 && codePosts[1] === "code=987654", `more than six: ${JSON.stringify(codePosts)}`);

  // Resend code: a new code, the old one stops working.
  await Promise.all([page.waitForURL(/n=resent/), page.click("text=Resend code")]);
  check((await page.textContent("[role=status]"))?.includes("A new code is on its way"), "resend says so");
  const second = await mailed();
  check(second !== first && /^\d{6}$/.test(second), "a new code");
  await settle(page);
  // Typed digit by digit, it signs in by itself.
  await Promise.all([page.waitForURL(`${url}/`), page.keyboard.type(second, { delay: 40 })]);
  check(codePosts.length === 3 && codePosts[2] === `code=${second}`, `typed: ${JSON.stringify(codePosts)}`);
  check((await page.textContent("body")).startsWith("Hello ann@example.com"), "signed in by typing");
  // Back: the code isn't sent again. The code page, if it's shown again, starts empty; without
  // its step's cookie, which signing in took, it goes on to the signed-in page.
  await page.goBack();
  await page.waitForTimeout(800);
  check(codePosts.length === 3, `not sent again after Back: ${codePosts.length}`);
  if (await page.$("#signin-code")) check(await value(page) === "" && await boxes(page) === "", "empty after Back");
  else check((await page.textContent("body")).startsWith("Hello ann@example.com"), `after Back: ${page.url()}`);
  check(problems.length === 0, `no errors: ${problems.join("; ")}`);
  await context.close();
}

// A code pasted with spaces signs in; at a phone's width.
{
  const { context, page, problems, codePosts } = await open({ viewport: { width: 390, height: 700 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: url });
  await ask(page, "bob@example.com");
  if (shots) await page.screenshot({ path: `${shots}/blood-signin-code-phone.png`, fullPage: true });
  const width = await page.$eval(".signin-boxes", b => b.getBoundingClientRect().right);
  check(width <= 390, `the boxes fit a phone: ${width}`);
  const code = await mailed();
  await page.focus("#signin-code");
  await Promise.all([page.waitForURL(`${url}/`), paste(page, `${code.slice(0, 3)} ${code.slice(3)}`)]);
  check(codePosts.length === 1 && codePosts[0] === `code=${code}`, `pasted: ${JSON.stringify(codePosts)}`);
  check((await page.textContent("body")).startsWith("Hello bob@example.com"), "signed in by pasting");
  check(problems.length === 0, `no errors on a phone: ${problems.join("; ")}`);
  await context.close();
}

// Autofill, as the browser does it: the whole code put in the field at once.
{
  const { context, page, problems, codePosts } = await open();
  await ask(page, "ann@example.com");
  const code = await mailed();
  await Promise.all([page.waitForURL(`${url}/`), page.evaluate(c => {
    const f = document.getElementById("signin-code");
    f.value = c;
    f.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertReplacementText" }));
  }, code)]);
  check(codePosts.length === 1, `autofilled: ${JSON.stringify(codePosts)}`);
  check(problems.length === 0, `no errors with autofill: ${problems.join("; ")}`);
  await context.close();
}

// Without script: one field and its button.
{
  const { context, page, codePosts } = await open({ javaScriptEnabled: false });
  await ask(page, "cat@example.com");
  check(await page.$$eval(".signin-boxes", b => b.length) === 0, "no boxes without script");
  check(await page.isVisible("label[for=signin-code]") && await page.isVisible("#signin-code") && await page.isVisible(".signin-submit"), "the plain field and its button");
  if (shots) await page.screenshot({ path: `${shots}/blood-signin-code-noscript.png`, fullPage: true });
  const code = await mailed();
  await page.fill("#signin-code", `${code.slice(0, 3)}-${code.slice(3)}`);
  await Promise.all([page.waitForURL(`${url}/`), page.click(".signin-submit")]);
  check(codePosts.length === 1 && (await page.textContent("body")).startsWith("Hello cat@example.com"), "signed in without script");
  await context.close();
}

await browser.close();
console.log(failures.length === 0 ? "ok" : failures.join("\n"));
