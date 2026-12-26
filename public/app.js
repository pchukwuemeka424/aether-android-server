const $ = (id) => document.getElementById(id);
const PAGES = {
  overview: "Server Dashboard",
  performance: "Performance",
  memory: "Memory",
  storage: "Storage",
  power: "Power",
  network: "Network",
  processes: "Processes",
  projects: "Projects",
  alerts: "Alerts",
  ssh: "SSH Access",
  settings: "Settings",
};

const PAGE_SUBTITLES = {
  performance: "Monitor CPU usage, system load, and runtime performance.",
  memory: "Track RAM, cache, and swap usage on this Android server.",
  storage: "Review system data and shared storage capacity.",
  power: "Follow battery charge, temperature, and power state.",
  network: "Inspect interfaces, addresses, and device identity.",
  processes: "Search running processes and sort by CPU or memory.",
  projects: "See deployed apps, check if they are running, and start or stop them.",
  alerts: "Review live threshold alerts and recent changes.",
  ssh: "Check the SSH daemon and copy remote access commands.",
  settings: "Adjust refresh timing, warning thresholds, and exports.",
};

const ICONS = {
  alert: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 9v4M12 17h.01"/><path d="M10.3 4.3 2.6 18a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 4.3a2 2 0 0 0-3.4 0z"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12l5 5L20 7"/></svg>',
  eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  term: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9l3 3-3 3M12 15h5"/></svg>',
  wifi: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12.5a9 9 0 0 1 14 0"/><path d="M8.5 16a5 5 0 0 1 7 0"/><circle cx="12" cy="19" r="1"/></svg>',
  pause: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>',
  play: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 5v14l11-7z"/></svg>',
};

const settings = loadSettings();
let paused = false;
let history = [];
let alertLog = [];
let alertPage = 1;
let alertPageSize = 5;
let latest = null;
let currentAlerts = [];
let timer = null;
let projectsState = { projects: [], counts: { total: 0, running: 0, stopped: 0, listening: 0 }, listenPorts: [] };
let selectedProjectId = "";

function loadSettings() {
  try {
    return {
      refreshMs: 3000,
      memWarn: 85,
      battWarn: 20,
      tempWarn: 40,
      ...JSON.parse(localStorage.getItem("aether-settings") || "{}"),
    };
  } catch {
    return { refreshMs: 3000, memWarn: 85, battWarn: 20, tempWarn: 40 };
  }
}

function fmtBytes(n) {
  if (!n) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(1)} ${units[i]}`;
}

function pct(used, total) {
  if (!total) return 0;
  return Math.max(0, Math.min(100, (used / total) * 100));
}

function fmtUptime(sec) {
  return `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;
}

function titleCase(value) {
  if (!value) return "Unavailable";
  return String(value).toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
}

function setMeter(id, value) {
  const el = $(id);
  if (el) el.style.width = `${Math.max(0, Math.min(100, value))}%`;
}

function statsHtml(items) {
  return items.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("");
}

function stripHtml(items) {
  return items.map(([k, v]) => `<article><span>${k}</span><strong>${v}</strong></article>`).join("");
}

function seriesStats(key) {
  const vals = history.map((p) => p[key]).filter((n) => Number.isFinite(n));
  if (!vals.length) return { min: 0, max: 0, avg: 0 };
  const sum = vals.reduce((a, b) => a + b, 0);
  return { min: Math.min(...vals), max: Math.max(...vals), avg: sum / vals.length };
}

function previousPoint() {
  return history.length > 1 ? history[history.length - 2] : null;
}

function setDelta(id, current, previous) {
  const el = $(id);
  if (!el) return;
  if (!Number.isFinite(current) || !Number.isFinite(previous)) {
    el.textContent = "—";
    el.className = "delta";
    return;
  }
  const diff = Number((current - previous).toFixed(1));
  const arrow = diff > 0 ? "↑ " : diff < 0 ? "↓ " : "";
  const sign = diff > 0 ? "+" : "";
  el.textContent = `${arrow}${sign}${diff.toFixed(1)}%`;
  el.className = `delta${diff > 0 ? " up" : ""}${diff < 0 ? " down" : ""}`;
}

