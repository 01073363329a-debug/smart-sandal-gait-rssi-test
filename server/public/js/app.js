const state = {
  startedAt: Date.now(),
  sessionStartedAt: null,
  originMs: Date.now(),
};

const charts = window.createCharts ? window.createCharts() : null;

function $(id) {
  return document.getElementById(id);
}

function meta() {
  const data = Object.fromEntries(new FormData($("meta-form")).entries());
  return data;
}

function setText(id, value) {
  $(id).textContent = value;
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
    const message = JSON.parse(event.data);
    onMessage(message);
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
    $("alerts").innerHTML = `<div class="warn">사전점검: ${message.payload.overall_verdict} · ${(message.payload.notes || []).join(" / ")}</div>`;
    return;
  }
  if (message.message_type === "session_started") {
    state.sessionStartedAt = Date.now();
    $("alerts").innerHTML = `<div class="warn">세션 시작: ${message.payload.session_id}</div>`;
    return;
  }
  if (message.message_type === "error") {
    $("alerts").innerHTML = `<div class="warn">${message.payload?.detail || message.detail || "오류"}</div>`;
    return;
  }
  if (message.message_type === "clear_display") {
    clearCharts();
  }
}

function onBatch(batch, offsetMs) {
  const left = batch.beacons.left;
  const right = batch.beacons.right;
  paintCard("left", left, batch.quality?.samples_per_sec?.left);
  paintCard("right", right, batch.quality?.samples_per_sec?.right);
  const t = (Date.now() - state.originMs) / 1000;
  if (charts) {
    window.pushPoint(charts.rssi.data.datasets[0], t, left.aggregate.missing ? null : left.aggregate.median_rssi);
    window.pushPoint(charts.rssi.data.datasets[1], t, right.aggregate.missing ? null : right.aggregate.median_rssi);
    window.pushPoint(charts.rssi.data.datasets[2], t, left.aggregate.missing ? null : left.aggregate.latest_rssi);
    window.pushPoint(charts.rssi.data.datasets[3], t, right.aggregate.missing ? null : right.aggregate.latest_rssi);
    const diff = left.aggregate.missing || right.aggregate.missing
      ? null
      : Number(left.aggregate.median_rssi) - Number(right.aggregate.median_rssi);
    window.pushPoint(charts.diff.data.datasets[0], t, diff);
    const leftRate = left.aggregate.missing ? 0 : (left.aggregate.sample_count || 0) / 0.5;
    const rightRate = right.aggregate.missing ? 0 : (right.aggregate.sample_count || 0) / 0.5;
    window.pushPoint(charts.quality.data.datasets[0], t, leftRate);
    window.pushPoint(charts.quality.data.datasets[1], t, rightRate);
    window.setTimeWindow(charts.rssi, t);
    window.setTimeWindow(charts.diff, t);
    window.setTimeWindow(charts.quality, t);
    charts.rssi.update("none");
    charts.diff.update("none");
    charts.quality.update("none");
  }
  const row = `<tr>
    <td>${batch.sequence}</td>
    <td>${batch.window_id}</td>
    <td>${fmt(left.aggregate.median_rssi, left.aggregate.missing)}</td>
    <td>${left.aggregate.sample_count}</td>
    <td>${fmt(right.aggregate.median_rssi, right.aggregate.missing)}</td>
    <td>${right.aggregate.sample_count}</td>
    <td>${batch.sent_at_utc}</td>
  </tr>`;
  $("batch-body").insertAdjacentHTML("afterbegin", row);
  while ($("batch-body").rows.length > 20) {
    $("batch-body").deleteRow(-1);
  }
  renderQuality(batch, offsetMs);
}

function paintCard(foot, beacon, rate) {
  const missing = beacon.aggregate.missing;
  setText(`${foot}-median`, missing ? "missing" : `${beacon.aggregate.median_rssi} dBm`);
  setText(`${foot}-raw`, missing ? "missing" : `${beacon.aggregate.latest_rssi} dBm`);
  setText(`${foot}-count`, String(beacon.aggregate.sample_count));
  setText(`${foot}-missing`, missing ? "true" : "false");
  setText(`${foot}-rate`, rate === undefined ? `${(beacon.aggregate.sample_count / 0.5).toFixed(1)}` : String(rate));
  $(`${foot}-missing`).className = missing ? "missing" : "";
}

function fmt(value, missing) {
  return missing ? "missing" : value;
}

function renderFullStatus(status) {
  window.latestStatus = status;
  renderStatus(status);
  $("diagnostics").textContent = JSON.stringify(status, null, 2);
}

function renderStatus(status) {
  const current = window.latestStatus || {};
  const pi = status.pi_connected ?? current.pi_connected;
  const elapsed = state.sessionStartedAt ? Math.floor((Date.now() - state.sessionStartedAt) / 1000) : 0;
  $("status-pills").innerHTML = [
    pill("서버", "연결됨", true),
    pill("Raspberry Pi", pi ? "연결됨" : "끊김", pi),
    pill("브라우저 WS", (status.browser || "connected") === "connected" ? "연결됨" : "끊김", (status.browser || "connected") === "connected"),
    pill("세션", current.active_session_id || "없음", Boolean(current.active_session_id)),
    pill("경과", `${elapsed}s`, true),
    pill("마지막 수신", current.last_batch_at_utc || "-", Boolean(current.last_batch_at_utc)),
    pill("시간차", current.clock_offset_ms == null ? "-" : `${current.clock_offset_ms}ms`, Math.abs(current.clock_offset_ms || 0) < 2000),
  ].join("");
}

function pill(label, value, ok) {
  return `<span class="pill ${ok ? "ok" : "bad"}">${label}: ${value}</span>`;
}

function renderQuality(batch, offsetMs) {
  const q = batch.quality || {};
  $("quality-grid").innerHTML = `
    <div>왼발 samples/s<br><b>${q.samples_per_sec?.left ?? "-"}</b></div>
    <div>오른발 samples/s<br><b>${q.samples_per_sec?.right ?? "-"}</b></div>
    <div>무수신 구간<br><b>L ${q.missing_windows?.left ?? 0} / R ${q.missing_windows?.right ?? 0}</b></div>
    <div>재접속<br><b>${batch.pi_status?.reconnect_count ?? 0}</b></div>
    <div>대기열<br><b>${batch.pi_status?.pending_queue_depth ?? 0}</b></div>
    <div>시간차<br><b>${offsetMs ?? "-"} ms</b></div>
    <div>사전점검<br><b>${q.precheck_status ?? "not_run"}</b></div>
    <div>스캔<br><b>${batch.pi_status?.scan_active ? "active" : "stopped"}</b></div>
  `;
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
  if (!charts) {
    return;
  }
  state.originMs = Date.now();
  for (const chart of Object.values(charts)) {
    for (const dataset of chart.data.datasets) {
      dataset.data = [];
    }
    window.setTimeWindow(chart, 30);
    chart.update("none");
  }
  $("batch-body").innerHTML = "";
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

setInterval(() => renderStatus(window.latestStatus || {}), 1000);
connect();
