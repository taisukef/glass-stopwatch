import { SaberaClient } from "https://code4fukui.github.io/webglass-sdk/sabera.js";

const LONG_PRESS_MS = 600;
const TEXT_SCREEN = 0x47;
const HOME_SCREEN = 0x32;

const $ = (selector) => document.querySelector(selector);
const dial = $("#dial");
const stateLabel = $("#stateLabel");
const mainTime = $("#mainTime");
const subTime = $("#subTime");
const lapPreview = $("#lapPreview");
const lapList = $("#lapList");
const lapCount = $("#lapCount");
const syncMessage = $("#syncMessage");
const connectButton = $("#connectButton");
const connectionLabel = $("#connectionLabel");
const clock = $("#clock");

document.documentElement.style.setProperty("--long-ms", `${LONG_PRESS_MS}ms`);

// ---- Stopwatch state ----------------------------------------------------

const watch = {
  state: "ready", // ready | running | paused
  startedAt: 0, // performance.now() when the current run started
  accumulated: 0, // ms collected before the current run
  laps: [], // total elapsed ms at each lap
};

const elapsed = () =>
  watch.accumulated + (watch.state === "running" ? performance.now() - watch.startedAt : 0);

function split(ms) {
  const total = Math.floor(ms);
  return {
    h: Math.floor(total / 3600000),
    m: Math.floor(total / 60000) % 60,
    s: Math.floor(total / 1000) % 60,
    cs: Math.floor(total / 10) % 100,
  };
}

const pad = (n) => String(n).padStart(2, "0");

/** "MM:SS" or "H:MM:SS" (coarse, for the glass while running). */
function formatCoarse(ms) {
  const { h, m, s } = split(ms);
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** "MM:SS.cc" or "H:MM:SS.cc". */
function formatFine(ms) {
  return `${formatCoarse(ms)}.${pad(split(ms).cs)}`;
}

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

/** "yyyy/mm/dd 曜 hh:mm" in 24-hour time. */
function formatClock(date = new Date()) {
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())}` +
    ` ${WEEKDAYS[date.getDay()]} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function lapSplit(index) {
  return watch.laps[index] - (index > 0 ? watch.laps[index - 1] : 0);
}

// ---- Actions (shared by glass gestures and on-screen input) ---------------

function tap() {
  if (watch.state === "running") {
    watch.accumulated = elapsed();
    watch.state = "paused";
    setMessage("ストップ ― 長押しでリセット");
  } else {
    watch.startedAt = performance.now();
    watch.state = "running";
    setMessage(watch.accumulated ? "再開しました" : "スタート ― 長押しでラップ");
  }
  flash();
  render();
  syncGlass({ force: true });
}

function longPress() {
  if (watch.state === "running") {
    watch.laps.push(elapsed());
    const i = watch.laps.length - 1;
    setMessage(`ラップ ${i + 1}: ${formatFine(lapSplit(i))}`);
    renderLaps();
  } else if (watch.state === "paused") {
    watch.state = "ready";
    watch.accumulated = 0;
    watch.laps = [];
    setMessage("リセットしました");
    renderLaps();
  } else {
    setMessage("タップでスタート");
    return;
  }
  flash();
  render();
  syncGlass({ force: true });
}

// ---- Rendering -----------------------------------------------------------

function render() {
  const now = formatClock();
  if (clock.textContent !== now) clock.textContent = now;
  const ms = elapsed();
  const { cs } = split(ms);
  mainTime.textContent = formatCoarse(ms);
  subTime.textContent = `.${pad(cs)}`;
  stateLabel.textContent = { ready: "READY", running: "RUNNING", paused: "STOPPED" }[watch.state];
  document.body.classList.toggle("running", watch.state === "running");
  document.body.classList.toggle("paused", watch.state === "paused");

  if (watch.laps.length) {
    const lastLap = watch.laps.length - 1;
    const current = ms - watch.laps[lastLap];
    lapPreview.textContent = watch.state === "ready" ? "\u00a0" : `LAP ${watch.laps.length + 1}  ${formatFine(current)}`;
  } else {
    lapPreview.textContent = "\u00a0";
  }
}

function renderLaps() {
  lapList.replaceChildren();
  lapCount.textContent = `${watch.laps.length} LAP${watch.laps.length === 1 ? "" : "S"}`;
  if (!watch.laps.length) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = "計測中に長押しするとラップを記録します";
    lapList.append(empty);
    return;
  }
  for (let i = watch.laps.length - 1; i >= 0; i--) {
    const li = document.createElement("li");
    const no = Object.assign(document.createElement("span"), { className: "lap-no", textContent: `#${i + 1}` });
    const sp = Object.assign(document.createElement("span"), { className: "lap-split", textContent: formatFine(lapSplit(i)) });
    const tot = Object.assign(document.createElement("span"), { className: "lap-total", textContent: formatFine(watch.laps[i]) });
    li.append(no, sp, tot);
    lapList.append(li);
  }
}

