'use client';

import { useCallback, useEffect, useState } from 'react';

export type VideoDetection = { class: string; confidence: number; bbox: { x1: number; y1: number; x2: number; y2: number } };
export type VideoFrame = { index: number; frame_id: string; frame_number: number; video_seconds: number; analysed_at: string; image_url: string; lat: number | null; lng: number | null; detections: VideoDetection[] };
type VideoJob = {
  id: string; filename: string; status: string; revision: number; frames_processed: number;
  progress: number; duration_seconds?: number; latest_frame: VideoFrame | null; error: string | null;
  srt_filename?: string | null; gps_cues?: number;
};
const API = process.env.NEXT_PUBLIC_BACKEND_URL ?? 'http://localhost:8000';
const running = (job: VideoJob | null) => !!job && ['queued', 'running', 'stopping'].includes(job.status);
export const videoTime = (seconds = 0) => `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${Math.floor(seconds % 60).toString().padStart(2, '0')}`;
export const videoClass = (name: string) => name === 'blast' ? 'Blast (Leaf Blast)' : name.replaceAll('-', ' ').replace(/\b\w/g, c => c.toUpperCase());

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  let response: Response;
  try { response = await fetch(`${API}${path}`, { cache: 'no-store', ...options }); }
  catch { throw new Error('Cannot reach the backend. Please start it and try again.'); }
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(typeof body?.detail === 'string' ? body.detail : `Video request failed (${response.status}).`);
  }
  return response.json();
}

// Separate video state keeps the existing image analysis and reports unchanged.
export function useVideoAnalysis() {
  const [job, setJob] = useState<VideoJob | null>(null);
  const [frames, setFrames] = useState<VideoFrame[]>([]);
  const [visible, setVisible] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [restoring, setRestoring] = useState(true);
  const [selected, setSelected] = useState<VideoFrame | null>(null);
  const [frame, setFrame] = useState<VideoFrame | null>(null);
  const [error, setError] = useState('');
  const accept = useCallback((next: VideoJob) => {
    setJob(old => old && (old.id !== next.id || old.revision > next.revision) ? old : next);
  }, []);

  useEffect(() => {
    let cancelled = false;
    request<{ job: VideoJob | null }>('/video/jobs/latest', { signal: AbortSignal.timeout(5000) })
      .then(data => { if (!cancelled) { setJob(data.job); setVisible(!!data.job); } })
      .catch(() => { /* An unavailable backend must not change the existing image UI. */ })
      .finally(() => { if (!cancelled) setRestoring(false); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!job?.id) return;
    const id = job.id;
    let cancelled = false;
    let after = 0;
    let timer: ReturnType<typeof setTimeout>;
    const ws = new WebSocket(`${API.replace(/^http/, 'ws')}/video/jobs/${id}/ws`);
    ws.onmessage = event => { if (!cancelled) { try { accept(JSON.parse(event.data)); } catch { /* Polling recovers. */ } } };
    ws.onerror = () => ws.close();
    async function sync() {
      let finished = false;
      try {
        const snapshot = await request<VideoJob>(`/video/jobs/${id}`, { signal: AbortSignal.timeout(5000) });
        const data = await request<{ frames: VideoFrame[] }>(`/video/jobs/${id}/records?after=${after}`, { signal: AbortSignal.timeout(5000) });
        if (cancelled) return;
        accept(snapshot);
        setError(old => old === 'Video updates interrupted. Reconnecting…' ? '' : old);
        if (data.frames.length) {
          after = data.frames.at(-1)!.index + 1;
          setFrames(old => {
            const byIndex = new Map(old.map(f => [f.index, f]));
            data.frames.forEach(f => byIndex.set(f.index, f));
            return [...byIndex.values()].sort((a, b) => a.index - b.index);
          });
        }
        finished = !running(snapshot);
      } catch { if (!cancelled) setError('Video updates interrupted. Reconnecting…'); }
      finally { if (!cancelled && !finished) timer = setTimeout(sync, 1000); }
    }
    void sync();
    return () => { cancelled = true; clearTimeout(timer); ws.close(); };
  }, [job?.id, accept]);

  const target = selected ?? job?.latest_frame ?? null;
  useEffect(() => {
    if (!target) return;
    let cancelled = false;
    const image = new Image();
    image.onload = () => { if (!cancelled) setFrame(target); };
    image.onerror = () => { if (!cancelled) setError('Could not load the annotated video frame.'); };
    image.src = `${API}${target.image_url}`;
    return () => { cancelled = true; };
  }, [target]);

  async function analyse(files: File[]) {
    setVisible(true); setError('');
    const videos = files.filter(f => /\.(mp4|mov|m4v)$/i.test(f.name));
    const subtitles = files.filter(f => /\.srt$/i.test(f.name));
    if (videos.length !== 1 || subtitles.length > 1 || files.length !== videos.length + subtitles.length) {
      setError('Select one video and, for drone GPS, its matching SRT file.'); return;
    }
    const [file] = videos, [srt] = subtitles;
    if (srt && file.name.replace(/\.[^.]+$/, '').toLowerCase() !== srt.name.slice(0, -4).toLowerCase()) {
      setError('Choose the SRT with the same name as the video.'); return;
    }
    if (file.size > 500 * 1024 * 1024) { setError('Choose a video smaller than 500 MB.'); return; }
    setUploading(true);
    try {
      const form = new FormData();
      if (srt) form.append('srt', srt);
      form.append('file', file); form.append('interval_seconds', '2'); form.append('confidence', '0.25');
      const next = await request<VideoJob>('/video/jobs', { method: 'POST', body: form });
      setSelected(null); setFrame(null); setFrames([]); setJob(next);
    } catch (e) { setError(e instanceof Error ? e.message : 'Video upload failed.'); }
    finally { setUploading(false); }
  }
  async function stop() {
    if (!job) return;
    try { accept(await request<VideoJob>(`/video/jobs/${job.id}/stop`, { method: 'POST' })); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not stop the video.'); }
  }
  function exportCSV() {
    if (!job) return;
    const a = document.createElement('a'); a.href = `${API}/video/jobs/${job.id}/export.csv`; a.click();
  }
  function clear() { setFrames([]); setJob(null); setSelected(null); setFrame(null); setVisible(false); setError(''); }
  return { job, frames, visible, setVisible, frame, selected, setSelected, error: error || job?.error,
    busy: uploading || running(job), uploading, restoring, analyse, stop, exportCSV, clear,
    imageUrl: frame ? `${API}${frame.image_url}` : null };
}
