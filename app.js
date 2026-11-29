// ==================== 1. Configuration & Global State ====================
const DEFAULT_FIREBASE_URL = "https://grapes-sps-default-rtdb.europe-west1.firebasedatabase.app";
const DEFAULT_TG_TOKEN = "9132247395:AAHF73j8YjgFExGPaMbb4i2ly1yX0lDyM1c";
const AUTHORIZED_TG_CHAT_ID = "7511657020";

const savedFirebaseUrl = localStorage.getItem("grapes_firebase_url");
let appConfig = {
  firebaseUrl: (!savedFirebaseUrl || savedFirebaseUrl.includes("your-project-id"))
    ? DEFAULT_FIREBASE_URL
    : savedFirebaseUrl,
  firebaseAuth: localStorage.getItem("grapes_firebase_auth") || "",
  tgToken: localStorage.getItem("grapes_tg_token") || DEFAULT_TG_TOKEN
};

// Ordered Exactly as Requested: Mass Loss -> Smart (F1 Humidity, F2 Temp) -> Control (F1 Humidity, F2 Temp)
const FACTORS = [
  {
    key: "MassLoss",
    label: "Mass Loss",
    folderTag: "MassLoss",
    unit: "%",
    color: "#38bdf8",
    fieldBlock: "mass_loss_pct",
    fieldLive: "mass_loss_pct"
  },
  {
    key: "SmartHumidity",
    label: "Smart Box — Factor 1: Humidity",
    folderTag: "SmartBox_Factor1_Humidity",
    unit: "%RH",
    color: "#e879f9",
    fieldBlock: "avg_humidity_pct",
    fieldLive: "humidity_pct"
  },
  {
    key: "SmartTemp",
    label: "Smart Box — Factor 2: Temperature",
    folderTag: "SmartBox_Factor2_Temperature",
    unit: "°C",
    color: "#facc15",
    fieldBlock: "avg_temp_c",
    fieldLive: "temp_c"
  },
  {
    key: "CtrlHumidity",
    label: "Control Box — Factor 1: Humidity",
    folderTag: "ControlBox_Factor1_Humidity",
    unit: "%RH",
    color: "#2dd4bf",
    fieldBlock: "avg_ctrl_humidity_pct",
    fieldLive: "ctrl_humidity_pct"
  },
  {
    key: "CtrlTemp",
    label: "Control Box — Factor 2: Temperature",
    folderTag: "ControlBox_Factor2_Temperature",
    unit: "°C",
    color: "#fb923c",
    fieldBlock: "avg_ctrl_temp_c",
    fieldLive: "ctrl_temp_c"
  }
];

const TOTAL_PNG_TARGET = 85;

let activePeriod = "LIVE";
let selectedExpId = "";
let experimentsCache = {};
let generatedPngs = {};
let currentGalleryFilter = "ALL";
let dbInstance = null;

// Live ESP32 Connection & Stopwatch State
let isEspConnected = false;
let lastSeenUtc = "";
let lastHeartbeatMs = 0;
const ESP_TIMEOUT_MS = 25000;

let timerState = "IDLE"; // "IDLE" | "RUNNING" | "PAUSED"
let localElapsedSeconds = 0;
let commandLockUntilMs = 0;

// Animation & Optional Manual Simulator State
let sweepPhase = 0;
let demoTimer = null;
let demoElapsedHours = 0;