function drawChart(id, series) {
  const canvas = $(id);
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!canvas.dataset.height) canvas.dataset.height = canvas.getAttribute("height") || "220";
  const width = canvas.clientWidth || 640;
  const height = Number(canvas.dataset.height);
  const dpr = window.devicePixelRatio || 1;
  const axes = canvas.dataset.axes === "1";
  const fill = canvas.dataset.fill !== "0";
  const left = axes ? 36 : 0;
  const bottom = axes ? 22 : 16;
  const top = 12;
  const plotW = width - left - 8;
  const plotH = height - top - bottom;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  canvas.style.height = `${height}px`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.strokeStyle = "#e6eaf2";
  ctx.fillStyle = "#94a3b8";
  ctx.font = "11px ui-sans-serif, system-ui, sans-serif";
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i += 1) {
    const y = top + (plotH * i) / 4;
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(left + plotW, y);
    ctx.stroke();
    if (axes) ctx.fillText(`${100 - i * 25}%`, 0, y + 4);
  }
  if (history.length < 2) return;
  if (axes) {
    const labels = 6;
    for (let i = 0; i < labels; i += 1) {
      const idx = Math.round((i / (labels - 1)) * (history.length - 1));
      const x = left + (idx / (history.length - 1)) * plotW;
      const stamp = history[idx] && history[idx].t ? new Date(history[idx].t) : null;
      const text = stamp ? stamp.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
      ctx.fillText(text, Math.min(width - 36, Math.max(left, x - 14)), height - 6);
    }
  }
  for (const s of series) {
    const max = s.max || Math.max(1, ...history.map((p) => p[s.key] || 0));
    const points = history.map((point, i) => ({
      x: left + (i / (history.length - 1)) * plotW,
      y: top + plotH - ((point[s.key] || 0) / max) * plotH,
    }));
    if (fill) {
      ctx.beginPath();
      points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.lineTo(points[points.length - 1].x, top + plotH);
      ctx.lineTo(points[0].x, top + plotH);
      ctx.closePath();
      ctx.fillStyle = `${s.color}22`;
      ctx.fill();
    }
    ctx.beginPath();
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 2.2;
    points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.stroke();
  }
}

function currentPage() {
  const page = location.pathname.replace(/^\//, "") || "overview";
  return PAGES[page] ? page : "overview";
}

function showPage(page) {
  document.querySelectorAll(".page").forEach((el) => {
    el.hidden = el.dataset.page !== page;
  });
  document.querySelectorAll("#nav a").forEach((a) => {
    a.classList.toggle("active", a.dataset.page === page);
  });
  $("pageTitle").textContent = PAGES[page];
  const detail = page !== "overview";
  document.body.classList.toggle("detail-page", detail);
  if (!detail) document.body.classList.remove("nav-collapsed");
  $("pageEyebrow").hidden = detail;
  $("pageCrumb").hidden = !detail;
  $("pageCrumb").innerHTML = `Aether / <b>${PAGES[page]}</b>`;
  $("deviceMeta").hidden = !detail;
  syncMenuButton();
  setNavOpen(false);
  setNotifyOpen(false);
  $("pageEyebrow").textContent = page === "overview" ? "Welcome back" : "Aether";
  if (PAGE_SUBTITLES[page]) $("deviceTitle").textContent = PAGE_SUBTITLES[page];
  drawVisibleCharts();
}

function clientAlerts(data) {
  const alerts = [...(data.alerts || [])];
  const memPct = pct(data.memory.used, data.memory.total);
  if (memPct >= settings.memWarn && !alerts.some((a) => a.text.includes("Memory"))) {
    alerts.push({ level: "warning", text: `Memory usage is above ${settings.memWarn}%` });
  }
  if (data.battery && data.battery.percentage <= settings.battWarn && data.battery.status !== "CHARGING") {
    alerts.push({ level: "critical", text: `Battery at ${data.battery.percentage}%` });
  }
  if (data.battery && data.battery.temperature >= settings.tempWarn) {
    alerts.push({ level: "warning", text: `Battery temperature ${data.battery.temperature}°C` });
  }
  return alerts;
}

function setNotifyOpen(open) {
  const panel = $("notifyPanel");
  const bell = $("alertBell");
  if (!panel || !bell) return;
  panel.hidden = !open;
  bell.setAttribute("aria-expanded", open ? "true" : "false");
  if (open) renderNotifyPanel();
}

function renderNotifyPanel() {
  const list = $("notifyList");
  const count = $("notifyCount");
  if (!list || !count) return;
  count.textContent = `${currentAlerts.length} active`;
  if (!currentAlerts.length) {
    list.innerHTML = `<div class="notify-empty">No active alerts</div>`;
    return;
  }
  list.innerHTML = currentAlerts
    .map((alert) => `<button type="button" class="notify-item ${esc(alert.level)}" data-notify="1"><small>${esc(alert.level)}</small><span>${esc(alert.text)}</span></button>`)
    .join("");
}

function updateBell(alerts) {
  const badge = $("alertDot");
  if (!badge) return;
  badge.hidden = alerts.length === 0;
  badge.textContent = alerts.length > 9 ? "9+" : String(alerts.length);
}

function alertMarkup(alerts, withView = false) {
  if (!alerts.length) return `<div class="alert">${ICONS.check}<span>No active alerts</span></div>`;
  return alerts
    .map((a) => `<div class="alert ${esc(a.level)}">${ICONS.alert}<span>${esc(a.text)}</span>${withView ? '<button type="button" class="view-alert">View</button>' : ""}</div>`)
    .join("");
}

function renderAlertHistory() {
  const total = alertLog.length;
  const pages = Math.max(1, Math.ceil(total / alertPageSize) || 1);
  if (alertPage > pages) alertPage = pages;
  if (alertPage < 1) alertPage = 1;
  const start = total ? (alertPage - 1) * alertPageSize : 0;
  const end = Math.min(start + alertPageSize, total);
  const rows = alertLog.slice(start, end);
  $("alertBody").innerHTML = rows
    .map((a) => `<tr><td>${new Date(a.time).toLocaleTimeString()}</td><td>${esc(a.level)}</td><td class="cmd">${esc(a.text)}</td></tr>`)
    .join("") || `<tr><td colspan="3">No alert history yet</td></tr>`;
  $("alertPageInfo").textContent = total ? `${start + 1}-${end} of ${total}` : "0 alerts";
  $("alertPageLabel").textContent = `Page ${alertPage} of ${pages}`;
  $("alertPrev").disabled = alertPage <= 1;
  $("alertNext").disabled = alertPage >= pages;
}

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[ch]));
}

