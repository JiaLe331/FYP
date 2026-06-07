import asyncio
import random
from datetime import datetime, timezone

from config import settings
from gps import get_gps

_streaming = False
_frame_counter = 0

MOCK_CLASSES = [
    "bacterial-leaf-blight",
    "bacterial-leaf-streak",
    "blast",
    "brown-spot",
    "dead-heart",
    "downy-mildew",
    "tungro",
    "normal",
]


def is_streaming() -> bool:
    return _streaming


async def start_stream(rtmp_url: str, broadcast_fn) -> None:
    global _streaming, _frame_counter
    _streaming = True
    _frame_counter = 0

    if settings.mock_mode:
        await _mock_loop(broadcast_fn)
    else:
        await _rtmp_loop(rtmp_url, broadcast_fn)


async def stop_stream() -> None:
    global _streaming
    _streaming = False


# ── Real RTMP loop ────────────────────────────────────────────────────────────

async def _rtmp_loop(rtmp_url: str, broadcast_fn) -> None:
    import cv2
    from inference import run_inference

    loop = asyncio.get_event_loop()
    cap = cv2.VideoCapture(rtmp_url)
    last_processed = 0.0

    try:
        while _streaming:
            # cv2.read() is blocking — run in executor so the event loop stays free
            ret, frame = await loop.run_in_executor(None, cap.read)
            if not ret:
                await asyncio.sleep(0.1)
                continue

            now = loop.time()
            if now - last_processed < settings.frame_interval:
                await asyncio.sleep(0.02)
                continue

            last_processed = now
            global _frame_counter
            _frame_counter += 1

            detections = await loop.run_in_executor(None, run_inference, frame)
            await _emit_detections(detections, _frame_counter, broadcast_fn)
    finally:
        cap.release()


# ── Mock loop ─────────────────────────────────────────────────────────────────

async def _mock_loop(broadcast_fn) -> None:
    global _frame_counter

    while _streaming:
        await asyncio.sleep(settings.frame_interval)
        _frame_counter += 1

        # 30% chance of no detection, 50% one, 20% two
        n = random.choices([0, 1, 2], weights=[0.3, 0.5, 0.2])[0]
        detections = []
        for _ in range(n):
            cls = random.choice(MOCK_CLASSES)
            conf = random.uniform(0.60, 0.97) if cls != "normal" else random.uniform(0.75, 0.97)
            detections.append({
                "class": cls,
                "confidence": round(conf, 4),
                "bbox": {
                    "x1": round(random.uniform(50, 300), 1),
                    "y1": round(random.uniform(50, 200), 1),
                    "x2": round(random.uniform(300, 590), 1),
                    "y2": round(random.uniform(200, 430), 1),
                },
            })

        await _emit_detections(detections, _frame_counter, broadcast_fn)


# ── Shared emission ───────────────────────────────────────────────────────────

async def _emit_detections(detections: list[dict], frame_id: int, broadcast_fn) -> None:
    from database import insert_detection

    if not detections:
        return

    gps = get_gps()
    timestamp = datetime.now(timezone.utc).isoformat()
    events = []

    for det in detections:
        event = {
            "frame_id": f"FRM-{frame_id:04d}",
            "timestamp": timestamp,
            "disease": det["class"],
            "confidence": det["confidence"],
            "bbox": det["bbox"],
            "lat": gps["lat"],
            "lng": gps["lng"],
        }
        insert_detection(event)
        events.append(event)

    await broadcast_fn({"type": "detections", "data": events})
