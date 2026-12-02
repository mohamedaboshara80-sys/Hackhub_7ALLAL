"use strict";

/* ==========================================================================
   HackHub front-end

   No backend and no JSON: all data is a plain JavaScript object (`db`) that
   is saved in the browser's IndexedDB, which stores JS objects directly.
   Passwords are SHA-256 hashed in the browser. That is for demo realism
   only, NOT real security.

   Contents
   1. Constants & small utilities
   2. App state (the "database")
   3. Feedback (toasts, form errors)
   4. Reusable HTML pieces
   5. Access control & navigation bar
   6. Views (one function per page)
   7. Hackathon list filtering
   8. Router
   9. Form handlers
  10. Click actions
  11. Global event listeners
  12. Boot
   ========================================================================== */


/* ==========================================================================
   1. Constants & small utilities
   ========================================================================== */

const DB_NAME = "hackhub";          // IndexedDB database name
const STORE_NAME = "state";         // object store inside it
const RECORD_KEY = "db";            // the single record that holds all app data
const DEFAULT_ADMIN_PASSWORD = "admin123";
const TOAST_DURATION_MS = 3500;

/** Shortcut for document.querySelector. */
const $ = (selector) => document.querySelector(selector);

/** Escape text so it is safe to insert into an HTML string. */
const HTML_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);

/** Split "a, b\nc" into ["a", "b", "c"] (trimmed, no empty items). */
const splitList = (text) =>
  text
    .split(/[,\n]/)
    .map((item) => item.trim())
    .filter(Boolean);

/** Hash a password with SHA-256. Falls back to plain text if crypto is unavailable. */
async function hashPassword(password) {
  try {
    const bytes = new TextEncoder().encode("hackhub:" + password);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(digest)]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    return "plain:" + password;
  }
}


/* ==========================================================================
   2. App state (the "database")

   db = {
     nextId:       number          next free id for any new record,
     session:      userId | null   who is logged in,
     users:        [{ id, username, email, pw, role }],
     hackathons:   [{ id, host_id, name, domains, duration, start, terms, notes }],
     applications: [{ id, hid, applicant, participant, members, institutions,
                      team, leader, project, domain }]
   }
   Roles: "admin" | "host" | "participant".
   ========================================================================== */

let db;

/** Fresh data: exactly 3 default admins (admin1..admin3, password admin123). */
async function createSeedData() {
  const pw = await hashPassword(DEFAULT_ADMIN_PASSWORD);
  const admins = [1, 2, 3].map((n) => ({
    id: n,
    username: "admin" + n,
    email: "admin" + n,
    pw,
    role: "admin",
  }));

  return { nextId: 10, session: null, users: admins, hackathons: [], applications: [] };
}

/* ---- Persistence (IndexedDB, no JSON) ---- */

let storage = null; // open IndexedDB connection (stays null if the browser blocks it)

/** Open (or create) the browser database. */
function openStorage() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Read the saved db object, or null if nothing was saved yet. */
function loadDb() {
  return new Promise((resolve) => {
    const request = storage.transaction(STORE_NAME).objectStore(STORE_NAME).get(RECORD_KEY);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => resolve(null);
  });
}

/** Save the current db object. If storage is unavailable, data stays in memory only. */
function saveDb() {
  if (!storage) return;
  storage.transaction(STORE_NAME, "readwrite").objectStore(STORE_NAME).put(db, RECORD_KEY);
}

/* Lookups */
const currentUser = () => db.users.find((user) => user.id === db.session);
const findHackathon = (id) => db.hackathons.find((h) => h.id === +id);
const hostNameOf = (hackathon) =>
  db.users.find((user) => user.id === hackathon.host_id)?.username || "unknown";
const countApplications = (hackathon) =>
  db.applications.filter((app) => app.hid === hackathon.id).length;

/** Where each role lands after logging in. */
function homeFor(user) {
  const homes = { admin: "#/admin", host: "#/host" };
  return homes[user.role] || "#/hackathons";
}