function projectRows() {
  const q = (($("projSearch") && $("projSearch").value) || (currentPage() === "projects" ? $("globalSearch").value : "") || "").toLowerCase();
  return (projectsState.projects || []).filter((p) => {
    if (!q) return true;
    return [p.name, p.folder, p.command, p.port, p.pid, p.status].some((v) => String(v || "").toLowerCase().includes(q));
  });
}

function renderProjects() {
  if (!$("projBody")) return;
  const counts = projectsState.counts || {};
  const rows = projectRows();
  if ($("projTotal")) $("projTotal").textContent = String(counts.total ?? rows.length);
  if ($("projRunning")) $("projRunning").textContent = String(counts.running ?? 0);
  if ($("projStopped")) $("projStopped").textContent = String(counts.stopped ?? 0);
  if ($("projListen")) $("projListen").textContent = String(counts.listening ?? (projectsState.listenPorts || []).length);
  if ($("projCount")) $("projCount").textContent = `${rows.length} of ${counts.total ?? rows.length} projects`;
  $("projBody").innerHTML = rows.map((p) => {
    const status = p.running ? "running" : "stopped";
    const startDisabled = p.canStart ? "" : "disabled";
    const stopDisabled = p.canStop ? "" : "disabled";
    const restartDisabled = p.canRestart ? "" : "disabled";
    return `<tr data-id="${esc(p.id)}">
      <td class="cmd"><strong>${esc(p.name)}</strong><small class="proj-folder">${esc(p.folder || p.cwd || "detected listener")}${p.protected ? " · protected" : ""}</small></td>
      <td><em class="run-pill${p.running ? "" : " down"}"><i></i> ${status === "running" ? "Running" : "Stopped"}</em></td>
      <td>${p.pid || "—"}</td>
      <td>${p.port || "—"}</td>
      <td>${p.running ? `${Number(p.cpu || 0).toFixed(1)}%` : "—"}</td>
      <td>${p.running ? `${Number(p.mem || 0).toFixed(1)}%` : "—"}</td>
      <td>${esc(p.elapsed || "—")}</td>
      <td class="project-actions">
        <button type="button" class="tiny" data-act="start" ${startDisabled}>Start</button>
        <button type="button" class="tiny" data-act="stop" ${stopDisabled}>Stop</button>
        <button type="button" class="tiny" data-act="restart" ${restartDisabled}>Restart</button>
        <button type="button" class="tiny" data-act="logs">Logs</button>
      </td>
    </tr>`;
  }).join("") || `<tr><td colspan="8">No projects detected yet</td></tr>`;
}

async function loadProjects() {
  const res = await fetch("/api/projects");
  projectsState = await res.json();
  renderProjects();
}

