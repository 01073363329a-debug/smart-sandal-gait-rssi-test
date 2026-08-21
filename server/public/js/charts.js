const LEFT = "#3b82f6";
const RIGHT = "#f59e0b";
const CHART_FONT = "'Segoe UI', 'Malgun Gothic', sans-serif";

function lineDataset(label, color) {
  return {
    label,
    borderColor: color,
    backgroundColor: color,
    data: [],
    spanGaps: false,
    pointRadius: 2,
    pointHoverRadius: 4,
    borderWidth: 2,
    parsing: false,
  };
}

function createCharts() {
  if (typeof Chart !== "undefined") {
    Chart.defaults.font.family = CHART_FONT;
    Chart.defaults.color = "#e8eef7";
  }
  const rssi = new Chart(document.getElementById("rssi-chart"), {
    type: "line",
    data: {
      datasets: [
        lineDataset("왼발", LEFT),
        lineDataset("오른발", RIGHT),
        { ...lineDataset("왼발 raw", LEFT), showLine: false, hidden: true, borderWidth: 0, pointRadius: 2 },
        { ...lineDataset("오른발 raw", RIGHT), showLine: false, hidden: true, borderWidth: 0, pointRadius: 2 },
      ],
    },
    options: chartOptions(-100, -30, "dBm"),
  });
  const diff = new Chart(document.getElementById("diff-chart"), {
    type: "line",
    data: { datasets: [lineDataset("왼발 - 오른발", "#a78bfa")] },
    options: chartOptions(-20, 20, "dB"),
  });
  const quality = new Chart(document.getElementById("quality-chart"), {
    type: "line",
    data: {
      datasets: [
        lineDataset("왼발", LEFT),
        lineDataset("오른발", RIGHT),
      ],
    },
    options: chartOptions(0, 20, "pkt/s"),
  });
  return { rssi, diff, quality };
}

function chartOptions(min, max, unit) {
  return {
    animation: false,
    responsive: true,
    maintainAspectRatio: false,
    scales: {
      x: {
        type: "linear",
        min: 0,
        max: 30,
        ticks: { color: "#9aa8bc", font: { family: CHART_FONT } },
        grid: { color: "#2b3648" },
        title: { display: true, text: "최근 30초", color: "#9aa8bc", font: { family: CHART_FONT } },
      },
      y: {
        min,
        max,
        ticks: { color: "#9aa8bc", font: { family: CHART_FONT } },
        grid: { color: "#2b3648" },
        title: { display: true, text: unit, color: "#9aa8bc", font: { family: CHART_FONT } },
      },
    },
    plugins: {
      legend: {
        display: true,
        labels: {
          color: "#e8eef7",
          font: { family: CHART_FONT, size: 13 },
          filter: (item) => !String(item.text || "").includes("raw"),
        },
      },
    },
  };
}

function setYRange(chart, min, max) {
  chart.options.scales.y.min = min;
  chart.options.scales.y.max = max;
  chart.update("none");
}

function pushPoint(dataset, x, y) {
  if (!Number.isFinite(x)) {
    return;
  }
  dataset.data.push({ x, y: y === null || y === undefined ? null : y });
  dataset.data.sort((left, right) => left.x - right.x);
  const latest = dataset.data.at(-1)?.x ?? x;
  const cutoff = latest - 30;
  dataset.data = dataset.data.filter((point) => point.x >= cutoff);
}

function setTimeWindow(chart, latestX) {
  const end = Number.isFinite(latestX) ? latestX : 30;
  chart.options.scales.x.min = Math.max(0, end - 30);
  chart.options.scales.x.max = Math.max(30, end);
}

window.createCharts = createCharts;
window.setYRange = setYRange;
window.pushPoint = pushPoint;
window.setTimeWindow = setTimeWindow;
