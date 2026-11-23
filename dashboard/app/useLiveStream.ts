'use client';

import { useEffect, useRef, useState } from 'react';
import { videoClass, type VideoDetection } from './useVideoAnalysis';

export type LiveStatus = 'Connecting' | 'Connected' | 'Stopping' | 'Disconnected' | 'Error';
type LiveFrame = {
  type: 'frame';
  frame_id: string;
  frames_processed: number;
  received_at: string;
  sample_fps: number | null;
  annotated_image: string;
  detections: VideoDetection[];
};

type LiveUpdate = LiveFrame | { type: 'heartbeat' } | {
  type: 'state';
  status: 'connecting' | 'stopping' | 'stopped' | 'error';
  error?: string;
};

type LiveDetection = {
  id: string;
  frameId: string;
  timestamp: string;
  disease: string;
  confidence: number;
  lat: null;
  lng: null;
};

async function request<T>(url: string, options: RequestInit): Promise<T> {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(30000) });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(typeof body?.detail === 'string' ? body.detail : `Live stream request failed (${response.status}).`);
  }
  return response.json();
}

export function useLiveStream(backendUrl: string) {
  const [status, setStatus] = useState<LiveStatus>('Disconnected');
  const [error, setError] = useState('');
  const [frame, setFrame] = useState<LiveFrame | null>(null);
  const [framesProcessed, setFramesProcessed] = useState(0);
  const [history, setHistory] = useState<LiveDetection[]>([]);
  const [starting, setStarting] = useState(false);
  const socket = useRef<WebSocket | null>(null);
  const mounted = useRef(false);
  const active = status === 'Connecting' || status === 'Connected' || status === 'Stopping';

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const ws = socket.current;
      socket.current = null;
      ws?.close();
    };
  }, []);

  async function start(url: string) {
    setStarting(true);
    setStatus('Connecting');
    setError('');
    setFrame(null);
    setHistory([]);
    setFramesProcessed(0);
    try {
      const { session_id } = await request<{ session_id: string }>(`${backendUrl}/stream/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rtmp_url: url }),
      });
      if (!mounted.current) return;
      const ws = new WebSocket(`${backendUrl.replace(/^http/, 'ws')}/stream/ws/${session_id}`);
      socket.current = ws;

      function finish(message = '') {
        if (socket.current !== ws) return;
        socket.current = null;
        ws.close();
        setFrame(null);
        setError(message);
        setStatus(message ? 'Error' : 'Disconnected');
      }

      ws.onmessage = (event) => {
        if (socket.current !== ws) return;
        let update: LiveUpdate;
        try { update = JSON.parse(event.data); }
        catch { return; }

        if (update.type === 'frame') {
          const rows = update.detections.map((detection, index) => ({
            id: `${session_id}-${update.frame_id}-${index}`,
            frameId: update.frame_id,
            timestamp: update.received_at,
            disease: videoClass(detection.class),
            confidence: detection.confidence,
            lat: null, lng: null,
          }));
          setFrame(update);
          setFramesProcessed(update.frames_processed);
          setHistory(previous => [...rows, ...previous]);
          setStatus('Connected');
        } else if (update.type === 'state') {
          if (update.status === 'error') finish(update.error || 'The live stream ended unexpectedly.');
          if (update.status === 'stopped') finish();
          if (update.status === 'stopping') {
            setFrame(null);
            setStatus('Stopping');
          }
        }
      };
      ws.onclose = () => {
        if (socket.current !== ws) return;
        finish('The dashboard lost its connection to live video. Start the stream again to reconnect.');
      };
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not start the live stream.');
      setStatus('Error');
    } finally {
      setStarting(false);
    }
  }

  async function stop() {
    const ws = socket.current;
    if (!ws || status === 'Stopping') return;
    const sessionId = ws.url.split('/').at(-1);
    setStatus('Stopping');
    setError('');
    try {
      await request(`${backendUrl}/stream/stop?session_id=${sessionId}`, { method: 'POST' });
      if (socket.current !== ws) return;
      socket.current = null;
      ws.close();
      setFrame(null);
      setStatus('Disconnected');
    } catch (cause) {
      if (socket.current !== ws) return;
      setStatus(status);
      setError(cause instanceof Error ? cause.message : 'Could not stop the live stream.');
    }
  }

  return { active, starting, status, frame, framesProcessed, history, error, start, stop, clear: () => setHistory([]) };
}
