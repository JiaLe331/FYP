"""Recorded-video jobs. Run with one Uvicorn worker (one shared model)."""
import asyncio
import base64
import csv
import io
import json
import hashlib
import os
from types import SimpleNamespace
import math
import re
import shutil
import time
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path

import cv2
from fastapi import APIRouter, File, Form, HTTPException, Query, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field
from video_gps import VideoGPS

# Video is isolated from the existing image-inference implementation.
BACKEND_DIR = Path(__file__).resolve().parent
settings = SimpleNamespace(
    video_dir=Path(os.environ.get("VIDEO_DIR", BACKEND_DIR / "runtime/video_jobs")),
    video_max_bytes=500 * 1024 * 1024,
    video_max_seconds=1800,
)
MODEL_PATH = BACKEND_DIR.parent.parent / "FYP_Model/fyp1_final/runs/rice_disease_fyp1/weights/best.pt"
_model = None
_model_details = {}
slot = asyncio.Lock()


async def reserve():
    if slot.locked():
        raise HTTPException(409, "A video is already processing. Stop or finish it first.")
    await slot.acquire()


def model_info():
    global _model
    if _model is None:
        from ultralytics import YOLO
        if not MODEL_PATH.is_file():
            raise FileNotFoundError(f"Video model not found: {MODEL_PATH}")
        model = YOLO(str(MODEL_PATH))
        expected = {"bacterial-leaf-blight", "bacterial-leaf-streak", "blast", "brown-spot",
                    "dead-heart", "downy-mildew", "normal", "tungro"}
        if set(model.names.values()) != expected:
            raise ValueError("Video checkpoint classes do not match the FYP1 model.")
        _model_details.update(epoch=model.ckpt.get("epoch", -1) + 1,
                              sha256=hashlib.sha256(MODEL_PATH.read_bytes()).hexdigest(), device="cpu")
        _model = model
    return dict(_model_details)


def run_inference(frame, confidence):
    model_info()
    result = _model.predict(frame, conf=confidence, imgsz=640, device="cpu", verbose=False)[0]
    ok, jpeg = cv2.imencode(".jpg", result.plot(), [cv2.IMWRITE_JPEG_QUALITY, 92])
    if not ok:
        raise RuntimeError("Could not encode the annotated frame.")
    detections = []
    for box in result.boxes:
        detections.append({"class": result.names[int(box.cls[0])],
                           "confidence": round(float(box.conf[0]), 4),
                           "bbox": dict(zip(("x1", "y1", "x2", "y2"),
                                            (round(v, 1) for v in box.xyxy[0].tolist())))})
    return detections, base64.b64encode(jpeg).decode("ascii")

router = APIRouter(prefix="/video", tags=["Recorded video"])
ACTIVE = {"queued", "running", "stopping"}


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


class Options(BaseModel):
    interval_seconds: float = Field(default=2, ge=0.2, le=30, allow_inf_nan=False)
    confidence: float = Field(default=0.25, ge=0.01, le=1, allow_inf_nan=False)


