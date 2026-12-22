import { memo, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { io } from "socket.io-client";
import { api } from "./api";
import { buildChartSegments } from "./chart-data";
import { aiModelStatus, alertConfidence, createRequestGuard, imuSignalStatus, isSimulationData, loadDashboardData, notificationContent } from "./dashboard-data";
import { pwaInstallGuidance } from "./pwa-install";
import type { ActivityCount, ActivityRecord, Alert, DailyAlertCount, Device, FallEvent, ImuSample, StatisticsOverview, Telemetry, TelemetryCursor, TinyMlMetricSummary, TinyMlTrainingReport, User, UserRole } from "./types";

const activityNames: Record<string, string> = {
  STANDING: "Standing",
  WALKING: "Walking",
  SITTING: "Sitting",
  LYING: "Lying",
  FALL: "Fall detected",
  UNKNOWN: "Unknown",
};

const liveAxes: Array<{ key: "ax" | "ay" | "az" | "gx" | "gy" | "gz"; unit: string }> = [
  { key: "ax", unit: "m/s²" }, { key: "ay", unit: "m/s²" }, { key: "az", unit: "m/s²" },
  { key: "gx", unit: "°/s" }, { key: "gy", unit: "°/s" }, { key: "gz", unit: "°/s" },
];
const IMU_SAMPLE_BUFFER_LIMIT = 100;
const IMU_UI_UPDATE_INTERVAL_MS = 250;

function selectMotionSeries(readings: Telemetry[]) {
  const recent = readings.slice(-48);
  return {
    ax: recent.map((reading) => reading.ax ?? null),
    ay: recent.map((reading) => reading.ay ?? null),
    az: recent.map((reading) => reading.az ?? null),
  };
}

function formatAxisValue(value: number | null | undefined) {
  return typeof value === "number" && Number.isFinite(value) ? value.toFixed(2) : "—";
}

const navItems = [
  ["overview", "Overview", "⌂"], ["live", "Live monitoring", "◉"],
  ["ai", "AI model", "✳"], ["alerts", "Alerts", "!"],
  ["activity", "Activity", "⌁"], ["history", "Sensor history", "◷"],
  ["statistics", "Statistics", "▥"], ["devices", "Devices", "▣"],
  ["users", "Users", "♙"], ["settings", "Settings", "⚙"],
];

function formatTime(value?: string | null) {
  if (!value) return "Not recorded";
  return new Date(value).toLocaleString("en-US", { dateStyle: "short", timeStyle: "short" });
}

function formatPercent(value?: number | null) {
  return value == null || !Number.isFinite(value) ? "—" : `${(value * 100).toFixed(1)}%`;
}

function formatModelBytes(value?: number | null) {
  return value == null || !Number.isFinite(value) ? "—" : `${(value / 1024).toFixed(1)} KB`;
}

function missedFalls(metrics?: TinyMlMetricSummary | null) {
  return metrics ? `${metrics.confusion_counts.false_negative}/${metrics.fall.support} FALL missed` : "No metrics yet";
}

function formatClock(value: Date) {
  return value.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
}

function formatDuration(startedAt: string, endedAt: string | null) {
  if (!endedAt) return "In progress";
  const seconds = Math.max(0, Math.floor((new Date(endedAt).getTime() - new Date(startedAt).getTime()) / 1000));
  if (seconds < 60) return `${seconds} sec`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} hr ${minutes % 60} min`;
}

function isIosBrowser() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

function Header({ online, simulation, mqtt, updated, devices, selectedDeviceId, onSelectDevice, onRefresh, installPrompt, iosInstall, onInstall, onLogout }: { online: boolean; simulation: boolean; mqtt: boolean; updated: Date | null; devices: Device[]; selectedDeviceId: string; onSelectDevice: (deviceId: string) => void; onRefresh: () => void; installPrompt: BeforeInstallPromptEvent | null; iosInstall: boolean; onInstall: () => void; onLogout: () => void }) {
  return (
    <header className="topbar">
      <a className="brand" href="#top" aria-label="HealthGuard AI home">
        <span className="brand-mark"><span>H</span></span>
        <span className="brand-name">HealthGuard AI<small>EDGE AI HEALTH &amp; FALL MONITORING</small></span>
      </a>
      <div className="topbar-tools">
        {devices.length > 0 && <select className="device-select" aria-label="Select device" value={selectedDeviceId} onChange={(event) => onSelectDevice(event.target.value)}>{devices.map((device) => <option key={device.device_id} value={device.device_id}>{device.display_name ?? device.device_id}</option>)}</select>}
        <span className={`connection-pill ${online && !simulation ? "is-online" : ""} ${simulation ? "is-simulation" : ""}`}><i />{simulation ? "Simulated data" : online ? "Device active" : "Waiting for device"}</span>
        <span className={`mqtt-pill ${mqtt ? "is-online" : ""}`}>MQTT {mqtt ? "connected" : "disconnected"}</span>
        <button className="icon-button" type="button" onClick={onRefresh} aria-label="Refresh data" title="Refresh">↻</button>
        {(installPrompt || iosInstall) && <button className="install-button" type="button" onClick={onInstall}>{iosInstall ? "Install on iPhone" : "Install app"}</button>}
        <button className="mobile-logout" type="button" onClick={onLogout}>Sign out</button>
        <span className="updated-label">{updated ? `Updated ${formatClock(updated)}` : "Loading…"}</span>
      </div>
    </header>
  );
}

function MetricCard({ icon, label, value, unit, note, tone, noteTone }: { icon: string; label: string; value: string | number; unit?: string; note: string; tone: string; noteTone?: string }) {
  return (
    <article className="metric-card">
      <div className={`metric-icon ${tone}`}>{icon}</div>
      <div className="metric-copy"><span>{label}</span><strong>{value}<small>{unit}</small></strong><p className={noteTone ? `status-note ${noteTone}` : undefined}>{note}</p></div>
    </article>
  );
}

const TrendChart = memo(function TrendChart({ title, unit, values, color, icon }: { title: string; unit: string; values: Array<number | null>; color: string; icon: string }) {
  const points = values.filter((value): value is number => value !== null && Number.isFinite(value));
  if (points.length < 2) {
    return <div className="chart-card"><div className="chart-heading"><span className={`chart-icon ${icon}`}>{icon === "heart" ? "♥" : "◉"}</span><div><strong>{title}</strong><small>{unit}</small></div></div><div className="chart-empty">More device data is needed to render this chart.</div></div>;
  }
  const width = 640, height = 160, pad = 15;
  const segments = buildChartSegments(values, width, height, pad);
  const hasCurrentValue = values.at(-1) !== null && Number.isFinite(values.at(-1));
  return (
    <div className="chart-card">
      <div className="chart-heading"><span className={`chart-icon ${icon}`}>{icon === "heart" ? "♥" : "◉"}</span><div><strong>{title}</strong><small>{unit}</small></div><span className="chart-latest">{hasCurrentValue ? `${values.at(-1)} ${unit}` : "Signal lost"}</span></div>
      <svg className="trend-svg" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Chart: ${title}`}>
        {[0, 1, 2, 3].map((line) => <line key={line} x1="0" x2={width} y1={24 + line * 38} y2={24 + line * 38} className="chart-gridline" />)}
        {segments.map((segment, index) => {
          const path = segment.map(({ x, y }, pointIndex) => `${pointIndex ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
          const first = segment[0];
          const last = segment.at(-1)!;
          const area = `${path} L${last.x.toFixed(1)},${height} L${first.x.toFixed(1)},${height} Z`;
          return <g key={index}><path d={area} fill={color} opacity=".09" /><path d={path} fill="none" stroke={color} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" /></g>;
        })}
        {hasCurrentValue && segments.at(-1)?.at(-1) && <circle cx={segments.at(-1)!.at(-1)!.x} cy={segments.at(-1)!.at(-1)!.y} r="5" fill={color} />}
      </svg>
      <div className="chart-axis"><span>Last 48 readings</span><span>Real time</span></div>
    </div>
  );
});

function EventsPanel({ events, onAcknowledge, busyId }: { events: FallEvent[]; onAcknowledge: (event: FallEvent) => void; busyId: string | null }) {
  return (
    <section className="panel">
      <div className="panel-title"><div><span className="eyebrow">NEEDS ATTENTION</span><h2>Alert history</h2></div><span className="count-badge">{events.filter((event) => !event.acknowledged_at).length} unresolved</span></div>
      {events.length === 0 ? <div className="empty-state"><span>✓</span><strong>No alerts yet</strong><small>Fall and SOS events will appear here.</small></div> : (
        <div className="event-list">{events.slice(0, 8).map((event) => (
          <article className={`event-row ${event.acknowledged_at ? "acknowledged" : ""}`} key={event.id}>
            <span className={`event-symbol ${event.event_type === "SOS" ? "sos" : "fall"}`}>{event.event_type === "SOS" ? "SOS" : "!"}</span>
            <div className="event-copy"><strong>{event.event_type === "SOS" ? "SOS request" : "Fall detected"}{event.source === "SIMULATION" ? " · SIMULATED" : ""}</strong><span>{event.device_id} · {formatTime(event.occurred_at)}</span><small>{event.source === "SIMULATION" ? "Simulated event, not an alert from a physical device." : event.acknowledged_at ? `Acknowledged by ${event.acknowledged_by ?? "caregiver"}` : event.details}</small></div>
            {!event.acknowledged_at && <button className="ack-button" disabled={busyId === event.id} onClick={() => onAcknowledge(event)}>{busyId === event.id ? "Saving…" : "Reviewed"}</button>}
          </article>
        ))}</div>
      )}
    </section>
  );
}

function AlertDetailModal({ alert, onClose }: { alert: Alert; onClose: () => void }) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);
  const confidence = alertConfidence(alert);
  const simulation = alert.source === "SIMULATION";
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="alert-detail-modal" role="dialog" aria-modal="true" aria-labelledby="alert-detail-title">
      <div className="modal-heading"><div><span className="eyebrow">ALERT DETAILS{simulation ? " · SIMULATED" : ""}</span><h2 id="alert-detail-title">{alert.type === "SOS" ? "SOS request" : "Fall detected"}</h2></div><button className="icon-button" type="button" aria-label="Close alert details" onClick={onClose}>×</button></div>
      {simulation && <div className="demo-note">Simulated event, not an alert from a physical device.</div>}
      <dl className="alert-detail-grid">
        <div><dt>Device</dt><dd>{alert.device_id}</dd></div>
        <div><dt>Time</dt><dd>{formatTime(alert.occurred_at)}</dd></div>
        <div><dt>Status</dt><dd className={alert.status === "RESOLVED" ? "alert-resolved" : "alert-open"}>{alert.status === "RESOLVED" ? "Resolved" : "Unresolved"}</dd></div>
        <div><dt>Confidence</dt><dd>{confidence == null ? "—" : `${Math.round(confidence * 100)}%`}</dd></div>
        <div><dt>Source</dt><dd>{simulation ? "Simulated" : alert.source === "CAREGIVER" ? "Caregiver" : "Device"}</dd></div>
        <div><dt>Resolved by</dt><dd>{alert.resolved_by_name ?? "Unresolved"}</dd></div>
      </dl>
      <div className="alert-detail-message"><span className="eyebrow">MESSAGE</span><p>{alert.message?.trim() || "No additional details."}</p></div>
      {alert.resolved_at && <p className="alert-detail-resolved-at">Resolved at {formatTime(alert.resolved_at)}</p>}
      <div className="modal-actions"><button className="secondary-button" type="button" onClick={onClose}>Close</button></div>
    </section>
  </div>;
}

function InstallHelpModal({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);
  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="alert-detail-modal install-help-modal" role="dialog" aria-modal="true" aria-labelledby="install-help-title">
      <span className="eyebrow">INSTALL ON IPHONE / IPAD</span>
      <h2 id="install-help-title">Add HealthGuard AI to your Home Screen</h2>
      <ol><li>Open this page in <strong>Safari</strong>.</li><li>Tap the <strong>Share</strong> button in the toolbar.</li><li>Select <strong>Add to Home Screen</strong>, then confirm <strong>Add</strong>.</li></ol>
      <p className="install-help-note">The app opens in full-screen mode. An internet connection is required to view the latest device data.</p>
      <div className="modal-actions"><button className="secondary-button" type="button" onClick={onClose}>Got it</button></div>
    </section>
  </div>;
}

export default function App() {
  const [authenticated, setAuthenticated] = useState(Boolean(localStorage.getItem("fallwatch-token")));
  const [dashboardLoading, setDashboardLoading] = useState(Boolean(localStorage.getItem("fallwatch-token")));
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [iosInstall, setIosInstall] = useState(false);
  const [secureContext] = useState(() => window.isSecureContext);
  const [showIosInstallHelp, setShowIosInstallHelp] = useState(false);
  const [userName, setUserName] = useState(localStorage.getItem("fallwatch-name") ?? "Caregiver");
  const [userRole, setUserRole] = useState<UserRole | null>(null);
  const [page, setPage] = useState(() => new URLSearchParams(window.location.search).get("page") === "alerts" ? "alerts" : "overview");
  const activePageRef = useRef(page);
  const [devices, setDevices] = useState<Device[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState(localStorage.getItem("fallwatch-device") ?? "");
  const [device, setDevice] = useState<Device | null>(null);
  const [readings, setReadings] = useState<Telemetry[]>([]);
  const [imuSamples, setImuSamples] = useState<ImuSample[]>([]);
  const imuSamplesBuffer = useRef<ImuSample[]>([]);
  const lastImuUiUpdateAt = useRef(0);
  const [events, setEvents] = useState<FallEvent[]>([]);
  const [mqttConnected, setMqttConnected] = useState(false);
  const [apiError, setApiError] = useState("");
  const [updated, setUpdated] = useState<Date | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState("");
  const toastTimer = useRef<number | undefined>(undefined);
  const [notificationEnabled, setNotificationEnabled] = useState(typeof Notification !== "undefined" && Notification.permission === "granted");
  const seenEvents = useRef<Set<string> | null>(null);

  const requestGuard = useRef(createRequestGuard());
  const motionSeries = useMemo(() => selectMotionSeries(readings), [readings]);

  useEffect(() => {
    imuSamplesBuffer.current = [];
    lastImuUiUpdateAt.current = 0;
    setImuSamples([]);
  }, [selectedDeviceId]);

  useEffect(() => {
    activePageRef.current = page;
    if (page !== "live" && page !== "ai") {
      imuSamplesBuffer.current = [];
      lastImuUiUpdateAt.current = 0;
      setImuSamples((current) => current.length ? [] : current);
    }
  }, [page]);

  function showToast(message: string) {
    setToastMessage(message);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToastMessage(""), 3600);
  }

  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  useEffect(() => {
    const standalone = window.matchMedia("(display-mode: standalone)").matches ||
      ("standalone" in navigator && Boolean((navigator as Navigator & { standalone?: boolean }).standalone));
    setIosInstall(!standalone && secureContext && isIosBrowser());
    const onInstallPrompt = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as BeforeInstallPromptEvent);
    };
    const onInstalled = () => { setInstallPrompt(null); setIosInstall(false); };
    window.addEventListener("beforeinstallprompt", onInstallPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onInstallPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, [secureContext]);

  async function installApp() {
    if (!installPrompt) {
      setShowIosInstallHelp(true);
      return;
    }
    try {
      await installPrompt.prompt();
      const choice = await installPrompt.userChoice;
      if (choice.outcome === "accepted") showToast("Installing HealthGuard AI on this device.");
    } catch {
      showToast("Could not open the install prompt. Use the browser menu to install the app.");
    } finally {
      setInstallPrompt(null);
    }
  }

  const clearSession = useCallback(() => {
    requestGuard.current.invalidate();
    localStorage.removeItem("fallwatch-token");
    localStorage.removeItem("fallwatch-name");
    localStorage.removeItem("fallwatch-device");
    setSelectedDeviceId("");
    setDevices([]);
    setDevice(null);
    setReadings([]);
    setImuSamples([]);
    imuSamplesBuffer.current = [];
    lastImuUiUpdateAt.current = 0;
    setEvents([]);
    setUpdated(null);
    setMqttConnected(false);
    setApiError("");
    setDashboardLoading(false);
    seenEvents.current = null;
    setPage("overview");
    setAuthenticated(false);
  }, []);

  useEffect(() => {
    window.addEventListener("fallwatch:unauthorized", clearSession);
    return () => window.removeEventListener("fallwatch:unauthorized", clearSession);
  }, [clearSession]);

  useEffect(() => {
    if (!authenticated) { setUserRole(null); return; }
    let active = true;
    void api.currentUser().then(({ user }) => {
      if (active) setUserRole(user.role);
    }).catch(() => {
      if (active) setUserRole(null);
    });
    return () => { active = false; };
  }, [authenticated]);

  const refresh = useCallback(async () => {
    const isCurrent = requestGuard.current.begin();
    try {
      const snapshot = await loadDashboardData(api, selectedDeviceId);
      if (!isCurrent()) return;
      setDevices(snapshot.devices);
      const nextDeviceId = snapshot.device?.device_id ?? "";
      if (nextDeviceId !== selectedDeviceId) {
        setSelectedDeviceId(nextDeviceId);
        if (nextDeviceId) localStorage.setItem("fallwatch-device", nextDeviceId);
        else localStorage.removeItem("fallwatch-device");
      }
      setDevice(snapshot.device);
      setReadings(snapshot.readings);
      setEvents(snapshot.events);
      setMqttConnected(snapshot.health.mqtt.connected);
      setApiError("");
      setDashboardLoading(false);
      setUpdated(new Date());

      const currentEvents = snapshot.events;
      if (seenEvents.current === null) {
        seenEvents.current = new Set(currentEvents.map((event) => event.id));
      } else {
        for (const event of currentEvents) {
          if (!seenEvents.current.has(event.id)) void notify(event).catch((error: unknown) => {
            console.warn("Could not show FallWatch notification:", error);
          });
          seenEvents.current.add(event.id);
        }
      }
    } catch {
      if (!isCurrent()) return;
      setDashboardLoading(false);
      setApiError(navigator.onLine
        ? "Could not connect to the server. Check that the API and PostgreSQL are running."
        : "The browser is offline. Device status is not current; data will reload when the connection returns.");
    }
  }, [selectedDeviceId]);

  useEffect(() => {
    const onOffline = () => {
      if (authenticated) setApiError("The browser is offline. Device status is not current; data will reload when the connection returns.");
    };
    const onOnline = () => {
      setApiError("");
      if (authenticated) void refresh();
    };
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, [authenticated, refresh]);

  useEffect(() => {
    if (!authenticated) return;
    const requestGuardForEffect = requestGuard.current;
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 15_000);
    const socket = io({ auth: { token: localStorage.getItem("fallwatch-token") } });
    let debounce: number | undefined;
    const onRealtime = () => { window.clearTimeout(debounce); debounce = window.setTimeout(() => { void refresh(); }, 250); };
    const onImuSample = (sample: ImuSample) => {
      if (sample.device_id !== selectedDeviceId || (activePageRef.current !== "live" && activePageRef.current !== "ai")) return;
      const sampleBuffer = imuSamplesBuffer.current;
      sampleBuffer.push(sample);
      if (sampleBuffer.length > IMU_SAMPLE_BUFFER_LIMIT) sampleBuffer.shift();
      const now = performance.now();
      if (now - lastImuUiUpdateAt.current >= IMU_UI_UPDATE_INTERVAL_MS || lastImuUiUpdateAt.current === 0) {
        lastImuUiUpdateAt.current = now;
        setImuSamples([...sampleBuffer]);
      }
    };
    socket.on("telemetry", onRealtime);
    socket.on("alert", onRealtime);
    socket.on("alert:resolved", onRealtime);
    socket.on("device:status", onRealtime);
    socket.on("imu:sample", onImuSample);
    return () => { requestGuardForEffect.invalidate(); window.clearInterval(timer); window.clearTimeout(debounce); socket.disconnect(); };
  }, [refresh, authenticated, selectedDeviceId]);

  async function handleAcknowledge(event: FallEvent) {
    setBusyId(event.id);
    try {
      await api.acknowledge(event.id);
      showToast("Alert acknowledged.");
      await refresh();
    } catch {
      setApiError("Could not acknowledge the alert. Please try again.");
    } finally {
      setBusyId(null);
    }
  }

  async function enableNotifications() {
    if (typeof Notification === "undefined") return;
    try {
      const permission = await Notification.requestPermission();
      setNotificationEnabled(permission === "granted");
    } catch {
      setNotificationEnabled(false);
      setApiError("Notifications are unavailable. Open FallWatch over HTTPS and check browser notification permissions.");
    }
  }

  const lastReading = readings.at(-1);
  const isOnline = Boolean(device?.online);
  const activity = device?.activity ?? lastReading?.activity ?? null;
  const heartRate = device?.heart_rate ?? null;
  const spo2 = device?.spo2 ?? null;
  const battery = device?.battery_percent ?? null;
  const demo = isSimulationData(device, lastReading);
  const imuStatus = imuSignalStatus(device, lastReading);
  const imuStatusValue = demo ? "Demo" : imuStatus.tone === "good" ? "Detected" : imuStatus.tone === "offline" ? "Offline" : "Check signal";
  const modelOutputPresent = !demo && Boolean(lastReading?.model_version && lastReading?.prediction);
  const fallDetected = Boolean(device?.fall_detected || lastReading?.fall_detected || lastReading?.prediction === "FALL");
  const fallStatus = demo
    ? { tone: "simulated", value: "Simulation demo", note: "The FALL state in the demo stream is not a real sensor result." }
    : fallDetected
      ? { tone: "alert", value: "Fall alert", note: "The device reported FALL. Check the wearer and acknowledge the alert." }
      : modelOutputPresent && lastReading?.prediction === "NORMAL"
        ? { tone: "reported", value: "No fall detected in the latest inference", note: `Device result received at ${formatTime(lastReading.recorded_at)}; this does not replace direct supervision.` }
        : { tone: "pending", value: "No TinyML result", note: "No complete model output has been received to assess fall detection." };
  const predictionLabel = lastReading?.prediction === "FALL" ? "FALL DETECTED" : "NORMAL";
  const aiStatus = demo
    ? { value: "Simulated", note: "Activity label generated by the demo" }
    : modelOutputPresent
      ? { value: "Output received", note: "The device sent a label and confidence; the model has not been verified." }
      : { value: "No model output", note: "Waiting for a valid model result from the ESP32-S3." };

  if (!authenticated) return <Login onLogin={(name) => { localStorage.setItem("fallwatch-name", name); setUserName(name); setDashboardLoading(true); setAuthenticated(true); }} canInstall={Boolean(installPrompt || iosInstall)} onInstall={() => void installApp()} showInstallHelp={showIosInstallHelp} onCloseInstallHelp={() => setShowIosInstallHelp(false)} />;

  return (
    <div className="app-shell" id="top">
      <Header online={isOnline} simulation={demo} mqtt={mqttConnected} updated={updated} devices={devices} selectedDeviceId={selectedDeviceId || device?.device_id || ""} onSelectDevice={(deviceId) => { requestGuard.current.invalidate(); setDevice(null); setReadings([]); setImuSamples([]); imuSamplesBuffer.current = []; setUpdated(null); localStorage.setItem("fallwatch-device", deviceId); setSelectedDeviceId(deviceId); }} onRefresh={() => void refresh()} installPrompt={installPrompt} iosInstall={iosInstall} onInstall={() => void installApp()} onLogout={clearSession} />
      <div className="app-layout">
      <nav className="main-nav" aria-label="Main navigation">
        <span className="nav-section-label">WORKSPACE</span>
        {navItems.filter(([key]) => key !== "users" || userRole === "ADMIN").map(([key,label,icon]) => <button key={key} type="button" aria-current={page === key ? "page" : undefined} title={label} className={page === key ? "selected" : ""} onClick={() => setPage(key)}><span className="nav-icon" aria-hidden="true">{icon}</span><span className="nav-text">{label}</span></button>)}
        <div className="nav-user"><span className="user-avatar" aria-hidden="true">{userName.trim().slice(0, 1).toUpperCase()}</span><span className="nav-user-name">{userName}</span><button type="button" onClick={clearSession}>Sign out</button></div>
      </nav>
      <div className="main-content"><main className="dashboard">
        {page === "overview" && <section className="hero-row">
          <div><span className="eyebrow">ESP32-S3 · TINYML · IoT</span><h1>System overview</h1><p>Real-time health monitoring and fall detection</p></div>
          <div className="hero-actions"><button className="secondary-button" onClick={() => void enableNotifications()}>{notificationEnabled ? "Notifications enabled" : "Enable notifications"}</button><span className={`device-tag ${demo ? "demo-tag" : ""}`}>{device ? `${demo ? "SIMULATION · " : "DEVICE · "}${device.device_id}` : "NO DEVICE"}</span></div>
        </section>}

        {apiError && <div className="error-banner" role="alert">{apiError}</div>}
        {page === "overview" && dashboardLoading && <DashboardSkeleton />}
        {page === "overview" && !dashboardLoading && !apiError && !device && <section className="device-onboarding" aria-labelledby="device-onboarding-title">
          <span className="device-onboarding-icon" aria-hidden="true">⌁</span>
          <div className="device-onboarding-copy">
            <span className="eyebrow">START MONITORING</span>
            <h2 id="device-onboarding-title">{userRole === "ADMIN" ? "Register your first device" : "No device assigned"}</h2>
            <p>{userRole === "ADMIN"
              ? "Add your ESP32-S3 device ID in Devices. Data will appear on the dashboard after the device sends telemetry."
              : userRole === "CAREGIVER"
                ? "Caregiver accounts can only view assigned devices. Ask an administrator to assign an ESP32-S3 device to this account."
                : "Loading account permissions and device status."}</p>
          </div>
          {userRole === "ADMIN" && <button className="secondary-button" type="button" onClick={() => setPage("devices")}>Open device management</button>}
        </section>}
        {page !== "overview" && <WorkspacePage page={page} device={device} readings={readings} imuSamples={imuSamples} userRole={userRole} userName={userName} notificationEnabled={notificationEnabled} notificationPermission={typeof Notification === "undefined" ? "unsupported" : Notification.permission} onEnableNotifications={() => void enableNotifications()} canInstall={Boolean(installPrompt || iosInstall)} secureContext={secureContext} onInstall={() => void installApp()} onLogout={clearSession} onToast={showToast} />}
        {page === "overview" && !dashboardLoading && device && <>
        <section className={`fall-status-card ${fallStatus.tone}`} aria-live="polite">
          <span className="fall-status-icon" aria-hidden="true">{fallStatus.tone === "alert" ? "!" : fallStatus.tone === "reported" ? "✓" : "⌁"}</span>
          <div><span className="eyebrow">FALL DETECTION</span><strong>{fallStatus.value}</strong><p>{fallStatus.note}</p></div>
          <span className="fall-status-source">{demo ? "SIMULATED DATA" : device?.device_id ?? "NO DEVICE SELECTED"}</span>
        </section>

        <section className="metrics-grid overview-metrics" aria-label="Current metrics">
          <div className="metric-priority">
          <MetricCard icon="⌁" label="MPU6050 STATUS" value={imuStatusValue} note={imuStatus.label} noteTone={imuStatus.tone} tone="blue" />
          <MetricCard icon="♥" label="HEART RATE · REFERENCE" value={heartRate ?? "—"} unit={heartRate === null ? "" : "bpm"} note={demo ? "Simulated" : heartRate === null ? "No MAX30102 reading" : "Research reference only"} tone="rose" />
          <MetricCard icon="◉" label="SpO₂ · REFERENCE" value={spo2 === null ? "—" : `${spo2}%`} note={demo ? "Simulated" : spo2 === null ? "No MAX30102 reading" : "Research reference only"} tone="violet" />
          <MetricCard icon="⌖" label="ACTIVITY" value={activity ? activityNames[activity] : "—"} note={demo ? "Simulated label, not AI" : "Result reported by device"} tone="cyan" />
          </div>
          <div className="metric-secondary">
          <MetricCard icon="✳" label="AI / TINYML STATUS" value={modelOutputPresent ? predictionLabel : aiStatus.value} note={aiStatus.note} tone="violet" />
          <MetricCard icon="▰" label="DEVICE BATTERY" value={battery === null ? "—" : `${Math.round(battery)}%`} note={demo ? "Simulated battery level" : battery === null ? "Battery measurement circuit not configured" : "Estimated from voltage divider"} tone="green" />
          </div>
        </section>

        <section className="content-grid">
          <div className="secondary-column">
            <EventsPanel events={events} onAcknowledge={handleAcknowledge} busyId={busyId} />
          </div>
          <div className="primary-column">
            <section className="panel charts-panel">
              <div className="panel-title"><div><span className="eyebrow">MPU6050 · IMU</span><h2>Motion signal</h2></div><span className="subtle-label">Acceleration · m/s²</span></div>
              <div className="charts-grid">
                <TrendChart title="X-axis acceleration" unit="m/s²" values={motionSeries.ax} color="#2584c2" icon="oxygen" />
                <TrendChart title="Y-axis acceleration" unit="m/s²" values={motionSeries.ay} color="#24a17b" icon="oxygen" />
                <TrendChart title="Z-axis acceleration" unit="m/s²" values={motionSeries.az} color="#e5903b" icon="oxygen" />
              </div>
            </section>

            <section className="panel activity-panel">
              <div className="panel-title"><div><span className="eyebrow">EDGE RECOGNITION</span><h2>Activity history</h2></div><span className="subtle-label">{readings.length} records</span></div>
              {readings.length === 0 ? <div className="empty-state compact"><span>⌁</span><strong>Waiting for telemetry</strong><small>The ESP32-S3 will send activity data after connecting.</small></div> : (
                <div className="activity-list">{readings.slice(-7).reverse().map((reading) => (
                  <div className="activity-row" key={reading.id}><span className={`activity-dot ${reading.fall_detected ? "danger" : ""}`} /><div><strong>{activityNames[reading.activity] ?? reading.activity}</strong><small>{reading.source === "SIMULATION" ? "Simulated" : reading.device_id}</small></div><time>{formatTime(reading.recorded_at)}</time></div>
                ))}</div>
              )}
            </section>
          </div>
        </section>
        </>}
      </main></div>
      </div>
      {toastMessage && <div className="app-toast" role="status" aria-live="polite"><span aria-hidden="true">✓</span>{toastMessage}<button type="button" aria-label="Close notification" onClick={() => { window.clearTimeout(toastTimer.current); setToastMessage(""); }}>×</button></div>}
      {showIosInstallHelp && <InstallHelpModal onClose={() => setShowIosInstallHelp(false)} />}
    </div>
  );
}

function Login({ onLogin, canInstall, onInstall, showInstallHelp, onCloseInstallHelp }: { onLogin: (name: string) => void; canInstall: boolean; onInstall: () => void; showInstallHelp: boolean; onCloseInstallHelp: () => void }) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const registering = mode === "register";
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError("");
    if (registering && password !== confirmPassword) { setError("Passwords do not match"); setBusy(false); return; }
    try {
      const user = registering
        ? await api.register({ name, email, password })
        : await api.login(email, password);
      onLogin(user.name);
    }
    catch (caught) { setError(caught instanceof Error ? caught.message : (registering ? "Registration failed" : "Sign-in failed")); }
    finally { setBusy(false); }
  }
  return <main className="login-shell"><form className="login-card" onSubmit={(event) => void submit(event)}>
    {canInstall && <button className="install-button login-install-button" type="button" onClick={onInstall}>Install app</button>}
    <span className="brand-mark login-mark">H</span><span className="eyebrow">HEALTHGUARD AI · EDGE HEALTH MONITORING</span><h1>{registering ? "Create account" : "Sign in"}</h1><p>{registering ? "Create a caregiver account to manage assigned devices." : "Monitor devices, health data, and fall alerts."}</p>
    {registering && <label>Full name<input type="text" autoComplete="name" minLength={2} maxLength={120} value={name} onChange={(event) => setName(event.target.value)} required /></label>}
    <label>Email<input type="email" autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} required /></label>
    <label>Password<input type="password" autoComplete={registering ? "new-password" : "current-password"} minLength={registering ? 10 : 8} maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} required /></label>
    {registering && <label>Confirm password<input type="password" autoComplete="new-password" minLength={10} maxLength={128} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} required /></label>}
    {registering && <p className="auth-note">New accounts have caregiver access and can only view devices assigned to them.</p>}
    {error && <div className="error-banner" role="alert">{error}</div>}<button className="login-submit" disabled={busy}>{busy ? (registering ? "Creating account…" : "Signing in…") : (registering ? "Register" : "Sign in")}</button>
    <button className="auth-mode-toggle" type="button" onClick={() => { setMode(registering ? "login" : "register"); setError(""); }}>{registering ? "Already have an account? Sign in" : "No account yet? Register"}</button>
  </form>{showInstallHelp && <InstallHelpModal onClose={onCloseInstallHelp} />}</main>;
}

function DashboardSkeleton() {
  return <section className="dashboard-skeleton" aria-label="Loading system overview" aria-busy="true">
    <div className="skeleton-fall"><span /><div><i /><i /></div></div>
    <div className="skeleton-metrics">{Array.from({ length: 4 }, (_, index) => <div className="skeleton-card" key={index}><i /><span /></div>)}</div>
    <div className="skeleton-content"><div className="skeleton-panel" /><div className="skeleton-panel" /></div>
  </section>;
}

function TinyMlReportPanel({ report, loading, error }: { report: TinyMlTrainingReport | null; loading: boolean; error: string }) {
  if (loading) return <section className="tinyml-report-empty" aria-live="polite">Loading TinyML training report…</section>;
  if (error) return <section className="tinyml-report-empty error" role="alert">{error}</section>;
  if (!report || !report.available) {
    return <section className="tinyml-report-empty">{report?.reason ?? "No TinyML training report is available from the API."}</section>;
  }

  const { dataset, model, threshold, deployment } = report;
  const floatMetrics = model.float32.metrics;
  const int8Metrics = model.int8.metrics;
  return <section className="tinyml-training-report" aria-label="Offline TinyML evaluation results">
    <div className="tinyml-report-heading">
      <div><span className="eyebrow">TRAINING RESULTS</span><h3>{model.name.toUpperCase()} · {dataset.name}</h3><p>Offline evaluation on labeled data, split by {dataset.group_by ?? "group"}.</p></div>
    </div>
    <div className="ai-model-metrics tinyml-report-metrics">
      <MetricCard icon="✓" label="TEST ACCURACY" value={formatPercent(floatMetrics.accuracy)} note={dataset.test_window_count.toLocaleString("en-US") + " test windows"} tone="blue" />
      <MetricCard icon="↗" label="FALL RECALL" value={formatPercent(floatMetrics.fall.recall)} note={floatMetrics.confusion_counts.true_positive + "/" + floatMetrics.fall.support + " FALL detections"} tone="rose" />
      <MetricCard icon="F1" label="FALL F1" value={formatPercent(floatMetrics.fall.f1)} note={"Precision " + formatPercent(floatMetrics.fall.precision)} tone="violet" />
      <MetricCard icon="!" label="NORMAL FALSE POSITIVE RATE" value={formatPercent(floatMetrics.normal.false_positive_rate)} note={floatMetrics.confusion_counts.false_positive + " cases"} tone="green" />
    </div>
    <div className="ai-model-meta tinyml-report-meta">
      <span>Data <strong>{dataset.sensor_model} · {dataset.placement} · {dataset.sampling_rate_hz} Hz</strong></span>
      <span>Window <strong>{String(dataset.window_size_samples ?? "—") + " samples · " + String(dataset.window_duration_seconds ?? "—") + " s"}</strong></span>
    </div>
    <div className="tinyml-artifact-grid">
      <article><span>FLOAT32</span><strong>{formatModelBytes(model.float32.size_bytes)}</strong><small>FALL F1 {formatPercent(floatMetrics.fall.f1)}</small></article>
      <article><span>FULL INT8</span><strong>{formatModelBytes(model.int8.size_bytes)}</strong><small>{model.int8.conversion === "success" && int8Metrics ? "FALL F1 " + formatPercent(int8Metrics.fall.f1) + " · reduced " + (model.quantization.size_reduction_percent?.toFixed(1) ?? "—") + "%" : "Conversion failed"}</small></article>
    </div>
    <div className="tinyml-threshold-grid">
      <article><span>Validation-selected threshold · {threshold.validation_selected?.toFixed(2) ?? "—"}</span><strong>Recall FALL {formatPercent(threshold.validation_selected_test_metrics?.fall.recall)}</strong><small>{missedFalls(threshold.validation_selected_test_metrics)}</small></article>
      <article><span>Firmware threshold · {threshold.firmware_default?.toFixed(2) ?? "—"}</span><strong>Recall FALL {formatPercent(threshold.firmware_default_test_metrics?.fall.recall)}</strong><small>{missedFalls(threshold.firmware_default_test_metrics)}</small></article>
    </div>
    <div className={"tinyml-deployment-note " + (deployment.ready ? "ready" : "blocked")}>
      <strong>{deployment.ready ? "Deployment configuration matched" : "Not compatible with device deployment"}</strong>
      <p>{deployment.reason} Data frequency: {deployment.observed_sampling_rate_hz ?? dataset.sampling_rate_hz} Hz; firmware requires {deployment.target_sampling_rate_hz} Hz.</p>
      {dataset.sampling_rate_hz === 5 && <small>Experimental 5 Hz profile only. The dataset’s original MPU6050 full-scale range is unknown, and fall detection is not safety-validated. Keep the physical SOS available.</small>}
    </div>
    <small className="tinyml-report-updated">Report updated {formatTime(report.updated_at)} · offline results, not live inference from the ESP32-S3.</small>
  </section>;
}

const ImuTelemetryTable = memo(function ImuTelemetryTable({ readings, samples, simulated, deviceOnline }: { readings: Telemetry[]; samples: ImuSample[]; simulated: boolean; deviceOnline: boolean }) {
  const liveSamples = useMemo(() => samples.slice(-IMU_SAMPLE_BUFFER_LIMIT), [samples]);
  const imuReadings = useMemo(() => readings.filter((reading) =>
    [reading.ax, reading.ay, reading.az, reading.gx, reading.gy, reading.gz]
      .some((value) => typeof value === "number" && Number.isFinite(value)),
  ).slice(-20), [readings]);
  const rows = useMemo(() => liveSamples.length
    ? liveSamples.map((sample) => ({
      key: sample.sample_id, recorded_at: sample.recorded_at, device_millis: sample.device_millis,
      source: sample.source, ax: sample.ax, ay: sample.ay, az: sample.az, gx: sample.gx, gy: sample.gy, gz: sample.gz,
    }))
    : imuReadings.map((reading) => ({
      key: reading.id, recorded_at: reading.recorded_at, device_millis: null,
      source: reading.source, ax: reading.ax, ay: reading.ay, az: reading.az, gx: reading.gx, gy: reading.gy, gz: reading.gz,
    })), [liveSamples, imuReadings]);
  const streamActive = liveSamples.length > 0;
  const startAt = rows.length ? (streamActive ? rows[0].device_millis : Date.parse(rows[0].recorded_at)) : null;
  const displayedSimulation = simulated || rows.some((row) => row.source === "SIMULATION");
  const streamRate = liveSamples.at(-1)?.sample_rate_hz ?? null;
  const emptyMessage = displayedSimulation
    ? "No simulated IMU stream is available right now."
    : deviceOnline
      ? "MQTT is online, but no valid MPU6050 samples have arrived. Check 3.3V and GND, SDA GPIO16 and SCL GPIO17, then inspect Serial Monitor at 115200 baud."
      : "No IMU stream received. Check the device's MQTT connection, then verify MPU6050 power and I²C wiring.";
  return <section className="imu-table-panel" aria-label="MPU6050 telemetry table">
    <div className="imu-table-heading">
      <div><span className="eyebrow">SENSOR DATA</span><h3>MPU6050 telemetry table</h3><p>Acceleration m/s² · gyroscope °/s · time relative to the first displayed sample</p></div>
      <span className={"imu-table-badge" + (displayedSimulation ? " simulated" : "")}>{displayedSimulation ? "SIMULATED DATA" : streamActive ? `${streamRate} HZ · ${liveSamples.length}/100 SAMPLES` : `${imuReadings.length} SNAPSHOTS`}</span>
    </div>
    {rows.length ? <div className="imu-table-scroll">
      <table className="imu-data-table">
        <thead><tr><th>Time (s)</th><th>Accel_X</th><th>Accel_Y</th><th>Accel_Z</th><th>Gyro_X</th><th>Gyro_Y</th><th>Gyro_Z</th></tr></thead>
        <tbody>{rows.map((row) => {
          const elapsedMs = streamActive && startAt !== null && row.device_millis !== null
            ? ((row.device_millis - startAt) >>> 0)
            : startAt !== null ? Date.parse(row.recorded_at) - startAt : Number.NaN;
          const elapsed = Number.isFinite(elapsedMs) ? (elapsedMs / 1000).toFixed(1) : "—";
          return <tr key={row.key}><td>{elapsed}</td><td>{formatAxisValue(row.ax)}</td><td>{formatAxisValue(row.ay)}</td><td>{formatAxisValue(row.az)}</td><td>{formatAxisValue(row.gx)}</td><td>{formatAxisValue(row.gy)}</td><td>{formatAxisValue(row.gz)}</td></tr>;
        })}</tbody>
      </table>
    </div> : <div className="imu-table-empty">{emptyMessage}</div>}
    <p className="imu-table-note">{streamActive
      ? `Live stream · ${streamRate} Hz · last ${liveSamples.length} samples.`
      : "Firmware preview: 1 sample/s. Missing readings are not interpolated."}</p>
  </section>;
});

function WorkspacePage({ page, device, readings, imuSamples, userRole, userName, notificationEnabled, notificationPermission, onEnableNotifications, canInstall, secureContext, onInstall, onLogout, onToast }: { page: string; device: Device | null; readings: Telemetry[]; imuSamples: ImuSample[]; userRole: UserRole | null; userName: string; notificationEnabled: boolean; notificationPermission: NotificationPermission | "unsupported"; onEnableNotifications: () => void; canInstall: boolean; secureContext: boolean; onInstall: () => void; onLogout: () => void; onToast: (message: string) => void }) {
  const motionSeries = useMemo(() => selectMotionSeries(readings), [readings]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [activityRecords, setActivityRecords] = useState<ActivityRecord[]>([]);
  const [activityFromDate, setActivityFromDate] = useState("");
  const [activityToDate, setActivityToDate] = useState("");
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityError, setActivityError] = useState("");
  const [selectedAlert, setSelectedAlert] = useState<Alert | null>(null);
  const [resolvingAlertId, setResolvingAlertId] = useState<string | null>(null);
  const [statistics, setStatistics] = useState<StatisticsOverview | null>(null);
  const [tinyMlReport, setTinyMlReport] = useState<TinyMlTrainingReport | null>(null);
  const [tinyMlReportLoading, setTinyMlReportLoading] = useState(false);
  const [tinyMlReportError, setTinyMlReportError] = useState("");
  const [activityStats, setActivityStats] = useState<ActivityCount[]>([]);
  const [alertStats, setAlertStats] = useState<DailyAlertCount[]>([]);
  const [historyReadings, setHistoryReadings] = useState<Telemetry[]>([]);
  const [historyCursor, setHistoryCursor] = useState<TelemetryCursor | null>(null);
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const historyRequestGuard = useRef(createRequestGuard());
  const activityRequestGuard = useRef(createRequestGuard());
  const workspaceRequestGuard = useRef(createRequestGuard());
  const alertsRequestGuard = useRef(createRequestGuard());
  const [formError, setFormError] = useState("");
  const [workspaceLoading, setWorkspaceLoading] = useState(false);
  const [deviceId, setDeviceId] = useState("");
  const [deviceName, setDeviceName] = useState("");
  const [deviceUserId, setDeviceUserId] = useState("");
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newRole, setNewRole] = useState<"ADMIN" | "CAREGIVER">("CAREGIVER");
  useEffect(() => {
    if (page !== "ai") return;
    let active = true;
    setTinyMlReportLoading(true);
    setTinyMlReportError("");
    void api.tinymlReport().then((report) => {
      if (active) setTinyMlReport(report);
    }).catch(() => {
      if (active) setTinyMlReportError("Could not load the training report from the API. Check the backend and TINYML_REPORT_PATH.");
    }).finally(() => {
      if (active) setTinyMlReportLoading(false);
    });
    return () => { active = false; };
  }, [page]);
  useEffect(() => {
    const requestGuardForEffect = workspaceRequestGuard.current;
    const isCurrent = requestGuardForEffect.begin();
    if (page !== "devices" && page !== "users" && page !== "statistics") {
      setWorkspaceLoading(false);
      return () => { requestGuardForEffect.invalidate(); };
    }

    setWorkspaceLoading(true);
    setFormError("");
    if (page === "devices") { setDevices([]); setUsers([]); }
    else if (page === "users") setUsers([]);
    else { setStatistics(null); setActivityStats([]); setAlertStats([]); }
    async function loadWorkspaceData() {
      try {
        if (page === "devices") {
          const [deviceResult, userResult] = await Promise.allSettled([
            api.devices(), userRole === "ADMIN" ? api.users() : Promise.resolve(null),
          ]);
          if (!isCurrent()) return;
          if (deviceResult.status === "rejected") {
            setFormError("Could not load the device list.");
            return;
          }
          setDevices(deviceResult.value.devices);
          if (userResult.status === "fulfilled" && userResult.value) setUsers(userResult.value.users);
          else if (userResult.status === "rejected") setFormError("Could not load the caregiver list.");
        } else if (page === "users") {
          const result = await api.users();
          if (isCurrent()) setUsers(result.users);
        } else {
          const [overview, activities, alerts] = await Promise.all([
            api.statistics(device?.device_id), api.activityStatistics(device?.device_id), api.alertStatistics(device?.device_id),
          ]);
          if (!isCurrent()) return;
          setStatistics(overview.statistics);
          setActivityStats(activities.statistics);
          setAlertStats(alerts.statistics);
        }
      } catch {
        if (!isCurrent()) return;
        setFormError(page === "devices" ? "Could not load the device list."
          : page === "users" ? "The user list is available to administrators only."
            : "Could not load statistics.");
      } finally {
        if (isCurrent()) setWorkspaceLoading(false);
      }
    }
    void loadWorkspaceData();
    return () => { requestGuardForEffect.invalidate(); };
  }, [page, device?.device_id, userRole]);
  useEffect(() => {
    if (page !== "history") return;
    const requestGuardForEffect = historyRequestGuard.current;
    const isCurrent = requestGuardForEffect.begin();
    setHistoryReadings([]);
    setHistoryCursor(null);
    setHistoryHasMore(false);
    setHistoryError("");
    if (!device?.device_id) {
      setHistoryLoading(false);
      return;
    }
    setHistoryLoading(true);
    void api.telemetry(device.device_id, 100)
      .then((result) => {
        if (!isCurrent()) return;
        setHistoryReadings(result.readings);
        setHistoryCursor(result.next_cursor);
        setHistoryHasMore(result.has_more);
      })
      .catch(() => { if (isCurrent()) setHistoryError("Could not load telemetry history."); })
      .finally(() => { if (isCurrent()) setHistoryLoading(false); });
    return () => { requestGuardForEffect.invalidate(); };
  }, [page, device?.device_id]);
  useEffect(() => {
    if (page !== "activity") return;
    const requestGuardForEffect = activityRequestGuard.current;
    const isCurrent = requestGuardForEffect.begin();
    setActivityLoading(true);
    setActivityRecords([]);
    setActivityError("");
    void api.activities({
      deviceId: device?.device_id,
      fromDate: activityFromDate || undefined,
      toDate: activityToDate || undefined,
    }).then((result) => {
      if (isCurrent()) setActivityRecords(result.activities);
    }).catch(() => {
      if (isCurrent()) setActivityError("Could not load activity history. Check the API connection.");
    }).finally(() => {
      if (isCurrent()) setActivityLoading(false);
    });
    return () => { requestGuardForEffect.invalidate(); };
  }, [page, device?.device_id, activityFromDate, activityToDate]);
  useEffect(() => {
    if (page !== "alerts") return;
    const requestGuardForEffect = alertsRequestGuard.current;
    setAlerts([]);
    setFormError("");
    const load = () => {
      const isCurrent = requestGuardForEffect.begin();
      void api.alerts(undefined, device?.device_id).then((result) => {
        if (isCurrent()) setAlerts(result.alerts);
      }).catch(() => {
        if (isCurrent()) setFormError("Could not load alerts.");
      });
    };
    load();
    const timer = window.setInterval(load, 15_000);
    return () => { requestGuardForEffect.invalidate(); window.clearInterval(timer); };
  }, [page, device?.device_id]);
  async function resolveCurrentAlert(alert: Alert) {
    setResolvingAlertId(alert.id); setFormError("");
    try { await api.resolveAlert(alert.id); setAlerts((await api.alerts(undefined, device?.device_id)).alerts); onToast("Alert marked as resolved."); }
    catch (error) { setFormError(error instanceof Error ? error.message : "Could not resolve the alert"); }
    finally { setResolvingAlertId(null); }
  }
  async function loadOlderHistory() {
    if (!device?.device_id || !historyCursor || historyLoading) return;
    const isCurrent = historyRequestGuard.current.begin();
    const requestedDeviceId = device.device_id;
    setHistoryLoading(true);
    setHistoryError("");
    try {
      const result = await api.telemetry(requestedDeviceId, 100, historyCursor);
      if (!isCurrent()) return;
      setHistoryReadings((current) => [...result.readings, ...current]);
      setHistoryCursor(result.next_cursor);
      setHistoryHasMore(result.has_more);
    } catch {
      if (isCurrent()) setHistoryError("Could not load older records. Please try again.");
    } finally {
      if (isCurrent()) setHistoryLoading(false);
    }
  }
  async function addDevice(event: FormEvent) {
    event.preventDefault(); setFormError("");
    try { await api.createDevice(deviceId, deviceName, userRole === "ADMIN" ? deviceUserId || undefined : undefined); setDeviceId(""); setDeviceName(""); setDeviceUserId(""); setDevices((await api.devices()).devices); onToast("Device added."); }
    catch (error) { setFormError(error instanceof Error ? error.message : "Could not create the device"); }
  }
  async function addUser(event: FormEvent) {
    event.preventDefault(); setFormError("");
    try { await api.createUser({ name: newName, email: newEmail, password: newPassword, role: newRole }); setNewName(""); setNewEmail(""); setNewPassword(""); setUsers((await api.users()).users); onToast("Account created."); }
    catch (error) { setFormError(error instanceof Error ? error.message : "Could not create the account"); }
  }
  async function toggleUser(item: User) {
    setFormError("");
    try { await api.setUserActive(item.id, !item.active); setUsers((await api.users()).users); onToast(item.active ? "Account deactivated." : "Account reactivated."); }
    catch (error) { setFormError(error instanceof Error ? error.message : "Could not update the account"); }
  }
  const latestReading = readings.at(-1);
  const demoData = isSimulationData(device, latestReading);
  const imuStatus = imuSignalStatus(device, latestReading);
  const modelStatus = aiModelStatus(device, latestReading);
  const title: Record<string,string> = { overview:"Overview", live:"Live monitoring", ai:"AI / TinyML model", alerts:"Alerts", activity:"Activity history", history:"Sensor history", statistics:"Statistics overview", devices:"Device management", users:"User management", settings:"Settings" };
  return <section className="panel workspace-panel"><div className="panel-title"><div><span className="eyebrow">FALLWATCH · ESP32-S3</span><h2>{title[page]}</h2></div><span className={`live-label ${device?.online ? "is-live" : ""}`}><i />{device?.online ? "MQTT device online" : "MQTT device offline"}</span></div>
    {page === "settings" && <div className="settings-grid">
      <section className="settings-card"><span className="eyebrow">ACCOUNT</span><h3>{userName}</h3><p>Role: {userRole === "ADMIN" ? "Administrator" : userRole === "CAREGIVER" ? "Caregiver" : "Loading"}</p><button className="settings-danger" type="button" onClick={onLogout}>Sign out</button></section>
      <section className="settings-card"><span className="eyebrow">CURRENT DEVICE</span><h3>{device?.display_name ?? device?.device_id ?? "No device selected"}</h3><p>{device ? `${device.device_id} · ${device.online ? "Online" : "Offline"}${device.source === "SIMULATION" ? " · SIMULATED" : ""}` : "Select a device from the top bar to view its data."}</p></section>
      <section className="settings-card"><span className="eyebrow">NOTIFICATIONS</span><h3>{notificationPermission === "unsupported" ? "Not supported by this browser" : notificationPermission === "granted" ? "Notification permission granted" : notificationPermission === "denied" ? "Notifications are blocked" : "Notifications are not enabled"}</h3><p>{notificationPermission === "granted" && notificationEnabled ? "Alerts are delivered while the dashboard has a live connection." : notificationPermission === "denied" ? "Change notification permissions in your browser or operating system settings." : notificationPermission === "unsupported" ? "Use a browser that supports Web Notifications to receive alerts." : "Allow notifications in your browser; permissions are managed by the browser or operating system."}</p>{notificationPermission === "default" && <button className="secondary-button" type="button" onClick={onEnableNotifications}>Enable notifications</button>}</section>
      <section className="settings-card"><span className="eyebrow">INSTALLABLE WEB APP (PWA)</span><h3>FallWatch on your Home Screen</h3><p className="install-guidance">{pwaInstallGuidance(secureContext, canInstall)}</p>{canInstall && <button className="secondary-button" type="button" onClick={onInstall}>Install app</button>}</section>
    </div>}
    {page === "ai" && <div className="ai-model-page">
      <section className={`ai-model-state ${modelStatus.tone}`} aria-live="polite">
        <span className="ai-model-mark" aria-hidden="true">{modelStatus.tone === "received" ? "✓" : modelStatus.tone === "simulated" ? "~" : "…"}</span>
        <div><span className="eyebrow">INFERENCE STATUS</span><strong>{modelStatus.state}</strong><p>{modelStatus.tone === "received" ? "Prediction reported by the ESP32-S3; verify the model before relying on it." : modelStatus.tone === "simulated" ? "Demo data only; no live inference." : modelStatus.tone === "unknown" && latestReading ? "No model_version or prediction in the latest telemetry. Check TinyML configuration and MPU6050 samples." : "Waiting for device telemetry."}</p></div>
      </section>
      <div className="ai-model-metrics">
        <MetricCard icon="✳" label="LATEST PREDICTION" value={modelStatus.prediction ?? "—"} note={modelStatus.tone === "received" ? "Label reported in device telemetry" : "No valid device output"} tone="violet" />
        <MetricCard icon="⌘" label="MODEL VERSION" value={modelStatus.modelVersion ?? "—"} note="Reported in telemetry" tone="blue" />
        <MetricCard icon="%" label="CONFIDENCE" value={modelStatus.confidence == null ? "—" : `${Math.round(modelStatus.confidence * 100)}%`} note="Shown only when reported by the device" tone="cyan" />
        <MetricCard icon="◷" label="INFERENCE LATENCY" value={modelStatus.inferenceMs == null ? "—" : `${modelStatus.inferenceMs} ms`} note="Latency reported by firmware" tone="green" />
      </div>
      <div className="ai-model-meta"><span>IMU signal <strong>{imuStatus.label}</strong></span><span>Firmware <strong>{device?.firmware_version ?? "—"}</strong></span><span>Output recorded <strong>{formatTime(modelStatus.recordedAt)}</strong></span></div>
      <div className="info-card ai-pending"><div className="info-icon">i</div><div><strong>Experimental 5 Hz model · offline report below</strong><p>Uses 2-second windows; MQTT preview is 1 Hz. Collect training CSV over Serial at 5 Hz. Fall detection is not safety-validated; keep the physical SOS available.</p></div></div>
      <ImuTelemetryTable readings={readings} samples={imuSamples} simulated={demoData} deviceOnline={device?.online ?? false} />
      <TinyMlReportPanel report={tinyMlReport} loading={tinyMlReportLoading} error={tinyMlReportError} />
    </div>}
    {page === "live" && <><div className="live-sensors">{liveAxes.map((axis) => <div key={axis.key}><small>{axis.key.toUpperCase()}</small><strong>{formatAxisValue(latestReading?.[axis.key])} <small>{axis.unit}</small></strong></div>)}</div><div className={`live-result ${imuStatus.tone}`}><span className={`imu-signal ${imuStatus.tone}`}>IMU · {imuStatus.label}</span><strong>{activityNames[device?.activity ?? readings.at(-1)?.activity ?? "UNKNOWN"]}</strong><span>TinyML {demoData ? "· simulated" : latestReading?.prediction === "FALL" ? "· FALL" : latestReading?.prediction === "NORMAL" ? "· NORMAL" : "· no model output"}</span><span>Confidence {demoData || latestReading?.confidence == null ? "—" : `${Math.round(latestReading.confidence * 100)}%`}</span><span>Inference {demoData || latestReading?.inference_ms == null ? "—" : `${latestReading.inference_ms} ms`}</span></div><div className="sensor-charts"><TrendChart title="X-axis acceleration" unit="m/s²" values={motionSeries.ax} color="#2584c2" icon="oxygen"/><TrendChart title="Y-axis acceleration" unit="m/s²" values={motionSeries.ay} color="#24a17b" icon="oxygen"/><TrendChart title="Z-axis acceleration" unit="m/s²" values={motionSeries.az} color="#e5903b" icon="oxygen"/></div><ImuTelemetryTable readings={readings} samples={imuSamples} simulated={demoData} deviceOnline={device?.online ?? false} /></>}
    {page === "activity" && <>
      <form className="activity-filters" onSubmit={(event) => event.preventDefault()}>
        <label>From<input type="date" value={activityFromDate} max={activityToDate || undefined} onChange={(event) => setActivityFromDate(event.target.value)} /></label>
        <label>To<input type="date" value={activityToDate} min={activityFromDate || undefined} onChange={(event) => setActivityToDate(event.target.value)} /></label>
        <button className="secondary-button" type="button" onClick={() => { setActivityFromDate(""); setActivityToDate(""); }}>Clear filters</button>
        <span>{device ? `Device: ${device.display_name ?? device.device_id}` : "All devices you are allowed to view"}</span>
      </form>
      <div className="data-table"><div className="table-head activity-table-head"><span>Started</span><span>Ended</span><span>Duration</span><span>Activity</span><span>Device</span><span>Confidence</span></div>
        {activityRecords.map((record) => <div className="table-row activity-table-row" key={record.id}>
          <span>{formatTime(record.started_at)}</span><span>{record.ended_at ? formatTime(record.ended_at) : "In progress"}</span>
          <span>{formatDuration(record.started_at, record.ended_at)}</span><strong>{activityNames[record.activity] ?? record.activity}{record.source === "SIMULATION" ? " · SIMULATED" : ""}</strong>
          <span>{record.device_id}</span><span>{record.source === "SIMULATION" || record.confidence == null ? "—" : `${Math.round(record.confidence * 100)}%`}</span>
        </div>)}
        {activityRecords.length === 0 && <div className="empty-state compact"><span>⌁</span><strong>{activityLoading ? "Loading activity" : activityError ? "Could not load activity" : "No activity records"}</strong><small>{activityLoading ? "" : activityError ? "Check the API and try again." : "Adjust the date range or wait for the device to report activity."}</small></div>}
      </div>
      {activityError && <div className="error-banner" role="alert">{activityError}</div>}
    </>}
    {page === "alerts" && <div className="data-table"><div className="table-head alert-table-head"><span>Time</span><span>Device</span><span>Alert type</span><span>Confidence</span><span>Status</span><span>Actions</span></div>{alerts.map((alert) => <div className="table-row alert-table-row" key={alert.id}><span>{formatTime(alert.occurred_at)}</span><strong>{alert.device_id}{alert.source === "SIMULATION" ? " · SIMULATED" : ""}</strong><span>{alert.type === "SOS" ? "Emergency SOS" : "Fall detected"}</span><span>{alertConfidence(alert) == null ? "—" : `${Math.round(alertConfidence(alert)! * 100)}%`}</span><span className={alert.status === "RESOLVED" ? "alert-resolved" : "alert-open"}>{alert.status === "RESOLVED" ? `Resolved${alert.resolved_by_name ? ` · ${alert.resolved_by_name}` : ""}` : "Unresolved"}</span><div className="alert-actions"><button className="ack-button" onClick={() => setSelectedAlert(alert)}>Details</button>{alert.status === "UNRESOLVED" && <button className="ack-button" disabled={resolvingAlertId === alert.id} onClick={() => void resolveCurrentAlert(alert)}>{resolvingAlertId === alert.id ? "Saving…" : "Mark as resolved"}</button>}</div></div>)}{alerts.length === 0 && <div className="empty-state compact"><span>✓</span><strong>No alerts yet</strong><small>FALL and SOS alerts from devices will appear here.</small></div>}</div>}
    {page === "history" && <><div className="data-table"><div className="table-head"><span>Time</span><span>Device</span><span>Activity</span><span>Confidence</span></div>{historyReadings.length ? [...historyReadings].reverse().map((item) => <div className="table-row" key={item.id}><span>{formatTime(item.recorded_at)}</span><span>{item.device_id}{item.source === "SIMULATION" ? " · SIMULATED" : ""}</span><strong>{activityNames[item.activity]}</strong><span>{item.source === "SIMULATION" || item.confidence == null ? "—" : `${Math.round(item.confidence*100)}%`}</span></div>) : <div className="empty-state compact"><span>⌁</span><strong>{historyLoading ? "Loading history" : "No telemetry records"}</strong><small>{device ? "Device data will appear here." : "Select a device to view its sensor history."}</small></div>}</div>{historyError && <div className="error-banner" role="alert">{historyError}</div>}{historyHasMore && <div className="history-pagination"><button className="secondary-button" disabled={historyLoading} onClick={() => void loadOlderHistory()}>{historyLoading ? "Loading…" : "Load older records"}</button></div>}</>}
    {page === "statistics" && (workspaceLoading
      ? <div className="empty-state compact" role="status"><span>◷</span><strong>Loading statistics</strong><small>Retrieving the latest records.</small></div>
      : <><div className="stats-cards"><MetricCard icon="⌁" label="ONLINE DEVICES" value={statistics?.devices_online ?? "—"} note={`${statistics?.devices_total ?? "—"} registered devices`} tone="blue"/><MetricCard icon="!" label="FALLS TODAY" value={statistics?.falls_today ?? "—"} note="FALL alerts" tone="rose"/><MetricCard icon="⌖" label="ACTIVITY TODAY" value={statistics?.activities_today ?? "—"} note="Recognized activity periods" tone="cyan"/><MetricCard icon="!" label="UNRESOLVED ALERTS" value={statistics?.unresolved_alerts ?? "—"} note={`${statistics?.sos_today ?? "—"} SOS today`} tone="green"/></div><div className="stats-breakdown"><section><h3>Activity distribution today</h3>{activityStats.length ? activityStats.map((item) => <div className="stat-line" key={item.activity}><span>{activityNames[item.activity] ?? item.activity}</span><strong>{item.count}</strong></div>) : <p>No data for today.</p>}</section><section><h3>Alerts in the last 7 days</h3>{alertStats.length ? alertStats.map((item, index) => <div className="stat-line" key={`${item.date}-${item.type}-${index}`}><span>{new Date(item.date).toLocaleDateString("en-US")} · {item.type === "SOS" ? "SOS" : "Fall"}</span><strong>{item.count}</strong></div>) : <p>No alerts recorded.</p>}</section></div></>)}
    {formError && <div className="error-banner" role="alert">{formError}</div>}
    {page === "devices" && <><form className="inline-form device-form" onSubmit={(event) => void addDevice(event)}><input aria-label="Device ID" placeholder="Device ID, e.g. esp32s3-01" value={deviceId} onChange={(event) => setDeviceId(event.target.value)} required/><input aria-label="Device name" placeholder="Display name" value={deviceName} onChange={(event) => setDeviceName(event.target.value)} required/>{userRole === "ADMIN" && <select aria-label="Assigned caregiver" value={deviceUserId} onChange={(event) => setDeviceUserId(event.target.value)}><option value="">Unassigned caregiver</option>{users.filter((item) => item.role === "CAREGIVER" && item.active).map((item) => <option key={item.id} value={item.id}>{item.name} · {item.email}</option>)}</select>}<button>+ Add device</button></form><div className="data-table"><div className={`table-head device-table-head ${userRole === "ADMIN" ? "admin-device-table" : ""}`}><span>Device ID</span><span>Device name</span>{userRole === "ADMIN" && <span>Caregiver</span>}<span>Status</span><span>Firmware</span><span>Last seen</span></div>{!workspaceLoading && devices.map((item) => <div className={`table-row device-table-row ${userRole === "ADMIN" ? "admin-device-table" : ""}`} key={item.device_id}><strong>{item.device_id}</strong><span>{item.display_name ?? "—"}</span>{userRole === "ADMIN" && <span>{users.find((person) => person.id === item.user_id)?.name ?? (item.user_id ? "Unknown" : "Unassigned")}</span>}<span className={`device-state ${item.online ? "online" : ""}`}><i />{item.online ? "Online" : "Offline"}</span><span>{item.firmware_version ?? "—"}</span><span>{formatTime(item.last_seen)}</span></div>)}{workspaceLoading && <div className="empty-state compact" role="status"><span>◷</span><strong>Loading devices</strong></div>}</div>{!workspaceLoading && !formError && devices.length === 0 && <div className="empty-state compact"><span>⌁</span><strong>No devices registered</strong></div>}</>}
    {page === "users" && <><form className="inline-form user-form" onSubmit={(event) => void addUser(event)}><input aria-label="Full name" placeholder="Full name" value={newName} onChange={(event) => setNewName(event.target.value)} required/><input aria-label="Email" type="email" placeholder="Email" value={newEmail} onChange={(event) => setNewEmail(event.target.value)} required/><input aria-label="Password" type="password" minLength={10} placeholder="Password (at least 10 characters)" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} required/><select aria-label="Role" value={newRole} onChange={(event) => setNewRole(event.target.value as "ADMIN" | "CAREGIVER")}><option value="CAREGIVER">Caregiver</option><option value="ADMIN">Administrator</option></select><button>+ Create account</button></form><div className="data-table"><div className="table-head user-table-head"><span>Full name</span><span>Email</span><span>Role</span><span>Status</span><span>Actions</span></div>{!workspaceLoading && users.map((item) => <div className="table-row user-table-row" key={item.id}><strong>{item.name}</strong><span>{item.email}</span><span>{item.role === "ADMIN" ? "Administrator" : "Caregiver"}</span><span>{item.active ? "Active" : "Disabled"}</span><button className="user-toggle" onClick={() => void toggleUser(item)}>{item.active ? "Disable" : "Enable"}</button></div>)}{workspaceLoading && <div className="empty-state compact" role="status"><span>◷</span><strong>Loading users</strong></div>}{!workspaceLoading && !formError && users.length === 0 && <div className="empty-state compact"><span>⌁</span><strong>No users found</strong></div>}</div></>}
    {selectedAlert && <AlertDetailModal alert={selectedAlert} onClose={() => setSelectedAlert(null)} />}
  </section>;
}

async function notify(event: FallEvent) {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  const content = notificationContent(event);
  const options = {
    body: `${content.body ? `${content.body} · ` : ""}${event.device_id} · ${formatTime(event.occurred_at)}`,
    icon: "/icons/fallwatch-192.png",
    badge: "/icons/fallwatch-192.png",
    tag: `fallwatch-${event.id}`,
    renotify: false,
    data: { url: "/?page=alerts" },
  };
  try {
    const registration = await navigator.serviceWorker?.ready;
    if (registration && "showNotification" in registration) {
      await registration.showNotification(content.title, options);
      return;
    }
  } catch {
    // Fall back to the page notification API on browsers without SW notifications.
  }
  const notice = new Notification(content.title, options);
  notice.onclick = () => { window.location.assign("/?page=alerts"); window.focus(); notice.close(); };
}

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}
