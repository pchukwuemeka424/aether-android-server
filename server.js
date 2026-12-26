const http = require("http");
const fs = require("fs");
const net = require("net");
const path = require("path");
const os = require("os");
const { execFile, spawn } = require("child_process");

function detectPrefix() {
  if (process.env.PREFIX && fs.existsSync(process.env.PREFIX)) return process.env.PREFIX;
  const termux = "/data/data/com.termux/files/usr";
  if (fs.existsSync(path.join(termux, "bin"))) return termux;
  return path.resolve(path.dirname(process.execPath), "..");
}

function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, "config.json"), "utf8"));
  } catch {
    return {};
  }
}

const CONFIG = loadConfig();
const PRODUCT_NAME = CONFIG.name || "Aether";
const PRODUCT_VERSION = CONFIG.version || "1.0.0";
const PORT = Number(process.env.PORT || CONFIG.port || 8080);
const HOST = process.env.HOST || CONFIG.host || "0.0.0.0";
const PREFIX = detectPrefix();
const PUBLIC_DIR = path.join(__dirname, "public");
const HOME_DIR = path.resolve(process.env.HOME || os.homedir());
const PROJECTS_FILE = path.join(__dirname, "projects.json");
const LOGS_DIR = path.join(__dirname, "logs");
const DASHBOARD_ID = "aether-dashboard";
const HISTORY_LIMIT = 180;
const ALERT_LIMIT = 80;
const LOG_TAIL = 120;
const PROJECT_SCAN_SKIP = new Set([
  "storage",
  "node_modules",
  "public",
  "logs",
  "dist",
  "home-dashboard",
  ".git",
  ".cache",
  ".npm",
  ".ssh",
  ".termux",
]);
const PAGE_ROUTES = new Set([
  "/",
  "/overview",
  "/performance",
  "/memory",
  "/storage",
  "/power",
  "/network",
  "/processes",
  "/projects",
  "/alerts",
  "/ssh",
  "/settings",
]);

const history = [];
const alertLog = [];
const launchedPids = new Map();
let latest = null;
let collecting = false;
let lastAlertKey = "";

function read(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function binPath(name) {
  const prefixed = path.join(PREFIX, "bin", name);
  return fs.existsSync(prefixed) ? prefixed : name;
}

function run(cmd, args = [], timeout = 3000) {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      { timeout, env: { ...process.env, PATH: `${PREFIX}/bin:/system/bin:${process.env.PATH || ""}` } },
      (err, stdout) => resolve(err ? "" : String(stdout || ""))
    );
  });
}

async function runFirst(commands, args = [], timeout = 3000) {
  for (const cmd of commands) {
    const out = await run(cmd, args, timeout);
    if (out) return out;
  }
  return "";
}

function memInfo() {
  const text = read("/proc/meminfo");
  const get = (key) => {
    const m = text.match(new RegExp(`^${key}:\\s+(\\d+)`, "m"));
    return m ? Number(m[1]) * 1024 : 0;
  };
  const total = get("MemTotal") || os.totalmem();
  const available = get("MemAvailable") || get("MemFree") || os.freemem();
  const swapTotal = get("SwapTotal");
  const swapFree = get("SwapFree");
  return {
    total,
    available,
    used: Math.max(total - available, 0),
    cached: get("Cached"),
    buffers: get("Buffers"),
    swapTotal,
    swapFree,
    swapUsed: Math.max(swapTotal - swapFree, 0),
  };
}

function sshInstalled() {
  return fs.existsSync(binPath("sshd")) || fs.existsSync("/system/bin/sshd");
}

function diskAt(mount) {
  try {
    const st = fs.statfsSync(mount);
    const total = st.blocks * st.bsize;
    const free = st.bavail * st.bsize;
    return { mount, total, free, used: total - free };
  } catch {
    return { mount, total: 0, free: 0, used: 0 };
  }
}

function firstDisk(mounts) {
  for (const mount of mounts) {
    if (!mount) continue;
    const disk = diskAt(mount);
    if (disk.total) return disk;
  }
  return diskAt(mounts[0] || "/");
}

function osInterfaces() {
  const ifaces = [];
  const nics = os.networkInterfaces() || {};
  for (const [name, addrs] of Object.entries(nics)) {
    if (!addrs) continue;
    const ipv4 = addrs.find((addr) => (addr.family === "IPv4" || addr.family === 4) && !addr.internal);
    if (!ipv4) continue;
    ifaces.push({ name, ipv4: ipv4.address, flags: "up" });
  }
  return ifaces;
}

function parseIpAddr(text) {
  const ifaces = [];
  let current = null;
  for (const line of String(text || "").split("\n")) {
    const head = line.match(/^\d+:\s+([a-zA-Z0-9._-]+):/);
    if (head) {
      current = { name: head[1], ipv4: "", flags: /UP/.test(line) ? "up" : "down" };
      ifaces.push(current);
      continue;
    }
    const inet = line.match(/inet\s+(\d+\.\d+\.\d+\.\d+)/);
    if (current && inet && inet[1] !== "127.0.0.1") current.ipv4 = inet[1];
  }
  return ifaces.filter((item) => item.ipv4);
}