// ==================== 2. Stopwatch & Ordered Dual-Box UI Injection ====================
function formatStopwatch(totalSeconds) {
  const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const secs = sec % 60;
  return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function injectStopwatchAndFourSensorPanels() {
  // 1. Inject Stopwatch Control Bar
  if (!document.getElementById("grapesControlDeck")) {
    const deck = document.createElement("div");
    deck.id = "grapesControlDeck";
    deck.style.cssText = `
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      background: #0b1220;
      border: 1px solid #1e293b;
      border-radius: 6px;
      padding: 10px 16px;
      margin: 8px 12px;
      font-family: Consolas, monospace;
    `;

    deck.innerHTML = `
      <div style="display:flex; align-items:center; gap:14px;">
        <div>
          <div style="font-size:11px; color:#94a3b8; letter-spacing:1px;">EXPERIMENT TIMER (60H TARGET)</div>
          <div id="uiStopwatchDisplay" style="font-size:26px; font-weight:bold; color:#38bdf8; letter-spacing:2px;">00:00:00</div>
        </div>
        <span id="uiTimerStatePill" style="padding:4px 10px; border-radius:4px; font-size:12px; font-weight:bold; background:#1e293b; color:#94a3b8;">
          READY
        </span>
      </div>

      <div style="display:flex; flex-wrap:wrap; align-items:center; gap:8px;">
        <button id="btnStartResume" style="background:#16a34a; color:#fff; border:none; padding:8px 16px; border-radius:4px; font-family:Consolas,monospace; font-weight:bold; font-size:13px; cursor:pointer;">
          ▶ START
        </button>
        <button id="btnPauseExp" style="background:#d97706; color:#fff; border:none; padding:8px 16px; border-radius:4px; font-family:Consolas,monospace; font-weight:bold; font-size:13px; cursor:pointer;">
          ⏸ PAUSE
        </button>
        <button id="btnResetExp" style="background:#dc2626; color:#fff; border:none; padding:8px 16px; border-radius:4px; font-family:Consolas,monospace; font-weight:bold; font-size:13px; cursor:pointer;">
          ↺ RESET
        </button>
        <button id="btnTareScale" style="background:#0f766e; color:#fff; border:none; padding:8px 14px; border-radius:4px; font-family:Consolas,monospace; font-weight:bold; font-size:13px; cursor:pointer;">
          ⚖ TARE 0g
        </button>
      </div>
    `;

    const topBanner = document.getElementById("topStatusBanner");
    if (topBanner && topBanner.parentElement) {
      topBanner.parentElement.insertAdjacentElement("afterend", deck);
    } else {
      document.body.insertBefore(deck, document.body.firstChild);
    }

    document.getElementById("btnStartResume").onclick = handleStartOrResumeClick;
    document.getElementById("btnPauseExp").onclick = handlePauseClick;
    document.getElementById("btnResetExp").onclick = handleResetClick;
    document.getElementById("btnTareScale").onclick = () => sendEspCommand("TARE", "");
  }

  // 2. Relabel and Reorder Cards cleanly without "FACTOR 3:"
  if (!document.getElementById("canvasCtrlTemp")) {
    const massCanvas = document.getElementById("canvasMass");
    const lossCanvas = document.getElementById("canvasLoss");
    const tempCanvas = document.getElementById("canvasTemp");
    const humCanvas  = document.getElementById("canvasHumidity");

    if (massCanvas && lossCanvas && tempCanvas && humCanvas) {
      const massCard = massCanvas.parentElement?.parentElement;
      const lossCard = lossCanvas.parentElement?.parentElement;
      const smartTempCard = tempCanvas.parentElement?.parentElement;
      const smartHumCard  = humCanvas.parentElement?.parentElement;

      if (massCard && lossCard && smartTempCard && smartHumCard && smartTempCard.parentElement) {
        const gridParent = smartTempCard.parentElement;

        // Strip "FACTOR 1:" from Mass Loss
        relabelCardTitle(lossCard, "FACTOR\\s*1:\\s*MASS LOSS", "MASS LOSS");

        // Strip "FACTOR 3:" and relabel Smart Box Humidity as Factor 1
        relabelCardTitle(smartHumCard, "(?:FACTOR\\s*3:\\s*)?HUMIDITY", "SMART BOX — FACTOR 1: HUMIDITY");

        // Strip "FACTOR 2:" and relabel Smart Box Temperature as Factor 2
        relabelCardTitle(smartTempCard, "(?:FACTOR\\s*2:\\s*)?TEMP(?:ERATURE)?", "SMART BOX — FACTOR 2: TEMPERATURE");

        // Clone Control Box Humidity (Factor 1)
        const ctrlHumCard = smartHumCard.cloneNode(true);
        ctrlHumCard.id = "cardCtrlHumidity";
        relabelCardTitle(ctrlHumCard, "SMART BOX — FACTOR 1: HUMIDITY", "CONTROL BOX — FACTOR 1: HUMIDITY");
        updateClonedCardIds(ctrlHumCard, {
          valHumidity: "valCtrlHumidity",
          canvasHumidity: "canvasCtrlHumidity",
          noSignalHumidity: "noSignalCtrlHumidity"
        }, "#2dd4bf");

        // Clone Control Box Temperature (Factor 2)
        const ctrlTempCard = smartTempCard.cloneNode(true);
        ctrlTempCard.id = "cardCtrlTemp";
        relabelCardTitle(ctrlTempCard, "SMART BOX — FACTOR 2: TEMPERATURE", "CONTROL BOX — FACTOR 2: TEMPERATURE");
        updateClonedCardIds(ctrlTempCard, {
          valTemp: "valCtrlTemp",
          canvasTemp: "canvasCtrlTemp",
          noSignalTemp: "noSignalCtrlTemp"
        }, "#fb923c");

        // Enforce exact DOM order: Mass -> Mass Loss -> Smart Hum -> Smart Temp -> Ctrl Hum -> Ctrl Temp
        gridParent.appendChild(massCard);
        gridParent.appendChild(lossCard);
        gridParent.appendChild(smartHumCard);
        gridParent.appendChild(smartTempCard);
        gridParent.appendChild(ctrlHumCard);
        gridParent.appendChild(ctrlTempCard);
      }
    }
  }

  // 3. Upgrade PNG Gallery Filter Tabs in the Exact Requested Order
  const tabsBar = document.querySelector(".gallery-tabs");
  if (tabsBar && !tabsBar.dataset.dualBoxUpgraded) {
    tabsBar.dataset.dualBoxUpgraded = "1";
    tabsBar.innerHTML = `
      <button class="tab-btn active" onclick="filterPngGallery('ALL', this)">ALL (85)</button>
      <button class="tab-btn" onclick="filterPngGallery('BLOCK_5H', this)">5H BLOCKS (60)</button>
      <button class="tab-btn" onclick="filterPngGallery('WINDOW_15H', this)">15H WINDOWS (20)</button>
      <button class="tab-btn" onclick="filterPngGallery('FINAL_60H', this)">FINAL 60H (5)</button>
      <button class="tab-btn" onclick="filterPngGallery('MassLoss', this)">MASS LOSS</button>
      <button class="tab-btn" onclick="filterPngGallery('SmartHumidity', this)">SMART F1: HUM</button>
      <button class="tab-btn" onclick="filterPngGallery('SmartTemp', this)">SMART F2: TEMP</button>
      <button class="tab-btn" onclick="filterPngGallery('CtrlHumidity', this)">CTRL F1: HUM</button>
      <button class="tab-btn" onclick="filterPngGallery('CtrlTemp', this)">CTRL F2: TEMP</button>
    `;
  }
}

// ==================== Universal Fix for Close, Cloud URL & Modal Buttons ====================
function bindUniversalButtonsAndModals() {
  document.querySelectorAll(".modal, [id*='Modal'], [id*='modal']").forEach(modal => {
    modal.style.zIndex = "9999";

    modal.addEventListener("click", (e) => {
      if (e.target === modal) {
        modal.style.display = "none";
      }
    });

    modal.querySelectorAll("button, .close-btn, [data-close]").forEach(btn => {
      const txt = (btn.textContent || "").trim().toUpperCase();
      const onclickAttr = (btn.getAttribute("onclick") || "").toLowerCase();
      if (
        txt === "X" || txt === "×" ||
        txt.includes("CLOSE") || txt.includes("CANCEL") || txt.includes("إغلاق") ||
        onclickAttr.includes("close")
      ) {
        btn.style.pointerEvents = "auto";
        btn.style.cursor = "pointer";
        btn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          modal.style.display = "none";
        });
      }
    });
  });

  document.querySelectorAll("button, .softkey, a").forEach(btn => {
    const txt = (btn.textContent || "").trim().toUpperCase();
    const onclickAttr = (btn.getAttribute("onclick") || "").toLowerCase();
    if (
      txt.includes("CLOUD URL") ||
      txt === "CLOUD" ||
      txt.includes("SETTINGS") ||
      onclickAttr.includes("setting") ||
      onclickAttr.includes("cloud")
    ) {
      btn.style.pointerEvents = "auto";
      btn.style.cursor = "pointer";
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        openSettingsModal();
      });
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closePngGalleryModal();
      closeSettingsModal();
    }
  });
}

function relabelCardTitle(cardEl, regexPattern, newTitle) {
  const regex = new RegExp(regexPattern, "i");
  const walker = document.createTreeWalker(cardEl, NodeFilter.SHOW_TEXT, null);
  let node;
  while ((node = walker.nextNode())) {
    if (node.nodeValue && regex.test(node.nodeValue)) {
      node.nodeValue = node.nodeValue.replace(regex, newTitle);
      break;
    }
  }
}

function updateClonedCardIds(cardEl, idMap, accentColor) {
  Object.keys(idMap).forEach(oldId => {
    const el = cardEl.querySelector(`#${oldId}`);
    if (el) {
      el.id = idMap[oldId];
      if (oldId.startsWith("val")) {
        el.style.color = accentColor;
        el.textContent = "---";
      }
    }
  });
}

function updateStopwatchUI() {
  const disp = document.getElementById("uiStopwatchDisplay");
  const pill = document.getElementById("uiTimerStatePill");
  const btnStart = document.getElementById("btnStartResume");
  const btnPause = document.getElementById("btnPauseExp");

  if (disp) disp.textContent = formatStopwatch(localElapsedSeconds);

  if (pill && btnStart && btnPause) {
    if (timerState === "RUNNING") {
      pill.textContent = "RUNNING";
      pill.style.background = "rgba(22, 163, 74, 0.2)";
      pill.style.color = "#4ade80";
      disp.style.color = "#4ade80";
      btnStart.textContent = "▶ RUNNING";
      btnStart.style.opacity = "0.6";
      btnPause.style.opacity = "1";
    } else if (timerState === "PAUSED") {
      pill.textContent = "PAUSED";
      pill.style.background = "rgba(217, 119, 6, 0.25)";
      pill.style.color = "#fbbf24";
      disp.style.color = "#fbbf24";
      btnStart.textContent = "▶ RESUME";
      btnStart.style.opacity = "1";
      btnPause.style.opacity = "0.6";
    } else {
      pill.textContent = "READY";
      pill.style.background = "#1e293b";
      pill.style.color = "#94a3b8";
      disp.style.color = "#38bdf8";
      btnStart.textContent = "▶ START";
      btnStart.style.opacity = "1";
      btnPause.style.opacity = "0.6";
    }
  }
}