async function loadProjectLogs(id) {
  selectedProjectId = id;
  const project = (projectsState.projects || []).find((p) => p.id === id);
  $("projLogTitle").textContent = project ? `${project.name} logs` : "Project logs";
  $("projLogs").textContent = "Loading logs...";
  const res = await fetch(`/api/projects/${encodeURIComponent(id)}/logs`);
  const data = await res.json();
  $("projLogs").textContent = data.logs || data.error || "No logs yet.";
}

async function runProjectAction(id, action) {
  const project = (projectsState.projects || []).find((p) => p.id === id);
  if (!project) return;
  if ((action === "stop" || action === "restart") && !window.confirm(`${action === "stop" ? "Stop" : "Restart"} ${project.name}?`)) return;
  $("projMsg").textContent = `${action} ${project.name}...`;
  const res = await fetch(`/api/projects/${encodeURIComponent(id)}/${action}`, { method: "POST" });
  const data = await res.json();
  $("projMsg").textContent = data.ok ? `${project.name}: ${action} ok` : (data.error || `${action} failed`);
  await loadProjects();
  if (selectedProjectId === id) await loadProjectLogs(id);
}

function renderProcesses() {
  if (!latest) return;
  const q = ($("procSearch").value || $("globalSearch").value || "").toLowerCase();
  const sort = $("procSort").value;
  const rows = latest.processes
    .filter((p) => !q || String(p.pid).includes(q) || p.command.toLowerCase().includes(q))
    .sort((a, b) => (sort === "pid" ? a.pid - b.pid : b[sort === "rss" ? "rssKb" : sort] - a[sort === "rss" ? "rssKb" : sort]));
  $("procCount").textContent = `${rows.length} of ${latest.processCount} processes`;
  if ($("procShown")) $("procShown").textContent = String(rows.length);
  $("procBody").innerHTML = rows
    .map((p) => `<tr><td>${p.pid}</td><td>${p.cpu.toFixed(1)}%</td><td>${p.mem.toFixed(1)}%</td><td>${fmtBytes(p.rssKb * 1024)}</td><td>${esc(p.elapsed)}</td><td class="cmd">${esc(p.command)}</td></tr>`)
    .join("");
}

