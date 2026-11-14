'use client';

import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react';
import jsPDF from 'jspdf';
import { useVideoAnalysis, videoClass, videoTime, type VideoFrame } from './useVideoAnalysis';

// ─── Types ────────────────────────────────────────────────────────────────────

type DiseaseClass =
  | 'Bacterial Leaf Blight'
  | 'Bacterial Leaf Streak'
  | 'Blast (Leaf Blast)'
  | 'Brown Spot'
  | 'Dead Heart'
  | 'Downy Mildew'
  | 'Tungro';

interface Detection {
  id: string;
  timestamp: string;
  disease: DiseaseClass;
  confidence: number;
  lat: number;
  lng: number;
  frameId: string;
}

interface BBox {
  x1: number; y1: number; x2: number; y2: number;
  label: string; conf: string; color: string;
}

type StreamState  = 'Connected' | 'Disconnected' | 'Connecting';

// ─── Constants ────────────────────────────────────────────────────────────────

const DISEASES: DiseaseClass[] = [
  'Bacterial Leaf Blight', 'Bacterial Leaf Streak',
  'Blast (Leaf Blast)', 'Brown Spot', 'Dead Heart', 'Downy Mildew', 'Tungro',
];

const ABBREV: Record<DiseaseClass, string> = {
  'Bacterial Leaf Blight': 'BLB',  'Bacterial Leaf Streak': 'BLS',
  'Blast (Leaf Blast)': 'BLAST',   'Brown Spot': 'BS',
  'Dead Heart': 'DH',              'Downy Mildew': 'DM',
  'Tungro': 'TUN',
};

const BASE_LAT = 3.1209;
const BASE_LNG = 101.6559;

const BACKEND_URL = process.env.NEXT_PUBLIC_BACKEND_URL ?? 'http://localhost:8000';
const WS_URL      = BACKEND_URL.replace(/^http/, 'ws') + '/ws';