async function sendEspCommand(action, arg = "") {
  if (!appConfig.firebaseUrl) return;
  try {
    const payload = {
      cmd_id: "cmd_" + Date.now(),
      action: action,
      arg: arg
    };
    await fetch(buildUrl("/commands/esp32"), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
  } catch (e) {
    console.error("Failed to send command to ESP32:", e);
  }
}

async function handleStartOrResumeClick() {
  commandLockUntilMs = Date.now() + 4500;
  if (timerState === "PAUSED") {
    timerState = "RUNNING";
    updateStopwatchUI();
    await sendEspCommand("RESUME", "");
  } else if (timerState === "IDLE") {
    localElapsedSeconds = 0;
    timerState = "RUNNING";
    if (selectedExpId && experimentsCache[selectedExpId]) {
      experimentsCache[selectedExpId].livePoints = [];
    }
    updateStopwatchUI();
    await sendEspCommand("START", "CONTINUOUS");
  }
}

async function handlePauseClick() {
  if (timerState !== "RUNNING") return;
  commandLockUntilMs = Date.now() + 4500;
  timerState = "PAUSED";
  updateStopwatchUI();
  await sendEspCommand("PAUSE", "");
}

async function handleResetClick() {
  if (!confirm("هل تريد تصفير المؤقت وجميع القراءات والبدء من الصفر (00:00:00)؟")) return;
  commandLockUntilMs = Date.now() + 4500;
  timerState = "IDLE";
  localElapsedSeconds = 0;

  if (selectedExpId && experimentsCache[selectedExpId]) {
    experimentsCache[selectedExpId].livePoints = [];
    experimentsCache[selectedExpId].blocks = [];
    experimentsCache[selectedExpId].blockSeries = {};
  }

  document.getElementById("valMass").textContent = "0.0";
  document.getElementById("valInitMass").textContent = "INIT: 0";
  document.getElementById("valLoss").textContent = "0.0";
  document.getElementById("valLossGrams").textContent = "-0.0g";
  document.getElementById("valBlockRight").textContent = "BLK 01/12";
  document.getElementById("metaBlock").textContent = "01/12 (0.0h / 60.0h)";

  updateStopwatchUI();
  await sendEspCommand("RESET", "");
}

function startLocalStopwatchTicker() {
  setInterval(() => {
    if (timerState === "RUNNING") {
      localElapsedSeconds += 1;
      updateStopwatchUI();
    }
  }, 1000);
}

// ==================== 3. IndexedDB Storage (Blocks + 85 PNG Images) ====================
function initIndexedDB() {
  return new Promise((resolve) => {
    const req = indexedDB.open("GrapesSpsPngArchiveDB", 3);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains("blocks")) {
        db.createObjectStore("blocks", { keyPath: "uniqueKey" });
      }
      if (!db.objectStoreNames.contains("png_charts")) {
        db.createObjectStore("png_charts", { keyPath: "id" });
      }
    };
    req.onsuccess = async (e) => {
      dbInstance = e.target.result;
      await loadBlocksFromIndexedDB();
      await loadPngsFromIndexedDB();
      resolve();
    };
    req.onerror = () => resolve();
  });
}

function saveBlockToIndexedDB(blk) {
  if (!dbInstance || !blk || !blk.exp_id || blk.exp_id === "DEMO_60H_SIM") return;
  const uniqueKey = `${blk.exp_id}_blk_${String(blk.block_number).padStart(2, "0")}`;
  const tx = dbInstance.transaction("blocks", "readwrite");
  tx.objectStore("blocks").put({ ...blk, uniqueKey });
}

function savePngToIndexedDB(pngItem) {
  if (!dbInstance || !pngItem || !pngItem.id || pngItem.expId === "DEMO_60H_SIM") return;
  const tx = dbInstance.transaction("png_charts", "readwrite");
  tx.objectStore("png_charts").put(pngItem);
}

function loadBlocksFromIndexedDB() {
  return new Promise((resolve) => {
    if (!dbInstance) return resolve();
    const tx = dbInstance.transaction("blocks", "readonly");
    const req = tx.objectStore("blocks").getAll();
    req.onsuccess = () => {
      (req.result || []).forEach((r) => {
        if (r.exp_id === "DEMO_60H_SIM") return;
        if (!experimentsCache[r.exp_id]) {
          experimentsCache[r.exp_id] = { livePoints: [], blocks: [], blockSeries: {} };
        }
        if (!experimentsCache[r.exp_id].blocks.some(b => b.block_number === r.block_number)) {
          experimentsCache[r.exp_id].blocks.push(r);
        }
      });
      updateExperimentDropdown();
      resolve();
    };
  });
}

function loadPngsFromIndexedDB() {
  return new Promise((resolve) => {
    if (!dbInstance) return resolve();
    const tx = dbInstance.transaction("png_charts", "readonly");
    const req = tx.objectStore("png_charts").getAll();
    req.onsuccess = () => {
      (req.result || []).forEach((item) => {
        if (item.expId === "DEMO_60H_SIM") return;
        if (!generatedPngs[item.expId]) generatedPngs[item.expId] = [];
        const idx = generatedPngs[item.expId].findIndex(p => p.id === item.id);
        if (idx >= 0) generatedPngs[item.expId][idx] = item;
        else generatedPngs[item.expId].push(item);
      });
      updatePngCountBadge();
      resolve();
    };
  });
}

function updatePngCountBadge() {
  const list = generatedPngs[selectedExpId] || [];
  const el = document.getElementById("pngCountBanner");
  if (el) {
    el.textContent = `PNG ARCHIVE: ${list.length} / ${TOTAL_PNG_TARGET}`;
  }
  // Also update bottom PNG CHARTS button text to reflect 85 target
  document.querySelectorAll("button, .softkey").forEach(btn => {
    if ((btn.textContent || "").toUpperCase().includes("PNG CHARTS")) {
      btn.textContent = `PNG CHARTS (${list.length}/${TOTAL_PNG_TARGET})`;
    }
  });
}