/** Admins can manage everything; hosts only their own hackathons. */
function canManage(hackathon) {
  const user = currentUser();
  if (!user) return false;
  return user.role === "admin" || (user.role === "host" && hackathon.host_id === user.id);
}

/** Delete a hackathon and every application sent to it. */
function removeHackathon(id) {
  db.hackathons = db.hackathons.filter((h) => h.id !== id);
  db.applications = db.applications.filter((app) => app.hid !== id);
}


/* ==========================================================================
   3. Feedback (toasts, form errors)
   ========================================================================== */

/** Show a small message in the corner. type: "ok" | "error". */
function toast(message, type = "ok") {
  const el = document.createElement("div");
  el.className = "toast " + type;
  el.textContent = message;
  $("#toasts").append(el);
  setTimeout(() => el.remove(), TOAST_DURATION_MS);
}

/** Show an error under a form and as a toast. Returns undefined so handlers can `return fail(...)`. */
function fail(form, message) {
  const errorLine = form.querySelector(".form-error");
  if (errorLine) errorLine.textContent = message;
  toast(message, "error");
}


/* ==========================================================================
   4. Reusable HTML pieces
   ========================================================================== */

/** Replace the page content and scroll to the top. */
function render(html) {
  $("#app").innerHTML = html;
  window.scrollTo(0, 0);
}

/** "AI, Web Dev" -> a row of tag pills. */
function tagsHtml(domains) {
  const pills = splitList(domains)
    .map((domain) => `<span class="tag">${esc(domain)}</span>`)
    .join("");
  return `<p class="tags">${pills}</p>`;
}

/** The "ticket" card used in hackathon lists. */
function hackathonCard(h) {
  return `
    <article class="ticket">
      <div class="ticket-main">
        <h3><a href="#/h/${h.id}">${esc(h.name)}</a></h3>
        <p class="muted">Hosted by ${esc(hostNameOf(h))}</p>
        ${tagsHtml(h.domains)}
      </div>
      <div class="ticket-stub">
        <strong>${esc(h.duration)}</strong>
        <span>starts ${esc(h.start)}</span>
      </div>
    </article>`;
}

/** A labelled text input. `extraAttrs` is raw HTML attributes, e.g. 'type="date"'. */
function inputField(label, name, value = "", extraAttrs = "") {
  return `<label>${label} <input name="${name}" value="${esc(value)}" ${extraAttrs}></label>`;
}

/** A row of "<n> label" counters used at the top of dashboards. */
function summaryHtml(items) {
  const spans = items
    .map(([count, label]) => `<span><strong>${count}</strong> ${label}</span>`)
    .join("");
  return `<p class="summary">${spans}</p>`;
}

/** A table wrapped so it scrolls sideways on small screens. */
function tableHtml(headerCells, bodyRows) {
  const header = headerCells.map((cell) => `<th>${cell}</th>`).join("");
  return `<div class="table-wrap"><table><tr>${header}</tr>${bodyRows}</table></div>`;
}

/** A single table row that spans all columns (used for "nothing here yet" messages). */
const emptyRow = (columns, message) =>
  `<tr><td colspan="${columns}" class="empty">${message}</td></tr>`;


/* ==========================================================================
   5. Access control & navigation bar
   ========================================================================== */

/**
 * Guard for a page. Returns true if the visitor may see it.
 * - Not logged in      -> toast + redirect to login, returns false
 * - Wrong role         -> shows a 403 page, returns false
 * Call with no roles to only require a login.
 */
function requireAccess(...allowedRoles) {
  const user = currentUser();

  if (!user) {
    toast("Please log in first.", "error");
    location.hash = "#/login";
    return false;
  }

  if (allowedRoles.length && !allowedRoles.includes(user.role)) {
    render(`
      <section class="card narrow">
        <h1>403</h1>
        <p>You don't have access to this page.</p>
        <a class="btn" href="#/">Back home</a>
      </section>`);
    return false;
  }

  return true;
}