class VideoJobs:
    def __init__(self, root: Path):
        self.root = root
        self.current: dict | None = None
        self.task: asyncio.Task | None = None
        self.stop_requested = False
        self.subscribers: dict[str, set[asyncio.Queue]] = {}
        self.storage_lock = threading.Lock()

    def directory(self, job_id: str) -> Path:
        if not re.fullmatch(r"[a-f0-9]{32}", job_id):
            raise HTTPException(404, "Video job not found.")
        return self.root / job_id

    def recover(self):
        self.root.mkdir(parents=True, exist_ok=True)
        for path in self.root.glob("*/job.json"):
            job = json.loads(path.read_text())
            if job["status"] in ACTIVE:
                job.update(status="failed", error="Server restarted before this job finished.", finished_at=utc_now())
                job["revision"] = job.get("revision", 0) + 1
                self.save(job)

    def save(self, job: dict):
        directory = self.directory(job["id"])
        temporary = directory / "job.json.tmp"
        temporary.write_text(json.dumps(job, allow_nan=False))
        temporary.replace(directory / "job.json")

    def get(self, job_id: str) -> dict:
        if self.current and self.current["id"] == job_id:
            return dict(self.current)
        path = self.directory(job_id) / "job.json"
        if not path.is_file():
            raise HTTPException(404, "Video job not found.")
        return json.loads(path.read_text())

    def latest(self):
        if self.current:
            return dict(self.current)
        paths = list(self.root.glob("*/job.json"))
        return json.loads(max(paths, key=lambda p: p.stat().st_mtime).read_text()) if paths else None

    def publish(self):
        # Each observer holds only the newest snapshot; inference never waits for a browser.
        snapshot = dict(self.current)
        for queue in self.subscribers.get(snapshot["id"], set()):
            if queue.full():
                queue.get_nowait()
            queue.put_nowait(snapshot)

    def records(self, job_id: str, after: int = 0) -> list[dict]:
        self.get(job_id)
        path = self.directory(job_id) / "frames.jsonl"
        if not path.exists():
            return []
        with self.storage_lock, path.open() as handle:
            return [json.loads(line) for i, line in enumerate(handle) if i >= after]

    def start(self, directory: Path, name: str, options: Options, source: str,
              gps: VideoGPS | None = None, srt_name: str | None = None) -> dict:
        job = {
            "id": directory.name, "filename": name, "source": source,
            "srt_filename": srt_name, "gps_cues": len(gps.cues) if gps else 0,
            "status": "queued", "created_at": utc_now(), "finished_at": None,
            "interval_seconds": options.interval_seconds, "confidence": options.confidence,
            "frames_processed": 0, "disease_observations": 0, "normal_observations": 0,
            "progress": 0, "elapsed_seconds": 0, "processing_fps": 0,
            "latest_frame": None, "error": None, "model": None, "revision": 0,
        }
        self.save(job)
        self.current = job
        self.stop_requested = False
        self.task = asyncio.create_task(self.run(directory, options, gps))
        return dict(job)

    async def run(self, directory: Path, options: Options, gps: VideoGPS | None):
        job = self.current
        started = time.perf_counter()
        cap = None
        terminal_status = "failed"
        try:
            cap = await asyncio.to_thread(cv2.VideoCapture, str(directory / "source.mp4"))
            if not cap.isOpened():
                raise ValueError("Video cannot be opened. Upload a valid MP4 (H.264 recommended).")
            fps = cap.get(cv2.CAP_PROP_FPS)
            count = cap.get(cv2.CAP_PROP_FRAME_COUNT)
            if not all(math.isfinite(n) and n > 0 for n in (fps, count)):
                raise ValueError("Video has no usable frame rate or duration metadata.")
            duration = count / fps
            if duration > settings.video_max_seconds:
                raise ValueError(f"Video exceeds the {settings.video_max_seconds // 60}-minute limit.")
            job.update(duration_seconds=duration, source_fps=fps, total_frames=int(count),
                       width=int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)), height=int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT)))
            job["model"] = await asyncio.to_thread(model_info)
            job["status"] = "stopping" if self.stop_requested else "running"
            job["revision"] += 1
            await asyncio.to_thread(self.save, dict(job))
            self.publish()
            reader = FrameSampler(cap, fps, int(count), options.interval_seconds)
            while not self.stop_requested:
                sample = await asyncio.to_thread(reader.next_sample)
                if sample is None:
                    break
                if self.stop_requested:
                    break
                frame_number, timestamp, frame = sample
                inference_started = time.perf_counter()
                detections, annotated = await asyncio.to_thread(run_inference, frame, options.confidence)
                inference_ms = (time.perf_counter() - inference_started) * 1000
                index = job["frames_processed"]
                latitude, longitude = gps.position(timestamp) if gps else (None, None)
                record = {
                    "index": index, "frame_id": f"{job['id']}-{frame_number}",
                    "frame_number": frame_number, "video_seconds": timestamp,
                    "analysed_at": utc_now(), "inference_ms": round(inference_ms, 1),
                    "lat": latitude, "lng": longitude,
                    "detections": [{**d, "lat": latitude, "lng": longitude} for d in detections],
                    "image_url": f"/video/jobs/{job['id']}/frames/{index}.jpg",
                }
                await asyncio.to_thread(self.write_frame, directory, record, annotated)
                job.update(frames_processed=index + 1, latest_frame=record,
                           progress=min(99.9, (frame_number + 1) / count * 100))
                job["disease_observations"] += sum(d["class"] != "normal" for d in detections)
                job["normal_observations"] += sum(d["class"] == "normal" for d in detections)
                job["elapsed_seconds"] = round(time.perf_counter() - started, 2)
                job["processing_fps"] = round((index + 1) / max(job["elapsed_seconds"], 0.001), 2)
                job["revision"] += 1
                await asyncio.to_thread(self.save, dict(job))
                self.publish()
            terminal_status = "stopped" if self.stop_requested else "completed"
            if terminal_status == "completed":
                job["progress"] = 100
        except Exception as exc:
            terminal_status = "failed"
            job["error"] = str(exc)
        finally:
            if cap is not None:
                await asyncio.to_thread(cap.release)
            final = {**job, "status": terminal_status, "finished_at": utc_now(),
                     "elapsed_seconds": round(time.perf_counter() - started, 2),
                     "revision": job["revision"] + 1}
            final["processing_fps"] = round(job["frames_processed"] / max(final["elapsed_seconds"], .001), 2)
            try:
                await asyncio.to_thread(self.save, final)
            except Exception as exc:
                final.update(status="failed", error=f"Could not save job results: {exc}")
            finally:
                job.update(final)
                slot.release()
                self.publish()

    def write_frame(self, directory: Path, record: dict, annotated: str):
        (directory / f"{record['index']}.jpg").write_bytes(base64.b64decode(annotated))
        with self.storage_lock, (directory / "frames.jsonl").open("a") as handle:
            handle.write(json.dumps(record, allow_nan=False) + "\n")

    async def shutdown(self):
        if self.task and not self.task.done():
            self.stop_requested = True
            await self.task  # Let the in-flight model call finish before releasing the slot.


