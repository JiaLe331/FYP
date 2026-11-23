import asyncio
from datetime import datetime, timezone
from threading import Event
from time import monotonic
from urllib.parse import urlsplit
from uuid import uuid4

import cv2
from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect
from pydantic import BaseModel

from config import settings
import video

DEFAULT_RTMP_URL = "rtmp://127.0.0.1:1935/live/drone"
CAPTURE_TIMEOUT_MS = 5000
TERMINAL_STATES = {"stopped", "error"}

# Used by the existing mock image endpoint.
MOCK_CLASSES = [
    "bacterial-leaf-blight",
    "bacterial-leaf-streak",
    "blast",
    "brown-spot",
    "dead-heart",
    "downy-mildew",
    "normal",
]


class RtmpReader:
    def __init__(self, url: str):
        self.url = url
        self.stop_requested = Event()
        # One producer replaces the whole tuple. Inference keeps a reference to its sample.
        self.latest = None

    def read(self) -> None:
        capture = cv2.VideoCapture(self.url, cv2.CAP_FFMPEG, [
            cv2.CAP_PROP_OPEN_TIMEOUT_MSEC, CAPTURE_TIMEOUT_MS,
            cv2.CAP_PROP_READ_TIMEOUT_MSEC, CAPTURE_TIMEOUT_MS,
        ])
        try:
            if not capture.isOpened():
                raise RuntimeError("Could not open the RTMP stream. Check that DJI Fly is publishing to MediaMTX.")
            while not self.stop_requested.is_set():
                ok, frame = capture.read()
                if not ok or frame is None:
                    raise RuntimeError("The RTMP source stopped sending video. Restart the feed and try again.")
                self.latest = (monotonic(), datetime.now(timezone.utc).isoformat(), frame)
        finally:
            capture.release()


class LiveSession:
    def __init__(self, url: str):
        self.id = uuid4().hex
        self.reader = RtmpReader(url)
        self.update = {"type": "state", "status": "connecting"}
        self.subscribers: set[asyncio.Queue] = set()
        self.task = asyncio.create_task(self.run())

    def publish(self, update: dict) -> None:
        self.update = update
        for queue in self.subscribers:
            if queue.full():
                queue.get_nowait()
            queue.put_nowait(update)

    async def run(self) -> None:
        capture = asyncio.create_task(asyncio.to_thread(self.reader.read))
        last_received = None
        next_sample = 0.0
        frame_number = 0
        failure = None
        try:
            while not self.reader.stop_requested.is_set():
                if capture.done():
                    capture.result()
                    break
                latest = self.reader.latest
                now = monotonic()
                if latest is None or latest[0] == last_received or now < next_sample:
                    await asyncio.sleep(0.05)
                    continue

                received, timestamp, frame = latest
                next_sample = now + settings.frame_interval
                detections, annotated = await asyncio.to_thread(video.run_inference, frame, 0.25)
                if capture.done():
                    capture.result()
                if self.reader.stop_requested.is_set() or capture.done():
                    break

                frame_number += 1
                fps = None if last_received is None else round(1 / (received - last_received), 2)
                last_received = received
                self.publish({
                    "type": "frame",
                    "status": "connected",
                    "frame_id": f"FRM-{frame_number:04d}",
                    "frames_processed": frame_number,
                    "received_at": timestamp,
                    "sample_fps": fps,
                    "annotated_image": annotated,
                    "detections": detections,
                })
        except Exception as exc:
            if not self.reader.stop_requested.is_set():
                failure = str(exc)
        finally:
            self.reader.stop_requested.set()
            await asyncio.gather(capture, return_exceptions=True)
            self.reader.latest = None
            video.slot.release()
            self.publish({"type": "state", "status": "error", "error": failure}
                         if failure else {"type": "state", "status": "stopped"})

    async def stop(self) -> None:
        if not self.reader.stop_requested.is_set():
            self.reader.stop_requested.set()
            self.publish({"type": "state", "status": "stopping"})
        await asyncio.shield(self.task)


router = APIRouter(prefix="/stream", tags=["Live stream"])
session: LiveSession | None = None


def is_streaming() -> bool:
    return session is not None and not session.task.done()


async def stop_stream() -> None:
    if session is not None:
        await session.stop()


class StreamRequest(BaseModel):
    rtmp_url: str = DEFAULT_RTMP_URL


@router.post("/start")
async def start_stream(body: StreamRequest):
    global session
    url = body.rtmp_url.strip()
    try:
        source = urlsplit(url)
        port = source.port
    except ValueError as exc:
        raise HTTPException(422, "Enter a valid RTMP stream URL.") from exc
    if source.scheme != "rtmp" or not source.hostname or not source.path.strip("/") or port == 0:
        raise HTTPException(422, "Enter a valid RTMP stream URL.")

    if session is not None and not session.task.done():
        if session.reader.url == url and not session.reader.stop_requested.is_set():
            return {"status": session.update["status"], "session_id": session.id}
        raise HTTPException(409, "Stop the current live stream before starting another.")

    await video.reserve()
    session = LiveSession(url)
    return {"status": "connecting", "session_id": session.id}


@router.post("/stop")
async def stop_route(session_id: str | None = None):
    if session_id is not None and (session is None or session.id != session_id):
        raise HTTPException(404, "Live stream session is no longer available.")
    await stop_stream()
    return {"status": "stopped"}


@router.websocket("/ws/{session_id}")
async def watch_stream(ws: WebSocket, session_id: str):
    await ws.accept()
    current = session
    if current is None or current.id != session_id:
        await ws.send_json({"type": "state", "status": "error", "error": "Live stream session is no longer available."})
        await ws.close()
        return

    queue: asyncio.Queue = asyncio.Queue(maxsize=1)
    current.subscribers.add(queue)
    queue.put_nowait(current.update)
    try:
        while True:
            try:
                update = await asyncio.wait_for(queue.get(), timeout=10)
            except asyncio.TimeoutError:
                update = {"type": "heartbeat"}
            await asyncio.wait_for(ws.send_json(update), timeout=5)
            if update.get("status") in TERMINAL_STATES:
                await ws.close()
                break
    except (WebSocketDisconnect, RuntimeError, asyncio.TimeoutError):
        pass
    finally:
        current.subscribers.remove(queue)
