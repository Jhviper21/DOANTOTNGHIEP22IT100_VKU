const $ = (id) => document.getElementById(id);
let installPrompt = null;
let lastObservedEventId = null;

function localTime(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "medium" });
}

function setDevice(device) {
  const online = Boolean(device?.online);
  $("connection").textContent = device ? (online ? "Đang kết nối" : "Mất kết nối") : "Chưa có dữ liệu";
  $("connection-dot").className = `status-dot ${device ? (online ? "online" : "offline") : "muted"}`;
  $("device-id").textContent = device ? `${device.device_id.startsWith("demo-") ? "MÔ PHỎNG · " : "Thiết bị "}${device.device_id}` : "Chờ ESP32 gửi dữ liệu";
  $("activity").textContent = device?.activity || "—";
  $("activity-time").textContent = device ? `Cập nhật ${localTime(device.recorded_at)}` : "Chưa ghi nhận";
  const battery = device?.battery_percent;
  $("battery").textContent = battery == null ? "—" : Math.round(battery);
  $("battery-meter").style.width = battery == null ? "0%" : `${Math.max(0, Math.min(100, battery))}%`;
  $("heart-rate").textContent = device?.heart_rate == null ? "—" : Math.round(device.heart_rate);
  $("spo2").textContent = device?.spo2 == null ? "—" : Math.round(device.spo2);
}

function renderEvents(events) {
  const body = $("events");
  if (!events.length) {
    body.innerHTML = '<tr><td colspan="4" class="empty">Chưa có sự kiện. Dữ liệu sẽ hiển thị sau khi thiết bị gửi lên.</td></tr>';
    $("last-alert").textContent = "Chưa có";
    $("alert-time").textContent = "Sự kiện sẽ xuất hiện tại đây";
    $("last-alert").closest(".alert-card").classList.remove("has-alert");
    return;
  }
  const latest = events[0];
  if (lastObservedEventId !== null) {
    const newEvents = events.filter((event) => event.id > lastObservedEventId);
    for (const event of newEvents.reverse()) notifyEvent(event);
  }
  lastObservedEventId = Math.max(lastObservedEventId || 0, ...events.map((event) => event.id));
  $("last-alert").textContent = latest.event_type === "SOS" ? "SOS" : "Phát hiện té ngã";
  $("alert-time").textContent = localTime(latest.created_at);
  $("last-alert").closest(".alert-card").classList.add("has-alert");
  body.innerHTML = events.map((event) => {
    const isSos = event.event_type === "SOS";
    const label = isSos ? "SOS" : "TÉ NGÃ";
    return `<tr><td><span class="event-badge ${isSos ? "sos" : ""}">${label}</span></td><td>${escapeHtml(event.device_id)}</td><td>${localTime(event.created_at)}</td><td>${escapeHtml(event.details)}</td></tr>`;
  }).join("");
}

function notifyEvent(event) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  const title = event.event_type === "SOS" ? "FallWatch: SOS khẩn cấp" : "FallWatch: Phát hiện té ngã";
  const notice = new Notification(title, { body: `${event.device_id} · ${localTime(event.created_at)}`, icon: "/static/icon.svg", tag: `fallwatch-${event.id}` });
  notice.onclick = () => { window.focus(); notice.close(); };
}

function renderChart(elementId, readings, field, color, unit) {
  const svg = $(elementId);
  const values = readings.map((entry) => entry[field]).filter((value) => value != null && Number.isFinite(Number(value))).map(Number);
  if (values.length < 2) {
    svg.innerHTML = '<text x="300" y="78" text-anchor="middle" class="chart-empty">Cần ít nhất 2 lần đo</text>';
    return;
  }
  const width = 600, height = 150, pad = 15;
  const min = Math.min(...values), max = Math.max(...values);
  const spread = Math.max(max - min, field === "spo2" ? 2 : 10);
  const low = min - spread * 0.12, high = max + spread * 0.12;
  const points = values.map((value, index) => [
    pad + index * (width - 2 * pad) / Math.max(1, values.length - 1),
    height - pad - (value - low) * (height - 2 * pad) / (high - low),
  ]);
  const line = points.map(([x, y], index) => `${index ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const area = `${line} L${points.at(-1)[0].toFixed(1)},${height} L${points[0][0].toFixed(1)},${height} Z`;
  const [lastX, lastY] = points.at(-1);
  svg.innerHTML = `<path d="${area}" fill="${color}" opacity=".10"></path><path d="${line}" fill="none" stroke="${color}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"></path><circle cx="${lastX}" cy="${lastY}" r="4" fill="${color}"></circle><text x="12" y="13" class="chart-value">${values.at(-1)} ${unit}</text>`;
}

function renderActivity(readings) {
  const container = $("activity-history");
  if (!readings.length) {
    container.innerHTML = '<div class="empty">Chưa nhận dữ liệu telemetry.</div>';
    return;
  }
  container.innerHTML = readings.slice().reverse().slice(0, 8).map((reading) => {
    const fall = reading.fall_detected || reading.activity === "FALL";
    return `<div class="activity-row"><span class="activity-icon ${fall ? "fall" : ""}">${fall ? "!" : "•"}</span><div class="activity-copy"><strong>${fall ? "Phát hiện té ngã" : escapeHtml(reading.activity || "UNKNOWN")}</strong><small>${escapeHtml(reading.device_id)}</small></div><time>${localTime(reading.recorded_at)}</time></div>`;
  }).join("");
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

async function refreshDashboard() {
  try {
    const [deviceResponse, eventsResponse, telemetryResponse] = await Promise.all([
      fetch("/api/v1/devices/latest", { cache: "no-store" }),
      fetch("/api/v1/events?limit=50", { cache: "no-store" }),
      fetch("/api/v1/telemetry?limit=48", { cache: "no-store" }),
    ]);
    if (!deviceResponse.ok || !eventsResponse.ok || !telemetryResponse.ok) throw new Error("API request failed");
    const deviceData = await deviceResponse.json();
    const eventsData = await eventsResponse.json();
    const telemetryData = await telemetryResponse.json();
    setDevice(deviceData.device);
    renderEvents(eventsData.events || []);
    const readings = telemetryData.readings || [];
    renderChart("heart-chart", readings, "heart_rate", "#e04f5f", "bpm");
    renderChart("spo2-chart", readings, "spo2", "#2582c5", "%");
    renderActivity(readings);
    $("updated").textContent = `Cập nhật ${new Date().toLocaleTimeString("vi-VN")}`;
  } catch (_error) {
    $("updated").textContent = "Không kết nối được backend";
  }
}

$("today").textContent = new Date().toLocaleDateString("vi-VN", { weekday: "long", day: "2-digit", month: "long", year: "numeric" });
$("refresh").addEventListener("click", refreshDashboard);
const notificationButton = $("notifications");
if (!("Notification" in window)) {
  notificationButton.hidden = true;
} else if (Notification.permission === "granted") {
  notificationButton.textContent = "Đã bật thông báo";
} else if (Notification.permission === "denied") {
  notificationButton.textContent = "Thông báo bị chặn";
  notificationButton.disabled = true;
}
notificationButton.addEventListener("click", async () => {
  if (!("Notification" in window)) return;
  const permission = await Notification.requestPermission();
  notificationButton.textContent = permission === "granted" ? "Đã bật thông báo" : "Thông báo chưa bật";
  notificationButton.disabled = permission !== "granted";
});
refreshDashboard();
setInterval(refreshDashboard, 5000);

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  installPrompt = event;
  $("install-app").hidden = false;
});

$("install-app").addEventListener("click", async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  $("install-app").hidden = true;
});

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
}