class FrameSampler:
    """Sequential source-time sampling. POS_MSEC supports variable-rate sources;
    frame index / FPS is the fallback for decoders without usable timestamps.
    """
    def __init__(self, cap, fps: float, count: int, interval: float):
        self.cap, self.fps, self.count, self.interval = cap, fps, count, interval
        self.frame_number = -1
        self.next_time = 0.0
        self.last_timestamp = -1.0

    def next_sample(self):
        while True:
            ok, frame = self.cap.read()
            if not ok:
                if self.frame_number + 1 < self.count - 2:
                    raise ValueError("Video decoding stopped before the expected end of the file.")
                return None
            self.frame_number += 1
            timestamp = self.cap.get(cv2.CAP_PROP_POS_MSEC) / 1000
            if not math.isfinite(timestamp) or timestamp <= self.last_timestamp:
                timestamp = self.frame_number / self.fps
            self.last_timestamp = timestamp
            if timestamp + 1e-6 < self.next_time:
                continue
            self.next_time += self.interval
            return self.frame_number, timestamp, frame


jobs = VideoJobs(settings.video_dir)


def new_directory() -> Path:
    directory = jobs.root / uuid.uuid4().hex
    directory.mkdir(parents=True)
    return directory


@router.post("/jobs", status_code=202)
async def upload_video(file: UploadFile = File(...),
                       interval_seconds: float = Form(2, ge=0.2, le=30),
                       confidence: float = Form(0.25, ge=0.01, le=1),
                       srt: UploadFile | None = File(None)):
    await reserve()
    directory = None
    try:
        if Path(file.filename or "").suffix.lower() not in {".mp4", ".mov", ".m4v"}:
            raise HTTPException(400, "Choose an MP4, MOV or M4V video.")
        options = Options(interval_seconds=interval_seconds, confidence=confidence)
        if file.size is not None and file.size > settings.video_max_bytes:
            raise HTTPException(413, "Video exceeds the upload size limit.")
        gps = None
        srt_name = None
        if srt is not None:
            subtitle = Path(srt.filename or "")
            if subtitle.suffix.lower() != ".srt" or subtitle.stem.casefold() != Path(file.filename).stem.casefold():
                raise HTTPException(400, "Choose the SRT with the same name as the video.")
            if srt.size is not None and srt.size > 64 * 1024 * 1024:
                raise HTTPException(413, "Subtitle exceeds the 64 MB limit.")
            gps = await asyncio.to_thread(VideoGPS, srt.file)
            srt_name = subtitle.name
        directory = new_directory()
        size = 0
        with (directory / "source.mp4").open("wb") as handle:
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                if size > settings.video_max_bytes:
                    raise HTTPException(413, "Video exceeds the upload size limit.")
                await asyncio.to_thread(handle.write, chunk)
        if not size:
            raise HTTPException(400, "The uploaded video is empty.")
        return jobs.start(directory, Path(file.filename).name, options, "Uploaded recording", gps, srt_name)
    except BaseException:
        if directory:
            shutil.rmtree(directory, ignore_errors=True)
        slot.release()
        raise
    finally:
        await file.close()
        if srt is not None:
            await srt.close()


