const state = {
  sessionStartedAt: null,
  collectionOriginMs: null,
  latestCollectionX: 0,
};

const charts = window.createCharts ? window.createCharts() : null;

function $(id) {
  return document.getElementById(id);
}

function meta() {
  return Object.fromEntries(new FormData($("meta-form")).entries());
}

function setText(id, value) {
  $(id).textContent = String(value);
}

function showAlert(text) {
  const alert = document.createElement("div");
  alert.className = "warn";
  alert.textContent = String(text);
  $("alerts").replaceChildren(alert);
}

function connect() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${proto}://${location.host}/ws/browser`);
  ws.onopen = () => renderStatus({ browser: "connected" });
  ws.onclose = () => {
    renderStatus({ browser: "disconnected" });
    setTimeout(connect, 1500);
  };
  ws.onmessage = (event) => {
    try {
      onMessage(JSON.parse(event.data));
    } catch {
      showAlert("서버에서 올바르지 않은 메시지를 받았습니다.");
    }
  };
  window.serverSocket = ws;
}

function onMessage(message) {
  if (message.message_type === "server_status") {
    renderFullStatus(message.payload);
    return;
  }
  if (message.message_type === "batch") {
    onBatch(message.payload, message.clock_offset_ms);
    return;
  }
  if (message.message_type === "precheck_result") {
    showAlert(`사전점검: ${message.payload.overall_verdict} · ${(message.payload.notes || []).join(" / ")}`);
    return;
  }
  if (message.message_type === "session_started") {
    state.sessionStartedAt = Date.parse(message.payload.started_at_utc) || Date.now();
    resetCollectionTimeline();
    clearCharts();
    showAlert(`세션 시작: ${message.payload.session_id}`);
    return;
  }
  if (message.message_type === "error") {
    showAlert(message.payload?.detail || message.detail || "오류");
    return;
  }
  if (message.message_type === "clear_display") {
    clearCharts();
  }
}

function resetCollectionTimeline() {
  state.collectionOriginMs = null;
  state.latestCollectionX = 0;
}

function collectionTimeSeconds(isoTimestamp, fallbackOriginIso) {
  const timestamp = Date.parse(isoTimestamp);
  if (!Number.isFinite(timestamp)) {
    return null;
  }
  if (state.collectionOriginMs === null) {
    const fallback = Date.parse(fallbackOriginIso);
    state.collectionOriginMs = Number.isFinite(fallback) ? fallback : timestamp;
  }
  return (timestamp - state.collectionOriginMs) / 1000;
}

function onBatch(batch, offsetMs) {
  const left = batch.beacons.left;
  const right = batch.beacons.right;
  paintCard("left", left, batch.quality?.samples_per_sec?.left);
  paintCard("right", right, batch.quality?.samples_per_sec?.right);

  const t = collectionTimeSeconds(batch.window_ended_at_utc, batch.window_started_at_utc);
  if (charts && t !== null) {
    state.latestCollectionX = Math.max(state.latestCollectionX, t);
    window.pushPoint(charts.rssi.data.datasets[0], t, left.aggregate.missing ? null : left.aggregate.median_rssi);
    window.pushPoint(charts.rssi.data.datasets[1], t, right.aggregate.missing ? null : right.aggregate.median_rssi);
    pushRawSamples(charts.rssi.data.datasets[2], left.samples, batch.window_started_at_utc);
    pushRawSamples(charts.rssi.data.datasets[3], right.samples, batch.window_started_at_utc);
    const diff = left.aggregate.missing || right.aggregate.missing
      ? null
      : Number(left.aggregate.median_rssi) - Number(right.aggregate.median_rssi);
    window.pushPoint(charts.diff.data.datasets[0], t, diff);
    const durationSeconds = Math.max(
      0.001,
      (Date.parse(batch.window_ended_at_utc) - Date.parse(batch.window_started_at_utc)) / 1000,
    );
    const leftRate = batch.quality?.samples_per_sec?.left ?? left.aggregate.sample_count / durationSeconds;
    const rightRate = batch.quality?.samples_per_sec?.right ?? right.aggregate.sample_count / durationSeconds;
    window.pushPoint(charts.quality.data.datasets[0], t, leftRate);
    window.pushPoint(charts.quality.data.datasets[1], t, rightRate);
    window.setTimeWindow(charts.rssi, state.latestCollectionX);
    window.setTimeWindow(charts.diff, state.latestCollectionX);
    window.setTimeWindow(charts.quality, state.latestCollectionX);
    charts.rssi.update("none");
    charts.diff.update("none");
    charts.quality.update("none");
  }
  prependBatchRow(batch, left, right);
  renderQuality(batch, offsetMs);
}

function pushRawSamples(dataset, samples, fallbackOriginIso) {
  for (const sample of samples || []) {
    const x = collectionTimeSeconds(sample.received_at_utc, fallbackOriginIso);
    if (x !== null) {
      window.pushPoint(dataset, x, sample.rssi);
      state.latestCollectionX = Math.max(state.latestCollectionX, x);
    }
  }
}

function prependBatchRow(batch, left, right) {
  const values = [
    batch.sequence,
    batch.window_id,
    fmt(left.aggregate.median_rssi, left.aggregate.missing),
    left.aggregate.sample_count,
    fmt(right.aggregate.median_rssi, right.aggregate.missing),
    right.aggregate.sample_count,
    batch.sent_at_utc,
  ];
  const row = document.createElement("tr");
  for (const value of values) {
    const cell = document.createElement("td");
    cell.textContent = String(value);
    row.appendChild(cell);
  }
  $("batch-body").prepend(row);
  while ($("batch-body").rows.length > 20) {
    $("batch-body").deleteRow(-1);
  }
}

