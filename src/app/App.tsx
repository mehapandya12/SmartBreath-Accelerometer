import { useRef, useState, useEffect, useCallback } from "react";

// =========================================================================
// CONFIG
// =========================================================================
const CONFIG = {
  filterAlpha: 0.15,
  minPeakDistanceMs: 1500,
  peakDetectWindow: 5,
  rollingWindowBreaths: 5,
  variabilityThreshold: 0.30,
  apneaTimeoutMs: 10000,
  minSignalAmplitude: 0.05,
};

const CLINICAL = {
  bradypneaBelow: 12,
  tachypneaAbove: 20,
};

// =========================================================================
// TYPES
// =========================================================================
interface Sample { t: number; value: number }
type StatusKind = "waiting" | "regular" | "irregular";

interface Status {
  kind: StatusKind;
  reason: string;
}

interface Metrics {
  bpm: number | null;
  peakCount: number;
  variability: number | null;
}

interface SessionSummary {
  durationSec: number;
  avgBpm: number | null;
  irregularPct: number;
  totalBreaths: number;
}

interface LogEntry {
  id: number;
  time: string;
  msg: string;
}

// =========================================================================
// BREATHING RING ANIMATION
// =========================================================================
function BreathingRing({ status, bpm }: { status: StatusKind; bpm: number | null }) {
  const ringColor =
    status === "regular" ? "#22c55e" :
    status === "irregular" ? "#f43f5e" :
    "#2dd4bf";

  const animDuration = bpm && bpm > 0 ? (60 / bpm).toFixed(2) + "s" : "4s";

  return (
    <div className="relative flex items-center justify-center" style={{ width: 160, height: 160 }}>
      {/* Outer pulse ring */}
      <div
        className="absolute rounded-full"
        style={{
          width: 160,
          height: 160,
          border: `2px solid ${ringColor}`,
          opacity: status === "waiting" ? 0.15 : 0.3,
          animation: status !== "waiting" ? `ringPulse ${animDuration} ease-in-out infinite` : "none",
        }}
      />
      {/* Middle ring */}
      <div
        className="absolute rounded-full"
        style={{
          width: 130,
          height: 130,
          border: `1.5px solid ${ringColor}`,
          opacity: status === "waiting" ? 0.25 : 0.5,
          animation: status !== "waiting" ? `ringPulse ${animDuration} ease-in-out infinite 0.3s` : "none",
        }}
      />
      {/* Core */}
      <div
        className="relative rounded-full flex flex-col items-center justify-center"
        style={{
          width: 100,
          height: 100,
          background: `radial-gradient(circle, ${ringColor}22 0%, ${ringColor}08 100%)`,
          border: `2px solid ${ringColor}`,
          boxShadow: `0 0 20px ${ringColor}40, inset 0 0 20px ${ringColor}15`,
          animation: status !== "waiting" ? `coreBreath ${animDuration} ease-in-out infinite` : "none",
          transition: "border-color 0.5s ease, box-shadow 0.5s ease",
        }}
      >
        <span className="text-2xl select-none">🫁</span>
      </div>
      <style>{`
        @keyframes ringPulse {
          0%, 100% { transform: scale(1); opacity: 0.3; }
          50% { transform: scale(1.06); opacity: 0.6; }
        }
        @keyframes coreBreath {
          0%, 100% { transform: scale(1); }
          50% { transform: scale(1.04); }
        }
      `}</style>
    </div>
  );
}

// =========================================================================
// METRIC CARD
// =========================================================================
function MetricCard({ label, value, unit, mono = true }: {
  label: string;
  value: string | number;
  unit?: string;
  mono?: boolean;
}) {
  return (
    <div className="flex-1 rounded-xl p-3 flex flex-col items-center gap-0.5"
      style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(45,212,191,0.08)" }}>
      <div className="flex items-baseline gap-0.5">
        <span className={`text-xl font-semibold text-foreground ${mono ? "font-mono" : ""}`}>{value}</span>
        {unit && <span className="text-xs text-muted-foreground ml-0.5 font-mono">{unit}</span>}
      </div>
      <span className="text-[10px] uppercase tracking-widest text-muted-foreground font-medium">{label}</span>
    </div>
  );
}