function pickLan(ifaces) {
  return (
    ifaces.find((item) => item.name === "wlan0") ||
    ifaces.find((item) => item.name === "wlan1") ||
    ifaces.find((item) => item.ipv4 && item.ipv4 !== "127.0.0.1") ||
    null
  );
}

function parseIfconfig(text) {
  const ifaces = [];
  let current = null;
  for (const line of text.split("\n")) {
    const head = line.match(/^([a-zA-Z0-9._-]+):/);
    if (head) {
      current = { name: head[1], ipv4: "", flags: line.includes("UP") ? "up" : "down" };
      ifaces.push(current);
      continue;
    }
    const inet = line.match(/inet\s+(\d+\.\d+\.\d+\.\d+)/);
    if (current && inet) current.ipv4 = inet[1];
  }
  return ifaces.filter((i) => i.ipv4 && i.ipv4 !== "127.0.0.1");
}

function parseProcesses(text) {
  const rows = [];
  for (const line of text.split("\n").slice(1)) {
    const m = line.trim().match(/^(\d+)\s+([\d.]+)\s+([\d.]+)\s+(\d+)\s+(\S+)\s+(.*)$/);
    if (!m) continue;
    const cmd = m[6].replace(/\s+/g, " ").trim();
    rows.push({
      pid: Number(m[1]),
      cpu: Number(m[2]),
      mem: Number(m[3]),
      rssKb: Number(m[4]),
      elapsed: m[5],
      command: cmd.length > 140 ? `${cmd.slice(0, 137)}...` : cmd,
      commandFull: cmd,
    });
  }
  return rows.sort((a, b) => b.cpu - a.cpu || b.rssKb - a.rssKb);
}

async function cpuPercent() {
  const [psOut, nprocOut] = await Promise.all([
    runFirst([binPath("ps"), "ps"], ["-A", "-o", "pcpu="]),
    runFirst([binPath("nproc"), "nproc"], []),
  ]);
  const sum = psOut
    .split(/\s+/)
    .map(Number)
    .filter((n) => Number.isFinite(n))
    .reduce((a, b) => a + b, 0);
  const cores = Number(nprocOut.trim()) || os.cpus().length || 1;
  return { percent: Number(Math.min(100, sum / cores).toFixed(1)), cores, raw: Number(sum.toFixed(1)) };
}

async function battery() {
  const stdout = await runFirst([binPath("termux-battery-status"), "termux-battery-status"], [], 4000);
  try {
    return stdout ? JSON.parse(stdout) : null;
  } catch {
    return null;
  }
}

async function deviceInfo() {
  const [model, brand, android, sdk] = await Promise.all([
    runFirst(["/system/bin/getprop", "getprop"], ["ro.product.model"]),
    runFirst(["/system/bin/getprop", "getprop"], ["ro.product.brand"]),
    runFirst(["/system/bin/getprop", "getprop"], ["ro.build.version.release"]),
    runFirst(["/system/bin/getprop", "getprop"], ["ro.build.version.sdk"]),
  ]);
  return {
    model: model.trim() || os.hostname(),
    brand: brand.trim() || "Android",
    android: android.trim() || "?",
    sdk: sdk.trim() || "?",
    hostname: os.hostname(),
    user: process.env.USER || process.env.LOGNAME || "android",
  };
}

async function listProcesses() {
  const psOut = await runFirst(
    [binPath("ps"), "ps"],
    ["-A", "-o", "pid,pcpu,pmem,rss,etime,args"]
  );
  return parseProcesses(psOut);
}

async function networkSnapshot() {
  const ifconfig = await runFirst([binPath("ifconfig"), "ifconfig"], []);
  let ifaces = parseIfconfig(ifconfig);
  if (!ifaces.length) {
    const ipOut = await runFirst([binPath("ip"), "ip"], ["-4", "addr"]);
    ifaces = parseIpAddr(ipOut);
  }
  if (!ifaces.length) ifaces = osInterfaces();
  ifaces = ifaces.filter((item) => item.ipv4 && item.ipv4 !== "127.0.0.1" && item.name !== "lo" && item.name !== "lo0");
  const lan = pickLan(ifaces);
  return { ifaces, lanIp: lan ? lan.ipv4 : "" };
}

function healthScore(data) {
  let score = 100;
  if (data.sshExpected && !data.sshd) score -= 35;
  if (data.memory.total && data.memory.used / data.memory.total > 0.85) score -= 15;
  if (data.memory.swapTotal && data.memory.swapUsed / data.memory.swapTotal > 0.6) score -= 12;
  if (data.disk.total && data.disk.used / data.disk.total > 0.9) score -= 15;
  if (data.battery && data.battery.percentage <= 20) score -= 10;
  if (data.battery && data.battery.temperature >= 40) score -= 8;
  if (data.load[0] > data.cpu.cores * 2) score -= 10;
  return Math.max(0, score);
}

function json(res, status, payload) {
  send(res, status, JSON.stringify(payload, null, 2), MIME[".json"]);
}