function render(data) {
  latest = data;
  const memPct = pct(data.memory.used, data.memory.total);
  const diskPct = pct(data.disk.used, data.disk.total);
  const sharePct = pct(data.storage.used, data.storage.total);
  const swapPct = pct(data.memory.swapUsed, data.memory.swapTotal);
  const batt = data.battery || {};
  const alerts = clientAlerts(data);
  const curr = history[history.length - 1] || null;
  const prev = previousPoint();
  const model = data.device.model || "Android device";
  const brand = data.device.brand || "";
  const deviceName = model.toLowerCase().startsWith(brand.toLowerCase()) ? model : `${brand} ${model}`.trim();
  const healthText = data.healthScore >= 80 ? "Stable" : data.healthScore >= 60 ? "Watch" : "Degraded";

  const page = currentPage();
  $("deviceMetaName").textContent = deviceName;
  $("deviceTitle").textContent = page === "overview"
    ? `${deviceName} • Real-time health and performance of your Android server.`
    : PAGE_SUBTITLES[page] || deviceName;
  $("lanIp").textContent = data.network.lanIp || "—";
  $("updatedAt").textContent = new Date(data.time).toLocaleTimeString();
  const sshDown = Boolean(data.sshExpected) && !data.sshd;
  $("healthPill").innerHTML = `<i></i>${sshDown ? "SSH down" : data.healthScore >= 60 ? "Healthy" : "Watch"}`;
  $("healthPill").className = `pill${sshDown || data.healthScore < 60 ? " bad" : ""}`;
  $("healthScore").textContent = String(data.healthScore);
  $("healthLabel").innerHTML = `${ICONS.eye} ${healthText}`;
  $("scoreRing").style.setProperty("--score", String(data.healthScore));
  $("alertCount").textContent = `${alerts.length} active`;
  currentAlerts = alerts;
  updateBell(alerts);
  if ($("notifyPanel") && !$("notifyPanel").hidden) renderNotifyPanel();

  $("cpuValue").textContent = `${data.cpuPercent.toFixed(1)}%`;
  $("cpuHint").textContent = `${data.cpu.cores} cores`;
  setMeter("cpuMeter", data.cpuPercent);
  setDelta("cpuDelta", curr ? curr.cpu : data.cpuPercent, prev && prev.cpu);

  $("memValue").textContent = `${memPct.toFixed(0)}%`;
  $("memHint").textContent = `${fmtBytes(data.memory.used)} / ${fmtBytes(data.memory.total)}`;
  setMeter("memMeter", memPct);
  setDelta("memDelta", curr ? curr.mem : memPct, prev && prev.mem);

  $("diskValue").textContent = `${diskPct.toFixed(0)}%`;
  $("diskHint").textContent = `${fmtBytes(data.disk.used)} / ${fmtBytes(data.disk.total)}`;
  setMeter("diskMeter", diskPct);
  setDelta("diskDelta", curr ? curr.disk : diskPct, prev && prev.disk);

  $("battValue").textContent = batt.percentage != null ? `${batt.percentage}%` : "n/a";
  $("battHint").textContent = titleCase(batt.status);
  setMeter("battMeter", batt.percentage || 0);
  setDelta("battDelta", curr ? curr.battery : batt.percentage, prev && prev.battery);

  $("overviewAlerts").innerHTML = alertMarkup(alerts, true);
  $("currentAlerts").innerHTML = alertMarkup(alerts);
  $("overviewServices").innerHTML = data.services
    .map((s) => `<li><span><span class="svc-icon">${ICONS.term}</span><span><strong>${esc(s.name)}</strong><small>${esc(s.detail)}</small></span></span><em class="run-pill${s.status === "running" ? "" : " down"}"><i></i> ${titleCase(s.status)}</em></li>`)
    .join("");

  const cpuS = seriesStats("cpu");
  const memS = seriesStats("mem");
  const loadS = seriesStats("load");
  $("perfCpuNow").textContent = `${data.cpuPercent.toFixed(1)}%`;
  $("perfCpuAvg").textContent = `${cpuS.avg.toFixed(1)}%`;
  $("perfCpuPeak").textContent = `${cpuS.max.toFixed(1)}%`;
  $("perfLoadNow").textContent = data.load[0].toFixed(2);
  $("perfLoad1").textContent = data.load[0].toFixed(2);
  $("perfLoad5").textContent = data.load[1].toFixed(2);
  $("perfLoad15").textContent = data.load[2].toFixed(2);
  $("perfUptime").textContent = fmtUptime(data.uptimeSec);
  $("perfCores").textContent = String(data.cpu.cores);
  $("perfLoadAvg").textContent = loadS.avg.toFixed(2);
  $("perfLoadPeak").textContent = loadS.max.toFixed(2);
  $("perfSamples").textContent = String(history.length);

  const battS = seriesStats("battery");
  const wifi = data.network.interfaces.find((i) => i.name === "wlan0");
  const mobile = data.network.interfaces.find((i) => i.name.startsWith("ccmni"));
  const topCpu = [...data.processes].sort((a, b) => b.cpu - a.cpu)[0];
  const topMem = [...data.processes].sort((a, b) => b.mem - a.mem)[0];

  $("memUsed").textContent = `${memPct.toFixed(0)}%`;
  $("memAvail").textContent = fmtBytes(data.memory.available);
  $("memSwap").textContent = `${swapPct.toFixed(0)}%`;
  $("memPeak").textContent = `${memS.max.toFixed(0)}%`;
  $("memUsedBytes").textContent = fmtBytes(data.memory.used);
  $("memAvailBytes").textContent = fmtBytes(data.memory.available);
  $("memCached").textContent = fmtBytes(data.memory.cached);
  $("memBuffers").textContent = fmtBytes(data.memory.buffers);
  $("memSwapUsed").textContent = fmtBytes(data.memory.swapUsed);
  $("memSwapFree").textContent = fmtBytes(data.memory.swapFree);
  $("memSwapTotal").textContent = fmtBytes(data.memory.swapTotal);
  $("memTotal").textContent = fmtBytes(data.memory.total);

  $("diskUsedPct").textContent = `${diskPct.toFixed(0)}%`;
  $("shareUsedPct").textContent = data.storage.total ? `${sharePct.toFixed(0)}%` : "n/a";
  $("diskFreeTop").textContent = fmtBytes(data.disk.free);
  $("shareFreeTop").textContent = fmtBytes(data.storage.free);
  $("diskUsedBytes").textContent = fmtBytes(data.disk.used);
  $("diskFreeBytes").textContent = fmtBytes(data.disk.free);
  $("shareUsedBytes").textContent = fmtBytes(data.storage.used);
  $("shareFreeBytes").textContent = fmtBytes(data.storage.free);
  $("diskTotal").textContent = fmtBytes(data.disk.total);
  $("shareTotal").textContent = fmtBytes(data.storage.total);
  $("diskMount").textContent = data.disk.mount || "/data";
  $("shareMount").textContent = data.storage.mount || "/storage";

  $("battCharge").textContent = batt.percentage != null ? `${batt.percentage}%` : "n/a";
  $("battStatus").textContent = titleCase(batt.status);
  $("battHealth").textContent = batt.health || "—";
  $("battTemp").textContent = batt.temperature != null ? `${batt.temperature}°C` : "—";
  $("battVoltage").textContent = batt.voltage != null ? `${(batt.voltage / 1000).toFixed(2)} V` : "—";
  $("battCurrent").textContent = batt.current != null ? `${Math.round(batt.current / 1000)} mA` : "—";
  $("battPlugged").textContent = titleCase(batt.plugged);
  $("battTech").textContent = batt.technology || "—";
  $("battLevel").textContent = batt.level != null ? String(batt.level) : "—";
  $("battPeak").textContent = `${battS.max.toFixed(0)}%`;
  $("battAvg").textContent = `${battS.avg.toFixed(0)}%`;
  $("battSamples").textContent = String(history.length);

  $("netLan").textContent = data.network.lanIp || "—";
  $("netWifi").textContent = wifi ? wifi.ipv4 : "Down";
  $("netMobile").textContent = mobile ? mobile.ipv4 : "Down";
  $("netCount").textContent = String(data.network.interfaces.length);
  $("devBrand").textContent = data.device.brand || "—";
  $("devModel").textContent = data.device.model || "—";
  $("devAndroid").textContent = data.device.android || "—";
  $("devSdk").textContent = data.device.sdk || "—";
  $("devUser").textContent = data.device.user || "—";
  $("devUptime").textContent = fmtUptime(data.uptimeSec);
  $("ifaceList").innerHTML = data.network.interfaces
    .map((i) => `<li><span><span class="svc-icon">${ICONS.wifi}</span><span><strong>${esc(i.name)}</strong><small>${titleCase(i.flags)}</small></span></span><strong>${esc(i.ipv4)}</strong></li>`)
    .join("") || "<li>No interfaces</li>";

  $("procTotal").textContent = String(data.processCount);
  $("procTopCpu").textContent = topCpu ? `${topCpu.cpu.toFixed(1)}%` : "—";
  $("procTopMem").textContent = topMem ? `${topMem.mem.toFixed(1)}%` : "—";

  $("alertActive").textContent = String(alerts.length);
  $("alertWarn").textContent = String(alerts.filter((a) => a.level !== "critical").length);
  $("alertCrit").textContent = String(alerts.filter((a) => a.level === "critical").length);
  $("alertHistCount").textContent = String(alertLog.length);

  $("sshDaemon").textContent = data.sshd ? "Running" : "Down";
  $("sshPort").textContent = String(data.ssh.port);
  $("sshSessions").textContent = String(data.ssh.sessions);
  $("sshUser").textContent = data.device.user || "—";
  $("sshCommand").textContent = `ssh -p 8022 ${data.device.user}@${data.network.lanIp || "device"}`;

  $("setRefresh").textContent = `${Math.round(settings.refreshMs / 1000)}s`;
  $("setMemWarn").textContent = `${settings.memWarn}%`;
  $("setBattWarn").textContent = `${settings.battWarn}%`;
  $("setTempWarn").textContent = `${settings.tempWarn}°C`;
  const product = data.product || {};
  if ($("aboutName")) $("aboutName").textContent = product.name || "Aether";
  if ($("aboutVersion")) $("aboutVersion").textContent = product.version || "1.0.0";
  if ($("aboutUrl")) $("aboutUrl").textContent = product.url || (data.network.lanIp ? `http://${data.network.lanIp}:${product.port || 8080}` : "—");
  if ($("aboutLogin")) $("aboutLogin").textContent = "Not required";
  if ($("aboutInstall")) $("aboutInstall").textContent = product.installDir || "—";
  const brandSub = document.querySelector(".brand span");
  if (brandSub && product.version) brandSub.textContent = `Android Server · v${product.version}`;

  renderAlertHistory();
  renderProcesses();
  if (data.projects) {
    projectsState = {
      projects: data.projects,
      counts: data.projectCounts || projectsState.counts,
      listenPorts: data.listenPorts || [],
    };
  }
  renderProjects();
  drawVisibleCharts();
}

