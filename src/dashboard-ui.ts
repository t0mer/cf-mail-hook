// Static assets for the dashboard. The script is served as a separate file so
// the page can keep a strict Content-Security-Policy without inline scripts.
// Rendering uses textContent only, so sender and subject text is never parsed
// as HTML.

export const DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Mailhook</title>
<style>
  :root { color-scheme: light dark; --fg: #1d1d1f; --muted: #6e6e73; --line: #d2d2d7; --bg: #ffffff; --accent: #0a66c2; }
  @media (prefers-color-scheme: dark) { :root { --fg: #f5f5f7; --muted: #a1a1a6; --line: #3a3a3c; --bg: #1c1c1e; --accent: #4da3ff; } }
  body { margin: 0; font: 14px/1.4 system-ui, sans-serif; color: var(--fg); background: var(--bg); }
  header { padding: 16px 24px; border-bottom: 1px solid var(--line); display: flex; gap: 16px; align-items: center; flex-wrap: wrap; }
  h1 { font-size: 18px; margin: 0 16px 0 0; }
  nav button { background: none; border: 0; padding: 6px 10px; color: var(--muted); cursor: pointer; font: inherit; border-bottom: 2px solid transparent; }
  nav button[aria-selected="true"] { color: var(--fg); border-bottom-color: var(--accent); }
  form { display: flex; gap: 8px; flex-wrap: wrap; padding: 16px 24px; align-items: end; }
  label { display: flex; flex-direction: column; gap: 4px; color: var(--muted); font-size: 12px; }
  input, select, button.action { font: inherit; padding: 6px 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--bg); color: var(--fg); }
  button.action { cursor: pointer; }
  main { padding: 0 24px 24px; overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; padding: 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
  th { color: var(--muted); font-weight: 600; font-size: 12px; text-transform: uppercase; letter-spacing: .03em; }
  td.muted, .muted { color: var(--muted); }
  a { color: var(--accent); }
  .pager { display: flex; gap: 8px; align-items: center; padding: 12px 24px; color: var(--muted); }
  .status { padding: 12px 24px; color: var(--muted); }
  .error { color: #c9302c; }
</style>
</head>
<body>
<header>
  <h1>Mailhook</h1>
  <nav role="tablist">
    <button role="tab" id="tab-emails" aria-selected="true" data-tab="emails">Forwarded</button>
    <button role="tab" id="tab-rejected" aria-selected="false" data-tab="rejected">Rejected</button>
  </nav>
</header>
<form id="filters" autocomplete="off">
  <label>Search<input type="search" name="q" placeholder="sender, subject" maxlength="200"></label>
  <label>From<input type="date" name="from"></label>
  <label>To<input type="date" name="to"></label>
  <label id="reason-field" hidden>Reason
    <select name="reason">
      <option value="">Any</option>
      <option value="config_missing">config_missing</option>
      <option value="too_large">too_large</option>
      <option value="sender_not_verified">sender_not_verified</option>
      <option value="no_from">no_from</option>
      <option value="bucket_missing">bucket_missing</option>
      <option value="api_rejected">api_rejected</option>
      <option value="processing_error">processing_error</option>
    </select>
  </label>
  <button class="action" type="submit">Search</button>
  <button class="action" type="button" id="clear">Clear</button>
</form>
<div class="status" id="status" role="status"></div>
<main>
  <table>
    <thead id="head"></thead>
    <tbody id="rows"></tbody>
  </table>
</main>
<div class="pager">
  <button class="action" type="button" id="prev">Previous</button>
  <span id="page"></span>
  <button class="action" type="button" id="next">Next</button>
</div>
<script src="/app.js"></script>
</body>
</html>
`;

export const DASHBOARD_APP_JS = `"use strict";
(function () {
  var PAGE = 50;
  var state = { tab: "emails", offset: 0, count: 0 };

  var form = document.getElementById("filters");
  var rows = document.getElementById("rows");
  var head = document.getElementById("head");
  var status = document.getElementById("status");
  var page = document.getElementById("page");
  var prev = document.getElementById("prev");
  var next = document.getElementById("next");
  var reasonField = document.getElementById("reason-field");

  function cell(text, className) {
    var td = document.createElement("td");
    if (className) td.className = className;
    td.textContent = text == null ? "" : String(text);
    return td;
  }

  function setHeaders(names) {
    head.textContent = "";
    var tr = document.createElement("tr");
    names.forEach(function (name) {
      var th = document.createElement("th");
      th.textContent = name;
      tr.appendChild(th);
    });
    head.appendChild(tr);
  }

  function attachmentsCell(attachments) {
    var td = document.createElement("td");
    if (!attachments.length) {
      td.className = "muted";
      td.textContent = "none";
      return td;
    }
    attachments.forEach(function (att, index) {
      if (index > 0) td.appendChild(document.createElement("br"));
      if (att.downloadable) {
        var link = document.createElement("a");
        link.href = "/api/emails/" + encodeURIComponent(att.emailId) + "/attachments/" + att.position;
        link.textContent = att.filename;
        td.appendChild(link);
      } else {
        td.appendChild(document.createTextNode(att.filename));
      }
      var size = document.createElement("span");
      size.className = "muted";
      size.textContent = " (" + att.sizeBytes + " bytes" + (att.downloadable ? "" : ", not saved") + ")";
      td.appendChild(size);
    });
    return td;
  }

  function renderEmails(items) {
    setHeaders(["Date (UTC)", "Sender", "Subject", "Attachments"]);
    items.forEach(function (item) {
      var tr = document.createElement("tr");
      tr.appendChild(cell(item.date + " " + item.time));
      tr.appendChild(cell(item.senderName ? item.senderName + " <" + item.senderEmail + ">" : item.senderEmail));
      tr.appendChild(cell(item.subject || "(no subject)"));
      var attachments = item.attachments.map(function (att) {
        return { emailId: item.id, position: att.position, filename: att.filename, sizeBytes: att.sizeBytes, downloadable: att.downloadable };
      });
      tr.appendChild(attachmentsCell(attachments));
      rows.appendChild(tr);
    });
  }

  function renderRejected(items) {
    setHeaders(["Date (UTC)", "Sender", "Subject", "Reason", "API status"]);
    items.forEach(function (item) {
      var tr = document.createElement("tr");
      tr.appendChild(cell(item.date + " " + item.time));
      tr.appendChild(cell(item.senderEmail || "(unknown)"));
      tr.appendChild(cell(item.subject || "(no subject)"));
      tr.appendChild(cell(item.reason));
      tr.appendChild(cell(item.apiStatus == null ? "" : item.apiStatus));
      rows.appendChild(tr);
    });
  }

  function params() {
    var data = new FormData(form);
    var query = new URLSearchParams();
    query.set("limit", String(PAGE));
    query.set("offset", String(state.offset));
    ["q", "from", "to"].forEach(function (name) {
      var value = String(data.get(name) || "").trim();
      if (value) query.set(name, value);
    });
    if (state.tab === "rejected") {
      var reason = String(data.get("reason") || "");
      if (reason) query.set("reason", reason);
    }
    return query.toString();
  }

  function load() {
    var endpoint = state.tab === "emails" ? "/api/emails" : "/api/rejected";
    status.className = "status";
    status.textContent = "Loading...";
    fetch(endpoint + "?" + params(), { credentials: "same-origin", headers: { Accept: "application/json" } })
      .then(function (response) {
        if (!response.ok) throw new Error("HTTP " + response.status);
        return response.json();
      })
      .then(function (data) {
        rows.textContent = "";
        if (state.tab === "emails") renderEmails(data.items); else renderRejected(data.items);
        state.count = data.items.length;
        status.textContent = data.items.length ? "" : "No results.";
        page.textContent = "Showing " + (data.items.length ? state.offset + 1 : 0) + "-" + (state.offset + data.items.length);
        prev.disabled = state.offset === 0;
        next.disabled = data.items.length < PAGE;
      })
      .catch(function (error) {
        status.className = "status error";
        status.textContent = "Could not load results (" + error.message + ").";
      });
  }

  function selectTab(tab) {
    state.tab = tab;
    state.offset = 0;
    document.querySelectorAll('[role="tab"]').forEach(function (button) {
      button.setAttribute("aria-selected", String(button.dataset.tab === tab));
    });
    reasonField.hidden = tab !== "rejected";
    load();
  }

  document.querySelectorAll('[role="tab"]').forEach(function (button) {
    button.addEventListener("click", function () { selectTab(button.dataset.tab); });
  });
  form.addEventListener("submit", function (event) {
    event.preventDefault();
    state.offset = 0;
    load();
  });
  document.getElementById("clear").addEventListener("click", function () {
    form.reset();
    state.offset = 0;
    load();
  });
  prev.addEventListener("click", function () {
    state.offset = Math.max(0, state.offset - PAGE);
    load();
  });
  next.addEventListener("click", function () {
    state.offset += PAGE;
    load();
  });

  load();
})();
`;
