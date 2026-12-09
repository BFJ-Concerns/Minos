// Runs the operator page's script on pages the service renders. The pages
// come from the page's own sample-data preview (`just preview-webpage`), so a
// test reads what an operator's browser would receive; the script runs in a
// fresh context over a parsed copy of one, on a clock and a network the test
// drives.

import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { DOMParser, Event, cssEscape, parseDocument } from "./page-document.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repository = resolve(here, "../../..");

// ---- The preview service ----------------------------------------------------

// Builds the webpage package's test binary and serves its preview until
// stop(). `scenario` switches every screen to one of the preview's readings;
// `page` fetches a screen as a signed-in operator.
export async function startPreview() {
  const dir = mkdtempSync(join(tmpdir(), "minos-script-tests-"));
  const binary = join(dir, "webpage.test");
  execFileSync("go", ["test", "-c", "-o", binary, "./internal/webpage"], { cwd: repository, stdio: ["ignore", "ignore", "inherit"] });
  const child = spawn(binary, ["-test.run", "^TestServeOperatorPreview$", "-test.v", "-preview"], {
    cwd: join(repository, "internal/webpage"),
    stdio: ["ignore", "pipe", "inherit"],
  });
  const base = await new Promise((done, fail) => {
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
      const found = /Operator page preview: (http:\/\/\S+?)\/__preview/.exec(output);
      if (found) done(found[1]);
    });
    child.on("exit", (code) => fail(new Error("preview exited (" + code + ") before serving:\n" + output)));
  });

  const signIn = await fetch(base + "/sign-in", {
    method: "POST",
    body: new URLSearchParams({ credential: "minos-preview" }),
    redirect: "manual",
  });
  const cookie = (signIn.headers.get("set-cookie") || "").split(";")[0];
  if (!cookie) throw new Error("preview sign-in answered " + signIn.status + " without a session");

  return {
    async scenario(label) {
      const answer = await fetch(base + "/__preview", { method: "POST", body: new URLSearchParams({ scenario: label }), redirect: "manual" });
      if (answer.status !== 303) throw new Error("switching the preview to " + label + " answered " + answer.status);
    },
    async page(path) {
      const answer = await fetch(base + path, { headers: { cookie }, redirect: "manual" });
      return { status: answer.status, html: await answer.text() };
    },
    // Submits `fields` (a URLSearchParams) to `path` as a browser submits a
    // form, answering where the service sends the browser next.
    async submit(path, fields) {
      const answer = await fetch(base + path, { method: "POST", headers: { cookie }, body: fields, redirect: "manual" });
      return { status: answer.status, location: answer.headers.get("location"), html: await answer.text() };
    },
    async stop() {
      const exited = new Promise((done) => child.once("exit", done));
      child.kill("SIGTERM");
      await exited;
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

// ---- Submitting a form --------------------------------------------------------

// The fields `form` sends when `submitter` is pressed, as a browser builds
// them: each named control not disabled, a radio or checkbox only when
// checked, a select by its selected option or else its first, a textarea
// and an input by the value they hold now.
export function formFields(form, submitter) {
  const fields = new URLSearchParams();
  for (const control of form.querySelectorAll("input, textarea, select")) {
    const name = control.getAttribute("name");
    if (!name || control.disabled) continue;
    if (control.localName === "select") {
      const options = control.querySelectorAll("option");
      const chosen = options.find((option) => option.hasAttribute("selected")) || options[0];
      if (chosen) fields.append(name, chosen.hasAttribute("value") ? chosen.getAttribute("value") : chosen.textContent);
      continue;
    }
    const type = control.type;
    if (type === "submit" || type === "button") continue;
    if ((type === "radio" || type === "checkbox") && !control.checked) continue;
    if ((type === "radio" || type === "checkbox") && !control.hasAttribute("value")) fields.append(name, "on");
    else fields.append(name, control.value);
  }
  if (submitter && submitter.getAttribute("name")) fields.append(submitter.getAttribute("name"), submitter.getAttribute("value") || "");
  return fields;
}

// ---- A page with the script running -----------------------------------------

// Lets every reaction already queued run: promise callbacks the script
// chains on a fetch settle before the next timer fires.
export function settle() {
  return new Promise((done) => setImmediate(done));
}

// Loads `html` as the document at `url` and runs the script on it. Requests
// the script makes wait in `requests` until the test answers them with
// `respond` or lets the script's own deadline abort them; `advance` moves the
// page's clock, firing its timers in order.
export function openPage(html, url = "http://minos.test/", { script = "app.js", prepare } = {}) {
  const document = parseDocument(html);
  const clock = { now: Date.UTC(2026, 11, 4, 12, 0, 0), timers: [], nextId: 1 };
  const requests = [];

  const schedule = (callback, delay, repeat) => {
    const timer = { id: clock.nextId++, at: clock.now + Math.max(0, delay || 0), callback, repeat: repeat ? Math.max(1, delay || 0) : 0 };
    clock.timers.push(timer);
    return timer.id;
  };
  const cancel = (id) => { clock.timers = clock.timers.filter((timer) => timer.id !== id); };

  const RealDate = Date;
  class PageDate extends RealDate {
    constructor(...args) {
      if (args.length) super(...args);
      else super(clock.now);
    }

    static now() { return clock.now; }
  }

  const storage = new Map();
  const parsedURL = new URL(url);
  const windowListeners = new Map();
  const window = {
    document,
    location: {
      href: url,
      hash: parsedURL.hash,
      assign(next) {
        window.location.href = next;
        try { window.location.hash = new URL(next, url).hash; } catch (_) {}
      },
    },
    addEventListener(type, listener) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(listener);
    },
    removeEventListener(type, listener) {
      const list = windowListeners.get(type);
      if (list) windowListeners.set(type, list.filter((entry) => entry !== listener));
    },
    dispatchEvent(event) {
      for (const listener of windowListeners.get(event.type) || []) listener.call(window, event);
    },
    navigator: {},
    isSecureContext: false,
    localStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key),
    },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
    CSS: { escape: cssEscape },
    DOMParser,
    AbortController,
    Response,
    Date: PageDate,
    setTimeout: (callback, delay) => schedule(callback, delay, false),
    setInterval: (callback, delay) => schedule(callback, delay, true),
    clearTimeout: cancel,
    clearInterval: cancel,
    console,
    fetch(target, options = {}) {
      return new Promise((done, fail) => {
        const request = { url: String(target), options, answered: false, aborted: false };
        request.answer = (value) => { request.answered = true; done(value); };
        const signal = options.signal;
        if (signal) {
          signal.addEventListener("abort", () => {
            request.aborted = true;
            fail(new DOMException("The reading was aborted", "AbortError"));
          });
        }
        requests.push(request);
      });
    },
  };
  window.window = window;
  prepare?.(document, window);
  vm.createContext(window);
  vm.runInContext(readFileSync(join(here, "../static/js", script), "utf8"), window, { filename: script });

  return {
    document,
    window,
    requests,
    get now() { return clock.now; },

    // Moves the clock on by `ms`, firing each timer that falls due in turn
    // and settling what it started before the next one.
    async advance(ms) {
      const until = clock.now + ms;
      for (;;) {
        const due = clock.timers.filter((timer) => timer.at <= until).sort((a, b) => a.at - b.at || a.id - b.id)[0];
        if (!due) break;
        clock.now = due.at;
        if (due.repeat) due.at += due.repeat;
        else cancel(due.id);
        due.callback();
        await settle();
      }
      clock.now = until;
      await settle();
    },

    // Answers the newest unanswered request with a page, as the server would.
    async respond(html, status = 200) {
      const request = requests.findLast((entry) => !entry.answered && !entry.aborted);
      if (!request) throw new Error("the script has no reading waiting for an answer");
      request.answer(new Response(html, { status, headers: { "content-type": "text/html" } }));
      await settle();
      await settle();
    },

    click(element) {
      element.dispatchEvent(new Event("click", { bubbles: true }));
    },

    type(input, text) {
      input.focus();
      input.value = text;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    },

    change(control, value) {
      if (control.type === "radio") {
        const form = control.closest("form");
        if (form) {
          form.querySelectorAll('input[type="radio"]').forEach((other) => {
            if (other.getAttribute("name") === control.getAttribute("name")) other.checked = other === control;
          });
        } else {
          control.checked = true;
        }
      } else if (value !== undefined) {
        control.value = value;
      }
      control.dispatchEvent(new Event("change", { bubbles: true }));
    },
  };
}