/** Links in the top bar for each role. */
const NAV_LINKS = {
  participant: `<a href="#/hackathons">Hackathons</a><a href="#/my">My applications</a>`,
  host:        `<a href="#/host">My hackathons</a><a href="#/hackathons">All hackathons</a>`,
  admin:       `<a href="#/admin">Admin</a><a href="#/hackathons">All hackathons</a>`,
};

function renderNav() {
  const user = currentUser();

  if (!user) {
    $("#nav").innerHTML = `<a class="btn small" href="#/login">Log in / Register</a>`;
    return;
  }

  $("#nav").innerHTML = `
    ${NAV_LINKS[user.role]}
    <span class="who">${esc(user.username)} <small>(${user.role})</small></span>
    <button class="link" data-act="logout">Log out</button>`;
}


/* ==========================================================================
   6. Views (one function per page)
   Each view builds an HTML string and passes it to render().
   ========================================================================== */

const views = {

  /* ---- Home ---------------------------------------------------------- */
  home() {
    const user = currentUser();
    const ctaLink = user ? homeFor(user) : "#/login";
    const ctaText = user ? "Go to your dashboard" : "Login / Register";

    render(`
      <section class="hero">
        <div>
          <h1>Where hackathon hosts meet the teams who want to build.</h1>
          <p class="lead">Hosts publish a hackathon in minutes. Participants browse every event, form a team and apply in one form.</p>
          <a class="btn big" href="${ctaLink}">${ctaText}</a>
        </div>

        <aside class="ticket" aria-label="Example hackathon">
          <div class="ticket-main">
            <p class="muted">Example hackathon</p>
            <h2>Night Shift 48</h2>
            <p>AI &middot; Web Dev &middot; Cybersecurity</p>
          </div>
          <div class="ticket-stub"><strong>48 h</strong><span>starts 12 Dec</span></div>
        </aside>
      </section>

      <section class="two-col">
        <div class="panel">
          <h3>For hosts</h3>
          <p>Create a hackathon with its domains, dates and rules. It's visible to every participant the moment you publish, and applications land in your dashboard.</p>
        </div>
        <div class="panel">
          <h3>For participants</h3>
          <p>See what's open, read the rules, then apply with your team, university and project idea.</p>
        </div>
      </section>`);
  },

  /* ---- Login --------------------------------------------------------- */
  login() {
    render(`
      <section class="card narrow">
        <h1>Log in</h1>
        <form data-form="login" novalidate>
          ${inputField("Username or email", "identifier", "", 'autocomplete="username"')}
          <label>Password <input type="password" name="password" autocomplete="current-password"></label>
          <p class="form-error" role="alert"></p>
          <button class="btn">Log in</button>
        </form>
        <p class="muted">New here? <a href="#/register">Create an account</a></p>
      </section>`);
  },

  /* ---- Register ------------------------------------------------------ */
  register() {
    render(`
      <section class="card narrow">
        <h1>Create your account</h1>
        <form data-form="register" novalidate>
          ${inputField("Username", "username", "", 'autocomplete="username"')}
          ${inputField("Email", "email", "", 'type="email" autocomplete="email"')}
          <label>Password <input type="password" name="password" autocomplete="new-password"></label>

          <fieldset class="roles">
            <legend>I am a…</legend>
            <label class="choice">
              <input type="radio" name="role" value="host">
              <span><strong>Host</strong> An organization or company running hackathons</span>
            </label>
            <label class="choice">
              <input type="radio" name="role" value="participant">
              <span><strong>Participant</strong> A student or competitor looking to join</span>
            </label>
          </fieldset>

          <p class="form-error" role="alert"></p>
          <button class="btn">Create account</button>
        </form>
        <p class="muted">Already registered? <a href="#/login">Log in</a></p>
      </section>`);
  },

  /* ---- All hackathons (search + domain filter) ----------------------- */
  hackathons() {
    if (!requireAccess()) return;

    const allDomains = [...new Set(db.hackathons.flatMap((h) => splitList(h.domains)))].sort();
    const domainOptions = allDomains.map((d) => `<option>${esc(d)}</option>`).join("");

    render(`
      <h1>Available hackathons</h1>
      <div class="filters">
        <input type="search" id="q" placeholder="Search by name, domain or host"
               aria-label="Search hackathons" data-filter>
        <select id="dom" aria-label="Filter by domain" data-filter>
          <option value="">All domains</option>${domainOptions}
        </select>
      </div>
      <div id="list"></div>`);

    drawHackathonList();
  },

  /* ---- Hackathon detail ---------------------------------------------- */
  detail(id) {
    if (!requireAccess()) return;

    const h = findHackathon(id);
    if (!h) return views.notFound();

    const user = currentUser();
    const alreadyApplied = db.applications.some(
      (app) => app.hid === h.id && app.applicant === user.id
    );

    // Participants get an Apply button; hosts/admins who own it get manage buttons.
    let buttons = "";
    if (user.role === "participant") {
      buttons += alreadyApplied
        ? `<span class="tag done">You've applied</span>`
        : `<a class="btn" href="#/apply/${h.id}">Apply</a>`;
    }
    if (canManage(h)) {
      buttons += `
        <a class="btn ghost" href="#/apps/${h.id}">View applications</a>
        <a class="btn ghost" href="#/edit/${h.id}">Edit</a>
        <button class="btn danger" data-act="delHack" data-id="${h.id}">Delete</button>`;
    }

    const notesSection = h.notes
      ? `<h2>Additional notes</h2><p class="prose">${esc(h.notes)}</p>`
      : "";

    render(`
      <section class="card">
        <h1>${esc(h.name)}</h1>
        <p class="muted">Hosted by ${esc(hostNameOf(h))}</p>

        <dl class="facts">
          <div><dt>Start date</dt><dd>${esc(h.start)}</dd></div>
          <div><dt>Duration</dt><dd>${esc(h.duration)}</dd></div>
          <div><dt>Domains</dt><dd>${tagsHtml(h.domains)}</dd></div>
        </dl>

        <h2>Terms &amp; conditions</h2>
        <p class="prose">${esc(h.terms)}</p>
        ${notesSection}

        <div class="actions">${buttons}</div>
      </section>`);
  },

  /* ---- Create / edit hackathon --------------------------------------- */
  form(id) {
    if (!requireAccess("host", "admin")) return;

    const h = id ? findHackathon(id) : {};
    if (id && (!h || !canManage(h))) return views.notFound();

    const title = id ? "Edit hackathon" : "Create hackathon";
    const submitLabel = id ? "Save changes" : "Publish hackathon";

    render(`
      <section class="card">
        <h1>${title}</h1>
        <form data-form="hack" novalidate>
          <input type="hidden" name="id" value="${id || ""}">
          ${inputField("Hackathon name", "name", h.name)}

          <label>Fields / domains
            <input name="domains" placeholder="AI, Web Dev, Cybersecurity" value="${esc(h.domains)}">
            <small>Separate with commas. Participants pick one when they apply.</small>
          </label>

          <div class="grid2">
            ${inputField("Duration", "duration", h.duration, 'placeholder="48 hours"')}
            ${inputField("Start date", "start", h.start, 'type="date"')}
          </div>

          <label>Terms &amp; conditions / rules
            <textarea name="terms" rows="6">${esc(h.terms)}</textarea>
          </label>
          <label>Additional notes
            <textarea name="notes" rows="3">${esc(h.notes)}</textarea>
          </label>

          <p class="form-error" role="alert"></p>
          <button class="btn">${submitLabel}</button>
        </form>
      </section>`);
  },

  /* ---- Host dashboard ------------------------------------------------ */
  host() {
    if (!requireAccess("host")) return;

    const myHackathons = db.hackathons.filter((h) => h.host_id === currentUser().id);
    const totalApplications = myHackathons.reduce((sum, h) => sum + countApplications(h), 0);

    const cards = myHackathons
      .map((h) => {
        const n = countApplications(h);
        const label = `${n} application${n === 1 ? "" : "s"}`;
        return hackathonCard(h) + `<p class="under-ticket"><a href="#/apps/${h.id}">${label}</a></p>`;
      })
      .join("");

    const emptyMessage = `<p class="empty">You haven't published a hackathon yet. Create your first one and every participant will see it.</p>`;

    render(`
      <div class="head-row">
        <h1>Your hackathons</h1>
        <a class="btn" href="#/new">Create Hackathon</a>
      </div>
      ${summaryHtml([
        [myHackathons.length, "hackathons"],
        [totalApplications, "applications received"],
      ])}
      ${cards || emptyMessage}`);
  },

  /* ---- Apply to a hackathon ------------------------------------------ */
  apply(id) {
    if (!requireAccess("participant")) return;

    const h = findHackathon(id);
    if (!h) return views.notFound();

    const user = currentUser();
    const alreadyApplied = db.applications.some(
      (app) => app.hid === h.id && app.applicant === user.id
    );
    if (alreadyApplied) {
      toast("You've already applied to this hackathon.", "error");
      location.hash = "#/h/" + h.id;
      return;
    }

    const domainOptions = splitList(h.domains).map((d) => `<option>${esc(d)}</option>`).join("");

    render(`
      <section class="card">
        <h1>Apply to ${esc(h.name)}</h1>
        <form data-form="apply" novalidate>
          <input type="hidden" name="hid" value="${h.id}">
          ${inputField("Your username", "participant", user.username)}

          <label>Team members' usernames
            <input name="members" placeholder="alice, bob">
            <small>Comma-separated. Each must be a registered participant.</small>
          </label>

          ${inputField("University / institution(s)", "institutions")}
          <div class="grid2">
            ${inputField("Team name", "team")}
            ${inputField("Team leader", "leader")}
          </div>
          ${inputField("Project name", "project")}

          <label>Field / domain
            <select name="domain"><option value="">Choose a domain</option>${domainOptions}</select>
          </label>

          <p class="form-error" role="alert"></p>
          <button class="btn">Send application</button>
        </form>
      </section>`);
  },

  /* ---- Applications received for one hackathon ----------------------- */
  apps(id) {
    if (!requireAccess("host", "admin")) return;

    const h = findHackathon(id);
    if (!h || !canManage(h)) return views.notFound();

    const rows = db.applications
      .filter((app) => app.hid === h.id)
      .map((a) => `
        <tr>
          <td>${esc(a.team)}</td>
          <td>${esc(a.project)}</td>
          <td>${esc(a.domain)}</td>
          <td>${esc(a.leader)}</td>
          <td>${esc(a.participant)}</td>
          <td>${esc(a.members)}</td>
          <td>${esc(a.institutions)}</td>
          <td><button class="link danger-text" data-act="delApp" data-id="${a.id}">Remove</button></td>
        </tr>`)
      .join("");

    render(`
      <h1>Applications for ${esc(h.name)}</h1>
      ${tableHtml(
        ["Team", "Project", "Domain", "Leader", "Applicant", "Members", "Institutions", ""],
        rows || emptyRow(8, "No applications yet.")
      )}`);
  },

  /* ---- Participant: my applications ---------------------------------- */
  my() {
    if (!requireAccess("participant")) return;

    const rows = db.applications
      .filter((app) => app.applicant === currentUser().id)
      .map((a) => `
        <tr>
          <td><a href="#/h/${a.hid}">${esc(findHackathon(a.hid)?.name)}</a></td>
          <td>${esc(a.team)}</td>
          <td>${esc(a.project)}</td>
          <td>${esc(a.domain)}</td>
        </tr>`)
      .join("");

    const emptyMessage = `You haven't applied anywhere yet. <a href="#/hackathons">Browse hackathons</a>`;

    render(`
      <h1>My applications</h1>
      ${tableHtml(["Hackathon", "Team", "Project", "Domain"], rows || emptyRow(4, emptyMessage))}`);
  },

  /* ---- Admin panel --------------------------------------------------- */
  admin() {
    if (!requireAccess("admin")) return;

    const me = currentUser();

    // One row per user: role dropdown, optional new password, Save, Delete.
    const userRows = db.users
      .map((user) => {
        const roleOptions = ["participant", "host", "admin"]
          .map((role) => `<option ${user.role === role ? "selected" : ""}>${role}</option>`)
          .join("");

        // You can't delete yourself.
        const deleteButton =
          user.id !== me.id
            ? `<button class="link danger-text" data-act="delUser" data-id="${user.id}">Delete</button>`
            : "";

        return `
          <tr>
            <td>${user.id}</td>
            <td>${esc(user.username)}</td>
            <td>${esc(user.email)}</td>
            <td>
              <form class="row-form" data-form="adminUser">
                <input type="hidden" name="id" value="${user.id}">
                <select name="role" aria-label="Role">${roleOptions}</select>
                <input type="password" name="password" placeholder="New password (optional)"
                       aria-label="New password" autocomplete="new-password">
                <button class="btn small">Save</button>
              </form>
            </td>
            <td>${deleteButton}</td>
          </tr>`;
      })
      .join("");

    const hackathonRows = db.hackathons
      .map((h) => `
        <tr>
          <td><a href="#/h/${h.id}">${esc(h.name)}</a></td>
          <td>${esc(hostNameOf(h))}</td>
          <td>${esc(h.start)}</td>
          <td><a href="#/apps/${h.id}">${countApplications(h)}</a></td>
          <td><a href="#/edit/${h.id}">Edit</a></td>
        </tr>`)
      .join("");

    render(`
      <h1>Admin panel</h1>
      ${summaryHtml([
        [db.users.length, "users"],
        [db.hackathons.length, "hackathons"],
        [db.applications.length, "applications"],
      ])}

      <h2>Users</h2>
      ${tableHtml(["ID", "Username", "Email", "Role / new password", ""], userRows)}

      <h2>Hackathons</h2>
      ${tableHtml(
        ["Name", "Host", "Start", "Applications", ""],
        hackathonRows || emptyRow(5, "No hackathons yet.")
      )}`);
  },

  /* ---- 404 ----------------------------------------------------------- */
  notFound() {
    render(`
      <section class="card narrow">
        <h1>404</h1>
        <p>We couldn't find that page.</p>
        <a class="btn" href="#/">Back home</a>
      </section>`);
  },
};