function readBody(req, limit = 32000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function slugId(value) {
  const slug = String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || "project";
}

function underHome(target) {
  const resolved = path.resolve(target);
  return resolved === HOME_DIR || resolved.startsWith(`${HOME_DIR}${path.sep}`);
}

function resolveHomePath(input) {
  const raw = String(input || "").trim();
  if (!raw) return null;
  let expanded = raw;
  if (raw === "~") expanded = HOME_DIR;
  else if (raw.startsWith("~/")) expanded = path.join(HOME_DIR, raw.slice(2));
  else if (!path.isAbsolute(raw)) expanded = path.join(HOME_DIR, raw);
  const resolved = path.resolve(expanded);
  return underHome(resolved) ? resolved : null;
}

function relativeHome(cwd) {
  const rel = path.relative(HOME_DIR, cwd);
  return rel && !rel.startsWith("..") ? rel : cwd;
}

function unsafeCommand(command) {
  return /[;&|`$<>\\\n\r]/.test(command);
}

function parseArgv(command) {
  const parts = String(command || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!parts.length) return null;
  const binName = parts[0];
  let bin =
    binName === "node" || binName === "npm" || binName === "python" || binName === "python3"
      ? path.join(PREFIX, "bin", binName)
      : binName.includes("/")
        ? binName
        : path.join(PREFIX, "bin", binName);
  if (binName === "node" && !fs.existsSync(bin)) bin = process.execPath;
  return { bin, args: parts.slice(1), command: parts.join(" ") };
}

function loadRegistry() {
  try {
    const data = JSON.parse(fs.readFileSync(PROJECTS_FILE, "utf8"));
    if (Array.isArray(data)) return data;
    return Array.isArray(data.projects) ? data.projects : [];
  } catch {
    return [];
  }
}

function saveRegistry(projects) {
  fs.writeFileSync(PROJECTS_FILE, JSON.stringify({ projects }, null, 2));
}

function inferCommand(cwd) {
  const pkgFile = path.join(cwd, "package.json");
  if (fs.existsSync(path.join(cwd, "server.js"))) return "node server.js";
  if (fs.existsSync(pkgFile)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgFile, "utf8"));
      if (pkg && pkg.scripts && pkg.scripts.start) return "npm start";
    } catch {
      /* ignore broken package.json */
    }
  }
  if (fs.existsSync(path.join(cwd, "index.js"))) return "node index.js";
  if (fs.existsSync(path.join(cwd, "app.py"))) return "python app.py";
  if (fs.existsSync(path.join(cwd, "main.py"))) return "python main.py";
  return "";
}

function isAetherCopy(cwd) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(cwd, "config.json"), "utf8"));
    return Boolean(cfg && cfg.name && fs.existsSync(path.join(cwd, "server.js")) && fs.existsSync(path.join(cwd, "public", "index.html")));
  } catch {
    return false;
  }
}

function looksLikeApp(cwd) {
  const base = path.basename(cwd);
  if (base === "home-dashboard" || /^aether-\d/.test(base)) return false;
  if (isAetherCopy(cwd) && path.resolve(cwd) !== path.resolve(__dirname)) return false;
  return ["package.json", "server.js", "app.py", "main.py", "index.js"].some((name) =>
    fs.existsSync(path.join(cwd, name))
  );
}

function listDirs(dir) {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && !PROJECT_SCAN_SKIP.has(entry.name))
      .map((entry) => path.join(dir, entry.name));
  } catch {
    return [];
  }
}

function scanAppFolders() {
  const found = [];
  const consider = (cwd) => {
    if (!underHome(cwd) || !looksLikeApp(cwd)) return;
    found.push(cwd);
  };
  consider(__dirname);
  consider(HOME_DIR);
  for (const first of listDirs(HOME_DIR)) {
    consider(first);
    for (const second of listDirs(first)) consider(second);
  }
  return [...new Set(found)];
}

function procCwd(pid) {
  try {
    return fs.readlinkSync(`/proc/${pid}/cwd`);
  } catch {
    return "";
  }
}

function parseListenPorts(text) {
  const ports = new Set();
  for (const line of String(text || "").split("\n")) {
    if (!/LISTEN/i.test(line)) continue;
    const matches = line.match(/(?::|\.)(\d+)\s/g) || line.match(/:(\d+)/g) || [];
    for (const raw of matches) {
      const port = Number(String(raw).replace(/[:.\s]/g, ""));
      if (port > 0 && port < 65536) ports.add(port);
    }
    const local = line.match(/(?:\d{1,3}\.){3}\d{1,3}:(\d+)|\[.*?\]:(\d+)|:::(\d+)|\*:(\d+)/);
    if (local) {
      const port = Number(local[1] || local[2] || local[3] || local[4]);
      if (port > 0) ports.add(port);
    }
  }
  return [...ports].sort((a, b) => a - b);
}

function hexPort(hex) {
  return Number.parseInt(hex, 16);
}

function inodePortMap() {
  const map = new Map();
  for (const file of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    const text = read(file);
    for (const line of text.split("\n").slice(1)) {
      const cols = line.trim().split(/\s+/);
      if (cols.length < 10 || cols[3] !== "0A") continue;
      const local = cols[1] || "";
      const portHex = local.split(":")[1];
      const inode = cols[9];
      const port = hexPort(portHex);
      if (port && inode && inode !== "0") map.set(inode, port);
    }
  }
  return map;
}

function pidPorts() {
  const inodeToPort = inodePortMap();
  const byPid = new Map();
  if (!inodeToPort.size) return byPid;
  let pids = [];
  try {
    pids = fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name));
  } catch {
    return byPid;
  }
  for (const pid of pids) {
    const fdDir = `/proc/${pid}/fd`;
    let fds = [];
    try {
      fds = fs.readdirSync(fdDir);
    } catch {
      continue;
    }
    const ports = new Set();
    for (const fd of fds) {
      try {
        const link = fs.readlinkSync(path.join(fdDir, fd));
        const m = link.match(/^socket:\[(\d+)\]$/);
        if (m && inodeToPort.has(m[1])) ports.add(inodeToPort.get(m[1]));
      } catch {
        /* fd disappeared */
      }
    }
    if (ports.size) byPid.set(Number(pid), [...ports]);
  }
  return byPid;
}

function isDashboardProject(project) {
  const cwd = project.cwd ? path.resolve(project.cwd) : "";
  const command = String(project.command || "");
  return (
    project.id === DASHBOARD_ID ||
    project.id === "home-dashboard" ||
    cwd === path.resolve(__dirname) ||
    command.includes(path.join(__dirname, "server.js")) ||
    /home-dashboard\/server\.js/.test(command)
  );
}

function isProtectedProcess(proc) {
  const cmd = proc.commandFull || proc.command || "";
  if (proc.pid === process.pid) return true;
  if (/(^|\/)sshd(\s|$)/.test(cmd) || cmd.includes("sshd-session")) return true;
  if (cmd.includes(path.join(__dirname, "server.js")) || /home-dashboard\/server\.js/.test(cmd)) return true;
  return false;
}

function looksLikeProjectRuntime(cmd) {
  return /(^|\/)(node|python|python3|npm)(\s|$)/.test(cmd);
}

function matchProjectProcess(project, processes, portsByPid) {
  const cwd = project.cwd ? path.resolve(project.cwd) : "";
  const matches = [];
  for (const proc of processes) {
    if (isProtectedProcess(proc) && !isDashboardProject(project)) continue;
    const cmd = proc.commandFull || proc.command || "";
    const procDir = proc.cwd || "";
    const cmdHit = cwd && (cmd.includes(cwd) || (relativeHome(cwd) !== "." && cmd.includes(`${relativeHome(cwd)}/`)));
    const cwdHit =
      cwd &&
      procDir &&
      looksLikeProjectRuntime(cmd) &&
      (path.resolve(procDir) === cwd || path.resolve(procDir).startsWith(`${cwd}${path.sep}`));
    const portHit = project.port && (portsByPid.get(proc.pid) || []).includes(Number(project.port));
    if (cmdHit || cwdHit || (portHit && !cwd && looksLikeProjectRuntime(cmd))) {
      matches.push(proc);
    }
  }
  return matches;
}

function projectLogFile(project) {
  if (project.logFile && underHome(project.logFile)) return project.logFile;
  if (isDashboardProject(project)) {
    const dashLog = path.join(__dirname, "dashboard.log");
    if (fs.existsSync(dashLog)) return dashLog;
  }
  return path.join(LOGS_DIR, `${project.id}.log`);
}

function tailFile(file, limit = LOG_TAIL) {
  try {
    const text = fs.readFileSync(file, "utf8");
    const lines = text.split(/\r?\n/);
    return lines.slice(Math.max(0, lines.length - limit)).join("\n").trim();
  } catch {
    return "";
  }
}

function probePort(port, timeout = 250) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port }, () => {
      socket.end();
      resolve(true);
    });
    socket.setTimeout(timeout, () => {
      socket.destroy();
      resolve(false);
    });
    socket.on("error", () => resolve(false));
  });
}

async function probePorts(candidates) {
  const unique = [...new Set(candidates.filter((port) => Number.isInteger(port) && port > 0 && port < 65536))];
  const open = [];
  await Promise.all(
    unique.map(async (port) => {
      if (await probePort(port)) open.push(port);
    })
  );
  return open.sort((a, b) => a - b);
}

async function listenSnapshot(extraPorts = []) {
  const [ssOut, netstatOut] = await Promise.all([
    runFirst([binPath("ss"), "ss"], ["-lnt"]),
    runFirst([binPath("netstat"), "netstat"], ["-tln"]),
  ]);
  const ports = parseListenPorts(ssOut.includes("LISTEN") ? ssOut : netstatOut);
  const portsByPid = pidPorts();
  for (const list of portsByPid.values()) {
    for (const port of list) {
      if (!ports.includes(port)) ports.push(port);
    }
  }
  const probed = await probePorts([
    PORT,
    8022,
    3000,
    3001,
    4000,
    5000,
    5173,
    8000,
    8080,
    8081,
    8099,
    8888,
    9000,
    ...extraPorts,
  ]);
  for (const port of probed) {
    if (!ports.includes(port)) ports.push(port);
  }
  ports.sort((a, b) => a - b);
  return { ports, portsByPid, raw: ssOut || netstatOut };
}

function uniqueId(base, used) {
  let id = slugId(base);
  let n = 2;
  while (used.has(id)) {
    id = `${slugId(base)}-${n}`;
    n += 1;
  }
  used.add(id);
  return id;
}

function mergeProjects(registry, folders) {
  const used = new Set();
  const byCwd = new Map();
  const projects = [];

  const upsert = (entry) => {
    const cwd = entry.cwd ? path.resolve(entry.cwd) : "";
    if (cwd && byCwd.has(cwd)) {
      const current = byCwd.get(cwd);
      Object.assign(current, {
        name: entry.name || current.name,
        command: entry.command || current.command,
        port: entry.port || current.port,
        logFile: entry.logFile || current.logFile,
        registered: current.registered || entry.registered,
        source: current.registered || entry.registered ? "registered" : current.source,
      });
      return current;
    }
    const id = entry.id && !used.has(entry.id) ? (used.add(entry.id), entry.id) : uniqueId(entry.id || entry.name || path.basename(cwd) || "project", used);
    const project = {
      id,
      name: entry.name || path.basename(cwd) || id,
      cwd,
      command: entry.command || (cwd ? inferCommand(cwd) : ""),
      port: entry.port ? Number(entry.port) : null,
      logFile: entry.logFile || "",
      registered: Boolean(entry.registered),
      source: entry.source || (entry.registered ? "registered" : "detected"),
    };
    if (cwd) byCwd.set(cwd, project);
    projects.push(project);
    return project;
  };

  upsert({
    id: DASHBOARD_ID,
    name: PRODUCT_NAME,
    cwd: path.resolve(__dirname),
    command: `node ${path.join(__dirname, "server.js")}`,
    port: PORT,
    logFile: path.join(__dirname, "dashboard.log"),
    source: "detected",
  });

  for (const item of registry) {
    const cwd = resolveHomePath(item.cwd);
    if (!cwd) continue;
    upsert({
      ...item,
      cwd,
      registered: true,
      source: "registered",
    });
  }

  for (const cwd of folders) {
    upsert({
      id: slugId(relativeHome(cwd).replace(/[\\/]/g, "-")),
      name: path.basename(cwd),
      cwd,
      command: inferCommand(cwd),
      source: "detected",
    });
  }

  return projects;
}

function procFallbackProcesses() {
  const rows = [];
  let names = [];
  try {
    names = fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name));
  } catch {
    return rows;
  }
  for (const name of names) {
    const pid = Number(name);
    try {
      const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " ").trim();
      if (!cmd) continue;
      rows.push({
        pid,
        cpu: 0,
        mem: 0,
        rssKb: 0,
        elapsed: "",
        command: cmd.length > 140 ? `${cmd.slice(0, 137)}...` : cmd,
        commandFull: cmd,
        cwd: procCwd(pid),
      });
    } catch {
      /* process vanished or unreadable */
    }
  }
  return rows;
}

async function projectInventory(processRows) {
  let rows = processRows;
  if (!rows) rows = await listProcesses();
  if (!rows.length) rows = procFallbackProcesses();
  const processes = rows.map((proc) => ({
    ...proc,
    cwd: proc.cwd || procCwd(proc.pid),
    commandFull: proc.commandFull || proc.command,
  }));
  const folders = scanAppFolders();
  const registry = loadRegistry();
  const merged = mergeProjects(registry, folders);
  const listen = await listenSnapshot(merged.map((project) => Number(project.port)).filter(Boolean));
  const attachedPorts = new Set();

  const projects = merged.map((project) => {
    const matches = matchProjectProcess(project, processes, listen.portsByPid);
    const launched = launchedPids.get(project.id);
    if (launched && pidAlive(launched) && !matches.some((proc) => proc.pid === launched)) {
      const found = processes.find((proc) => proc.pid === launched);
      matches.push(found || { pid: launched, cpu: 0, mem: 0, rssKb: 0, elapsed: "", command: project.command, commandFull: project.command });
    }
    if (launched && !pidAlive(launched)) launchedPids.delete(project.id);
    const primary = matches[0] || null;
    const ports = new Set();
    if (project.port) ports.add(Number(project.port));
    for (const proc of matches) {
      for (const port of listen.portsByPid.get(proc.pid) || []) ports.add(port);
    }
    const portList = [...ports];
    for (const port of portList) attachedPorts.add(port);
    const running = matches.length > 0;
    const protectedHost = isDashboardProject(project) || matches.some(isProtectedProcess);
    return {
      id: project.id,
      name: project.name,
      cwd: project.cwd,
      folder: project.cwd ? relativeHome(project.cwd) : "",
      command: project.command,
      port: portList[0] || project.port || null,
      ports: portList,
      pid: primary ? primary.pid : null,
      pids: matches.map((proc) => proc.pid),
      cpu: primary ? primary.cpu : 0,
      mem: primary ? primary.mem : 0,
      rssKb: primary ? primary.rssKb : 0,
      elapsed: primary ? primary.elapsed : "",
      running,
      status: running ? "running" : "stopped",
      registered: project.registered,
      source: project.source,
      protected: protectedHost,
      canStart: Boolean(project.command) && !running,
      canStop: running && !protectedHost,
      canRestart: Boolean(project.command) && !protectedHost,
      logFile: projectLogFile(project),
    };
  });

  for (const port of listen.ports) {
    if (attachedPorts.has(port) || port === 8022 || port === PORT) continue;
    let owner = null;
    for (const proc of processes) {
      if ((listen.portsByPid.get(proc.pid) || []).includes(port)) {
        owner = proc;
        break;
      }
    }
    if (owner && isProtectedProcess(owner)) continue;
    const id = `listen-${port}`;
    projects.push({
      id,
      name: owner ? `port ${port}` : `listen ${port}`,
      cwd: owner && owner.cwd ? owner.cwd : "",
      folder: owner && owner.cwd && underHome(owner.cwd) ? relativeHome(owner.cwd) : "",
      command: owner ? owner.commandFull || owner.command : "",
      port,
      ports: [port],
      pid: owner ? owner.pid : null,
      pids: owner ? [owner.pid] : [],
      cpu: owner ? owner.cpu : 0,
      mem: owner ? owner.mem : 0,
      rssKb: owner ? owner.rssKb : 0,
      elapsed: owner ? owner.elapsed : "",
      running: true,
      status: "running",
      registered: false,
      source: "listen",
      protected: owner ? isProtectedProcess(owner) : false,
      canStart: false,
      canStop: Boolean(owner) && !(owner && isProtectedProcess(owner)),
      canRestart: false,
      logFile: path.join(LOGS_DIR, `${id}.log`),
    });
  }

  projects.sort((a, b) => Number(b.running) - Number(a.running) || a.name.localeCompare(b.name));
  return {
    time: new Date().toISOString(),
    home: HOME_DIR,
    listenPorts: listen.ports,
    projects,
    counts: {
      total: projects.length,
      running: projects.filter((p) => p.running).length,
      stopped: projects.filter((p) => !p.running).length,
      listening: listen.ports.length,
    },
  };
}

function findProject(inventory, id) {
  return inventory.projects.find((project) => project.id === id) || null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function stopPids(pids) {
  const targets = [...new Set(pids)].filter((pid) => pid && pid !== process.pid);
  for (const pid of targets) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      /* already gone */
    }
  }
  await sleep(700);
  for (const pid of targets) {
    if (!pidAlive(pid)) continue;
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
}

async function startProject(project) {
  if (!project.command) return { ok: false, error: "No start command is stored for this project" };
  if (unsafeCommand(project.command)) return { ok: false, error: "Stored start command is not allowed" };
  if (!project.cwd || !underHome(project.cwd) || !fs.existsSync(project.cwd)) {
    return { ok: false, error: "Project folder must stay inside the home directory" };
  }
  if (project.running) return { ok: true, alreadyRunning: true, project };
  const argv = parseArgv(project.command);
  if (!argv) return { ok: false, error: "Start command is empty" };
  fs.mkdirSync(LOGS_DIR, { recursive: true });
  const logFile = projectLogFile(project);
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const logFd = fs.openSync(logFile, "a");
  fs.writeSync(logFd, `\n[${new Date().toISOString()}] start ${argv.command}\n`);
  const childEnv = {
    ...process.env,
    PATH: `${PREFIX}/bin:/system/bin:${process.env.PATH || ""}`,
    HOME: HOME_DIR,
  };
  delete childEnv.PORT;
  delete childEnv.HOST;
  if (project.port) childEnv.PORT = String(project.port);
  let child;
  let spawnError = null;
  try {
    child = spawn(argv.bin, argv.args, {
      cwd: project.cwd,
      detached: true,
      stdio: ["ignore", logFd, logFd],
      env: childEnv,
    });
    child.on("error", (err) => {
      spawnError = err;
    });
  } catch (err) {
    fs.closeSync(logFd);
    return { ok: false, error: err.message || "Failed to start project" };
  }
  child.unref();
  fs.closeSync(logFd);
  await sleep(400);
  if (spawnError || !child.pid) {
    return { ok: false, error: (spawnError && spawnError.message) || "Failed to start project" };
  }
  launchedPids.set(project.id, child.pid);
  return { ok: true, pid: child.pid, logFile };
}

async function handleProjectAction(id, action) {
  const inventory = await projectInventory();
  const project = findProject(inventory, id);
  if (!project) return { status: 404, body: { ok: false, error: "Unknown project" } };

  if (action === "logs") {
    const text = tailFile(project.logFile);
    return {
      status: 200,
      body: {
        ok: true,
        id: project.id,
        logFile: project.logFile,
        logs: text || "No logs yet. Logs appear after this dashboard starts the project.",
      },
    };
  }

  if (action === "start") {
    if (project.protected && isDashboardProject(project) && project.running) {
      return { status: 200, body: { ok: true, alreadyRunning: true } };
    }
    const result = await startProject(project);
    return { status: result.ok ? 200 : 400, body: result };
  }

  if (action === "stop" || action === "restart") {
    if (project.protected || isDashboardProject(project)) {
      return { status: 403, body: { ok: false, error: "SSH and the dashboard process are protected" } };
    }
    if (project.pids.some((pid) => pid === process.pid)) {
      return { status: 403, body: { ok: false, error: "SSH and the dashboard process are protected" } };
    }
    if (action === "stop") {
      if (!project.running) return { status: 200, body: { ok: true, alreadyStopped: true } };
      await stopPids(project.pids);
      launchedPids.delete(project.id);
      return { status: 200, body: { ok: true, stopped: project.pids } };
    }
    if (project.running) await stopPids(project.pids);
    launchedPids.delete(project.id);
    const started = await startProject({ ...project, running: false });
    return { status: started.ok ? 200 : 400, body: started };
  }

  return { status: 404, body: { ok: false, error: "Unknown action" } };
}

async function registerProject(payload) {
  const name = String(payload.name || "").trim();
  const command = String(payload.command || "").trim();
  const cwd = resolveHomePath(payload.cwd);
  const port = payload.port === "" || payload.port == null ? null : Number(payload.port);
  if (!name) return { ok: false, error: "Name is required" };
  if (!cwd) return { ok: false, error: "Folder must stay inside the home directory" };
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return { ok: false, error: "Folder does not exist" };
  if (!command) return { ok: false, error: "Start command is required" };
  if (unsafeCommand(command)) return { ok: false, error: "Start command contains blocked characters" };
  if (port != null && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    return { ok: false, error: "Port must be between 1 and 65535" };
  }
  const registry = loadRegistry();
  const existing = registry.find((item) => resolveHomePath(item.cwd) === cwd);
  const used = new Set(registry.map((item) => item.id));
  const record = {
    id: existing ? existing.id : uniqueId(payload.id || name, used),
    name,
    cwd,
    command,
    port,
    logFile: path.join(LOGS_DIR, `${existing ? existing.id : slugId(name)}.log`),
  };
  if (existing) Object.assign(existing, record);
  else registry.push(record);
  saveRegistry(registry);
  return { ok: true, project: record };
}

async function snapshot() {
  const [cpu, batt, sshPids, sessionPids, device, network, parsedProcesses] = await Promise.all([
    cpuPercent(),
    battery(),
    runFirst([binPath("pgrep"), "pgrep"], ["-x", "sshd"]),
    runFirst([binPath("pgrep"), "pgrep"], ["-c", "sshd-session"]),
    deviceInfo(),
    networkSnapshot(),
    listProcesses(),
  ]);
  let inventory = { projects: [], counts: { total: 0, running: 0, stopped: 0, listening: 0 }, listenPorts: [] };
  try {
    inventory = await projectInventory(parsedProcesses);
  } catch (err) {
    console.error("project scan failed", err);
  }

  const memory = memInfo();
  const disk = firstDisk(["/data", HOME_DIR, "/"]);
  const storage = firstDisk(["/storage/emulated/0", "/sdcard", path.join(HOME_DIR, "storage", "shared"), HOME_DIR]);
  const ifaces = network.ifaces;
  const lan = pickLan(ifaces);
  const processes = parsedProcesses.map(({ commandFull, ...proc }) => proc);
  const sshd = Boolean(sshPids.trim());
  const sessions = Number(sessionPids.trim()) || 0;
  const load = os.loadavg();
  const alerts = [];

  const sshExpected = sshInstalled();
  if (sshExpected && !sshd) alerts.push({ level: "critical", text: "SSH daemon is down" });
  if (memory.total && memory.used / memory.total > 0.85) {
    alerts.push({ level: "warning", text: "Memory usage is above 85%" });
  }
  if (memory.swapTotal && memory.swapUsed / memory.swapTotal > 0.6) {
    alerts.push({ level: "warning", text: "Swap usage is above 60%" });
  }
  if (disk.total && disk.used / disk.total > 0.9) {
    alerts.push({ level: "warning", text: "Disk usage is above 90%" });
  }
  if (batt && batt.percentage <= 20 && batt.status !== "CHARGING") {
    alerts.push({ level: "critical", text: `Battery low at ${batt.percentage}%` });
  }
  if (batt && batt.temperature >= 40) {
    alerts.push({ level: "warning", text: `Battery temperature ${batt.temperature}°C` });
  }
  if (load[0] > cpu.cores * 2) {
    alerts.push({ level: "warning", text: `Load average is elevated (${load[0].toFixed(1)})` });
  }

  const data = {
    time: new Date().toISOString(),
    product: {
      name: PRODUCT_NAME,
      version: PRODUCT_VERSION,
      port: PORT,
      installDir: __dirname,
      url: `http://${(lan && lan.ipv4) || "127.0.0.1"}:${PORT}`,
    },
    device,
    model: device.model,
    uptimeSec: os.uptime(),
    load,
    cpuPercent: cpu.percent,
    cpu,
    memory,
    disk,
    storage,
    battery: batt,
    sshd,
    sshExpected,
    ssh: { running: sshd, sessions, port: 8022, installed: sshExpected },
    network: { lanIp: network.lanIp || (lan ? lan.ipv4 : ""), interfaces: ifaces },
    processes: processes.slice(0, 30),
    processCount: processes.length,
    projects: inventory.projects,
    projectCounts: inventory.counts,
    listenPorts: inventory.listenPorts,
    services: [
      { name: "sshd", status: sshd ? "running" : sshExpected ? "down" : "optional", detail: sshExpected ? `port 8022 · ${sessions} session(s)` : "install openssh to enable" },
      { name: "dashboard", status: "running", detail: `port ${PORT}` },
      { name: "collector", status: "running", detail: "3s telemetry loop" },
    ],
    alerts,
  };
  data.healthScore = healthScore(data);
  return data;
}