@router.get("/jobs/latest")
def latest_job():
    return {"job": jobs.latest()}


@router.get("/jobs/{job_id}")
def get_job(job_id: str):
    return jobs.get(job_id)


@router.post("/jobs/{job_id}/stop")
async def stop_job(job_id: str):
    job = jobs.get(job_id)
    if job["status"] in ACTIVE and jobs.current and jobs.current["id"] == job_id:
        jobs.stop_requested = True
        jobs.current["status"] = "stopping"
        jobs.current["revision"] += 1
        jobs.publish()
    return jobs.get(job_id)


@router.get("/jobs/{job_id}/records")
def records(job_id: str, after: int = Query(0, ge=0)):
    return {"frames": jobs.records(job_id, after)}


@router.get("/jobs/{job_id}/frames/{index}.jpg")
def preview(job_id: str, index: int):
    job = jobs.get(job_id)
    if not 0 <= index < job["frames_processed"]:
        raise HTTPException(404, "Frame not found.")
    return FileResponse(jobs.directory(job_id) / f"{index}.jpg", media_type="image/jpeg")


@router.get("/jobs/{job_id}/export.csv")
def export_csv(job_id: str):
    job = jobs.get(job_id)
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(["ID", "Timestamp", "Disease Class", "Confidence (%)", "Latitude", "Longitude", "Frame ID"])
    index = 0
    for frame in jobs.records(job_id):
        for det in frame["detections"]:
            index += 1
            disease = "Blast (Leaf Blast)" if det["class"] == "blast" else det["class"].replace("-", " ").title()
            writer.writerow([f"DET-{index:04d}", frame["analysed_at"], disease,
                             f"{det['confidence'] * 100:.1f}", frame.get("lat"), frame.get("lng"), frame["frame_id"]])
    return Response(output.getvalue(), media_type="text/csv", headers={
        "Content-Disposition": f'attachment; filename="detections_video_{job_id}.csv"'})


@router.websocket("/jobs/{job_id}/ws")
async def watch_job(ws: WebSocket, job_id: str):
    try:
        jobs.get(job_id)
    except HTTPException:
        await ws.close(code=1008)
        return
    await ws.accept()
    queue = asyncio.Queue(maxsize=1)
    jobs.subscribers.setdefault(job_id, set()).add(queue)
    queue.put_nowait(jobs.get(job_id))
    try:
        while True:
            try:
                snapshot = await asyncio.wait_for(queue.get(), timeout=10)
            except asyncio.TimeoutError:
                snapshot = jobs.get(job_id)
            await asyncio.wait_for(ws.send_json(snapshot), timeout=5)
            if snapshot["status"] not in ACTIVE:
                await ws.close()
                break
    except (WebSocketDisconnect, RuntimeError, asyncio.TimeoutError):
        pass
    finally:
        jobs.subscribers[job_id].discard(queue)
        if not jobs.subscribers[job_id]:
            del jobs.subscribers[job_id]