function drawVisibleCharts() {
  const page = currentPage();
  if (page === "overview") {
    drawChart("overviewChart", [
      { key: "cpu", color: "#7c3aed", max: 100 },
      { key: "mem", color: "#2563eb", max: 100 },
      { key: "load", color: "#f97316", max: 100 },
    ]);
  }
  if (page === "performance") {
    drawChart("cpuChart", [
      { key: "cpu", color: "#2563eb", max: 100 },
      { key: "load", color: "#f97316", max: 100 },
    ]);
  }
  if (page === "memory") {
    drawChart("memChart", [
      { key: "mem", color: "#2563eb", max: 100 },
      { key: "swap", color: "#8b5cf6", max: 100 },
    ]);
  }
  if (page === "storage") drawChart("diskChart", [{ key: "disk", color: "#2563eb", max: 100 }]);
  if (page === "power") drawChart("battChart", [{ key: "battery", color: "#2563eb", max: 100 }]);
}

async function refresh() {
  if (paused) return;
  const [snapRes, histRes, alertRes, projRes] = await Promise.all([
    fetch("/api/snapshot"),
    fetch("/api/history"),
    fetch("/api/alerts"),
    fetch("/api/projects"),
  ]);
  history = (await histRes.json()).history || [];
  alertLog = (await alertRes.json()).alerts || [];
  projectsState = await projRes.json();
  render(await snapRes.json());
  if (currentPage() === "projects" && selectedProjectId) {
    loadProjectLogs(selectedProjectId).catch(() => {});
  }
}