function recordAlerts(data) {
  const key = data.alerts.map((a) => `${a.level}:${a.text.replace(/[0-9.]+/g, "")}`).join("|");
  if (key === lastAlertKey) return;
  lastAlertKey = key;
  if (!data.alerts.length) {
    alertLog.unshift({ time: data.time, level: "info", text: "All alerts cleared" });
  } else {
    for (const alert of data.alerts) {
      alertLog.unshift({ time: data.time, ...alert });
    }
  }
  if (alertLog.length > ALERT_LIMIT) alertLog.length = ALERT_LIMIT;
}

async function collect() {
  if (collecting) return;
  collecting = true;
  try {
    latest = await snapshot();
    recordAlerts(latest);
    history.push({
      t: Date.now(),
      cpu: latest.cpuPercent,
      mem: latest.memory.total ? (latest.memory.used / latest.memory.total) * 100 : 0,
      swap: latest.memory.swapTotal ? (latest.memory.swapUsed / latest.memory.swapTotal) * 100 : 0,
      load: latest.load[0],
      battery: latest.battery ? latest.battery.percentage : null,
      disk: latest.disk.total ? (latest.disk.used / latest.disk.total) * 100 : 0,
    });
    if (history.length > HISTORY_LIMIT) history.shift();
  } catch (err) {
    console.error("collect failed", err);
  } finally {
    collecting = false;
  }
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".ico": "image/x-icon",
};