function tick() {
  render();
  requestAnimationFrame(tick);
}

function setMessage(text) {
  syncMessage.textContent = text;
}

function flash() {
  document.body.classList.remove("flash");
  void document.body.offsetWidth; // restart animation
  document.body.classList.add("flash");
}

// ---- Glass output --------------------------------------------------------

let sabera = null;
let isConnected = false;
let lastSentText = "";
let pendingText = null;
let sending = false;

function glassText() {
  const ms = elapsed();
  const n = watch.laps.length;
  const lines = [formatClock()];
  if (watch.state === "ready") {
    lines.push("00:00.00", "TAP: START");
    return lines.join("\n");
  }
  if (watch.state === "running") {
    lines.push(`> ${formatCoarse(ms)}`);
    if (n) lines.push(`LAP${n} ${formatFine(lapSplit(n - 1))}`);
    lines.push("LONG: LAP");
    return lines.join("\n");
  }
  lines.push(`|| ${formatFine(ms)}`);
  if (n) lines.push(`${n} LAPS`);
  lines.push("TAP:GO LONG:RESET");
  return lines.join("\n");
}

/**
 * Send the current display to the glass. It only sends when the text changes:
 * once per second while running, once per minute (the clock) otherwise.
 * If a send is in flight, only the newest text is kept so BLE writes never
 * pile up.
 */
async function syncGlass({ force = false } = {}) {
  if (!isConnected) return;
  const text = glassText();
  if (!force && text === lastSentText) return;
  lastSentText = text;
  pendingText = { text, showScreen: force };
  if (sending) return;
  sending = true;
  try {
    while (pendingText) {
      const job = pendingText;
      pendingText = null;
      if (job.showScreen) await sabera.showScreen(TEXT_SCREEN);
      await sabera.sendText(job.text);
    }
  } catch (error) {
    console.error(error);
    setMessage("グラスへの送信に失敗しました");
  } finally {
    sending = false;
  }
}

function handleGesture({ name }) {
  if (name === "tap") tap();
  else if (name === "longPress") longPress();
}

function setConnectedUI(connected) {
  isConnected = connected;
  document.body.classList.toggle("connected", connected);
  connectionLabel.textContent = connected ? "接続済み（切断）" : "グラスに接続";
}

async function toggleConnection() {
  if (isConnected) {
    try { await sabera.showScreen(HOME_SCREEN); } catch { /* ignore */ }
    await sabera.disconnect();
    return;
  }
  try {
    connectButton.disabled = true;
    connectionLabel.textContent = "接続中…";
    sabera = new SaberaClient();
    sabera.onGesture(handleGesture);
    sabera.addEventListener("disconnected", () => {
      setConnectedUI(false);
      setMessage("グラスとの接続が切れました");
    });
    sabera.addEventListener("warning", () => setMessage("ジェスチャー通知を受信できません"));
    await sabera.connect();
    setConnectedUI(true);
    setMessage("ツルをタップでスタート / ストップ、長押しでラップ / リセット");
    await syncGlass({ force: true });
  } catch (error) {
    console.error(error);
    sabera = null;
    setConnectedUI(false);
    setMessage("bluetooth" in navigator
      ? "接続できませんでした"
      : "このブラウザはWeb Bluetoothに対応していません");
  } finally {
    connectButton.disabled = false;
  }
}

// ---- On-screen input: tap / long press on the dial (pointer + keyboard) ---

let pressTimer = null;
let pressFired = false;

function pressStart() {
  if (pressTimer) return;
  pressFired = false;
  dial.classList.add("pressing");
  pressTimer = setTimeout(() => {
    pressFired = true;
    pressTimer = null;
    dial.classList.remove("pressing");
    longPress();
  }, LONG_PRESS_MS);
}

function pressEnd(cancel = false) {
  dial.classList.remove("pressing");
  if (pressTimer) {
    clearTimeout(pressTimer);
    pressTimer = null;
    if (!cancel && !pressFired) tap();
  }
}

dial.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  dial.setPointerCapture(e.pointerId);
  pressStart();
});
dial.addEventListener("pointerup", () => pressEnd());
dial.addEventListener("pointercancel", () => pressEnd(true));
dial.addEventListener("contextmenu", (e) => e.preventDefault());
dial.addEventListener("click", (e) => e.preventDefault());

const isPressKey = (e) => e.key === " " || e.key === "Enter";
document.addEventListener("keydown", (e) => {
  if (!isPressKey(e) || e.target === connectButton) return;
  e.preventDefault();
  if (!e.repeat) pressStart();
});
document.addEventListener("keyup", (e) => {
  if (!isPressKey(e) || e.target === connectButton) return;
  e.preventDefault();
  pressEnd();
});

connectButton.addEventListener("click", toggleConnection);

renderLaps();
render();
requestAnimationFrame(tick);
// The glass is kept up to date by a timer, not requestAnimationFrame, so the
// clock and the time keep updating while the browser tab is in the background.
setInterval(() => syncGlass(), 250);