// ==================== 4. High-Resolution PNG Graph Renderer (85 Independent PNGs) ====================
function renderChartToPngDataUrl({ title, subtitle, factorLabel, unit, color, points, averageValue }) {
  const width = 1200;
  const height = 650;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = "#070b12";
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = "#1e293b";
  ctx.lineWidth = 3;
  ctx.strokeRect(4, 4, width - 8, height - 8);

  ctx.fillStyle = "#0f172a";
  ctx.fillRect(6, 6, width - 12, 84);

  ctx.fillStyle = color;
  ctx.font = "bold 24px Consolas, monospace";
  ctx.fillText(title, 28, 42);

  ctx.fillStyle = "#94a3b8";
  ctx.font = "16px Consolas, monospace";
  ctx.fillText(subtitle, 28, 72);

  ctx.fillStyle = "#1e293b";
  ctx.fillRect(width - 340, 18, 312, 58);
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.strokeRect(width - 340, 18, 312, 58);

  ctx.fillStyle = "#f8fafc";
  ctx.font = "bold 13px Consolas, monospace";
  ctx.fillText(`AVERAGE (${unit})`, width - 324, 40);
  ctx.fillStyle = color;
  ctx.font = "bold 23px Consolas, monospace";
  ctx.fillText(`${averageValue.toFixed(2)} ${unit}`, width - 324, 67);

  const padLeft = 95;
  const padRight = 45;
  const padTop = 120;
  const padBottom = 75;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const vals = points.map(p => p.y);
  vals.push(averageValue);
  let minVal = Math.min(...vals);
  let maxVal = Math.max(...vals);
  if (Math.abs(maxVal - minVal) < 0.5) {
    minVal = Math.max(0, minVal - 2);
    maxVal = maxVal + 2;
  } else {
    const margin = (maxVal - minVal) * 0.15;
    minVal = Math.max(0, minVal - margin);
    maxVal = maxVal + margin;
  }

  ctx.font = "14px Consolas, monospace";
  ctx.textAlign = "right";
  const yTicks = 5;
  for (let i = 0; i <= yTicks; i++) {
    const ratio = i / yTicks;
    const y = padTop + plotH - ratio * plotH;
    const val = minVal + ratio * (maxVal - minVal);

    ctx.strokeStyle = "#1e293b";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padLeft, y);
    ctx.lineTo(padLeft + plotW, y);
    ctx.stroke();

    ctx.fillStyle = "#94a3b8";
    ctx.fillText(`${val.toFixed(1)}`, padLeft - 12, y + 5);
  }

  ctx.textAlign = "center";
  const xSteps = Math.min(points.length, 6);
  if (points.length === 1) {
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(points[0].xLabel, padLeft + plotW / 2, padTop + plotH + 28);
  } else if (points.length > 1) {
    for (let i = 0; i < xSteps; i++) {
      const idx = Math.round((i / (xSteps - 1)) * (points.length - 1));
      const x = padLeft + (idx / (points.length - 1)) * plotW;
      ctx.strokeStyle = "#1e293b";
      ctx.beginPath();
      ctx.moveTo(x, padTop);
      ctx.lineTo(x, padTop + plotH);
      ctx.stroke();

      ctx.fillStyle = "#94a3b8";
      ctx.fillText(points[idx].xLabel, x, padTop + plotH + 28);
    }
  }

  ctx.strokeStyle = "#475569";
  ctx.lineWidth = 2;
  ctx.strokeRect(padLeft, padTop, plotW, plotH);

  ctx.fillStyle = "#cbd5e1";
  ctx.font = "bold 15px Consolas, monospace";
  ctx.fillText("Experiment Time (Hours)", padLeft + plotW / 2, height - 18);

  ctx.save();
  ctx.translate(26, padTop + plotH / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText(`${factorLabel} (${unit})`, 0, 0);
  ctx.restore();

  const avgNorm = (averageValue - minVal) / (maxVal - minVal);
  const avgY = padTop + plotH - avgNorm * plotH;
  ctx.save();
  ctx.setLineDash([10, 6]);
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(padLeft, avgY);
  ctx.lineTo(padLeft + plotW, avgY);
  ctx.stroke();
  ctx.restore();

  if (points.length === 1) {
    const x = padLeft + plotW / 2;
    const norm = (points[0].y - minVal) / (maxVal - minVal);
    const y = padTop + plotH - norm * plotH;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, 8, 0, Math.PI * 2);
    ctx.fill();
  } else if (points.length > 1) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 3.5;
    ctx.lineJoin = "round";
    ctx.beginPath();
    points.forEach((pt, idx) => {
      const x = padLeft + (idx / (points.length - 1)) * plotW;
      const norm = (pt.y - minVal) / (maxVal - minVal);
      const y = padTop + plotH - norm * plotH;
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    ctx.fillStyle = color;
    points.forEach((pt, idx) => {
      const x = padLeft + (idx / (points.length - 1)) * plotW;
      const norm = (pt.y - minVal) / (maxVal - minVal);
      const y = padTop + plotH - norm * plotH;
      ctx.beginPath();
      ctx.arc(x, y, 4.5, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  return canvas.toDataURL("image/png");
}

async function rebuildAllPngCharts(sendNewToTelegram = false) {
  const exp = experimentsCache[selectedExpId];
  if (!exp || exp.blocks.length === 0) return;

  if (!generatedPngs[selectedExpId]) generatedPngs[selectedExpId] = [];
  const existingIds = new Set(generatedPngs[selectedExpId].map(p => p.id));
  const sortedBlocks = [...exp.blocks].sort((a, b) => Number(a.block_number) - Number(b.block_number));

  // 1) 12 Blocks × 5 Factors = 60 PNGs
  for (const blk of sortedBlocks) {
    const bNum = Number(blk.block_number);
    const bCode = `blk_${String(bNum).padStart(2, "0")}`;
    const subSeries = (exp.blockSeries && exp.blockSeries[bCode]) ? exp.blockSeries[bCode] : [];

    for (let fIdx = 0; fIdx < FACTORS.length; fIdx++) {
      const factor = FACTORS[fIdx];
      const pngId = `${selectedExpId}_BLOCK_${bCode}_${factor.key}`;
      const avgVal = Number(blk[factor.fieldBlock] ?? 0);

      let pts = [];
      if (subSeries.length >= 2) {
        pts = subSeries.map(s => ({
          xLabel: `${Number(s.elapsed_hours ?? 0).toFixed(1)}h`,
          y: Number(s[factor.fieldLive] ?? avgVal)
        }));
      } else {
        const startH = (bNum - 1) * 5;
        const endH = bNum * 5;
        pts = [
          { xLabel: `${startH.toFixed(1)}h`, y: avgVal },
          { xLabel: `${((startH + endH) / 2).toFixed(1)}h`, y: avgVal },
          { xLabel: `${endH.toFixed(1)}h`, y: avgVal }
        ];
      }

      const dataUrl = renderChartToPngDataUrl({
        title: `${factor.label.toUpperCase()} — BLOCK ${String(bNum).padStart(2, "0")}/12 (5H AVG)`,
        subtitle: `Exp: ${selectedExpId} | Window: ${(bNum - 1) * 5}h–${bNum * 5}h | Mode: ${blk.mode || "CONTINUOUS"}`,
        factorLabel: factor.label,
        unit: factor.unit,
        color: factor.color,
        points: pts,
        averageValue: avgVal
      });

      const item = {
        id: pngId,
        expId: selectedExpId,
        category: "BLOCK_5H",
        factorKey: factor.key,
        factorLabel: factor.label,
        title: `Block ${String(bNum).padStart(2, "0")}/12 (5H Avg) — ${factor.label}`,
        folder: `0${fIdx + 1}_${factor.folderTag}_12_Blocks_5H`,
        filename: `${selectedExpId}_BLK${String(bNum).padStart(2, "0")}_5H_${factor.folderTag}.png`,
        dataUrl,
        timestamp: blk.timestamp_utc || new Date().toISOString()
      };

      upsertPngItem(item);
      if (sendNewToTelegram && !existingIds.has(pngId)) {
        await sendPngToTelegram(item);
      }
    }
  }

  // 2) 4 Quarters (15H each) × 5 Factors = 20 PNGs
  for (let q = 1; q <= 4; q++) {
    const minBlk = (q - 1) * 3 + 1;
    const maxBlk = q * 3;
    const qBlocks = sortedBlocks.filter(b => Number(b.block_number) >= minBlk && Number(b.block_number) <= maxBlk);
    if (qBlocks.length === 0) continue;

    for (const factor of FACTORS) {
      const pngId = `${selectedExpId}_15H_Q${q}_${factor.key}`;
      const pts = qBlocks.map(b => ({
        xLabel: `Blk ${String(b.block_number).padStart(2, "0")} (${Number(b.elapsed_hours).toFixed(0)}h)`,
        y: Number(b[factor.fieldBlock] ?? 0)
      }));
      const avgVal = pts.reduce((acc, p) => acc + p.y, 0) / pts.length;

      const dataUrl = renderChartToPngDataUrl({
        title: `${factor.label.toUpperCase()} — 15H INTERVAL Q${q} (BLOCKS ${String(minBlk).padStart(2, "0")}–${String(maxBlk).padStart(2, "0")})`,
        subtitle: `Exp: ${selectedExpId} | Period: ${(q - 1) * 15}h–${q * 15}h | Blocks Included: ${qBlocks.length}/3`,
        factorLabel: factor.label,
        unit: factor.unit,
        color: factor.color,
        points: pts,
        averageValue: avgVal
      });

      const item = {
        id: pngId,
        expId: selectedExpId,
        category: "WINDOW_15H",
        factorKey: factor.key,
        factorLabel: factor.label,
        title: `15H Interval Q${q} (${(q - 1) * 15}h–${q * 15}h) — ${factor.label}`,
        folder: `06_15H_Intervals_20_Graphs`,
        filename: `${selectedExpId}_15H_Q${q}_${factor.folderTag}.png`,
        dataUrl,
        timestamp: new Date().toISOString()
      };

      upsertPngItem(item);
      if (sendNewToTelegram && !existingIds.has(pngId) && qBlocks.length === 3) {
        await sendPngToTelegram(item);
      }
    }
  }

  // 3) Final 60H Trajectory × 5 Factors = 5 PNGs
  for (const factor of FACTORS) {
    const pngId = `${selectedExpId}_FINAL_60H_${factor.key}`;
    const pts = sortedBlocks.map(b => ({
      xLabel: `B${String(b.block_number).padStart(2, "0")}`,
      y: Number(b[factor.fieldBlock] ?? 0)
    }));
    const finalAvg = pts.reduce((acc, p) => acc + p.y, 0) / pts.length;

    const dataUrl = renderChartToPngDataUrl({
      title: `FINAL 60H AVG — ${factor.label.toUpperCase()} (${sortedBlocks.length}/12 BLOCKS)`,
      subtitle: `Exp: ${selectedExpId} | Full 60-Hour Experiment Trajectory & Overall Mean`,
      factorLabel: factor.label,
      unit: factor.unit,
      color: factor.color,
      points: pts,
      averageValue: finalAvg
    });

    const item = {
      id: pngId,
      expId: selectedExpId,
      category: "FINAL_60H",
      factorKey: factor.key,
      factorLabel: factor.label,
      title: `FINAL 60H AVG — ${factor.label}`,
      folder: `07_Final_60H_Averages_5_Graphs`,
      filename: `${selectedExpId}_FINAL_60H_AVG_${factor.folderTag}.png`,
      dataUrl,
      timestamp: new Date().toISOString()
    };

    upsertPngItem(item);
    if (sendNewToTelegram && !existingIds.has(pngId) && sortedBlocks.length >= 12) {
      await sendPngToTelegram(item);
    }
  }

  updatePngCountBadge();
  const modal = document.getElementById("pngModal") || document.getElementById("pngGalleryModal");
  if (modal && modal.style.display === "flex") {
    renderPngGalleryGrid();
  }
}

function upsertPngItem(item) {
  if (!generatedPngs[item.expId]) generatedPngs[item.expId] = [];
  const idx = generatedPngs[item.expId].findIndex(p => p.id === item.id);
  if (idx >= 0) generatedPngs[item.expId][idx] = item;
  else generatedPngs[item.expId].push(item);
  savePngToIndexedDB(item);
}

async function sendPngToTelegram(pngItem) {
  if (!appConfig.tgToken) return;
  try {
    const res = await fetch(pngItem.dataUrl);
    const blob = await res.blob();
    const formData = new FormData();
    formData.append("chat_id", AUTHORIZED_TG_CHAT_ID);
    formData.append("caption", `📊 ${pngItem.title}\nFile: ${pngItem.filename}`);
    formData.append("document", blob, pngItem.filename);

    await fetch(`https://api.telegram.org/bot${appConfig.tgToken}/sendDocument`, {
      method: "POST",
      body: formData
    });
  } catch (e) {
    console.warn("Telegram PNG send skipped:", e);
  }
}

// ==================== 5. Cloud Synchronization (Firebase REST) ====================
function buildUrl(path) {
  const base = appConfig.firebaseUrl.replace(/\/+$/, "");
  return appConfig.firebaseAuth
    ? `${base}${path}.json?auth=${encodeURIComponent(appConfig.firebaseAuth)}`
    : `${base}${path}.json`;
}

function setEspConnectionStatus(isOnline, statusLabel) {
  const badge = document.getElementById("espConnBadge");
  if (!badge) return;
  badge.textContent = statusLabel;
  badge.className = isOnline ? "status-online" : "status-offline";
}

function clearDisconnectedDisplay() {
  document.getElementById("metaMode").textContent = "---";
  document.getElementById("metaMode").style.color = "var(--muted-text)";
  document.getElementById("metaBlock").textContent = "--/12 (--.-h / 60.0h)";
  document.getElementById("metaBlock").style.color = "var(--muted-text)";

  document.getElementById("valMass").textContent = "---";
  document.getElementById("valInitMass").textContent = "INIT: ---";
  document.getElementById("valLoss").textContent = "---";
  document.getElementById("valLossGrams").textContent = "--- g";
  document.getElementById("valTemp").textContent = "---";
  document.getElementById("valHumidity").textContent = "---";

  const vCtrlT = document.getElementById("valCtrlTemp");
  if (vCtrlT) vCtrlT.textContent = "---";
  const vCtrlH = document.getElementById("valCtrlHumidity");
  if (vCtrlH) vCtrlH.textContent = "---";

  document.getElementById("valBlockRight").textContent = "BLK --/12";
  document.getElementById("espQueueText").textContent = "QUEUE: --";

  const tgBadge = document.getElementById("tgSyncBadge");
  if (tgBadge) {
    tgBadge.textContent = "ESP32: STANDBY";
    tgBadge.style.color = "var(--muted-text)";
  }

  setEspConnectionStatus(false, "ESP32: DISCONNECTED");
  setNoSignalOverlays(true, "NO SENSOR SIGNAL — ESP32 DISCONNECTED");
}

function setNoSignalOverlays(visible, message) {
  ["noSignalMass", "noSignalLoss", "noSignalTemp", "noSignalHumidity", "noSignalCtrlTemp", "noSignalCtrlHumidity"].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.style.display = visible ? "flex" : "none";
    if (message) el.textContent = message;
  });
}

async function syncCloudData() {
  if (demoTimer) return;

  if (!appConfig.firebaseUrl || appConfig.firebaseUrl.includes("your-project-id")) {
    isEspConnected = false;
    document.getElementById("topStatusBanner").textContent = "OFFLINE | ESP32 DISCONNECTED (SET CLOUD URL)";
    document.getElementById("cloudStatusText").textContent = "CLOUD: NOT SET";
    clearDisconnectedDisplay();
    return;
  }

  try {
    const latestRes = await fetch(buildUrl("/live/latest"));
    if (!latestRes.ok) throw new Error("Cloud HTTP error");
    const latest = await latestRes.json();

    const expsRes = await fetch(buildUrl("/experiments"));
    if (expsRes.ok) {
      const expsData = await expsRes.json();
      if (expsData) {
        Object.keys(expsData).forEach((expId) => {
          const expObj = expsData[expId];
          if (!experimentsCache[expId]) {
            experimentsCache[expId] = { livePoints: [], blocks: [], blockSeries: {} };
          }
          if (expObj.live_ring) {
            experimentsCache[expId].livePoints = Object.values(expObj.live_ring)
              .sort((a, b) => Number(a.elapsed_hours) - Number(b.elapsed_hours));
          }
          if (expObj.block_series) {
            const parsedSeries = {};
            Object.keys(expObj.block_series).forEach(blkKey => {
              parsedSeries[blkKey] = Object.values(expObj.block_series[blkKey])
                .sort((a, b) => Number(a.elapsed_hours) - Number(b.elapsed_hours));
            });
            experimentsCache[expId].blockSeries = parsedSeries;
          }
          if (expObj.blocks) {
            const blks = Object.values(expObj.blocks)
              .sort((a, b) => Number(a.block_number) - Number(b.block_number));
            experimentsCache[expId].blocks = blks;
            blks.forEach(saveBlockToIndexedDB);
          }
        });
      }
    }

    if (latest && latest.exp_id) {
      const currentUtc = String(latest.timestamp_utc || "");
      const parsedUtcMs = Date.parse(currentUtc);

      if (!isNaN(parsedUtcMs) && Math.abs(Date.now() - parsedUtcMs) < 35000) {
        lastHeartbeatMs = Date.now();
      }
      if (currentUtc && currentUtc !== lastSeenUtc) {
        if (lastSeenUtc !== "" || (!isNaN(parsedUtcMs) && Math.abs(Date.now() - parsedUtcMs) < 35000)) {
          lastHeartbeatMs = Date.now();
        }
        lastSeenUtc = currentUtc;
      }

      isEspConnected = (Date.now() - lastHeartbeatMs) < ESP_TIMEOUT_MS;

      if (isEspConnected) {
        selectedExpId = latest.exp_id;
        if (!experimentsCache[latest.exp_id]) {
          experimentsCache[latest.exp_id] = { livePoints: [], blocks: [], blockSeries: {} };
        }

        if (Date.now() > commandLockUntilMs) {
          if (latest.is_running && !latest.is_paused) {
            timerState = "RUNNING";
          } else if (latest.is_paused) {
            timerState = "PAUSED";
          } else {
            timerState = "IDLE";
          }
          const espSec = Number(latest.elapsed_seconds ?? Math.round((latest.elapsed_hours || 0) * 3600));
          if (Math.abs(localElapsedSeconds - espSec) >= 2 || timerState !== "RUNNING") {
            localElapsedSeconds = espSec;
          }
          updateStopwatchUI();
        }

        setEspConnectionStatus(true, "ESP32: CONNECTED (DUAL-BOX)");
        updateDigitalReadouts(latest);

        if (timerState === "RUNNING") {
          document.getElementById("topStatusBanner").textContent = "LIVE TELEMETRY | SMART BOX & CONTROL BOX ACTIVE";
        } else if (timerState === "PAUSED") {
          document.getElementById("topStatusBanner").textContent = "PAUSED | PRESS RESUME TO CONTINUE TIMER";
        } else {
          document.getElementById("topStatusBanner").textContent = "READY | PRESS START TO BEGIN DUAL-BOX EXPERIMENT";
        }
      } else {
        clearDisconnectedDisplay();
        document.getElementById("topStatusBanner").textContent = "STANDBY | WAITING FOR ESP32 CONNECTION";
      }
    } else {
      isEspConnected = false;
      clearDisconnectedDisplay();
      document.getElementById("topStatusBanner").textContent = "STANDBY | WAITING FOR ESP32 CONNECTION";
    }

    updateExperimentDropdown();
    await rebuildAllPngCharts(true);
    document.getElementById("cloudStatusText").textContent = "CLOUD: ONLINE";
  } catch (err) {
    isEspConnected = false;
    document.getElementById("topStatusBanner").textContent = "CLOUD UNREACHABLE | ESP32 OFFLINE";
    document.getElementById("cloudStatusText").textContent = "CLOUD: OFFLINE";
    clearDisconnectedDisplay();
  }
}

// ==================== 6. Optional Manual Simulator ====================
function toggleLiveSimulation() {
  const btn = document.getElementById("btnDemoLive");
  const demoId = "DEMO_60H_SIM";

  if (demoTimer) {
    clearInterval(demoTimer);
    demoTimer = null;
    delete experimentsCache[demoId];
    delete generatedPngs[demoId];
    selectedExpId = "";
    if (btn) {
      btn.classList.remove("running");
      btn.textContent = "DEMO LIVE";
    }
    updateExperimentDropdown();
    clearDisconnectedDisplay();
    syncCloudData();
    return;
  }

  selectedExpId = demoId;
  demoElapsedHours = 0;
  experimentsCache[demoId] = { livePoints: [], blocks: [], blockSeries: {} };
  generatedPngs[demoId] = [];
  updateExperimentDropdown();

  if (btn) {
    btn.classList.add("running");
    btn.textContent = "STOP DEMO";
  }
  setEspConnectionStatus(true, "ESP32: SIMULATED DEMO");
  document.getElementById("topStatusBanner").textContent = "DEMO LIVE | SIMULATING ALL 6 GRAPHS";

  demoTimer = setInterval(async () => {
    demoElapsedHours += 0.5;
    if (demoElapsedHours > 60) demoElapsedHours = 0.5;

    const blkNum = Math.min(12, Math.floor((demoElapsedHours - 0.01) / 5) + 1);
    const bCode = `blk_${String(blkNum).padStart(2, "0")}`;
    const initMass = 500.0;
    const lossPct = Math.min(78.0, (demoElapsedHours / 60.0) * 68.0 + Math.sin(demoElapsedHours * 0.8) * 1.4);
    const massG = initMass * (1 - lossPct / 100.0);

    const smartT = 44.0 + Math.sin(demoElapsedHours * 0.45) * 4.0;
    const ctrlT  = 26.0 + Math.sin(demoElapsedHours * 0.35) * 2.0;
    const smartH = Math.max(18.0, 62.0 - (demoElapsedHours / 60.0) * 38.0);
    const ctrlH  = 58.0 + Math.cos(demoElapsedHours * 0.4) * 4.0;

    const pt = {
      exp_id: demoId,
      timestamp_utc: new Date().toISOString(),
      elapsed_hours: demoElapsedHours,
      block_number: blkNum,
      mode: "CONTINUOUS",
      mass_g: massG,
      initial_mass_g: initMass,
      mass_loss_g: initMass - massG,
      mass_loss_pct: lossPct,
      temp_c: smartT,
      humidity_pct: smartH,
      ctrl_temp_c: ctrlT,
      ctrl_humidity_pct: ctrlH,
      queue_pending: 0
    };

    const exp = experimentsCache[demoId];
    exp.livePoints.push(pt);
    if (exp.livePoints.length > 90) exp.livePoints.shift();

    if (!exp.blockSeries[bCode]) exp.blockSeries[bCode] = [];
    exp.blockSeries[bCode].push(pt);

    updateDigitalReadouts(pt);
  }, 600);
}

// ==================== 7. Monitor Readouts & Independent Waveforms ====================
function updateExperimentDropdown() {
  const sel = document.getElementById("expSelector");
  if (!sel) return;
  const ids = Object.keys(experimentsCache).sort().reverse();
  if (ids.length === 0) {
    sel.innerHTML = `<option value="">NO DATA (ESP32 OFFLINE)</option>`;
    updatePngCountBadge();
    return;
  }
  if (!selectedExpId || !experimentsCache[selectedExpId]) {
    selectedExpId = ids[0];
  }
  sel.innerHTML = ids.map(id => `<option value="${id}" ${id === selectedExpId ? "selected" : ""}>${id}</option>`).join("");
  updatePngCountBadge();
}

async function onExperimentChanged() {
  selectedExpId = document.getElementById("expSelector").value;
  const exp = experimentsCache[selectedExpId];
  if (exp && (isEspConnected || demoTimer)) {
    const lastRec = exp.livePoints.at(-1) || exp.blocks.at(-1);
    if (lastRec) updateDigitalReadouts(lastRec);
  } else {
    clearDisconnectedDisplay();
  }
  await rebuildAllPngCharts(false);
}

function updateDigitalReadouts(rec) {
  setNoSignalOverlays(false);

  const mass      = Number(rec.mass_g ?? rec.avg_mass_g ?? 0);
  const initMass  = Number(rec.initial_mass_g ?? mass);
  const lossPct   = Number(rec.mass_loss_pct ?? 0);
  const lossG     = Number(rec.mass_loss_g ?? Math.max(0, initMass - mass));
  const smartTemp = Number(rec.temp_c ?? rec.avg_temp_c ?? 0);
  const smartHum  = Number(rec.humidity_pct ?? rec.avg_humidity_pct ?? 0);
  const ctrlTemp  = Number(rec.ctrl_temp_c ?? rec.avg_ctrl_temp_c ?? 0);
  const ctrlHum   = Number(rec.ctrl_humidity_pct ?? rec.avg_ctrl_humidity_pct ?? 0);
  const blk       = Number(rec.block_number ?? 1);
  const elapsed   = Number(rec.elapsed_hours ?? 0);
  const pending   = Number(rec.queue_pending ?? 0);

  document.getElementById("metaMode").textContent = rec.mode || "CONTINUOUS";
  document.getElementById("metaMode").style.color = "var(--cyan-loss)";
  document.getElementById("metaBlock").textContent = `${String(blk).padStart(2, "0")}/12 (${elapsed.toFixed(2)}h / 60.0h)`;
  document.getElementById("metaBlock").style.color = "var(--white-text)";

  document.getElementById("valMass").textContent = mass.toFixed(1);
  document.getElementById("valInitMass").textContent = `INIT: ${initMass.toFixed(1)}`;
  document.getElementById("valLoss").textContent = lossPct.toFixed(1);
  document.getElementById("valLossGrams").textContent = `-${lossG.toFixed(1)}g`;

  document.getElementById("valHumidity").textContent = smartHum.toFixed(1);
  document.getElementById("valTemp").textContent = smartTemp.toFixed(1);

  const vCtrlH = document.getElementById("valCtrlHumidity");
  if (vCtrlH) vCtrlH.textContent = ctrlHum.toFixed(1);
  const vCtrlT = document.getElementById("valCtrlTemp");
  if (vCtrlT) vCtrlT.textContent = ctrlTemp.toFixed(1);

  document.getElementById("valBlockRight").textContent = `BLK ${String(blk).padStart(2, "0")}/12`;
  document.getElementById("espQueueText").textContent = `QUEUE: ${pending}`;

  const tgBadge = document.getElementById("tgSyncBadge");
  if (tgBadge) {
    tgBadge.textContent = pending === 0 ? "DUAL-BOX: SYNCED" : `PENDING QUEUE: ${pending}`;
    tgBadge.style.color = pending === 0 ? "var(--green-mass)" : "#f87171";
  }
}

function setGraphPeriod(period, btnEl) {
  activePeriod = period;
  document.querySelectorAll(".softkey[data-period]").forEach(b => b.classList.remove("active"));
  btnEl.classList.add("active");

  const labels = {
    "LIVE": "LIVE STREAM",
    "5H": "5 HOURS (1 BLOCK)",
    "15H": "15 HOURS (3 BLOCKS)",
    "60H": "60 HOURS (ALL 12 BLOCKS)"
  };
  document.getElementById("metaPeriod").textContent = labels[period] || "LIVE STREAM";
}

function getFilteredDataSeries() {
  if (!isEspConnected && !demoTimer) return [];
  if (timerState === "IDLE" && !demoTimer) return [];

  const exp = experimentsCache[selectedExpId];
  if (!exp) return [];
  if (activePeriod === "LIVE") {
    return exp.livePoints.length > 0 ? exp.livePoints : exp.blocks;
  }
  const source = exp.blocks.length > 0 ? exp.blocks : exp.livePoints;
  if (source.length === 0) return [];
  const maxH = Math.max(...source.map(r => Number(r.elapsed_hours || 0)));
  const windowH = activePeriod === "5H" ? 5 : activePeriod === "15H" ? 15 : 60;
  return source.filter(r => Number(r.elapsed_hours || 0) >= (maxH - windowH));
}

function animateMonitorLoop() {
  sweepPhase = (sweepPhase + 0.004) % 1;
  const series = getFilteredDataSeries();

  drawAnimatedWaveform("canvasMass",         series.map(d => Number(d.mass_g ?? d.avg_mass_g ?? 0)), "#2ee65b", sweepPhase);
  drawAnimatedWaveform("canvasLoss",         series.map(d => Number(d.mass_loss_pct ?? 0)), "#38bdf8", sweepPhase);
  drawAnimatedWaveform("canvasHumidity",     series.map(d => Number(d.humidity_pct ?? d.avg_humidity_pct ?? 0)), "#e879f9", sweepPhase);
  drawAnimatedWaveform("canvasTemp",         series.map(d => Number(d.temp_c ?? d.avg_temp_c ?? 0)), "#facc15", sweepPhase);
  drawAnimatedWaveform("canvasCtrlHumidity", series.map(d => Number(d.ctrl_humidity_pct ?? d.avg_ctrl_humidity_pct ?? 0)), "#2dd4bf", sweepPhase);
  drawAnimatedWaveform("canvasCtrlTemp",     series.map(d => Number(d.ctrl_temp_c ?? d.avg_ctrl_temp_c ?? 0)), "#fb923c", sweepPhase);

  requestAnimationFrame(animateMonitorLoop);
}

function drawAnimatedWaveform(canvasId, values, strokeColor, phase) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return;
  const box = canvas.parentElement;
  const w = box.clientWidth;
  const h = box.clientHeight;
  if (w <= 10 || h <= 10) return;

  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
  }

  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  ctx.strokeStyle = "#161e2a";
  ctx.lineWidth = 1;
  for (let x = 0; x < w; x += 60) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
  for (let y = 0; y < h; y += 28) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }

  if (values.length === 0) return;

  const sweepX = phase * w;
  const grad = ctx.createLinearGradient(sweepX - 50, 0, sweepX, 0);
  grad.addColorStop(0, "rgba(255,255,255,0)");
  grad.addColorStop(1, "rgba(255,255,255,0.06)");
  ctx.fillStyle = grad;
  ctx.fillRect(Math.max(0, sweepX - 50), 0, 50, h);

  let min = Math.min(...values);
  let max = Math.max(...values);
  if (Math.abs(max - min) < 0.1) { min -= 1; max += 1; }

  const padTop = 26;
  const padBottom = 10;
  const drawH = Math.max(10, h - padTop - padBottom);

  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = 2.4;
  ctx.lineJoin = "round";
  ctx.beginPath();

  let lastX = 10;
  let lastY = padTop + drawH / 2;

  if (values.length === 1) {
    const norm = (values[0] - min) / (max - min);
    lastY = padTop + (1 - norm) * drawH;
    lastX = w - 24;
    ctx.moveTo(10, lastY);
    ctx.lineTo(lastX, lastY);
  } else {
    values.forEach((v, i) => {
      const x = 10 + (i / (values.length - 1)) * (w - 28);
      const norm = (v - min) / (max - min);
      const y = padTop + (1 - norm) * drawH;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
      lastX = x;
      lastY = y;
    });
  }
  ctx.stroke();

  const pulseRadius = 4 + Math.sin(phase * Math.PI * 8) * 1.8;
  ctx.fillStyle = strokeColor;
  ctx.beginPath();
  ctx.arc(lastX, lastY, pulseRadius, 0, Math.PI * 2);
  ctx.fill();
}