function startTimer() {
  clearInterval(timer);
  timer = setInterval(() => refresh().catch(console.error), Number(settings.refreshMs) || 3000);
}

function applySettingsForm() {
  $("refreshMs").value = String(settings.refreshMs);
  $("memWarn").value = settings.memWarn;
  $("battWarn").value = settings.battWarn;
  $("tempWarn").value = settings.tempWarn;
}

function setPauseButton() {
  $("pauseBtn").innerHTML = paused
    ? `${ICONS.play}Resume refresh`
    : `${ICONS.pause}Pause refresh`;
}

function go(url) {
  try {
    window.history.pushState({}, "", url);
    showPage(currentPage());
    if (latest) render(latest);
  } catch (err) {
    console.error(err);
    window.location.assign(url);
  }
}

let navLockUntil = 0;
function navigateFromMenu(event) {
  const link = event.target.closest("a");
  if (!link) return;
  const href = link.getAttribute("href");
  if (!href) return;
  event.preventDefault();
  event.stopPropagation();
  const now = Date.now();
  if (now < navLockUntil) return;
  navLockUntil = now + 400;
  go(href);
}

const navEl = document.getElementById("nav");
navEl.addEventListener("click", navigateFromMenu);
navEl.addEventListener("pointerup", (event) => {
  if (event.pointerType === "mouse") return;
  navigateFromMenu(event);
});

window.addEventListener("popstate", () => {
  showPage(currentPage());
  if (latest) render(latest);
});

function isMobileNav() {
  return window.matchMedia("(max-width: 900px)").matches;
}

function syncMenuButton() {
  $("menuBtn").hidden = isMobileNav() ? false : currentPage() === "overview";
}

let overlayIgnoreUntil = 0;

function setNavOpen(open) {
  document.body.classList.toggle("nav-open", open);
  $("navOverlay").hidden = !open;
  $("menuBtn").setAttribute("aria-expanded", open ? "true" : "false");
  $("menuBtn").setAttribute("aria-label", open ? "Close navigation" : "Open navigation");
  if (open) {
    overlayIgnoreUntil = Date.now() + 400;
    setNotifyOpen(false);
  }
}

let menuLockUntil = 0;
function toggleMobileNav() {
  const now = Date.now();
  if (now < menuLockUntil) return;
  menuLockUntil = now + 400;
  if (isMobileNav()) setNavOpen(!document.body.classList.contains("nav-open"));
  else document.body.classList.toggle("nav-collapsed");
}

