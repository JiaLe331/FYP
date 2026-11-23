import asyncio
import base64
from threading import Event

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient

import main
import stream
import video

SOURCE = "rtmp://127.0.0.1:1935/live/drone"


@pytest.fixture
def live_source(tmp_path, monkeypatch):
    publisher = Event()
    publisher.set()
    captures = []
    marker = [20]

    class Capture:
        def __init__(self, url, backend, params):
            assert url == SOURCE
            assert backend == cv2.CAP_FFMPEG
            assert params == [cv2.CAP_PROP_OPEN_TIMEOUT_MSEC, 5000, cv2.CAP_PROP_READ_TIMEOUT_MSEC, 5000]
            self.released = False
            captures.append(self)

        def isOpened(self):
            return publisher.is_set()

        def read(self):
            if not publisher.is_set():
                return False, None
            # Give the API and inference workers time to run between decoded frames.
            Event().wait(0.01)
            return True, np.full((32, 48, 3), marker[0], dtype=np.uint8)

        def release(self):
            self.released = True

    def infer(frame, confidence):
        assert confidence == 0.25
        detections = []
        if frame[0, 0, 0] == 130:
            detections.append({"class": "normal", "confidence": 0.8,
                               "bbox": {"x1": 1, "y1": 2, "x2": 10, "y2": 12}})
        ok, jpeg = cv2.imencode(".jpg", frame)
        assert ok
        return detections, base64.b64encode(jpeg).decode()

    monkeypatch.setattr(main, "jobs", video.VideoJobs(tmp_path / "jobs"))
    monkeypatch.setattr(video, "slot", asyncio.Lock())
    monkeypatch.setattr(stream, "session", None)
    monkeypatch.setattr(stream.settings, "mock_mode", True)
    monkeypatch.setattr(stream.settings, "frame_interval", 0.1)
    monkeypatch.setattr(stream.cv2, "VideoCapture", Capture)
    monkeypatch.setattr(video, "run_inference", infer)
    with TestClient(main.app) as api:
        yield api, publisher, marker, captures


def start(api):
    response = api.post("/stream/start", json={})
    assert response.status_code == 200
    assert response.json()["status"] == "connecting"
    return response.json()["session_id"]


def receive(ws, predicate):
    for _ in range(15):
        event = ws.receive_json()
        if predicate(event):
            return event
    pytest.fail("Expected live event did not arrive")


def test_live_frames_and_stop_leave_publisher_running(live_source):
    api, publisher, marker, captures = live_source
    session_id = start(api)
    with api.websocket_connect(f"/stream/ws/{session_id}") as ws:
        frame = receive(ws, lambda event: event["type"] == "frame")
        assert frame["status"] == "connected"
        assert frame["detections"] == []
        assert frame["received_at"].endswith("+00:00")
        assert frame["frame_id"] == f"FRM-{frame['frames_processed']:04d}"

        marker[0] = 130
        detected = receive(ws, lambda event: bool(event.get("detections")))
        assert detected["frames_processed"] > frame["frames_processed"]
        assert detected["frame_id"] == f"FRM-{detected['frames_processed']:04d}"
        assert detected["detections"][0]["class"] == "normal"
        pixels = np.frombuffer(base64.b64decode(detected["annotated_image"]), dtype=np.uint8)
        assert cv2.imdecode(pixels, cv2.IMREAD_COLOR)[0, 0, 0] == 130

        assert api.post("/stream/stop", params={"session_id": session_id}).json()["status"] == "stopped"
        assert receive(ws, lambda event: event.get("status") == "stopped") == {"type": "state", "status": "stopped"}
    assert captures[-1].released
    assert publisher.is_set()
    assert api.get("/health").json()["streaming"] is False
    assert start(api) != session_id


def test_unavailable_source_releases_reader_and_allows_restart(live_source):
    api, publisher, _, captures = live_source
    publisher.clear()
    session_id = start(api)
    with api.websocket_connect(f"/stream/ws/{session_id}") as ws:
        error = receive(ws, lambda event: event.get("status") == "error")
        assert "Could not open" in error["error"]
        assert "annotated_image" not in error
    assert captures[-1].released
    assert not video.slot.locked()

    publisher.set()
    restarted = start(api)
    with api.websocket_connect(f"/stream/ws/{restarted}") as ws:
        assert receive(ws, lambda event: event["type"] == "frame")["status"] == "connected"


def test_publisher_loss_ends_live_session(live_source):
    api, publisher, _, captures = live_source
    session_id = start(api)
    with api.websocket_connect(f"/stream/ws/{session_id}") as ws:
        receive(ws, lambda event: event["type"] == "frame")
        assert api.post("/stream/start", json={}).json()["session_id"] == session_id
        assert api.post("/stream/start", json={"rtmp_url": SOURCE + "-other"}).status_code == 409

        publisher.clear()
        error = receive(ws, lambda event: event.get("status") == "error")
        assert "stopped sending video" in error["error"]
        assert "annotated_image" not in error
    assert captures[-1].released
    assert not video.slot.locked()
    assert api.get("/health").json()["streaming"] is False