function paintCard(foot, beacon, rate) {
  const missing = beacon.aggregate.missing;
  setText(`${foot}-median`, missing ? "missing" : `${beacon.aggregate.median_rssi} dBm`);
  setText(`${foot}-raw`, missing ? "missing" : `${beacon.aggregate.latest_rssi} dBm`);
  setText(`${foot}-count`, beacon.aggregate.sample_count);
  setText(`${foot}-missing`, missing);
  setText(`${foot}-rate`, rate === undefined ? "-" : rate);
  $(`${foot}-missing`).className = missing ? "missing" : "";
}

function fmt(value, missing) {
  return missing ? "missing" : value;
}

function renderFullStatus(status) {
  window.latestStatus = { ...(window.latestStatus || {}), ...status };
  renderStatus(status);
  $("diagnostics").textContent = JSON.stringify(window.latestStatus, null, 2);
  const canControl = window.latestStatus.browser_control_allowed !== false;
  for (const id of ["btn-precheck", "btn-start", "btn-stop", "btn-clear"]) {
    $(id).disabled = !canControl;
  }
  if (!canControl) {
    showAlert("원격 브라우저는 읽기 전용입니다. 시험 제어는 서버 노트북에서 실행하세요.");
  }
}

function renderStatus(status) {
  const current = { ...(window.latestStatus || {}), ...status };
  const pi = current.pi_connected;
  const elapsed = state.sessionStartedAt ? Math.floor((Date.now() - state.sessionStartedAt) / 1000) : 0;
  const values = [
    ["서버", "연결됨", true],
    ["Raspberry Pi", pi ? "연결됨" : "끊김", pi],
    ["브라우저 WS", current.browser === "disconnected" ? "끊김" : "연결됨", current.browser !== "disconnected"],
    ["세션", current.active_session_id || "없음", Boolean(current.active_session_id)],
    ["경과", `${elapsed}s`, true],
    ["마지막 수신", current.last_batch_at_utc || "-", Boolean(current.last_batch_at_utc)],
    ["시간차", current.clock_offset_ms == null ? "-" : `${current.clock_offset_ms}ms`, Math.abs(current.clock_offset_ms || 0) < 2000],
  ];
  const container = $("status-pills");
  container.replaceChildren();
  for (const [label, value, ok] of values) {
    const pill = document.createElement("span");
    pill.className = `pill ${ok ? "ok" : "bad"}`;
    pill.textContent = `${label}: ${value}`;
    container.appendChild(pill);
  }
}

function renderQuality(batch, offsetMs) {
  const q = batch.quality || {};
  const values = [
    ["왼발 packets/s", q.samples_per_sec?.left ?? "-"],
    ["오른발 packets/s", q.samples_per_sec?.right ?? "-"],
    ["무수신 구간", `L ${q.missing_windows?.left ?? 0} / R ${q.missing_windows?.right ?? 0}`],
    ["재접속", batch.pi_status?.reconnect_count ?? 0],
    ["대기열", batch.pi_status?.pending_queue_depth ?? 0],
    ["시간차", `${offsetMs ?? "-"} ms`],
    ["사전점검", q.precheck_status ?? "not_run"],
    ["스캔", batch.pi_status?.scan_active ? "active" : "stopped"],
  ];
  const grid = $("quality-grid");
  grid.replaceChildren();
  for (const [label, value] of values) {
    const item = document.createElement("div");
    const title = document.createTextNode(`${label} `);
    const bold = document.createElement("b");
    bold.textContent = String(value);
    item.append(title, document.createElement("br"), bold);
    grid.appendChild(item);
  }
}

function send(payload) {
  if (window.serverSocket?.readyState === 1) {
    window.serverSocket.send(JSON.stringify(payload));
  }
}

function beep() {
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.value = 880;
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start();
  gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.4);
  osc.stop(ctx.currentTime + 0.4);
}

async function countdown() {
  const el = $("countdown");
  el.classList.remove("hidden");
  for (const value of [3, 2, 1]) {
    el.textContent = String(value);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  el.textContent = "시작";
  beep();
  await new Promise((resolve) => setTimeout(resolve, 600));
  el.classList.add("hidden");
}

function clearCharts() {
  if (charts) {
    for (const chart of Object.values(charts)) {
      for (const dataset of chart.data.datasets) {
        dataset.data = [];
      }
      window.setTimeWindow(chart, 30);
      chart.update("none");
    }
  }
  $("batch-body").replaceChildren();
}

$("btn-precheck").onclick = () => send({ message_type: "control", command: "start_precheck" });
$("btn-start").onclick = () => send({ message_type: "control", command: "start_session", metadata: meta() });
$("btn-stop").onclick = () => send({ message_type: "control", command: "stop_session" });
$("btn-clear").onclick = () => {
  send({ message_type: "control", command: "clear_display" });
  clearCharts();
};
$("btn-countdown").onclick = countdown;
$("show-raw").onchange = (event) => {
  if (!charts) return;
  charts.rssi.data.datasets[2].hidden = !event.target.checked;
  charts.rssi.data.datasets[3].hidden = !event.target.checked;
  charts.rssi.update("none");
};
$("apply-axis").onclick = () => {
  const min = Number($("ymin").value);
  const max = Number($("ymax").value);
  window.setYRange(charts.rssi, min, max);
};

window.dashboardTestHelpers = { collectionTimeSeconds, resetCollectionTimeline };
setInterval(() => renderStatus(window.latestStatus || {}), 1000);
connect();