$("menuBtn").addEventListener("click", (event) => {
  event.preventDefault();
  toggleMobileNav();
});
$("menuBtn").addEventListener("pointerup", (event) => {
  if (event.pointerType === "mouse") return;
  event.preventDefault();
  toggleMobileNav();
});
$("menuClose").addEventListener("click", () => setNavOpen(false));
$("navOverlay").addEventListener("click", () => {
  if (Date.now() < overlayIgnoreUntil) return;
  setNavOpen(false);
});
window.addEventListener("resize", () => {
  syncMenuButton();
  if (!isMobileNav()) setNavOpen(false);
});
$("pauseBtn").addEventListener("click", () => {
  paused = !paused;
  setPauseButton();
});
$("procSearch").addEventListener("input", renderProcesses);
$("procSort").addEventListener("change", renderProcesses);
$("projSearch").addEventListener("input", renderProjects);
$("projBody").addEventListener("click", (event) => {
  const btn = event.target.closest("button[data-act]");
  const row = event.target.closest("tr[data-id]");
  if (!btn || !row) return;
  const id = row.dataset.id;
  const action = btn.dataset.act;
  if (action === "logs") loadProjectLogs(id).catch((err) => {
    $("projLogs").textContent = err.message || "Could not load logs";
  });
  else runProjectAction(id, action).catch((err) => {
    $("projMsg").textContent = err.message || "Project action failed";
  });
});
$("projectForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("projFormMsg").textContent = "Saving project...";
  const res = await fetch("/api/projects", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: $("projName").value.trim(),
      cwd: $("projCwd").value.trim(),
      command: $("projCommand").value.trim(),
      port: $("projPort").value.trim(),
    }),
  });
  const data = await res.json();
  $("projFormMsg").textContent = data.ok ? "Project saved." : (data.error || "Could not save project");
  if (data.ok) {
    $("projectForm").reset();
    await loadProjects();
  }
});
$("globalSearch").addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  const q = $("globalSearch").value.trim();
  if (!q) return;
  const projectHit = (projectsState.projects || []).some((p) =>
    [p.name, p.folder, p.command, p.port].some((v) => String(v || "").toLowerCase().includes(q.toLowerCase()))
  );
  if (projectHit) {
    $("projSearch").value = q;
    go("/projects");
    renderProjects();
    return;
  }
  $("procSearch").value = q;
  go("/processes");
});
$("globalSearch").addEventListener("input", () => {
  if (currentPage() === "processes") {
    $("procSearch").value = $("globalSearch").value;
    renderProcesses();
  }
  if (currentPage() === "projects") {
    $("projSearch").value = $("globalSearch").value;
    renderProjects();
  }
});
$("alertPrev").addEventListener("click", () => {
  alertPage -= 1;
  renderAlertHistory();
});
$("alertNext").addEventListener("click", () => {
  alertPage += 1;
  renderAlertHistory();
});
$("alertPageSize").addEventListener("change", () => {
  alertPageSize = Number($("alertPageSize").value) || 5;
  alertPage = 1;
  renderAlertHistory();
});
$("alertBell").addEventListener("click", (event) => {
  event.stopPropagation();
  setNotifyOpen($("notifyPanel").hidden);
});
$("notifyViewAll").addEventListener("click", () => {
  setNotifyOpen(false);
  go("/alerts");
});
$("notifyList").addEventListener("click", (event) => {
  if (!event.target.closest("[data-notify]")) return;
  setNotifyOpen(false);
  go("/alerts");
});
document.addEventListener("click", (event) => {
  if (Date.now() < navLockUntil) return;
  if (!$("notifyWrap").contains(event.target)) setNotifyOpen(false);
});
$("overviewAlerts").addEventListener("click", (event) => {
  if (event.target.closest(".view-alert")) go("/alerts");
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    setNavOpen(false);
    setNotifyOpen(false);
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    $("globalSearch").focus();
  }
});
$("copySsh").addEventListener("click", async () => {
  if (!latest) return;
  await navigator.clipboard.writeText(`ssh -p 8022 ${latest.device.user}@${latest.network.lanIp}`);
});
$("copyMonitor").addEventListener("click", async () => {
  if (!latest) return;
  await navigator.clipboard.writeText(`ssh -p 8022 ${latest.device.user}@${latest.network.lanIp} monitor`);
});
$("settingsForm").addEventListener("submit", (event) => {
  event.preventDefault();
  settings.refreshMs = Number($("refreshMs").value);
  settings.memWarn = Number($("memWarn").value);
  settings.battWarn = Number($("battWarn").value);
  settings.tempWarn = Number($("tempWarn").value);
  localStorage.setItem("aether-settings", JSON.stringify(settings));
  startTimer();
  $("settingsMsg").textContent = "Settings saved.";
  if (latest) render(latest);
});
$("exportBtn").addEventListener("click", () => {
  if (!latest) return;
  const blob = new Blob([JSON.stringify({ snapshot: latest, history, alerts: alertLog }, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `aether-snapshot-${Date.now()}.json`;
  a.click();
  URL.revokeObjectURL(url);
});

window.addEventListener("resize", drawVisibleCharts);
if (location.pathname === "/") window.history.replaceState({}, "", "/overview");
applySettingsForm();
showPage(currentPage());
setPauseButton();
refresh().catch((err) => {
  $("healthPill").textContent = "Offline";
  $("healthPill").className = "pill bad";
  console.error(err);
});
startTimer();
