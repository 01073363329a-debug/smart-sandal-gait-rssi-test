const LEFT = "#3b82f6";
const RIGHT = "#f59e0b";

function lineDataset(label, color, yAxisID = "y") {
  return {
    label,
    borderColor: color,
    backgroundColor: color,
    data: [],
    spanGaps: false,
    pointRadius: 0,
    borderWidth: 2,
    yAxisID,
  };
}

function createCharts() {
  const rssi = new Chart(document.getElementById("rssi-chart"), {
    type: "line",
    data: {
      datasets: [
        lineDataset("왼발 median", LEFT),
        lineDataset("오른발 median", RIGHT),
        { ...lineDataset("왼발 raw", LEFT), borderDash: [4, 4], hidden: true, borderWidth: 1 },
        { ...lineDataset("오른발 raw", RIGHT), borderDash: [4, 4], hidden: true, borderWidth: 1 },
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
        lineDataset("왼발 packets/s", LEFT),
        lineDataset("오른발 packets/s", RIGHT),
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
        ticks: { color: "#9aa8bc" },
        grid: { color: "#2b3648" },
        title: { display: true, text: "초", color: "#9aa8bc" },
      },
      y: {
        min,
        max,
        ticks: { color: "#9aa8bc" },
        grid: { color: "#2b3648" },
        title: { display: true, text: unit, color: "#9aa8bc" },
      },
    },
    plugins: {
      legend: { labels: { color: "#e8eef7" } },
    },
  };
}

function setYRange(chart, min, max) {
  chart.options.scales.y.min = min;
  chart.options.scales.y.max = max;
  chart.update("none");
}

function pushPoint(dataset, x, y) {
  dataset.data.push({ x, y });
  const cutoff = x - 30;
  dataset.data = dataset.data.filter((point) => point.x >= cutoff);
}

window.createCharts = createCharts;
window.setYRange = setYRange;
window.pushPoint = pushPoint;
