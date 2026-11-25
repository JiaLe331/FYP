'use client';

import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

type MapProps = { lat: number; lng: number; selectionRevision: number };

export default function RecordedLocationMap({ lat, lng, selectionRevision }: MapProps) {
  const container = useRef<HTMLDivElement>(null);
  const initial = useRef<L.LatLngTuple>([lat, lng]);
  const map = useRef<L.Map | null>(null);
  const marker = useRef<L.CircleMarker | null>(null);
  const [tileError, setTileError] = useState(false);

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const view = L.map(element, { scrollWheelZoom: false }).setView(initial.current, 19);
    map.current = view;
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).on('tileerror', () => setTileError(true))
      .on('tileload', () => setTileError(false)).addTo(view);
    marker.current = L.circleMarker(initial.current, {
      radius: 7, color: 'white', weight: 2, fillColor: '#1d4ed8', fillOpacity: 1,
    }).bindTooltip('Drone position at capture').addTo(view);
    const resize = new ResizeObserver(() => view.invalidateSize());
    resize.observe(element);
    return () => {
      resize.disconnect();
      view.remove();
      map.current = null;
      marker.current = null;
    };
  }, []);

  useEffect(() => {
    marker.current?.setLatLng([lat, lng]);
    map.current?.panTo([lat, lng], { animate: false });
  }, [lat, lng, selectionRevision]);

  return (
    <>
      <div ref={container} role="region" aria-label="Recorded drone location map"
        style={{ width: '100%', height: 200, borderRadius: 6, isolation: 'isolate' }} />
      <div className="mono" style={{ marginTop: 6 }}>{lat.toFixed(6)}, {lng.toFixed(6)}</div>
      {tileError && <small role="status">Map imagery could not load.</small>}
    </>
  );
}