// =========================================================================
// SIGNAL CANVAS
// =========================================================================
function SignalCanvas({ filteredBuffer, peaks }: {
  filteredBuffer: Sample[];
  peaks: Sample[];
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth * dpr;
    const h = canvas.clientHeight * dpr;
    canvas.width = w;
    canvas.height = h;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);

    const recent = filteredBuffer.slice(-150);
    if (recent.length < 2) return;

    const values = recent.map(p => p.value);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const range = (max - min) || 1;

    // Draw grid lines
    ctx.strokeStyle = "rgba(45,212,191,0.06)";
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const y = (h / 4) * i;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    // Gradient fill under curve
    const gradient = ctx.createLinearGradient(0, 0, 0, h);
    gradient.addColorStop(0, "rgba(45,212,191,0.18)");
    gradient.addColorStop(1, "rgba(45,212,191,0)");

    ctx.beginPath();
    recent.forEach((p, i) => {
      const x = (i / (recent.length - 1)) * w;
      const y = h - ((p.value - min) / range) * h * 0.75 - h * 0.12;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    // Close path for fill
    ctx.lineTo(w, h);
    ctx.lineTo(0, h);
    ctx.closePath();
    ctx.fillStyle = gradient;
    ctx.fill();

    // Draw the signal line
    ctx.beginPath();
    ctx.strokeStyle = "#2dd4bf";
    ctx.lineWidth = 2 * dpr;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    recent.forEach((p, i) => {
      const x = (i / (recent.length - 1)) * w;
      const y = h - ((p.value - min) / range) * h * 0.75 - h * 0.12;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Mark peaks
    peaks.slice(-20).forEach(peak => {
      const idx = recent.findIndex(p => p.t === peak.t);
      if (idx === -1) return;
      const x = (idx / (recent.length - 1)) * w;
      const y = h - ((peak.value - min) / range) * h * 0.75 - h * 0.12;

      ctx.beginPath();
      ctx.arc(x, y, 4 * dpr, 0, Math.PI * 2);
      ctx.fillStyle = "#22c55e";
      ctx.fill();

      ctx.beginPath();
      ctx.arc(x, y, 7 * dpr, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(34,197,94,0.35)";
      ctx.lineWidth = 1.5 * dpr;
      ctx.stroke();
    });
  }, [filteredBuffer, peaks]);

  return (
    <canvas
      ref={canvasRef}
      style={{ width: "100%", height: 110, display: "block", borderRadius: 10 }}
    />
  );
}

// =========================================================================
// STATUS BADGE
// =========================================================================
function StatusBadge({ status }: { status: Status }) {
  const config = {
    regular: { bg: "rgba(34,197,94,0.12)", text: "#22c55e", label: "Regular Breathing", dot: "#22c55e" },
    irregular: { bg: "rgba(244,63,94,0.12)", text: "#f43f5e", label: "Irregular Breathing", dot: "#f43f5e" },
    waiting: { bg: "rgba(45,212,191,0.08)", text: "#6b8aaa", label: "Waiting for data", dot: "#2dd4bf" },
  }[status.kind];

  return (
    <div className="flex flex-col gap-1">
      <div
        className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full self-start"
        style={{ background: config.bg }}
      >
        <span
          className="w-2 h-2 rounded-full flex-shrink-0"
          style={{
            background: config.dot,
            boxShadow: `0 0 6px ${config.dot}80`,
            animation: status.kind !== "waiting" ? "dotPulse 1.5s ease-in-out infinite" : "none",
          }}
        />
        <span className="text-sm font-semibold tracking-tight" style={{ color: config.text }}>
          {config.label}
        </span>
      </div>
      <p className="text-xs leading-relaxed" style={{ color: "#6b8aaa" }}>{status.reason}</p>
      <style>{`
        @keyframes dotPulse {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.4; }
        }
      `}</style>
    </div>
  );
}

// =========================================================================
// SESSION SUMMARY
// =========================================================================
function SessionSummaryCard({ summary }: { summary: SessionSummary | null }) {
  if (!summary) return null;

  const { durationSec, avgBpm, irregularPct, totalBreaths } = summary;

  let headline: { kind: StatusKind; label: string; detail: string };
  if (totalBreaths < 2) {
    headline = {
      kind: "waiting",
      label: "Not Enough Data",
      detail: "Try again with the phone held firmly against your chest for at least 20–30 seconds.",
    };
  } else if (irregularPct >= 40) {
    headline = {
      kind: "irregular",
      label: "Irregular Pattern Detected",
      detail: `Your breathing was irregular for ${irregularPct}% of this session. Consider a slow breathing exercise.`,
    };
  } else {
    headline = {
      kind: "regular",
      label: "Mostly Regular",
      detail: `Steady breathing for ${100 - irregularPct}% of this session — nice and even.`,
    };
  }

  const colors = {
    regular: "#22c55e",
    irregular: "#f43f5e",
    waiting: "#6b8aaa",
  };

  const mins = Math.floor(durationSec / 60);
  const secs = durationSec % 60;
  const durationLabel = mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;

  return (
    <div
      className="rounded-2xl p-4 flex flex-col gap-3"
      style={{
        background: "#0e1c30",
        border: `1px solid ${colors[headline.kind]}30`,
        boxShadow: `0 0 20px ${colors[headline.kind]}10`,
      }}
    >
      <div className="flex items-center justify-between">
        <span className="text-sm font-semibold tracking-wide uppercase text-muted-foreground">Session Summary</span>
      </div>

      <div className="flex flex-col gap-1">
        <span className="text-base font-semibold" style={{ color: colors[headline.kind] }}>
          {headline.label}
        </span>
        <p className="text-xs leading-relaxed" style={{ color: "#6b8aaa" }}>{headline.detail}</p>
      </div>

      <div className="flex gap-2">
        <MetricCard label="Duration" value={durationLabel} mono />
        <MetricCard label="Avg bpm" value={avgBpm?.toFixed(1) ?? "--"} mono />
        <MetricCard label="Irregular" value={`${irregularPct}%`} mono />
      </div>
    </div>
  );
}

// =========================================================================
// MAIN APP
// =========================================================================
export default function App() {
  const [monitoring, setMonitoring] = useState(false);
  const [status, setStatus] = useState<Status>({
    kind: "waiting",
    reason: "Tap Start Monitoring to begin.",
  });
  const [metrics, setMetrics] = useState<Metrics>({ bpm: null, peakCount: 0, variability: null });
  const [filteredBuffer, setFilteredBuffer] = useState<Sample[]>([]);
  const [peaks, setPeaks] = useState<Sample[]>([]);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [summary, setSummary] = useState<SessionSummary | null>(null);
  const [activeTab, setActiveTab] = useState<"monitor" | "log">("monitor");

  // Mutable refs for hot-path sensor data (avoid re-render overhead)
  const rawBufferRef = useRef<Sample[]>([]);
  const filteredBufferRef = useRef<Sample[]>([]);
  const peaksRef = useRef<Sample[]>([]);
  const lastPeakCheckIndexRef = useRef(0);
  const smoothedPrevRef = useRef<number | null>(null);
  const apneaTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sessionRef = useRef({
    startTime: 0,
    bpmReadings: [] as number[],
    regularEvals: 0,
    irregularEvals: 0,
  });
  const logIdRef = useRef(0);
  const monitoringRef = useRef(false);
  const frameRef = useRef<number | null>(null);

  // Sync React state from refs periodically to avoid per-sample re-renders
  useEffect(() => {
    if (!monitoring) return;
    const tick = () => {
      setFilteredBuffer([...filteredBufferRef.current]);
      setPeaks([...peaksRef.current]);
      frameRef.current = requestAnimationFrame(tick);
    };
    frameRef.current = requestAnimationFrame(tick);
    return () => {
      if (frameRef.current) cancelAnimationFrame(frameRef.current);
    };
  }, [monitoring]);

  const addLog = useCallback((msg: string) => {
    const time = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    setLogs(prev => [{ id: logIdRef.current++, time, msg }, ...prev.slice(0, 49)]);
  }, []);

  const setStatusLocal = useCallback((kind: StatusKind, reason: string) => {
    setStatus({ kind, reason });
  }, []);

  const resetApneaTimer = useCallback(() => {
    if (apneaTimerRef.current) clearTimeout(apneaTimerRef.current);
    if (!monitoringRef.current) return;
    apneaTimerRef.current = setTimeout(() => {
      setStatusLocal("irregular", `Possible apnea: no chest movement detected for ${CONFIG.apneaTimeoutMs / 1000}s.`);
      addLog("Irregular — possible apnea (no movement detected)");
      sessionRef.current.irregularEvals++;
    }, CONFIG.apneaTimeoutMs);
  }, [addLog, setStatusLocal]);

  const avgOfWindow = (centerIndex: number, span: number) => {
    const buf = filteredBufferRef.current;
    const start = Math.max(0, centerIndex - span);
    const end = Math.min(buf.length - 1, centerIndex + span);
    let sum = 0, count = 0;
    for (let k = start; k <= end; k++) { sum += buf[k].value; count++; }
    return sum / count;
  };

  const evaluateBreathingPattern = useCallback(() => {
    const ps = peaksRef.current;
    setMetrics(m => ({ ...m, peakCount: ps.length }));

    if (ps.length < 2) {
      setStatusLocal("waiting", "Waiting for at least 2 breaths to calculate rate…");
      return;
    }

    const recentPeaks = ps.slice(-CONFIG.rollingWindowBreaths - 1);
    const intervals: number[] = [];
    for (let i = 1; i < recentPeaks.length; i++) {
      intervals.push(recentPeaks[i].t - recentPeaks[i - 1].t);
    }

    const avgIntervalMs = intervals.reduce((a, b) => a + b, 0) / intervals.length;
    const bpm = 60000 / avgIntervalMs;
    sessionRef.current.bpmReadings.push(bpm);

    const lastInterval = intervals[intervals.length - 1];
    const deviation = Math.abs(lastInterval - avgIntervalMs) / avgIntervalMs;

    setMetrics({
      bpm: parseFloat(bpm.toFixed(1)),
      peakCount: ps.length,
      variability: parseFloat((deviation * 100).toFixed(0)),
    });

    const isBradypnea = bpm < CLINICAL.bradypneaBelow;
    const isTachypnea = bpm > CLINICAL.tachypneaAbove;
    const isVariable = deviation > CONFIG.variabilityThreshold && intervals.length >= CONFIG.rollingWindowBreaths;

    if (isBradypnea) {
      setStatusLocal("irregular", `Bradypnea — ${bpm.toFixed(1)} bpm is below the 12 bpm threshold (StatPearls NBK470309).`);
      addLog(`Irregular — bradypnea at ${bpm.toFixed(1)} bpm`);
      sessionRef.current.irregularEvals++;
    } else if (isTachypnea) {
      setStatusLocal("irregular", `Tachypnea — ${bpm.toFixed(1)} bpm exceeds the 20 bpm threshold (StatPearls NBK470309).`);
      addLog(`Irregular — tachypnea at ${bpm.toFixed(1)} bpm`);
      sessionRef.current.irregularEvals++;
    } else if (isVariable) {
      setStatusLocal("irregular", `Irregular rhythm — last breath deviated ${(deviation * 100).toFixed(0)}% from recent average interval.`);
      addLog(`Irregular — interval deviation ${(deviation * 100).toFixed(0)}%`);
      sessionRef.current.irregularEvals++;
    } else {
      setStatusLocal("regular", `Eupnea — rate and rhythm within resting range (12–20 bpm).`);
      sessionRef.current.regularEvals++;
    }
  }, [addLog, setStatusLocal]);

  const checkForPeak = useCallback(() => {
    const buf = filteredBufferRef.current;
    const w = CONFIG.peakDetectWindow;
    const n = buf.length;
    const i = n - w - 1;
    if (i < w) return;
    if (i <= lastPeakCheckIndexRef.current) return;

    const candidate = buf[i];
    let isPeak = true;

    for (let k = i - w; k <= i + w; k++) {
      if (k === i) continue;
      if (buf[k].value > candidate.value) { isPeak = false; break; }
    }

    if (isPeak) {
      const amplitude = Math.abs(candidate.value - avgOfWindow(i, w * 2));
      const lastPeak = peaksRef.current[peaksRef.current.length - 1];
      const tooClose = lastPeak && (candidate.t - lastPeak.t) < CONFIG.minPeakDistanceMs;

      if (amplitude >= CONFIG.minSignalAmplitude && !tooClose) {
        peaksRef.current = [...peaksRef.current, candidate];
        lastPeakCheckIndexRef.current = i;
        resetApneaTimer();
        evaluateBreathingPattern();
      }
    }
  }, [evaluateBreathingPattern, resetApneaTimer]);

  const handleMotion = useCallback((event: DeviceMotionEvent) => {
    const acc = event.accelerationIncludingGravity;
    if (!acc || acc.z === null) return;

    const t = Date.now();
    const rawValue = acc.z!;

    rawBufferRef.current.push({ t, value: rawValue });
    if (rawBufferRef.current.length > 2000) rawBufferRef.current.shift();

    const prev = smoothedPrevRef.current;
    const smoothed = prev === null
      ? rawValue
      : CONFIG.filterAlpha * rawValue + (1 - CONFIG.filterAlpha) * prev;
    smoothedPrevRef.current = smoothed;

    filteredBufferRef.current.push({ t, value: smoothed });
    if (filteredBufferRef.current.length > 2000) filteredBufferRef.current.shift();

    checkForPeak();
  }, [checkForPeak]);

  const startMonitoring = useCallback(async () => {
    // iOS 13+ permission
    const DME = DeviceMotionEvent as unknown as { requestPermission?: () => Promise<string> };
    if (typeof DME.requestPermission === "function") {
      try {
        const state = await DME.requestPermission();
        if (state !== "granted") {
          addLog("Motion permission denied.");
          return;
        }
      } catch (err: unknown) {
        addLog("Error requesting motion permission: " + (err instanceof Error ? err.message : String(err)));
        return;
      }
    }

    if (!window.DeviceMotionEvent) {
      addLog("DeviceMotion not supported on this device or browser.");
      return;
    }

    rawBufferRef.current = [];
    filteredBufferRef.current = [];
    peaksRef.current = [];
    lastPeakCheckIndexRef.current = 0;
    smoothedPrevRef.current = null;
    sessionRef.current = { startTime: Date.now(), bpmReadings: [], regularEvals: 0, irregularEvals: 0 };

    setMetrics({ bpm: null, peakCount: 0, variability: null });
    setFilteredBuffer([]);
    setPeaks([]);
    setSummary(null);
    setStatusLocal("waiting", "Detecting your breathing pattern…");

    monitoringRef.current = true;
    setMonitoring(true);
    window.addEventListener("devicemotion", handleMotion);
    resetApneaTimer();
    addLog("Monitoring started — hold phone against chest.");
  }, [addLog, handleMotion, resetApneaTimer, setStatusLocal]);

  const stopMonitoring = useCallback(() => {
    monitoringRef.current = false;
    setMonitoring(false);
    window.removeEventListener("devicemotion", handleMotion);
    if (apneaTimerRef.current) clearTimeout(apneaTimerRef.current);

    const s = sessionRef.current;
    const durationSec = Math.round((Date.now() - s.startTime) / 1000);
    const totalEvals = s.regularEvals + s.irregularEvals;
    const irregularPct = totalEvals > 0 ? Math.round((s.irregularEvals / totalEvals) * 100) : 0;
    const avgBpm = s.bpmReadings.length > 0
      ? s.bpmReadings.reduce((a, b) => a + b, 0) / s.bpmReadings.length
      : null;

    setSummary({ durationSec, avgBpm, irregularPct, totalBreaths: peaksRef.current.length });
    setStatusLocal("waiting", "Session ended. Tap Start to monitor again.");
    addLog("Monitoring stopped.");
  }, [addLog, handleMotion, setStatusLocal]);

  return (
    <div
      className="min-h-screen w-full flex justify-center"
      style={{ background: "#07101f", fontFamily: "'DM Sans', system-ui, sans-serif" }}
    >
      <div className="w-full max-w-sm flex flex-col pb-12 px-4 pt-6">

        {/* Header */}
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-3">
            <div
              className="w-10 h-10 rounded-2xl flex items-center justify-center text-lg flex-shrink-0"
              style={{
                background: "linear-gradient(135deg, #2dd4bf 0%, #22c55e 100%)",
                boxShadow: "0 0 20px rgba(45,212,191,0.35)",
              }}
            >
              🫁
            </div>
            <div>
              <h1 className="text-lg font-semibold tracking-tight text-foreground leading-none">SmartBreath</h1>
              <p className="text-[11px] mt-0.5" style={{ color: "#6b8aaa" }}>Real-time breathing monitor</p>
            </div>
          </div>
          {monitoring && (
            <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full"
              style={{ background: "rgba(34,197,94,0.1)", border: "1px solid rgba(34,197,94,0.2)" }}>
              <span className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse" />
              <span className="text-[10px] text-green-400 font-semibold tracking-wider uppercase">Live</span>
            </div>
          )}
        </div>

        {/* Breathing ring + status */}
        <div
          className="rounded-2xl flex flex-col items-center gap-4 py-7 mb-4"
          style={{ background: "#0e1c30", border: "1px solid rgba(45,212,191,0.08)" }}
        >
          <BreathingRing status={status.kind} bpm={metrics.bpm} />
          <StatusBadge status={status} />
        </div>

        {/* Metrics */}
        <div className="flex gap-2 mb-4">
          <MetricCard
            label="Breaths/min"
            value={metrics.bpm?.toFixed(1) ?? "--"}
          />
          <MetricCard
            label="Detected"
            value={metrics.peakCount}
          />
          <MetricCard
            label="Deviation"
            value={metrics.variability !== null ? `${metrics.variability}%` : "--"}
          />
        </div>

        {/* Signal canvas */}
        <div
          className="rounded-2xl p-3 mb-4"
          style={{ background: "#0e1c30", border: "1px solid rgba(45,212,191,0.08)" }}
        >
          <div className="flex items-center justify-between mb-2">
            <span className="text-[10px] uppercase tracking-widest font-medium" style={{ color: "#6b8aaa" }}>
              Chest Movement Signal
            </span>
            {monitoring && (
              <span className="text-[10px] font-mono" style={{ color: "#2dd4bf" }}>
                {filteredBuffer.length} samples
              </span>
            )}
          </div>
          <SignalCanvas filteredBuffer={filteredBuffer} peaks={peaks} />
        </div>

        {/* Control button */}
        <button
          onClick={monitoring ? stopMonitoring : startMonitoring}
          className="w-full py-4 rounded-2xl text-sm font-semibold tracking-wide transition-all duration-200 mb-4"
          style={monitoring ? {
            background: "rgba(244,63,94,0.12)",
            border: "1px solid rgba(244,63,94,0.3)",
            color: "#f43f5e",
            boxShadow: "0 0 20px rgba(244,63,94,0.1)",
          } : {
            background: "linear-gradient(135deg, #2dd4bf 0%, #22c55e 100%)",
            border: "none",
            color: "#07101f",
            boxShadow: "0 0 24px rgba(45,212,191,0.35)",
          }}
        >
          {monitoring ? "Stop Monitoring" : "Start Monitoring"}
        </button>

        {/* Session summary */}
        {summary && <div className="mb-4"><SessionSummaryCard summary={summary} /></div>}

        {/* Tabs: instructions / log */}
        <div className="rounded-2xl overflow-hidden" style={{ background: "#0e1c30", border: "1px solid rgba(45,212,191,0.08)" }}>
          <div className="flex border-b" style={{ borderColor: "rgba(45,212,191,0.08)" }}>
            {(["monitor", "log"] as const).map(tab => (
              <button
                key={tab}
                onClick={() => setActiveTab(tab)}
                className="flex-1 py-2.5 text-xs font-semibold uppercase tracking-widest transition-colors"
                style={{
                  color: activeTab === tab ? "#2dd4bf" : "#6b8aaa",
                  background: activeTab === tab ? "rgba(45,212,191,0.06)" : "transparent",
                  border: "none",
                  borderBottom: activeTab === tab ? "2px solid #2dd4bf" : "2px solid transparent",
                  cursor: "pointer",
                }}
              >
                {tab === "monitor" ? "How to Use" : "Event Log"}
              </button>
            ))}
          </div>

          {activeTab === "monitor" ? (
            <div className="p-4">
              <p className="text-xs leading-relaxed" style={{ color: "#94aec6" }}>
                <span className="text-foreground font-medium">1. Position.</span> Lay your phone flat against your chest or upper abdomen, screen facing away. Your hand or waistband can hold it in place.
              </p>
              <p className="text-xs leading-relaxed mt-3" style={{ color: "#94aec6" }}>
                <span className="text-foreground font-medium">2. Start.</span> Tap <em>Start Monitoring</em> and breathe normally for 20–30 seconds. The accelerometer detects subtle chest movement with each breath.
              </p>
              <p className="text-xs leading-relaxed mt-3" style={{ color: "#94aec6" }}>
                <span className="text-foreground font-medium">3. Observe.</span> SmartBreath classifies your breathing in real time against clinical thresholds (eupnea 12–20 bpm, bradypnea &lt;12, tachypnea &gt;20).
              </p>
              <p className="text-xs leading-relaxed mt-3" style={{ color: "#4a6a8a", fontStyle: "italic" }}>
                Classification follows Porter &amp; Graham, "Abnormal Respirations," StatPearls NBK470309. Educational use only — not a medical device.
              </p>
            </div>
          ) : (
            <div
              className="p-3 h-40 overflow-y-auto"
              style={{ scrollbarWidth: "none" }}
            >
              {logs.length === 0 ? (
                <p className="text-xs" style={{ color: "#4a6a8a", fontFamily: "'DM Mono', monospace" }}>
                  No events yet…
                </p>
              ) : logs.map(entry => (
                <div key={entry.id} className="flex gap-2 mb-1">
                  <span className="text-[10px] flex-shrink-0 mt-0.5" style={{ color: "#4a6a8a", fontFamily: "'DM Mono', monospace" }}>
                    {entry.time}
                  </span>
                  <span className="text-[11px] leading-relaxed" style={{ color: "#94aec6", fontFamily: "'DM Mono', monospace" }}>
                    {entry.msg}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