function send(res, status, body, type) {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(body);
}

function serveIndex(res) {
  fs.readFile(path.join(PUBLIC_DIR, "index.html"), (err, data) => {
    if (err) return send(res, 500, "Dashboard UI missing", "text/plain");
    send(res, 200, data, MIME[".html"]);
  });
}

function serveStatic(req, res) {
  const rawPath = (req.url || "/").split("?")[0];
  if (PAGE_ROUTES.has(rawPath)) return serveIndex(res);
  const file = path.normalize(path.join(PUBLIC_DIR, rawPath));
  if (!file.startsWith(PUBLIC_DIR)) return send(res, 403, "Forbidden", "text/plain");
  fs.readFile(file, (err, data) => {
    if (err) {
      if (!path.extname(rawPath)) return serveIndex(res);
      return send(res, 404, "Not found", "text/plain");
    }
    send(res, 200, data, MIME[path.extname(file)] || "application/octet-stream");
  });
}

const server = http.createServer(async (req, res) => {
  const url = (req.url || "/").split("?")[0];
  const method = req.method || "GET";
  if (url === "/api/snapshot" || url === "/metrics") {
    const data = latest || (await snapshot());
    return send(res, 200, JSON.stringify(data, null, 2), MIME[".json"]);
  }
  if (url === "/api/history") {
    return send(res, 200, JSON.stringify({ history }), MIME[".json"]);
  }
  if (url === "/api/alerts") {
    return send(res, 200, JSON.stringify({ alerts: alertLog }), MIME[".json"]);
  }
  if (url === "/api/projects" && method === "GET") {
    return json(res, 200, await projectInventory());
  }
  if (url === "/api/projects" && method === "POST") {
    try {
      const payload = JSON.parse((await readBody(req)) || "{}");
      const result = await registerProject(payload);
      return json(res, result.ok ? 200 : 400, result);
    } catch (err) {
      return json(res, 400, { ok: false, error: err.message || "Invalid project payload" });
    }
  }
  const projectRoute = url.match(/^\/api\/projects\/([a-zA-Z0-9._-]+)\/(start|stop|restart|logs)$/);
  if (projectRoute) {
    const [, id, action] = projectRoute;
    if (action === "logs" && method !== "GET") return json(res, 405, { ok: false, error: "GET required" });
    if (action !== "logs" && method !== "POST") return json(res, 405, { ok: false, error: "POST required" });
    try {
      const result = await handleProjectAction(id, action);
      if (result.status < 400) collect().catch(() => {});
      return json(res, result.status, result.body);
    } catch (err) {
      return json(res, 500, { ok: false, error: err.message || "Project action failed" });
    }
  }
  if (url === "/health") {
    return send(res, 200, JSON.stringify({ ok: true, time: new Date().toISOString() }), MIME[".json"]);
  }
  if (url === "/api/info") {
    const network = await networkSnapshot();
    return json(res, 200, {
      name: PRODUCT_NAME,
      version: PRODUCT_VERSION,
      port: PORT,
      host: HOST,
      installDir: __dirname,
      home: HOME_DIR,
      lanIp: network.lanIp,
      url: `http://${network.lanIp || "127.0.0.1"}:${PORT}`,
      loginRequired: false,
    });
  }
  return serveStatic(req, res);
});

collect().then(() => {
  setInterval(collect, 3000);
  server.listen(PORT, HOST, () => {
    console.log(`${PRODUCT_NAME} ${PRODUCT_VERSION} listening on http://${HOST}:${PORT}`);
  });
});