// ==================== 8. PNG Gallery & ZIP / CSV Downloads ====================
async function openPngGalleryModal() {
  await rebuildAllPngCharts(false);
  const modal = document.getElementById("pngModal") || document.getElementById("pngGalleryModal");
  if (modal) {
    modal.style.zIndex = "9999";
    modal.style.display = "flex";
  }
  renderPngGalleryGrid();
}

function closePngGalleryModal() {
  ["pngModal", "pngGalleryModal", "galleryModal"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = "none";
  });
}

function filterPngGallery(filter, btn) {
  currentGalleryFilter = filter;
  document.querySelectorAll(".gallery-tabs .tab-btn").forEach(b => b.classList.remove("active"));
  if (btn) btn.classList.add("active");
  renderPngGalleryGrid();
}

function renderPngGalleryGrid() {
  const container = document.getElementById("pngGridContainer");
  if (!container) return;
  const allPngs = generatedPngs[selectedExpId] || [];

  const filtered = allPngs.filter(item => {
    if (currentGalleryFilter === "ALL") return true;
    if (["BLOCK_5H", "WINDOW_15H", "FINAL_60H"].includes(currentGalleryFilter)) {
      return item.category === currentGalleryFilter;
    }
    return item.factorKey === currentGalleryFilter;
  });

  const titleEl = document.getElementById("pngModalTitle");
  if (titleEl) {
    titleEl.textContent = `PNG Archive [${selectedExpId || "NONE"}] — Showing ${filtered.length} of ${allPngs.length} Saved PNG Graphs`;
  }

  if (filtered.length === 0) {
    container.innerHTML = `<div style="color:#94a3b8; padding:20px;">No PNG graphs generated yet. Press START to record block data.</div>`;
    return;
  }

  container.innerHTML = filtered.map(item => `
    <div style="background:#0f172a; border:1px solid #1e293b; border-radius:6px; padding:10px;">
      <img src="${item.dataUrl}" style="width:100%; border-radius:4px; display:block;" />
      <div style="color:#e2e8f0; font-size:12px; margin:8px 0 4px;">${item.title}</div>
      <a href="${item.dataUrl}" download="${item.filename}" style="color:#38bdf8; font-size:12px; text-decoration:none;">⬇ Download PNG</a>
    </div>
  `).join("");
}