/* ==========================================================================
   7. Hackathon list filtering
   Redraws only the list (not the inputs) so typing is never interrupted.
   ========================================================================== */

function drawHackathonList() {
  const query = ($("#q")?.value || "").toLowerCase();
  const domain = $("#dom")?.value || "";

  const matches = db.hackathons.filter((h) => {
    const domainOk = !domain || splitList(h.domains).includes(domain);
    const searchable = `${h.name} ${h.domains} ${hostNameOf(h)}`.toLowerCase();
    const queryOk = !query || searchable.includes(query);
    return domainOk && queryOk;
  });

  const emptyText = db.hackathons.length
    ? "No hackathons match your filters."
    : "No hackathons yet. Check back soon — hosts publish new ones all the time.";

  $("#list").innerHTML = matches.map(hackathonCard).join("") || `<p class="empty">${emptyText}</p>`;
}


/* ==========================================================================
   8. Router
   The URL hash (#/login, #/h/12, ...) decides which view to show.
   Each route: [pattern, viewFunction]. Captured groups (e.g. the id) are
   passed to the view as arguments.
   ========================================================================== */

const routes = [
  [/^#?\/?$/,            views.home],
  [/^#\/login$/,         views.login],
  [/^#\/register$/,      views.register],
  [/^#\/hackathons$/,    views.hackathons],
  [/^#\/h\/(\d+)$/,      views.detail],
  [/^#\/new$/,           () => views.form()],      // no id -> "create" mode
  [/^#\/edit\/(\d+)$/,   views.form],              // with id -> "edit" mode
  [/^#\/host$/,          views.host],
  [/^#\/apply\/(\d+)$/,  views.apply],
  [/^#\/apps\/(\d+)$/,   views.apps],
  [/^#\/my$/,            views.my],
  [/^#\/admin$/,         views.admin],
];

function route() {
  renderNav();

  const hash = location.hash || "#/";
  for (const [pattern, view] of routes) {
    const match = hash.match(pattern);
    if (match) return view(...match.slice(1));
  }
  views.notFound();
}


/* ==========================================================================
   9. Form handlers
   Each key matches a <form data-form="..."> in the views above.
   `data` = the trimmed form values, `form` = the <form> element.
   A handler that returns fail(...) stops and shows the error.
   ========================================================================== */

const formHandlers = {

  async register(data, form) {
    if (!/^[\w.]{3,30}$/.test(data.username)) {
      return fail(form, "Username: 3–30 characters, letters, numbers, dots or underscores.");
    }
    if (!/^\S+@\S+\.\S+$/.test(data.email)) {
      return fail(form, "Enter a valid email address.");
    }
    if (data.password.length < 6) {
      return fail(form, "Password must be at least 6 characters.");
    }
    if (!["host", "participant"].includes(data.role)) {
      return fail(form, "Choose a role: Host or Participant.");
    }

    const lower = (text) => text.toLowerCase();
    const taken = db.users.some(
      (user) => lower(user.username) === lower(data.username) || lower(user.email) === lower(data.email)
    );
    if (taken) return fail(form, "That username or email is already registered.");

    const user = {
      id: db.nextId++,
      username: data.username,
      email: data.email,
      pw: await hashPassword(data.password),
      role: data.role,
    };
    db.users.push(user);
    db.session = user.id;
    saveDb();

    toast(`Welcome to HackHub, ${user.username}!`);
    location.hash = homeFor(user);
  },

  async login(data, form) {
    const identifier = data.identifier.toLowerCase();
    const user = db.users.find(
      (u) => u.username.toLowerCase() === identifier || u.email.toLowerCase() === identifier
    );

    if (!user || user.pw !== (await hashPassword(data.password))) {
      return fail(form, "Wrong username/email or password.");
    }

    db.session = user.id;
    saveDb();
    location.hash = homeFor(user);
  },

  /** Create or edit a hackathon (edit when data.id is set). */
  hack(data, form) {
    const required = ["name", "domains", "duration", "start", "terms"];
    if (!required.every((key) => data[key])) {
      return fail(form, "Please fill in all required fields.");
    }

    const fields = {
      name: data.name,
      domains: splitList(data.domains).join(", "),
      duration: data.duration,
      start: data.start,
      terms: data.terms,
      notes: data.notes,
    };

    let id = +data.id;
    if (id) {
      Object.assign(findHackathon(id), fields);
    } else {
      id = db.nextId++;
      db.hackathons.unshift({ id, host_id: currentUser().id, ...fields });
    }
    saveDb();

    toast(data.id ? "Hackathon saved." : "Hackathon published. Every participant can see it now.");
    location.hash = "#/h/" + id;
  },

  apply(data, form) {
    const h = findHackathon(data.hid);

    const required = ["participant", "members", "institutions", "team", "leader", "project", "domain"];
    if (!required.every((key) => data[key])) {
      return fail(form, "Every field is required.");
    }
    if (!splitList(h.domains).includes(data.domain)) {
      return fail(form, "Pick one of the hackathon's domains.");
    }

    // Every listed team member must be a registered participant.
    const knownParticipants = db.users
      .filter((user) => user.role === "participant")
      .map((user) => user.username.toLowerCase());
    const unknownMembers = splitList(data.members).filter(
      (name) => !knownParticipants.includes(name.toLowerCase())
    );
    if (unknownMembers.length) {
      return fail(form, "Not registered participants: " + unknownMembers.join(", "));
    }

    db.applications.push({
      id: db.nextId++,
      hid: h.id,
      applicant: currentUser().id,
      participant: data.participant,
      members: splitList(data.members).join(", "),
      institutions: data.institutions,
      team: data.team,
      leader: data.leader,
      project: data.project,
      domain: data.domain,
    });
    saveDb();

    toast(`Application sent to ${hostNameOf(h)}. Good luck!`);
    location.hash = "#/my";
  },

  /** Admin: change a user's role and/or password. */
  async adminUser(data, form) {
    const user = db.users.find((u) => u.id === +data.id);

    if (user.id === currentUser().id && data.role !== "admin") {
      return fail(form, "You can't remove your own admin role.");
    }
    if (data.password && data.password.length < 6) {
      return fail(form, "Password must be at least 6 characters.");
    }

    user.role = data.role;
    if (data.password) user.pw = await hashPassword(data.password);
    saveDb();

    toast("User updated.");
    route();
  },
};


/* ==========================================================================
   10. Click actions
   Each key matches a data-act="..." attribute on a button. The button's
   data-id (if any) is passed in.
   ========================================================================== */

const actions = {

  logout() {
    db.session = null;
    saveDb();
    location.hash = "#/";
    route();
  },

  delHack(id) {
    if (!confirm("Delete this hackathon and all its applications?")) return;
    removeHackathon(+id);
    saveDb();
    toast("Hackathon deleted.");
    location.hash = homeFor(currentUser());
  },

  delApp(id) {
    if (!confirm("Remove this application?")) return;
    db.applications = db.applications.filter((app) => app.id !== +id);
    saveDb();
    toast("Application removed.");
    route();
  },

  /** Delete a user together with their hackathons and applications. */
  delUser(id) {
    id = +id;
    if (!confirm("Delete this user and everything they own?")) return;

    db.hackathons.filter((h) => h.host_id === id).forEach((h) => removeHackathon(h.id));
    db.applications = db.applications.filter((app) => app.applicant !== id);
    db.users = db.users.filter((user) => user.id !== id);
    saveDb();

    toast("User deleted.");
    route();
  },

  /** Wipe everything and restore the 3 default admins. */
  async reset() {
    if (!confirm("Clear ALL data (users, hackathons, applications) and restore the 3 default admins?")) return;

    db = await createSeedData();
    saveDb();

    toast("Data cleared.");
    location.hash = "#/";
    route();
  },
};


/* ==========================================================================
   11. Global event listeners
   ========================================================================== */

// Any element with data-act="name" runs actions[name].
document.addEventListener("click", (event) => {
  const button = event.target.closest("[data-act]");
  if (button) actions[button.dataset.act]?.(button.dataset.id);
});

// Typing in the search box / changing the domain filter redraws the list.
document.addEventListener("input", (event) => {
  if (event.target.matches("[data-filter]")) drawHackathonList();
});

// Any <form data-form="name"> runs formHandlers[name] with its values.
document.addEventListener("submit", async (event) => {
  const form = event.target.closest("form[data-form]");
  if (!form) return;
  event.preventDefault();

  // Trim every value except passwords (spaces in a password are intentional).
  const data = Object.fromEntries(
    [...new FormData(form)].map(([key, value]) => [
      key,
      key === "password" ? String(value) : String(value).trim(),
    ])
  );

  await formHandlers[form.dataset.form]?.(data, form);
});

// Show the right page whenever the URL hash changes.
window.addEventListener("hashchange", route);


/* ==========================================================================
   12. Boot
   Open storage, load saved data (or create it on first visit), then show the current page.
   ========================================================================== */

(async () => {
  try {
    storage = await openStorage();
    db = await loadDb();
  } catch {
    storage = null;
    db = null;
  }

  if (!db || !db.users) {
    db = await createSeedData();
    saveDb();
  }

  route();
})();