// Maps backend hyphenated class names → dashboard display names (omits 'normal')
const DISEASE_MAP: Partial<Record<string, DiseaseClass>> = {
  'bacterial-leaf-blight':  'Bacterial Leaf Blight',
  'bacterial-leaf-streak':  'Bacterial Leaf Streak',
  'blast':                  'Blast (Leaf Blast)',
  'brown-spot':             'Brown Spot',
  'dead-heart':             'Dead Heart',
  'downy-mildew':           'Downy Mildew',
  'tungro':                 'Tungro',
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

function rand(min: number, max: number) { return Math.random() * (max - min) + min; }

let counter = 0;
function makeDetection(offsetMs = 0): Detection {
  counter++;
  return {
    id: `DET-${String(counter).padStart(4, '0')}`,
    timestamp: new Date(Date.now() - offsetMs).toISOString(),
    disease: DISEASES[Math.floor(Math.random() * DISEASES.length)],
    confidence: rand(0.53, 0.97),
    lat: BASE_LAT + rand(-0.0009, 0.0009),
    lng: BASE_LNG + rand(-0.0009, 0.0009),
    frameId: `F${String(Math.floor(rand(100, 9999))).padStart(4, '0')}`,
  };
}

function buildInitialDetections(): Detection[] {
  return [
    { ...makeDetection(0),       disease: 'Bacterial Leaf Blight',  confidence: 0.91 },
    { ...makeDetection(5500),    disease: 'Blast (Leaf Blast)',      confidence: 0.94 },
    { ...makeDetection(11000),   disease: 'Brown Spot',              confidence: 0.86 },
    { ...makeDetection(16500),   disease: 'Tungro',                  confidence: 0.78 },
    { ...makeDetection(22000),   disease: 'Bacterial Leaf Blight',   confidence: 0.83 },
    { ...makeDetection(27500),   disease: 'Downy Mildew',            confidence: 0.71 },
    { ...makeDetection(33000),   disease: 'Tungro',                  confidence: 0.67 },
    { ...makeDetection(38500),   disease: 'Brown Spot',              confidence: 0.62 },
    { ...makeDetection(44000),   disease: 'Dead Heart',              confidence: 0.58 },
    { ...makeDetection(49500),   disease: 'Bacterial Leaf Streak',   confidence: 0.88 },
    { ...makeDetection(55000),   disease: 'Downy Mildew',            confidence: 0.75 },
    { ...makeDetection(60500),   disease: 'Blast (Leaf Blast)',      confidence: 0.82 },
    { ...makeDetection(66000),   disease: 'Blast (Leaf Blast)',      confidence: 0.55 },
    { ...makeDetection(71500),   disease: 'Brown Spot',              confidence: 0.79 },
    { ...makeDetection(77000),   disease: 'Tungro',                  confidence: 0.61 },
    { ...makeDetection(82500),   disease: 'Dead Heart',              confidence: 0.92 },
    { ...makeDetection(88000),   disease: 'Downy Mildew',            confidence: 0.64 },
    { ...makeDetection(93500),   disease: 'Bacterial Leaf Blight',   confidence: 0.89 },
    { ...makeDetection(99000),   disease: 'Blast (Leaf Blast)',      confidence: 0.77 },
    { ...makeDetection(104500),  disease: 'Brown Spot',              confidence: 0.53 },
    { ...makeDetection(110000),  disease: 'Bacterial Leaf Blight',   confidence: 0.96 },
    { ...makeDetection(115500),  disease: 'Bacterial Leaf Streak',   confidence: 0.69 },
    { ...makeDetection(121000),  disease: 'Tungro',                  confidence: 0.84 },
    { ...makeDetection(126500),  disease: 'Dead Heart',              confidence: 0.73 },
    { ...makeDetection(132000),  disease: 'Dead Heart',              confidence: 0.60 },
    { ...makeDetection(137500),  disease: 'Brown Spot',              confidence: 0.91 },
    { ...makeDetection(143000),  disease: 'Blast (Leaf Blast)',      confidence: 0.87 },
    { ...makeDetection(148500),  disease: 'Downy Mildew',            confidence: 0.57 },
    { ...makeDetection(154000),  disease: 'Bacterial Leaf Blight',   confidence: 0.95 },
    { ...makeDetection(159500),  disease: 'Tungro',                  confidence: 0.66 },
    { ...makeDetection(165000),  disease: 'Tungro',                  confidence: 0.80 },
    { ...makeDetection(170500),  disease: 'Brown Spot',              confidence: 0.74 },
    { ...makeDetection(176000),  disease: 'Dead Heart',              confidence: 0.54 },
    { ...makeDetection(181500),  disease: 'Bacterial Leaf Streak',   confidence: 0.93 },
    { ...makeDetection(187000),  disease: 'Blast (Leaf Blast)',      confidence: 0.68 },
    { ...makeDetection(192500),  disease: 'Bacterial Leaf Streak',   confidence: 0.85 },
    { ...makeDetection(198000),  disease: 'Downy Mildew',            confidence: 0.76 },
    { ...makeDetection(203500),  disease: 'Brown Spot',              confidence: 0.59 },
    { ...makeDetection(209000),  disease: 'Bacterial Leaf Blight',   confidence: 0.90 },
    { ...makeDetection(214500),  disease: 'Brown Spot',              confidence: 0.81 },
  ];
}

function getSev(conf: number) {
  if (conf >= 0.80) return { text: '#dc2626', bg: 'rgba(220,38,38,0.08)',  border: 'rgba(220,38,38,0.18)' };
  if (conf >= 0.65) return { text: '#d97706', bg: 'rgba(217,119,6,0.09)', border: 'rgba(217,119,6,0.20)' };
  return               { text: '#16a34a', bg: 'rgba(22,163,74,0.08)',  border: 'rgba(22,163,74,0.18)' };
}

function fmtTime(iso: string) {
  return new Date(iso).toLocaleTimeString('en-MY', { hour12: false });
}
function fmtCoords(lat: number, lng: number) {
  return `${lat.toFixed(4)}°N  ${lng.toFixed(4)}°E`;
}
function fmtDuration(sec: number) {
  const m = Math.floor(sec / 60).toString().padStart(2, '0');
  const s = (sec % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

// ─── Design tokens ────────────────────────────────────────────────────────────

const T = {
  pageBg:    '#f1f5f9',
  panel:     '#ffffff',
  border:    '#e5e7eb',
  text:      '#111827',
  textSec:   '#374151',
  textMuted: '#6b7280',
  textFaint: '#9ca3af',
  shadow:    '0 1px 3px rgba(0,0,0,0.06), 0 0 0 1px rgba(0,0,0,0.04)',
} as const;

const card: React.CSSProperties = {
  background: T.panel, borderRadius: 10, boxShadow: T.shadow, overflow: 'hidden',
};
const cardHead: React.CSSProperties = {
  display: 'flex', alignItems: 'center', justifyContent: 'space-between',
  padding: '12px 14px', gap: 10, flexWrap: 'wrap', borderBottom: `1px solid ${T.border}`, flexShrink: 0,
};
const panelTitle: React.CSSProperties = {
  fontSize: 14, fontWeight: 700, color: T.text, letterSpacing: '0.01em',
};

// ─── GPS Map (compact: W=260 H=110 for 280px sidebar) ───────────────────────

function GPSMap({ detections }: { detections: Detection[] }) {
  const W = 260, H = 110;
  const latMin = BASE_LAT - 0.0012, latMax = BASE_LAT + 0.0012;
  const lngMin = BASE_LNG - 0.0012, lngMax = BASE_LNG + 0.0012;
  const toX = (lng: number) => ((lng - lngMin) / (lngMax - lngMin)) * W;
  const toY = (lat: number) => ((latMax - lat) / (latMax - latMin)) * H;

  return (
    <svg width="100%" viewBox={`0 0 ${W} ${H}`} style={{ display: 'block', borderRadius: 6 }}>
      <rect width={W} height={H} fill="#f9fafb" rx={6} />
      {Array.from({ length: 6 }).map((_, i) => (
        <line key={`h${i}`} x1={0} y1={(H / 5) * i} x2={W} y2={(H / 5) * i} stroke="#e5e7eb" strokeWidth={0.5} />
      ))}
      {Array.from({ length: 8 }).map((_, i) => (
        <line key={`v${i}`} x1={(W / 7) * i} y1={0} x2={(W / 7) * i} y2={H} stroke="#e5e7eb" strokeWidth={0.5} />
      ))}
      {/* Farm boundary */}
      <rect x={52} y={22} width={156} height={66} rx={3}
        fill="rgba(22,163,74,0.05)" stroke="rgba(22,163,74,0.22)" strokeWidth={1} strokeDasharray="4,3" />
      {/* Detection dots */}
      {detections.slice(0, 25).map((d) => {
        const sev = getSev(d.confidence);
        const x = toX(d.lng), y = toY(d.lat);
        return (
          <g key={d.id}>
            <circle cx={x} cy={y} r={4.5} fill={sev.text} opacity={0.09} />
            <circle cx={x} cy={y} r={2}   fill={sev.text} opacity={0.9} />
          </g>
        );
      })}
      {/* Drone crosshair */}
      <line x1={W/2-5} y1={H/2} x2={W/2+5} y2={H/2} stroke="#2563eb" strokeWidth={0.9} opacity={0.5} />
      <line x1={W/2} y1={H/2-5} x2={W/2} y2={H/2+5} stroke="#2563eb" strokeWidth={0.9} opacity={0.5} />
      <circle cx={W/2} cy={H/2} r={3} fill="none" stroke="#2563eb" strokeWidth={0.9} opacity={0.5} />
    </svg>
  );
}

// ─── Telemetry Card ───────────────────────────────────────────────────────────

function TelCard({ label, value, unit, bar, barColor }: {
  label: string; value: string | number; unit: string; bar?: number; barColor?: string;
}) {
  return (
    <div style={{
      flex: 1, minWidth: 0, background: T.pageBg,
      border: `1px solid ${T.border}`, borderRadius: 7, padding: '7px 9px',
    }}>
      <div style={{ fontSize: 9, color: T.textMuted, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.07em', marginBottom: 3 }}>
        {label}
      </div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 3 }}>
        <span className="mono" style={{ fontSize: 16, fontWeight: 700, color: T.text, fontVariantNumeric: 'tabular-nums', lineHeight: 1.1 }}>
          {value}
        </span>
        <span style={{ fontSize: 9, color: T.textFaint }}>{unit}</span>
      </div>
      {bar !== undefined && (
        <div style={{ marginTop: 5, height: 3, background: T.border, borderRadius: 99, overflow: 'hidden' }}>
          <div style={{
            height: '100%', width: `${Math.min(100, bar)}%`,
            background: barColor ?? '#16a34a', borderRadius: 99, transition: 'width 0.8s ease',
          }} />
        </div>
      )}
    </div>
  );
}

// ─── Mock bounding boxes ──────────────────────────────────────────────────────

const MOCK_BOXES = [
  { x: 72,  y: 52,  w: 112, h: 78, label: 'BLB',   conf: '91%', color: '#dc2626' },
  { x: 310, y: 130, w: 90,  h: 68, label: 'BLAST', conf: '74%', color: '#d97706' },
  { x: 420, y: 72,  w: 76,  h: 60, label: 'BS',    conf: '63%', color: '#16a34a' },
];

// ─── Dashboard ────────────────────────────────────────────────────────────────

export default function Dashboard() {
  const wsRef      = useRef<WebSocket | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const video = useVideoAnalysis();
  const [pdfError, setPdfError] = useState('');
  const [exportingPDF, setExportingPDF] = useState(false);

  const [streaming, setStreaming]       = useState(false);
  const [streamState, setStreamState]   = useState<StreamState>('Disconnected');
  const [detections, setDetections]     = useState<Detection[]>([]);
  const [newIds, setNewIds]             = useState<Set<string>>(new Set());
  const [flightSec, setFlightSec]       = useState(847);
  const [mapKey, setMapKey]             = useState(0);
  const [rtmpUrl, setRtmpUrl]           = useState('rtmp://192.168.1.42:1935/live');
  const [currentFrameId, setCurrentFrameId] = useState('F0000');
  const [frameRate, setFrameRate]       = useState(0.2); // frames/sec

  const [uploadedImage, setUploadedImage]         = useState<string | null>(null);
  const [uploadedImageSize, setUploadedImageSize] = useState<{ w: number; h: number }>({ w: 640, h: 640 });
  const [imageBboxes, setImageBboxes]             = useState<BBox[]>([]);
  const [isAnalyzing, setIsAnalyzing]             = useState(false);

  useLayoutEffect(() => { setDetections(buildInitialDetections()); }, []);

  useEffect(() => {
    const t = setInterval(() => setFlightSec(s => s + 1), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const t = setInterval(() => {
      setMapKey(k => k + 1);
      setCurrentFrameId(`F${String(Math.floor(rand(1000, 9999))).padStart(4, '0')}`);
      setFrameRate(+(rand(0.18, 0.25)).toFixed(2));
    }, 2000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!streaming) return;

    let mockInterval: ReturnType<typeof setInterval> | null = null;

    const addDetections = (incoming: Detection[]) => {
      if (incoming.length === 0) return;
      setDetections(prev => [...incoming, ...prev]);
      setNewIds(prev => {
        const n = new Set(prev);
        incoming.forEach(d => n.add(d.id));
        return n;
      });
      incoming.forEach(d =>
        setTimeout(() => setNewIds(prev => { const n = new Set(prev); n.delete(d.id); return n; }), 1200)
      );
    };

    const startMockFallback = () => {
      mockInterval = setInterval(() => addDetections([makeDetection(0)]), 5500);
    };

    const ws = new WebSocket(WS_URL);
    wsRef.current = ws;

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data as string);
        if (msg.type !== 'detections') return;
        const mapped: Detection[] = (msg.data as Array<{
          frame_id: string; timestamp: string; disease: string;
          confidence: number; lat: number; lng: number;
        }>).flatMap((e) => {
          const disease = DISEASE_MAP[e.disease];
          if (!disease) return [];
          return [{
            id:         `DET-${String(++counter).padStart(4, '0')}`,
            timestamp:  e.timestamp,
            disease,
            confidence: e.confidence,
            lat:        e.lat,
            lng:        e.lng,
            frameId:    e.frame_id,
          }];
        });
        addDetections(mapped);
      } catch { /* ignore malformed messages */ }
    };

    // Backend unreachable — fall back to mock interval silently
    ws.onerror = () => { ws.close(); startMockFallback(); };

    return () => {
      ws.close();
      wsRef.current = null;
      if (mockInterval) clearInterval(mockInterval);
    };
  }, [streaming]);

  const handleStreamToggle = useCallback(() => {
    if (streaming) {
      fetch(`${BACKEND_URL}/stream/stop`, { method: 'POST' }).catch(() => {});
      wsRef.current?.close();
      setStreaming(false);
      setStreamState('Disconnected');
    } else {
      setStreamState('Connecting');
      fetch(`${BACKEND_URL}/stream/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rtmp_url: rtmpUrl }),
      })
        .then(() => { setStreaming(true); setStreamState('Connected'); })
        .catch(() => {
          // Backend unreachable — still start UI in mock mode
          setStreaming(true);
          setStreamState('Connected');
        });
    }
  }, [streaming, rtmpUrl]);

  const handleImageAnalyze = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';

    const objectUrl = URL.createObjectURL(file);

    // Resolve natural image dimensions before display
    const tmpImg = new window.Image();
    tmpImg.src = objectUrl;
    await new Promise<void>(resolve => { tmpImg.onload = () => resolve(); tmpImg.onerror = () => resolve(); });
    setUploadedImageSize({ w: tmpImg.naturalWidth || 640, h: tmpImg.naturalHeight || 640 });

    setUploadedImage(objectUrl);
    setImageBboxes([]);
    setIsAnalyzing(true);

    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await fetch(`${BACKEND_URL}/detect`, { method: 'POST', body: formData });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json() as {
        detections: Array<{
          frame_id: string; timestamp: string; disease: string;
          confidence: number; bbox: { x1: number; y1: number; x2: number; y2: number };
          lat: number; lng: number;
        }>;
        annotated_image?: string;
      };

      // Replace raw upload with model-annotated image (YOLO's own rendering)
      if (data.annotated_image) {
        URL.revokeObjectURL(objectUrl);
        setUploadedImage(`data:image/jpeg;base64,${data.annotated_image}`);
      }

      const boxes: BBox[] = data.detections.map(d => {
        const displayDisease = DISEASE_MAP[d.disease];
        const label = displayDisease ? ABBREV[displayDisease] : d.disease.slice(0, 6).toUpperCase();
        const sev = getSev(d.confidence);
        return { x1: d.bbox.x1, y1: d.bbox.y1, x2: d.bbox.x2, y2: d.bbox.y2, label, conf: `${Math.round(d.confidence * 100)}%`, color: sev.text };
      });
      setImageBboxes(boxes);

      // Add to detection log only when not streaming (WebSocket handles it when streaming)
      if (!streaming) {
        const mapped: Detection[] = data.detections.flatMap(e => {
          const disease = DISEASE_MAP[e.disease];
          if (!disease) return [];
          return [{
            id:         `DET-${String(++counter).padStart(4, '0')}`,
            timestamp:  e.timestamp,
            disease,
            confidence: e.confidence,
            lat:        e.lat,
            lng:        e.lng,
            frameId:    e.frame_id,
          }];
        });
        if (mapped.length > 0) {
          setDetections(prev => [...mapped, ...prev]);
          setNewIds(prev => { const n = new Set(prev); mapped.forEach(d => n.add(d.id)); return n; });
          mapped.forEach(d =>
            setTimeout(() => setNewIds(prev => { const n = new Set(prev); n.delete(d.id); return n; }), 1200)
          );
        }
      }
    } catch {
      // Backend unreachable — image displayed without boxes
    } finally {
      setIsAnalyzing(false);
    }
  }, [streaming]);

  const handleClearLog = useCallback(() => {
    setDetections([]);
    setNewIds(new Set());
  }, []);

  const exportCSV = useCallback(() => {
    const rows = ['ID,Timestamp,Disease Class,Confidence (%),Latitude,Longitude,Frame ID'];
    detections.forEach(d => {
      rows.push(`${d.id},${d.timestamp},"${d.disease}",${(d.confidence * 100).toFixed(1)},${d.lat.toFixed(6)},${d.lng.toFixed(6)},${d.frameId}`);
    });
    const blob = new Blob([rows.join('\n')], { type: 'text/csv' });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href = url; a.download = `detections_${new Date().toISOString().slice(0,10)}.csv`; a.click();
    URL.revokeObjectURL(url);
  }, [detections]);

  // Derived stats
  const totalDet     = detections.length;
  const avgConf      = totalDet > 0 ? detections.reduce((s, d) => s + d.confidence, 0) / totalDet : 0;
  const diseaseCount = detections.reduce<Record<string, number>>((acc, d) => {
    acc[d.disease] = (acc[d.disease] ?? 0) + 1; return acc;
  }, {});
  const topDisease      = Object.entries(diseaseCount).sort((a, b) => b[1] - a[1])[0];
  const framesProcessed = totalDet * 3 + 142;

  const exportPDF = useCallback(async () => {
    const sourceJob = video.visible ? video.job : null;
    if (video.visible && !sourceJob) return;
    setPdfError('');
    setExportingPDF(true);
    try {
    let savedFrames: VideoFrame[] = [];
    if (sourceJob) {
      // Read every saved frame, independently of the selected preview or polling delay.
      const response = await fetch(`${BACKEND_URL}/video/jobs/${sourceJob.id}/records?after=0`, { signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error('Could not load the video results for the PDF.');
      savedFrames = ((await response.json()) as { frames: VideoFrame[] }).frames;
    }
    let reportIndex = 0;
    const reportRows = sourceJob ? savedFrames.flatMap(frame => frame.detections.map(d => ({
      id: `DET-${String(++reportIndex).padStart(4, '0')}`, time: videoTime(frame.video_seconds),
      disease: videoClass(d.class), confidence: d.confidence, lat: null, lng: null,
      frameId: String(frame.frame_number + 1),
    }))) : detections.map(d => ({ ...d, time: fmtTime(d.timestamp) }));
    const reportTotal = sourceJob ? reportRows.length : totalDet;
    const reportAvg = sourceJob ? (reportTotal ? reportRows.reduce((sum, d) => sum + d.confidence, 0) / reportTotal : 0) : avgConf;
    const reportCounts = reportRows.reduce<Record<string, number>>((counts, d) => {
      counts[d.disease] = (counts[d.disease] ?? 0) + 1; return counts;
    }, {});
    const reportTop = Object.entries(reportCounts).sort((a, b) => b[1] - a[1])[0];
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const pageW = 210;
    const margin = 14;
    const colW = pageW - margin * 2;

    doc.setFillColor(22, 163, 74);
    doc.rect(0, 0, pageW, 22, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(13);
    doc.setFont('helvetica', 'bold');
    doc.text('Paddy Disease Monitoring System', margin, 10);
    doc.setFontSize(8);
    doc.setFont('helvetica', 'normal');
    doc.text(sourceJob ? 'Video Detection Report  ·  Recorded Video' : 'Post-Flight Detection Report  ·  Urban Rooftop Drone Survey', margin, 17);
    doc.text(`Generated: ${new Date().toLocaleString('en-MY')}`, pageW - margin, 17, { align: 'right' });

    const cards = [
      { label: 'Total Detections', value: String(reportTotal) },
      { label: 'Avg Confidence',   value: reportTotal > 0 ? `${(reportAvg * 100).toFixed(1)}%` : '--' },
      { label: 'Most Detected',    value: sourceJob ? reportTop ? ABBREV[reportTop[0] as DiseaseClass] ?? reportTop[0].toUpperCase() : '--' : topDisease ? ABBREV[topDisease[0] as DiseaseClass] : '--' },
      { label: sourceJob ? 'Video Duration' : 'Flight Time', value: sourceJob ? videoTime(sourceJob.duration_seconds) : fmtDuration(flightSec) },
    ];
    const cardW = colW / cards.length;
    cards.forEach((c, i) => {
      const cx = margin + i * cardW;
      doc.setFillColor(241, 245, 249);
      doc.roundedRect(cx, 26, cardW - 2, 18, 2, 2, 'F');
      doc.setTextColor(17, 24, 39);
      doc.setFontSize(14);
      doc.setFont('helvetica', 'bold');
      doc.text(c.value, cx + (cardW - 2) / 2, 36, { align: 'center' });
      doc.setFontSize(7);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(107, 114, 128);
      doc.text(c.label.toUpperCase(), cx + (cardW - 2) / 2, 41, { align: 'center' });
    });

    let y = 52;
    if (sourceJob) {
      doc.setFontSize(8);
      doc.setTextColor(107, 114, 128);
      const lines = doc.splitTextToSize(`${sourceJob.filename} | ${sourceJob.status} | ${savedFrames.length} frames analysed`, colW) as string[];
      doc.text(lines, margin, y);
      y += lines.length * 4 + 5;
    }
    doc.setTextColor(17, 24, 39);
    doc.setFontSize(9);
    doc.setFont('helvetica', 'bold');
    doc.text('DETECTION LOG', margin, y);
    doc.setDrawColor(229, 231, 235);
    doc.line(margin, y + 1.5, pageW - margin, y + 1.5);
    y += 6;

    const cols = [
      { label: 'ID',        x: margin,       },
      { label: 'TIME',      x: margin + 18,  },
      { label: 'DISEASE',   x: margin + 38,  },
      { label: 'CONF',      x: margin + 102, },
      { label: 'LATITUDE',  x: margin + 120, },
      { label: 'LONGITUDE', x: margin + 146, },
      { label: 'FRAME',     x: margin + 172, },
    ];
    function tableHeader() {
    doc.setFillColor(249, 250, 251);
    doc.rect(margin, y, colW, 6, 'F');
    doc.setFontSize(7);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(107, 114, 128);
    cols.forEach(col => doc.text(col.label, col.x + 1, y + 4));
    y += 6;

    doc.setFont('helvetica', 'normal');
    }
    tableHeader();

    const rowH = 5.5;
    reportRows.forEach((d, idx) => {
      if (y + rowH > 280) { doc.addPage(); y = 14; if (sourceJob) tableHeader(); }
      doc.setFillColor(idx % 2 === 0 ? 255 : 250, idx % 2 === 0 ? 255 : 250, idx % 2 === 0 ? 255 : 250);
      doc.rect(margin, y, colW, rowH, 'F');
      const conf = d.confidence;
      const sevColor: [number, number, number] =
        conf >= 0.8 ? [220, 38, 38] : conf >= 0.65 ? [217, 119, 6] : [22, 163, 74];
      doc.setFontSize(6.5);
      doc.setTextColor(107, 114, 128);
      doc.text(d.id,               cols[0].x + 1, y + 3.8);
      doc.text(d.time, cols[1].x + 1, y + 3.8);
      doc.setTextColor(17, 24, 39);
      doc.text(d.disease,          cols[2].x + 1, y + 3.8);
      doc.setTextColor(...sevColor);
      doc.setFont('helvetica', 'bold');
      doc.text(`${(conf * 100).toFixed(1)}%`, cols[3].x + 1, y + 3.8);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(107, 114, 128);
      doc.text(d.lat?.toFixed(5) ?? '--',   cols[4].x + 1, y + 3.8);
      doc.text(d.lng?.toFixed(5) ?? '--',   cols[5].x + 1, y + 3.8);
      doc.text(d.frameId,          cols[6].x + 1, y + 3.8);
      doc.setDrawColor(229, 231, 235);
      doc.line(margin, y + rowH, pageW - margin, y + rowH);
      y += rowH;
    });

    if (sourceJob && reportRows.length === 0) {
      doc.setFontSize(8);
      doc.setTextColor(107, 114, 128);
      doc.text('No detections.', margin + 1, y + 5);
    }

    const totalPages = doc.getNumberOfPages();
    for (let p = 1; p <= totalPages; p++) {
      doc.setPage(p);
      doc.setFontSize(7);
      doc.setTextColor(156, 163, 175);
      doc.setFont('helvetica', 'normal');
      doc.text('Urban Rooftop Paddy Disease Detection — FYP, Universiti Malaya', margin, 292);
      doc.text(`Page ${p} of ${totalPages}`, pageW - margin, 292, { align: 'right' });
    }

    doc.save(`${sourceJob ? 'video_' : ''}detection_report_${new Date().toISOString().slice(0,10)}.pdf`);
    } catch (error) {
      setPdfError(error instanceof Error ? error.message : 'Could not generate the PDF.');
    } finally {
      setExportingPDF(false);
    }
  }, [detections, totalDet, avgConf, topDisease, flightSec, video.visible, video.job]);

  const streamColor = streamState === 'Connected' ? '#15803d' : streamState === 'Connecting' ? '#b45309' : T.textFaint;

  const videoDetections = video.frames.flatMap(f => f.detections.map((d, index) => ({
    id: `${f.frame_id}-${index}`, timestamp: f.analysed_at, disease: videoClass(d.class),
    confidence: d.confidence, lat: null, lng: null, frameId: String(f.frame_number + 1), videoFrame: f,
  }))).reverse();
  const displayDetections = video.visible ? videoDetections : detections;
  const displayTotal = video.visible ? videoDetections.length : totalDet;
  const displayAvg = video.visible ? (displayTotal ? videoDetections.reduce((sum, d) => sum + d.confidence, 0) / displayTotal : 0) : avgConf;
  const videoCounts = videoDetections.reduce<Record<string, number>>((counts, d) => {
    counts[d.disease] = (counts[d.disease] ?? 0) + 1; return counts;
  }, {});
  const videoTop = Object.entries(videoCounts).sort((a, b) => b[1] - a[1])[0];
  const displayFrames = video.visible ? video.job?.frames_processed ?? 0 : framesProcessed;

  // ── Render ──────────────────────────────────────────────────────────────────
  return (
    <div className="dashboard-layout" style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', background: T.pageBg, color: T.text, fontSize: 14 }}>

      {/* ── Header ─────────────────────────────────────────────────────── */}
      <header style={{
        flexShrink: 0, zIndex: 50,
        background: 'rgba(255,255,255,0.97)', backdropFilter: 'blur(10px)',
        borderBottom: `1px solid ${T.border}`, boxShadow: '0 1px 0 rgba(0,0,0,0.04)',
      }}>
        <div className="dashboard-header" style={{ padding: '12px 20px', minHeight: 60, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
          {/* System name — leftmost */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <div style={{
              width: 28, height: 28, borderRadius: 7, flexShrink: 0,
              background: 'linear-gradient(135deg,#dcfce7,#bbf7d0)',
              border: '1px solid rgba(22,163,74,0.22)',
              display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 14,
            }}>🌾</div>
            <div style={{ fontSize: 18, fontWeight: 800, color: T.text, letterSpacing: '-0.01em', lineHeight: 1.15 }}>
              Paddy Disease Monitoring System
            </div>
          </div>

          <div style={{ flex: 1 }} />

          {/* Session timer */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <div style={{ width: 5, height: 5, borderRadius: '50%', background: '#16a34a' }} />
            <div>
              <div style={{ fontSize: 12, color: T.textFaint, fontWeight: 500, lineHeight: 1 }}>SESSION</div>
              <div className="mono" style={{ fontSize: 13, fontWeight: 700, color: T.text, lineHeight: 1.1 }}>{fmtDuration(flightSec)}</div>
            </div>
          </div>

          <div style={{ width: 1, height: 24, background: T.border, margin: '0 2px' }} />

          {/* Hardware */}
          <div style={{
            display: 'flex', alignItems: 'center', gap: 5, padding: '3px 10px', borderRadius: 7,
            background: '#f3f4f6', border: `1px solid ${T.border}`,
          }}>
            <span style={{ fontSize: 12 }}>🚁</span>
            <span style={{ fontSize: 12, fontWeight: 600, color: T.textSec }}>DJI Mini 2</span>
            <span style={{ fontSize: 12, color: T.textFaint }}>· YOLOv8</span>
          </div>
        </div>
      </header>

      {/* ── Body ─────────────────────────────────────────────────────────── */}
      <div style={{
        flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column',
        padding: '16px 18px', gap: 16,
      }}>

        <div className="source-controls" style={card}>
              {/* ── RTMP config + frame info strip ── */}
              <div className="stream-controls" style={{ flex: 1, padding: '10px 14px', flexShrink: 0, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: T.textMuted, whiteSpace: 'nowrap' }}>RTMP</span>
                <input
                  value={rtmpUrl}
                  onChange={e => setRtmpUrl(e.target.value)}
                  disabled={streaming || video.busy}
                  className="mono"
                  style={{
                    flex: 1, minWidth: 0, fontSize: 14, color: streaming ? T.textFaint : T.textSec,
                    background: 'transparent', border: 'none', outline: 'none',
                    padding: 0, cursor: streaming ? 'default' : 'text',
                  }}
                />
                {streaming && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                    <div style={{ width: 1, height: 12, background: T.border }} />
                    <span className="mono" style={{ fontSize: 12, color: T.textFaint }}>
                      {currentFrameId}
                    </span>
                    <div style={{ width: 1, height: 12, background: T.border }} />
                    <span style={{ fontSize: 12, color: '#16a34a', fontWeight: 600 }}>
                      {(frameRate).toFixed(2)} fps
                    </span>
                  </div>
                )}
              </div>

                <div className="feed-actions" style={{ padding: '10px 14px' }}>
                <input ref={fileInputRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={handleImageAnalyze} />
                <button
                  onClick={() => { video.setVisible(false); fileInputRef.current?.click(); }}
                  disabled={isAnalyzing || video.busy}
                  style={{
                    flexShrink: 0, fontSize: 14, fontWeight: 700, padding: '8px 12px', borderRadius: 5,
                    cursor: isAnalyzing ? 'wait' : 'pointer', whiteSpace: 'nowrap',
                    border: '1px solid rgba(37,99,235,0.25)',
                    background: isAnalyzing ? '#f3f4f6' : 'rgba(37,99,235,0.07)',
                    color: isAnalyzing ? T.textFaint : '#2563eb',
                  }}
                >
                  {isAnalyzing ? 'Analysing…' : '📷 Analyse Image'}
                </button>
                <input ref={videoInputRef} type="file" accept=".mp4,.mov,.m4v" style={{ display: 'none' }} onChange={e => {
                  const file = e.target.files?.[0]; e.target.value = ''; if (file) void video.analyse(file);
                }} />
                <button onClick={() => video.busy ? void video.stop() : videoInputRef.current?.click()}
                  disabled={isAnalyzing || streaming || streamState === 'Connecting' || video.restoring || video.uploading || video.job?.status === 'stopping'}
                  style={{ fontSize: 14, fontWeight: 700, padding: '8px 12px', borderRadius: 5,
                    cursor: 'pointer', whiteSpace: 'nowrap', border: '1px solid rgba(37,99,235,0.25)',
                    background: 'rgba(37,99,235,0.07)', color: '#2563eb' }}>
                  {video.uploading ? 'Uploading…' : video.job?.status === 'stopping' ? 'Stopping…' : video.busy ? 'Stop Video' : '▷ Analyse Video'}
                </button>
                <button onClick={() => { video.setVisible(false); handleStreamToggle(); }} disabled={streamState === 'Connecting' || video.busy} style={{
                  fontSize: 14, fontWeight: 700, padding: '8px 12px', borderRadius: 6,
                  cursor: streamState === 'Connecting' ? 'wait' : 'pointer', transition: 'all 0.15s',
                  border: `1px solid ${streaming ? 'rgba(220,38,38,0.3)' : streamState === 'Connecting' ? 'rgba(217,119,6,0.3)' : 'rgba(22,163,74,0.3)'}`,
                  background: streaming ? 'rgba(220,38,38,0.07)' : streamState === 'Connecting' ? 'rgba(217,119,6,0.07)' : 'rgba(22,163,74,0.07)',
                  color: streaming ? '#dc2626' : streamState === 'Connecting' ? '#d97706' : '#15803d',
                }}>{streaming ? 'Stop' : streamState === 'Connecting' ? 'Connecting…' : 'Start Stream'}</button>
                </div>
        </div>

        {(pdfError || (video.visible && video.error)) && <div role="alert" style={{ padding: '10px 14px', borderRadius: 7, background: '#fef2f2', color: '#b91c1c', border: '1px solid #fecaca' }}>{pdfError || video.error}</div>}

        {/* ── Stats bar — 4 separate cards ──────────────────────────────── */}
        <div className="dashboard-stats">
          {([
            { label: 'Total Detections', value: String(displayTotal),        sub: 'this session',   accent: '#16a34a' },
            { label: 'Most Detected',    value: video.visible ? videoTop ? ABBREV[videoTop[0] as DiseaseClass] ?? videoTop[0] : '--' : topDisease ? ABBREV[topDisease[0] as DiseaseClass] : '--', sub: (video.visible ? videoTop?.[0] : topDisease?.[0]) ?? '-', accent: '#dc2626' },
            { label: 'Avg Confidence',   value: displayTotal > 0 ? `${(displayAvg * 100).toFixed(1)}%` : '--',   sub: 'detection score', accent: '#d97706' },
            { label: 'Frames Processed', value: String(displayFrames), sub: 'extracted',      accent: '#2563eb' },
          ] as const).map(({ label, value, sub, accent }) => (
            <div key={label} style={{
              ...card,
              display: 'flex', alignItems: 'center', gap: 12,
              padding: '11px 16px',
              borderLeft: `3px solid ${accent}`,
              borderRadius: 10,
            }}>
              <div style={{ fontSize: 30, fontWeight: 800, color: T.text, letterSpacing: '-0.03em', lineHeight: 1, flexShrink: 0 }}>
                {value}
              </div>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: T.textMuted, textTransform: 'uppercase', letterSpacing: '0.07em', lineHeight: 1 }}>
                  {label}
                </div>
                <div style={{ fontSize: 12, color: T.textFaint, marginTop: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {sub}
                </div>
              </div>
            </div>
          ))}
        </div>

        {/* Preview and detection log, with supporting panels below */}
        <div className="dashboard-grid">

          {/* ── Col A: Feed  +  Current Detections ───────────────────────── */}
          <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>

            {/* Feed card — height follows its content */}
            <div style={{ ...card, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
              {/* Feed header */}
              <div style={cardHead}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                  <div style={{ width: 6, height: 6, borderRadius: '50%', background: streaming ? '#dc2626' : '#d1d5db', flexShrink: 0 }}
                    className={streaming ? 'live-dot' : ''} />
                  <span style={{ ...panelTitle }}>{video.visible ? 'Video' : streaming ? 'Live Feed' : 'Feed Offline'}</span>
                  <span className={streamState === 'Connecting' ? 'connecting' : ''} style={{
                    fontSize: 12, fontWeight: 600, color: streamColor,
                    background: streamState === 'Connected' ? 'rgba(22,163,74,0.08)' : streamState === 'Connecting' ? 'rgba(217,119,6,0.08)' : '#f3f4f6',
                    border: `1px solid ${streamState === 'Connected' ? 'rgba(22,163,74,0.2)' : streamState === 'Connecting' ? 'rgba(217,119,6,0.2)' : T.border}`,
                    padding: '1px 6px', borderRadius: 99,
                  }}>{video.visible ? video.uploading ? 'Uploading' : video.job?.status ?? 'Ready' : streamState}</span>
                  {streaming && (
                    <span style={{ fontSize: 12, fontWeight: 700, color: T.textMuted, background: '#f3f4f6', border: `1px solid ${T.border}`, padding: '1px 5px', borderRadius: 4 }}>4K</span>
                  )}
                </div>

              </div>

              {/* Preview preserves the image aspect ratio without cropping */}
              <div className="feed-preview" style={{ position: 'relative', background: '#0a0e14', aspectRatio: '16/9', flexShrink: 0, overflow: 'hidden' }}>
                {video.visible ? (
                  video.imageUrl ? (
                    // Backend-rendered frames change throughout processing.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={video.imageUrl} alt="Analysed video frame" style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }} />
                  )
                  : <div style={{ height: '100%', display: 'grid', placeItems: 'center', color: '#94a3b8', fontSize: 14 }}>{video.busy ? 'Preparing video…' : 'No video frame'}</div>
                ) : uploadedImage ? (
                  <>
                    <img
                      src={uploadedImage}
                      alt="Analysed frame"
                      style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }}
                    />
                    {isAnalyzing && (
                      <div style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.62)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10 }}>
                        <div className="spinner" style={{ width: 26, height: 26, border: '2px solid rgba(255,255,255,0.15)', borderTopColor: '#fff', borderRadius: '50%' }} />
                        <span style={{ fontSize: 12, color: '#fff', fontWeight: 600, letterSpacing: '0.04em' }}>Analysing…</span>
                      </div>
                    )}
                    <button
                      onClick={() => { setUploadedImage(null); setImageBboxes([]); }}
                      style={{
                        position: 'absolute', top: 7, right: 9, cursor: 'pointer',
                        background: 'rgba(0,0,0,0.55)', backdropFilter: 'blur(4px)',
                        border: '1px solid rgba(255,255,255,0.15)', borderRadius: 4,
                        color: '#fff', fontSize: 14, fontWeight: 700, padding: '2px 6px',
                      }}
                    >✕ Clear</button>
                  </>
                ) : streaming ? (
                  <>
                    <div style={{ position: 'absolute', inset: 0, background: 'linear-gradient(160deg,#0b1e0d,#0c190e 40%,#071009)' }} />
                    <svg style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', opacity: 0.35 }}
                      viewBox="0 0 640 360" preserveAspectRatio="xMidYMid slice">
                      {Array.from({ length: 14 }).map((_, r) =>
                        Array.from({ length: 22 }).map((_, c) => (
                          <rect key={`${r}-${c}`} x={c*29} y={r*26} width={27} height={24} rx={1}
                            fill={`hsl(${118+(r+c)%5*4},${35+(c%3)*6}%,${14+(r%4)*3}%)`} />
                        ))
                      )}
                    </svg>
                    <svg style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
                      viewBox="0 0 640 360" preserveAspectRatio="xMidYMid slice">
                      {MOCK_BOXES.map(({ x, y, w, h, label, conf, color }) => (
                        <g key={label}>
                          <rect x={x} y={y} width={w} height={h} fill="none" stroke={color} strokeWidth={1.5} />
                          <rect x={x} y={y-16} width={label.length*7+conf.length*7+16} height={15} fill={color} opacity={0.9} rx={2} />
                          <text x={x+5} y={y-4} fill="#fff" fontSize={9} fontFamily="'Share Tech Mono',monospace" fontWeight="600">
                            {label} · {conf}
                          </text>
                        </g>
                      ))}
                    </svg>
                    <div className="scan-overlay" style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }} />
                    {/* REC badge */}
                    <div style={{ position: 'absolute', top: 7, right: 9, display: 'flex', alignItems: 'center', gap: 4, background: 'rgba(0,0,0,0.55)', backdropFilter: 'blur(4px)', padding: '2px 7px', borderRadius: 4 }}>
                      <div className="live-dot" style={{ width: 4, height: 4, borderRadius: '50%', background: '#dc2626' }} />
                      <span className="mono" style={{ fontSize: 12, color: '#fff', fontWeight: 600 }}>REC</span>
                    </div>
                    {/* Detection HUD */}
                    <div style={{ position: 'absolute', bottom: 7, left: 7, display: 'flex', gap: 4 }}>
                      {MOCK_BOXES.map(({ label, conf, color }) => (
                        <div key={label} className="mono" style={{ background: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(4px)', border: `1px solid ${color}44`, padding: '2px 6px', borderRadius: 4, fontSize: 12, color, fontWeight: 700 }}>
                          {label} {conf}
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', gap: 10, opacity: 0.28 }}>
                    <svg className="drone-icon" width={48} height={48} viewBox="0 0 60 60" fill="none">
                      <circle cx={30} cy={30} r={28} stroke="#94a3b8" strokeWidth={1} />
                      <rect x={22} y={25} width={16} height={11} rx={2} stroke="#94a3b8" strokeWidth={1.5} />
                      <circle cx={30} cy={30} r={3} fill="#94a3b8" />
                      <line x1={8}  y1={30} x2={18} y2={30} stroke="#94a3b8" strokeWidth={1} />
                      <line x1={42} y1={30} x2={52} y2={30} stroke="#94a3b8" strokeWidth={1} />
                      <circle cx={8}  cy={30} r={3.5} stroke="#94a3b8" strokeWidth={1} />
                      <circle cx={52} cy={30} r={3.5} stroke="#94a3b8" strokeWidth={1} />
                      <line x1={22} y1={22} x2={22} y2={25} stroke="#94a3b8" strokeWidth={1} />
                      <line x1={38} y1={22} x2={38} y2={25} stroke="#94a3b8" strokeWidth={1} />
                    </svg>
                    <div style={{ textAlign: 'center' }}>
                      <div style={{ fontSize: 12, color: '#64748b', fontWeight: 700 }}>Stream offline</div>
                      <div className="mono" style={{ fontSize: 12, color: '#94a3b8', marginTop: 2 }}>RTMP not connected</div>
                    </div>
                  </div>
                )}
              </div>

              {video.visible && <div style={{ padding: '12px 14px', borderBottom: `1px solid ${T.border}` }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', fontSize: 14 }}>
                  <strong style={{ overflowWrap: 'anywhere' }}>{video.job?.filename}</strong>
                  <span className="mono">{videoTime(video.frame?.video_seconds)} / {videoTime(video.job?.duration_seconds)}</span>
                </div>
                <progress aria-label="Video processing progress" value={video.job?.progress ?? 0} max={100} style={{ width: '100%', height: 8, accentColor: '#16a34a', margin: '8px 0' }} />
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 12, color: T.textMuted }}>
                  <span>{(video.job?.progress ?? 0).toFixed(1)}% processed{video.frame ? ` · Frame ${video.frame.frame_number + 1}` : ''}</span>
                  {video.selected && <button onClick={() => video.setSelected(null)} style={{ color: '#15803d', cursor: 'pointer', textDecoration: 'underline' }}>Return to latest frame</button>}
                  {!video.busy && <button onClick={() => video.setVisible(false)} style={{ cursor: 'pointer', textDecoration: 'underline' }}>Close video</button>}
                </div>
              </div>}

              {/* ── Current Frame Detections ─────────────────────────────────── */}
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                {(() => {
                  const activeBoxes = video.visible ? (video.frame?.detections ?? []).map(d => ({
                    ...d.bbox, label: ABBREV[videoClass(d.class) as DiseaseClass] ?? videoClass(d.class),
                    conf: `${(d.confidence * 100).toFixed(1)}%`, color: getSev(d.confidence).text,
                  })) : imageBboxes.length > 0 ? imageBboxes : streaming ? MOCK_BOXES : [];
                  return (
                    <>
                      <div style={{ padding: '8px 12px 6px', borderBottom: `1px solid ${T.border}`, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
                        <span style={{ ...panelTitle }}>Current Frame Detections</span>
                        {activeBoxes.length > 0 && (
                          <span className="mono" style={{ fontSize: 12, color: T.textFaint }}>
                            {activeBoxes.length} object{activeBoxes.length !== 1 ? 's' : ''} detected
                          </span>
                        )}
                      </div>
                      {activeBoxes.length > 0 ? (
                        <div style={{ maxHeight: 240, overflowY: 'auto' }}>
                          {activeBoxes.map(({ label, conf }, i) => {
                            const confNum = parseFloat(conf) / 100;
                            const sev = getSev(confNum);
                            const fullName = DISEASES.find(d => ABBREV[d] === label) ?? label;
                            return (
                              <div key={`${label}-${i}`} style={{
                                display: 'flex', alignItems: 'center', gap: 10,
                                padding: '9px 12px',
                                borderBottom: i < activeBoxes.length - 1 ? `1px solid ${T.border}` : 'none',
                              }}>
                                <div style={{
                                  width: 28, height: 28, borderRadius: 6, flexShrink: 0,
                                  background: sev.bg, border: `1px solid ${sev.border}`,
                                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                                }}>
                                  <span className="mono" style={{ fontSize: 12, fontWeight: 700, color: sev.text }}>{label}</span>
                                </div>
                                <div style={{ flex: 1, minWidth: 0 }}>
                                  <div style={{ fontSize: 12, fontWeight: 600, color: T.text }}>{fullName}</div>
                                  <div className="mono" style={{ fontSize: 12, color: T.textFaint, marginTop: 2 }}>
                                    Bbox detected · Frame {video.visible ? (video.frame?.frame_number ?? 0) + 1 : currentFrameId}
                                  </div>
                                </div>
                                <span className="mono" style={{
                                  fontSize: 12, fontWeight: 800, color: sev.text, flexShrink: 0,
                                }}>{conf}</span>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <div style={{ padding: '22px 14px', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 6, opacity: 0.7 }}>
                          <div style={{ fontSize: 22, lineHeight: 1 }}>📡</div>
                          <div style={{ fontSize: 12, color: T.textMuted, fontWeight: 600 }}>{video.visible ? 'No detections in this frame' : 'No active detections'}</div>
                          <div style={{ fontSize: 12, color: T.textFaint }}>{video.visible ? '' : 'Upload an image or start stream'}</div>
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>
            </div>


          </div>{/* end Col A */}

          {/* ── Col B: Detection Log ──────────────────────────────────────── */}
          <div style={{ ...card, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
            <div style={cardHead}>
              <div style={panelTitle}>Detection Log</div>
              <div style={{ fontSize: 12, color: T.textFaint }}>{displayTotal} recorded events</div>
            </div>

            {/* Table — scrolls within panel */}
            <div className="detection-table" style={{ maxHeight: 540, overflow: 'auto' }}>
              <table style={{ width: '100%', minWidth: 540, borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    {['', 'Time', 'Disease', 'Confidence', 'Coordinates', 'Frame'].map((h, i) => (
                      <th key={h || `col-${i}`} style={{
                        textAlign: 'left',
                        padding: h === '' ? '10px 4px 10px 10px' : '10px 7px',
                        width: h === '' ? 16 : undefined,
                        fontSize: 12, color: T.textMuted, fontWeight: 700,
                        textTransform: 'uppercase', letterSpacing: '0.06em',
                        borderBottom: `1px solid ${T.border}`,
                        position: 'sticky', top: 0, background: '#fdfdfd',
                        whiteSpace: 'nowrap',
                      }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {displayDetections.map((d, idx) => {
                    const sev = getSev(d.confidence);
                    return (
                      <tr key={d.id} className={newIds.has(d.id) ? 'new-row' : ''}
                        style={{ background: idx % 2 === 0 ? '#ffffff' : '#fafafa', borderBottom: `1px solid ${T.border}` }}>
                        <td style={{ padding: '11px 4px 11px 10px', width: 16 }}>
                          <div style={{ width: 7, height: 7, borderRadius: '50%', background: sev.text, boxShadow: `0 0 0 2px ${sev.bg}` }} />
                        </td>
                        <td className="mono" style={{ padding: '11px 7px 11px 0', fontSize: 14, color: T.textMuted, whiteSpace: 'nowrap' }}>
                          {video.visible && 'videoFrame' in d ? <button onClick={() => video.setSelected(d.videoFrame)} style={{ color: '#15803d', cursor: 'pointer', textDecoration: 'underline' }}>{videoTime(d.videoFrame.video_seconds)}</button> : fmtTime(d.timestamp)}
                        </td>
                        <td style={{ padding: '11px 7px', minWidth: 140, fontSize: 14, fontWeight: 700, color: T.text }}>{d.disease}</td>
                        <td style={{ padding: '11px 7px' }}>
                          <span className="mono" style={{
                            fontSize: 14, fontWeight: 700, padding: '2px 6px', borderRadius: 99,
                            color: sev.text, background: sev.bg, border: `1px solid ${sev.border}`, whiteSpace: 'nowrap',
                          }}>{(d.confidence * 100).toFixed(1)}%</span>
                        </td>
                        <td className="mono" style={{ padding: '11px 7px', fontSize: 14, color: T.textMuted, minWidth: 104 }}>
                          {d.lat !== null && d.lng !== null ? fmtCoords(d.lat, d.lng) : '—'}
                        </td>
                        <td className="mono" style={{ padding: '11px 7px', fontSize: 14, color: T.textFaint }}>{d.frameId}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>{/* end Col B */}

          {/* ── Col C: Sidebar ────────────────────────────────────────────── */}
          <div className="dashboard-sidebar">

            {/* Detection Map */}
            <div style={{ ...card, flexShrink: 0 }}>
              <div style={cardHead}>
                <span style={panelTitle}>Detection Map</span>
                <div style={{ display: 'flex', gap: 7 }}>
                  {([['#dc2626','High'],['#d97706','Med'],['#16a34a','Low']] as const).map(([c,l]) => (
                    <div key={l} style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
                      <div style={{ width: 5, height: 5, borderRadius: '50%', background: c }} />
                      <span style={{ fontSize: 12, color: T.textSec, fontWeight: 500 }}>{l}</span>
                    </div>
                  ))}
                </div>
              </div>
              <div style={{ padding: 11 }}>
                <GPSMap detections={video.visible ? [] : detections} key={mapKey} />
                <div className="mono" style={{ fontSize: 12, color: T.textFaint, marginTop: 5, textAlign: 'center' }}>
                  {BASE_LAT}°N · {BASE_LNG}°E — GPS placeholder
                </div>
              </div>
            </div>

            {/* Session Actions */}
            <div style={{ ...card, flexShrink: 0 }}>
              <div style={cardHead}>
                <div style={panelTitle}>Session Actions</div>
              </div>
              <div style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 7 }}>
                <button onClick={video.visible ? video.clear : handleClearLog} disabled={video.busy} style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
                  width: '100%', padding: '8px 12px', borderRadius: 7, cursor: 'pointer',
                  fontSize: 14, fontWeight: 700, transition: 'all 0.15s',
                  color: '#dc2626', background: 'rgba(220,38,38,0.07)', border: '1px solid rgba(220,38,38,0.2)',
                }}>
                  🗑 Clear Detection Log
                </button>
                <button onClick={video.visible ? video.exportCSV : exportCSV} disabled={video.visible && !video.job} style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
                  width: '100%', padding: '8px 12px', borderRadius: 7, cursor: 'pointer',
                  fontSize: 14, fontWeight: 700, transition: 'all 0.15s',
                  color: '#1d4ed8', background: 'rgba(37,99,235,0.07)', border: '1px solid rgba(37,99,235,0.2)',
                }}>
                  ↓ Export CSV
                </button>
                <button onClick={exportPDF} disabled={exportingPDF || (video.visible && (video.busy || !video.job))} style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
                  width: '100%', padding: '8px 12px', borderRadius: 7, cursor: 'pointer',
                  fontSize: 14, fontWeight: 700, transition: 'all 0.15s',
                  color: '#15803d', background: 'rgba(22,163,74,0.07)', border: '1px solid rgba(22,163,74,0.2)',
                }}>
                  {exportingPDF ? 'Generating PDF…' : '📋 Generate PDF'}
                </button>
              </div>
            </div>

            {/* Disease Classes */}
            <div style={{ ...card, flexShrink: 0, padding: '11px 13px' }}>
              <div style={{ ...panelTitle, marginBottom: 9 }}>Disease Classes</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {DISEASES.map(d => {
                  const count = (video.visible ? videoCounts[d] : diseaseCount[d]) ?? 0;
                  const pct   = displayTotal > 0 ? (count / displayTotal) * 100 : 0;
                  const sev   = getSev(pct > 15 ? 0.85 : pct > 8 ? 0.72 : 0.60);
                  return (
                    <div key={d} style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                      <span style={{ fontSize: 12, fontWeight: 600, color: T.textSec, width: 38, flexShrink: 0 }}>
                        {ABBREV[d]}
                      </span>
                      <div style={{ flex: 1, height: 5, background: T.border, borderRadius: 99, overflow: 'hidden' }}>
                        <div style={{
                          height: '100%', width: `${pct}%`, background: sev.text,
                          borderRadius: 99, transition: 'width 0.5s ease',
                        }} />
                      </div>
                      <span className="mono" style={{
                        fontSize: 12, fontWeight: 700, color: count > 0 ? T.text : T.textFaint,
                        width: 14, textAlign: 'right',
                      }}>{count}</span>
                    </div>
                  );
                })}
              </div>
            </div>

          </div>{/* end Col C */}
        </div>{/* end grid */}
      </div>{/* end body */}
      <style jsx>{`
        .dashboard-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
        .dashboard-grid { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(550px, 1fr); gap: 16px; align-items: start; }
        .dashboard-sidebar { grid-column: 1 / -1; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; min-width: 0; align-items: start; }
        .source-controls { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
        .stream-controls { min-width: 240px; }
        .feed-actions { display: flex; flex-wrap: wrap; gap: 8px; }
        .dashboard-layout button:disabled { opacity: 0.45; cursor: not-allowed !important; }
        .dashboard-layout button:focus-visible, .dashboard-layout input:focus-visible { outline: 2px solid #2563eb; outline-offset: 3px; }
        @media (max-width: 900px) {
          .dashboard-grid { grid-template-columns: minmax(0, 1fr); }
          .feed-preview { max-height: 560px; }
          .dashboard-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        }
        @media (max-width: 600px) {
          .stream-controls { flex-basis: 100% !important; min-width: 0; }
          .source-controls .feed-actions { padding-top: 0 !important; }
          .dashboard-sidebar { grid-template-columns: minmax(0, 1fr); }
          .dashboard-stats > div { flex-direction: column; align-items: flex-start !important; gap: 8px !important; }
          .dashboard-stats > div > div { max-width: 100%; }
          .dashboard-header { gap: 10px !important; }
          .detection-table { max-height: 460px !important; }
        }
      `}</style>
    </div>
  );
}
