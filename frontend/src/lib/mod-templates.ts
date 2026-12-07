export interface CustomModTemplate {
  id: string;
  label: string;
  title: string;
  intervalSeconds: number;
  code: string;
}

export const CUSTOM_MOD_TEMPLATES: readonly CustomModTemplate[] = [
  {
    id: "pr_inbox",
    label: "PR / Issue Inbox",
    title: "PR & Issue Inbox",
    intervalSeconds: 60,
    code: `<style>
  body { margin: 0; font-family: system-ui, sans-serif; color: #e8eaed; background: #0d1016; font-size: 12px; }
  .bar { display: flex; gap: 6px; padding: 8px; border-bottom: 1px solid #2a303b; background: #131720; }
  input { flex: 1; padding: 4px 8px; border-radius: 6px; border: 1px solid #2a303b; background: #0d1016; color: #e8eaed; }
  .list { display: flex; flex-direction: column; gap: 6px; padding: 8px; }
  .item { padding: 8px; border-radius: 6px; border: 1px solid #2a303b; background: #131720; display: flex; justify-content: space-between; gap: 8px; }
  .badge { padding: 2px 6px; border-radius: 999px; font-size: 10px; background: rgba(96,165,250,0.18); color: #60a5fa; }
  .muted { color: #9aa0a6; font-size: 11px; }
</style>
<div class="bar"><input id="q" type="search" placeholder="Filter PRs / issues..." /></div>
<div id="list" class="list"><div class="muted">Waiting for API items...</div></div>
<script>
  var items = [];
  function render() {
    var q = document.getElementById("q").value.trim().toLowerCase();
    var root = document.getElementById("list");
    root.textContent = "";
    var filtered = items.filter(function(it) {
      return !q || JSON.stringify(it).toLowerCase().indexOf(q) !== -1;
    });
    if (!filtered.length) {
      var empty = document.createElement("div");
      empty.className = "muted";
      empty.textContent = "No matching items.";
      root.appendChild(empty);
      return;
    }
    filtered.forEach(function(it) {
      var row = document.createElement("div");
      row.className = "item";
      var left = document.createElement("div");
      var title = document.createElement("div");
      title.textContent = it.title || it.summary || it.id || "Untitled";
      var meta = document.createElement("div");
      meta.className = "muted";
      meta.textContent = [it.repo, it.author, it.updated_at].filter(Boolean).join(" · ");
      left.appendChild(title);
      left.appendChild(meta);
      var badge = document.createElement("span");
      badge.className = "badge";
      badge.textContent = it.status || it.state || "open";
      row.appendChild(left);
      row.appendChild(badge);
      root.appendChild(row);
    });
  }
  document.getElementById("q").addEventListener("input", render);
  window.metamong.onData(function(data) {
    items = Array.isArray(data) ? data : (data && Array.isArray(data.items) ? data.items : []);
    render();
  });
</script>`,
  },
  {
    id: "service_health",
    label: "Service Health",
    title: "Service Health Monitor",
    intervalSeconds: 15,
    code: `<style>
  body { margin: 0; font-family: system-ui, sans-serif; color: #e8eaed; background: #0d1016; font-size: 12px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; padding: 8px; }
  .card { padding: 10px; border-radius: 8px; border: 1px solid #2a303b; background: #131720; }
  .row { display: flex; justify-content: space-between; align-items: center; gap: 6px; }
  .ok { color: #34d399; } .warn { color: #fbbf24; } .down { color: #f87171; }
  .muted { color: #9aa0a6; font-size: 11px; margin-top: 4px; }
</style>
<div id="grid" class="grid"><div class="muted">Waiting for health data...</div></div>
<script>
  window.metamong.onData(function(data) {
    var list = Array.isArray(data) ? data : (data && Array.isArray(data.services) ? data.services : []);
    var root = document.getElementById("grid");
    root.textContent = "";
    list.forEach(function(svc) {
      var card = document.createElement("div");
      card.className = "card";
      var row = document.createElement("div");
      row.className = "row";
      var name = document.createElement("strong");
      name.textContent = svc.name || svc.service || "service";
      var status = document.createElement("span");
      var st = String(svc.status || (svc.code >= 500 ? "down" : svc.code >= 400 ? "warn" : "ok")).toLowerCase();
      status.className = st === "down" || st === "error" ? "down" : st === "warn" || st === "degraded" ? "warn" : "ok";
      status.textContent = svc.status || String(svc.code || "OK");
      row.appendChild(name);
      row.appendChild(status);
      var meta = document.createElement("div");
      meta.className = "muted";
      meta.textContent = (svc.latency_ms !== undefined ? svc.latency_ms + " ms" : "") + (svc.code ? " · HTTP " + svc.code : "");
      card.appendChild(row);
      card.appendChild(meta);
      root.appendChild(card);
    });
  });
</script>`,
  },
  {
    id: "pomodoro_todo",
    label: "Pomodoro & Todo",
    title: "Pomodoro & Daily Checklist",
    intervalSeconds: 3600,
    code: `<style>
  body { margin: 0; padding: 10px; font-family: system-ui, sans-serif; color: #e8eaed; background: #0d1016; font-size: 12px; }
  .timer { display: flex; align-items: center; justify-content: space-between; padding: 10px; border-radius: 8px; border: 1px solid #2a303b; background: #131720; margin-bottom: 10px; }
  .clock { font-size: 22px; font-weight: 700; font-variant-numeric: tabular-nums; }
  button { padding: 4px 8px; border-radius: 6px; border: 1px solid #2a303b; background: transparent; color: #e8eaed; cursor: pointer; font-size: 11px; }
  form { display: flex; gap: 6px; margin-bottom: 8px; }
  input[type="text"] { flex: 1; padding: 5px 8px; border-radius: 6px; border: 1px solid #2a303b; background: #131720; color: #e8eaed; }
  label { display: flex; align-items: center; gap: 6px; padding: 4px 0; cursor: pointer; }
  .done { text-decoration: line-through; color: #9aa0a6; }
</style>
<div class="timer">
  <span id="clock" class="clock">25:00</span>
  <div>
    <button id="toggle" type="button">Start</button>
    <button id="reset" type="button">Reset</button>
  </div>
</div>
<form id="f"><input id="in" type="text" placeholder="Add daily task..." /><button type="submit">Add</button></form>
<div id="tasks"></div>
<script>
  var left = 1500, running = false, iv = null, tasks = [];
  function drawClock() {
    var m = String(Math.floor(left / 60)).padStart(2, "0");
    var s = String(left % 60).padStart(2, "0");
    document.getElementById("clock").textContent = m + ":" + s;
  }
  document.getElementById("toggle").onclick = function() {
    running = !running;
    this.textContent = running ? "Pause" : "Start";
    if (running) {
      iv = setInterval(function() { if (left > 0) { left--; drawClock(); } }, 1000);
    } else { clearInterval(iv); }
  };
  document.getElementById("reset").onclick = function() {
    running = false; clearInterval(iv); left = 1500;
    document.getElementById("toggle").textContent = "Start"; drawClock();
  };
  function drawTasks() {
    var root = document.getElementById("tasks"); root.textContent = "";
    tasks.forEach(function(t, i) {
      var lbl = document.createElement("label");
      var cb = document.createElement("input"); cb.type = "checkbox"; cb.checked = t.done;
      cb.onchange = function() { tasks[i].done = cb.checked; drawTasks(); };
      var span = document.createElement("span"); span.textContent = t.text;
      if (t.done) span.className = "done";
      lbl.appendChild(cb); lbl.appendChild(span); root.appendChild(lbl);
    });
  }
  document.getElementById("f").onsubmit = function(e) {
    e.preventDefault();
    var v = document.getElementById("in").value.trim();
    if (!v) return;
    tasks.push({ text: v, done: false });
    document.getElementById("in").value = "";
    drawTasks();
  };
</script>`,
  },
];
