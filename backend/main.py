import asyncio
from contextlib import asynccontextmanager
import json
import uuid
from datetime import datetime, timezone

import cv2
import numpy as np
from fastapi import FastAPI, File, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from config import settings
from database import clear_store, get_detections, insert_detection
from gps import get_gps
from stream import is_streaming, start_stream, stop_stream
from video import jobs, router as video_router


@asynccontextmanager
async def lifespan(app: FastAPI):
    jobs.recover()
    yield
    await jobs.shutdown()

app = FastAPI(
    title="Paddy Disease Detection API",
    description="FastAPI backend for YOLOv8 rice disease detection. Set MOCK_MODE=true to run without a drone or model.",
    version="1.0.0",
    lifespan=lifespan,
)

app.include_router(video_router)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000", "http://127.0.0.1:3000", "http://192.168.100.230:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ── WebSocket connection manager ──────────────────────────────────────────────

class ConnectionManager:
    def __init__(self) -> None:
        self._connections: list[WebSocket] = []

    async def connect(self, ws: WebSocket) -> None:
        await ws.accept()
        self._connections.append(ws)

    def disconnect(self, ws: WebSocket) -> None:
        self._connections.remove(ws)

    async def broadcast(self, data: dict) -> None:
        msg = json.dumps(data)
        dead = []
        for ws in self._connections:
            try:
                await ws.send_text(msg)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self._connections.remove(ws)


manager = ConnectionManager()
_stream_task: asyncio.Task | None = None


# ── Health ────────────────────────────────────────────────────────────────────

@app.get("/health")
def health():
    return {
        "status": "ok",
        "mock_mode": settings.mock_mode,
        "streaming": is_streaming(),
    }


# ── Single-image inference ────────────────────────────────────────────────────

@app.post("/detect")
async def detect(file: UploadFile = File(...)):
    """
    Upload a single image and receive YOLOv8 detections.
    Works in both mock mode and real mode.
    """
    contents = await file.read()
    arr = np.frombuffer(contents, np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        raise HTTPException(status_code=400, detail="Invalid or unreadable image file.")

    annotated_b64 = ""
    if settings.mock_mode:
        import random
        from stream import MOCK_CLASSES
        n = random.choices([1, 2], weights=[0.7, 0.3])[0]
        raw_detections = [
            {
                "class": random.choice(MOCK_CLASSES),
                "confidence": round(random.uniform(0.65, 0.97), 4),
                "bbox": {"x1": 80.0, "y1": 60.0, "x2": 320.0, "y2": 240.0},
            }
            for _ in range(n)
        ]
    else:
        from inference import run_inference
        raw_detections, annotated_b64 = run_inference(img)

    gps = get_gps()
    timestamp = datetime.now(timezone.utc).isoformat()
    events = []

    for det in raw_detections:
        event = {
            "frame_id": f"FRM-{uuid.uuid4().hex[:6].upper()}",
            "timestamp": timestamp,
            "disease": det["class"],
            "confidence": det["confidence"],
            "bbox": det["bbox"],
            "lat": gps["lat"],
            "lng": gps["lng"],
        }
        insert_detection(event)
        events.append(event)

    if events:
        await manager.broadcast({"type": "detections", "data": events})

    return {"detections": events, "annotated_image": annotated_b64}


# ── Stream control ────────────────────────────────────────────────────────────

class StreamRequest(BaseModel):
    rtmp_url: str = "rtmp://localhost/live/drone"


@app.post("/stream/start")
async def stream_start(body: StreamRequest):
    global _stream_task
    if is_streaming():
        raise HTTPException(status_code=400, detail="Stream is already running.")
    _stream_task = asyncio.create_task(
        start_stream(body.rtmp_url, manager.broadcast)
    )
    return {"status": "started", "rtmp_url": body.rtmp_url, "mock_mode": settings.mock_mode}


@app.post("/stream/stop")
async def stream_stop():
    await stop_stream()
    return {"status": "stopped"}


# ── Detections log ────────────────────────────────────────────────────────────

@app.get("/detections")
def detections(limit: int = 200):
    return {"detections": get_detections(limit=limit)}


@app.delete("/detections")
def clear_detections():
    """Clear in-memory detection store (mock mode only; no-op for Supabase)."""
    clear_store()
    return {"status": "cleared"}


# ── WebSocket ─────────────────────────────────────────────────────────────────

@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    await manager.connect(ws)
    try:
        while True:
            await ws.receive_text()  # keep-alive; client sends pings
    except WebSocketDisconnect:
        manager.disconnect(ws)