async function downloadAllPngsZip() {
  await rebuildAllPngCharts(false);
  const list = generatedPngs[selectedExpId] || [];
  if (list.length === 0) {
    alert("No PNG graphs available to download yet.");
    return;
  }
  if (typeof JSZip !== "undefined") {
    const zip = new JSZip();
    list.forEach(item => {
      const base64Data = item.dataUrl.split(",")[1];
      zip.folder(item.folder).file(item.filename, base64Data, { base64: true });
    });
    const content = await zip.generateAsync({ type: "blob" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(content);
    a.download = `${selectedExpId}_GRAPES_SPS_85_Charts.zip`;
    a.click();
  } else {
    list.forEach((item, idx) => {
      setTimeout(() => {
        const a = document.createElement("a");
        a.href = item.dataUrl;
        a.download = item.filename;
        a.click();
      }, idx * 250);
    });
  }
}

function exportCsvData() {
  const exp = experimentsCache[selectedExpId];
  if (!exp) {
    alert("No experiment data available to export.");
    return;
  }
  const rows = exp.blocks.length > 0 ? exp.blocks : exp.livePoints;
  if (rows.length === 0) {
    alert("No recorded rows found.");
    return;
  }

  const headers = [
    "exp_id", "timestamp_utc", "elapsed_hours", "block_number",
    "mass_g", "initial_mass_g", "mass_loss_pct",
    "smart_f1_humidity_pct", "smart_f2_temp_c",
    "ctrl_f1_humidity_pct", "ctrl_f2_temp_c"
  ];
  const csvLines = [headers.join(",")];
  rows.forEach(r => {
    csvLines.push([
      r.exp_id,
      r.timestamp_utc || "",
      r.elapsed_hours ?? 0,
      r.block_number ?? 1,
      r.avg_mass_g ?? r.mass_g ?? 0,
      r.initial_mass_g ?? 0,
      r.mass_loss_pct ?? 0,
      r.avg_humidity_pct ?? r.humidity_pct ?? 0,
      r.avg_temp_c ?? r.temp_c ?? 0,
      r.avg_ctrl_humidity_pct ?? r.ctrl_humidity_pct ?? 0,
      r.avg_ctrl_temp_c ?? r.ctrl_temp_c ?? 0
    ].join(","));
  });

  const blob = new Blob([csvLines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${selectedExpId}_dual_box_telemetry.csv`;
  a.click();
}

// ==================== 9. Cloud Settings Modal & Global Aliases ====================
function getCloudModalElement() {
  let modal = document.getElementById("settingsModal") ||
              document.getElementById("cloudModal") ||
              document.getElementById("cloudSettingsModal");

  if (!modal) {
    modal = document.createElement("div");
    modal.id = "settingsModal";
    modal.className = "modal";
    modal.style.cssText = "display:none; position:fixed; inset:0; background:rgba(0,0,0,0.8); align-items:center; justify-content:center; z-index:9999; font-family:Consolas,monospace;";
    modal.innerHTML = `
      <div style="background:#0f172a; border:1px solid #334155; border-radius:8px; padding:20px; width:90%; max-width:460px; color:#f8fafc;">
        <h3 style="margin:0 0 14px; color:#38bdf8;">CLOUD & TELEGRAM SETTINGS</h3>
        <label style="display:block; font-size:12px; color:#94a3b8; margin-bottom:4px;">Firebase Realtime Database URL</label>
        <input id="cfgFirebaseUrl" type="text" style="width:100%; box-sizing:border-box; padding:8px; margin-bottom:12px; background:#020617; color:#fff; border:1px solid #334155; border-radius:4px;" />
        <label style="display:block; font-size:12px; color:#94a3b8; margin-bottom:4px;">Firebase Auth Secret (Optional)</label>
        <input id="cfgFirebaseAuth" type="text" style="width:100%; box-sizing:border-box; padding:8px; margin-bottom:12px; background:#020617; color:#fff; border:1px solid #334155; border-radius:4px;" />
        <label style="display:block; font-size:12px; color:#94a3b8; margin-bottom:4px;">Telegram Bot Token</label>
        <input id="cfgTgToken" type="text" style="width:100%; box-sizing:border-box; padding:8px; margin-bottom:16px; background:#020617; color:#fff; border:1px solid #334155; border-radius:4px;" />
        <div style="display:flex; justify-content:flex-end; gap:10px;">
          <button type="button" onclick="closeSettingsModal()" style="background:#334155; color:#fff; border:none; padding:8px 14px; border-radius:4px; cursor:pointer;">CLOSE</button>
          <button type="button" onclick="saveSettings()" style="background:#16a34a; color:#fff; border:none; padding:8px 16px; border-radius:4px; font-weight:bold; cursor:pointer;">SAVE</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
  }
  return modal;
}

function openSettingsModal() {
  const modal = getCloudModalElement();
  const urlInput = modal.querySelector("#cfgFirebaseUrl, input[type='url'], input[type='text']");
  const authInput = modal.querySelector("#cfgFirebaseAuth");
  const tgInput = modal.querySelector("#cfgTgToken");
  if (urlInput) urlInput.value = appConfig.firebaseUrl;
  if (authInput) authInput.value = appConfig.firebaseAuth;
  if (tgInput) tgInput.value = appConfig.tgToken;
  modal.style.zIndex = "9999";
  modal.style.display = "flex";
}

function closeSettingsModal() {
  ["settingsModal", "cloudModal", "cloudSettingsModal"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = "none";
  });
}

function saveSettings() {
  const modal = getCloudModalElement();
  const urlInput = modal.querySelector("#cfgFirebaseUrl, input[type='url'], input[type='text']");
  const authInput = modal.querySelector("#cfgFirebaseAuth");
  const tgInput = modal.querySelector("#cfgTgToken");
  if (urlInput && urlInput.value.trim()) {
    appConfig.firebaseUrl = urlInput.value.trim();
    localStorage.setItem("grapes_firebase_url", appConfig.firebaseUrl);
  }
  if (authInput) {
    appConfig.firebaseAuth = authInput.value.trim();
    localStorage.setItem("grapes_firebase_auth", appConfig.firebaseAuth);
  }
  if (tgInput && tgInput.value.trim()) {
    appConfig.tgToken = tgInput.value.trim();
    localStorage.setItem("grapes_tg_token", appConfig.tgToken);
  }
  closeSettingsModal();
  syncCloudData();
}

window.openPngModal = window.openGalleryModal = window.openPngGalleryModal = openPngGalleryModal;
window.closePngModal = window.closeGalleryModal = window.closePngGalleryModal = closePngGalleryModal;
window.openCloudModal = window.openCloudSettings = window.openSettingsModal = openSettingsModal;
window.closeCloudModal = window.closeCloudSettings = window.closeSettingsModal = closeSettingsModal;
window.saveCloudModal = window.saveCloudSettings = window.saveSettings = saveSettings;

window.addEventListener("DOMContentLoaded", async () => {
  injectStopwatchAndFourSensorPanels();
  bindUniversalButtonsAndModals();
  updateStopwatchUI();
  startLocalStopwatchTicker();

  await initIndexedDB();
  clearDisconnectedDisplay();
  await syncCloudData();
  setInterval(syncCloudData, 3000);
  requestAnimationFrame(animateMonitorLoop);
});