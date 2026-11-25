import asyncio
import base64
import json
import csv
import io
import threading
import time

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient

import main
import video


@pytest.fixture
def client(tmp_path, monkeypatch):
    store = video.VideoJobs(tmp_path / "jobs")
    lock = asyncio.Lock()
    monkeypatch.setattr(video, "jobs", store)
    monkeypatch.setattr(main, "jobs", store)
    monkeypatch.setattr(video, "slot", lock)
    monkeypatch.setattr(video, "model_info", lambda: {"epoch": 58, "device": "cpu"})
    ok, jpeg = cv2.imencode('.jpg', np.zeros((64, 96, 3), np.uint8))
    assert ok
    monkeypatch.setattr(video, "run_inference", lambda *_: ([], base64.b64encode(jpeg).decode()))
    with TestClient(main.app) as test_client:
        yield test_client, store


@pytest.fixture
def clip(tmp_path):
    path = tmp_path / 'test.mp4'
    writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*'mp4v'), 10, (96, 64))
    assert writer.isOpened()
    for n in range(45):
        writer.write(np.full((64, 96, 3), n * 4, np.uint8))
    writer.release()
    return path.read_bytes()


def upload(client, clip):
    response = client.post('/video/jobs', files={'file': ('clip.mp4', clip, 'video/mp4')}, data={'interval_seconds': 2})
    assert response.status_code == 202, response.text
    return response.json()['id']


def finished(client, job_id):
    for _ in range(200):
        job = client.get(f'/video/jobs/{job_id}').json()
        if job['status'] not in video.ACTIVE:
            return job
        time.sleep(.02)
    pytest.fail('Video job did not terminate')


def test_empty_frames_progress_and_persistence(client, clip):
    api, store = client
    job_id = upload(api, clip)
    job = finished(api, job_id)
    assert job['status'] == 'completed'
    assert job['progress'] == 100
    assert job['frames_processed'] == 3
    assert job['disease_observations'] == 0
    records = api.get(f'/video/jobs/{job_id}/records').json()['frames']
    assert [f['video_seconds'] for f in records] == [0, 2, 4]
    assert [f['frame_number'] for f in records] == [0, 20, 40]
    assert all(f['lat'] is None and f['detections'] == [] for f in records)
    image = api.get(records[-1]['image_url'])
    assert image.status_code == 200
    assert cv2.imdecode(np.frombuffer(image.content, np.uint8), 1) is not None
    assert len(api.get(f'/video/jobs/{job_id}/records?after=2').json()['frames']) == 1
    reloaded = video.VideoJobs(store.root)
    reloaded.recover()
    assert reloaded.get(job_id)['status'] == 'completed'
    assert reloaded.records(job_id) == records


def test_stop_busy_websocket_and_restart(client, clip, monkeypatch):
    api, store = client
    entered, release = threading.Event(), threading.Event()
    original = video.run_inference

    def slow(*args):
        entered.set()
        assert release.wait(5)
        return original(*args)

    monkeypatch.setattr(video, 'run_inference', slow)
    job_id = upload(api, clip)
    assert entered.wait(5)
    try:
        assert api.post('/video/jobs', files={'file': ('other.mp4', clip)}).status_code == 409
        with api.websocket_connect(f'/video/jobs/{job_id}/ws') as ws:
            assert ws.receive_json()['status'] == 'running'
            assert api.post(f'/video/jobs/{job_id}/stop').json()['status'] == 'stopping'
            assert ws.receive_json()['status'] == 'stopping'
            release.set()
            while True:
                snapshot = ws.receive_json()
                if snapshot['status'] == 'stopped':
                    break
            assert snapshot['frames_processed'] == 1
    finally:
        release.set()
    assert finished(api, job_id)['status'] == 'stopped'
    monkeypatch.setattr(video, 'run_inference', original)
    assert finished(api, upload(api, clip))['status'] == 'completed'


def test_errors_release_slot(client, clip, monkeypatch):
    api, _ = client
    assert api.post('/video/jobs', files={'file': ('wrong.txt', b'x')}).status_code == 400
    assert api.post('/video/jobs', files={'file': ('empty.mp4', b'')}).status_code == 400
    invalid = upload(api, b'not a real video')
    assert finished(api, invalid)['status'] == 'failed'
    monkeypatch.setattr(video, 'model_info', lambda: (_ for _ in ()).throw(FileNotFoundError('Missing final checkpoint')))
    failed = finished(api, upload(api, clip))
    assert failed['status'] == 'failed'
    assert 'Missing final checkpoint' in failed['error']
    assert not video.slot.locked()


def test_history_counts_and_csv(client, clip, monkeypatch):
    api, _ = client
    original = video.run_inference
    detections = [{'class': name, 'confidence': .8, 'bbox': dict(x1=1, y1=2, x2=30, y2=40)} for name in ['blast', 'normal']]
    monkeypatch.setattr(video, 'run_inference', lambda *args: (detections, original(*args)[1]))
    job_id = upload(api, clip)
    job = finished(api, job_id)
    assert job['normal_observations'] == job['disease_observations'] == 3
    rows = api.get(f'/video/jobs/{job_id}/export.csv').text.splitlines()
    assert len(rows) == 7
    assert rows[0] == 'ID,Timestamp,Disease Class,Confidence (%),Latitude,Longitude,Frame ID'
    parsed = list(csv.reader(rows[1:]))
    assert all(row[4:6] == ['', ''] for row in parsed)
    assert {row[2] for row in parsed} == {'Blast (Leaf Blast)', 'Normal'}


def test_video_srt_positions_follow_source_time(client, clip, monkeypatch):
    api, store = client
    original = video.run_inference
    detections = [{'class': 'normal', 'confidence': .8, 'bbox': dict(x1=0, y1=0, x2=4, y2=4)}]
    monkeypatch.setattr(video, 'run_inference', lambda *args: (detections, original(*args)[1]))
    subtitles = (
        '1\n00:00:00,000 --> 00:00:02,000\n[latitude: -3.12] [longitude: 101.65]\n\n'
        '2\n00:00:02,000 --> 00:00:03,000\n[latitude: 0] [longitude: 0]\n\n'
        '3\n00:00:04,000 --> 00:00:04,500\n[latitude: 0] [longitude: -71.01]\n'
    ).replace('\n', '\r\n').encode('utf-8-sig')
    files = {'file': ('clip.MP4', clip), 'srt': ('CLIP.SRT', subtitles)}
    response = api.post('/video/jobs', files=files)
    assert response.status_code == 202
    job_id = response.json()['id']
    job = finished(api, job_id)
    assert (job['status'], job['srt_filename'], job['gps_cues']) == ('completed', 'CLIP.SRT', 2)
    frames = api.get(f'/video/jobs/{job_id}/records').json()['frames']
    assert [(f['lat'], f['lng']) for f in frames] == [(-3.12, 101.65), (None, None), (0, -71.01)]
    assert all((f['detections'][0]['lat'], f['detections'][0]['lng']) == (f['lat'], f['lng']) for f in frames)
    assert video.VideoJobs(store.root).records(job_id) == frames
    rows = list(csv.DictReader(api.get(f'/video/jobs/{job_id}/export.csv').text.splitlines()))
    assert [(r['Latitude'], r['Longitude']) for r in rows] == [('-3.12', '101.65'), ('', ''), ('0.0', '-71.01')]


def test_wrong_or_unusable_video_subtitles(client, clip):
    api, _ = client
    files = {'file': ('clip.mp4', clip), 'srt': ('other.srt', b'')}
    assert api.post('/video/jobs', files=files).status_code == 400
    files['srt'] = ('clip.srt', b'1\n00:00:00,000 --> 00:00:06,000\n[latitude: 91] [longitude: 20]\n')
    response = api.post('/video/jobs', files=files)
    assert response.status_code == 202
    job = finished(api, response.json()['id'])
    assert job['status'] == 'completed' and job['gps_cues'] == 0
    assert job['latest_frame']['lat'] is None and job['latest_frame']['lng'] is None


def test_submillisecond_frames_stay_inside_their_gps_cue():
    gps = video.VideoGPS(io.BytesIO(
        b'1\n00:00:00,000 --> 00:00:01,000\n[latitude: 3] [longitude: 100]\n\n'
        b'2\n00:00:01,000 --> 00:00:02,000\n[latitude: 4] [longitude: 101]\n'
    ))
    assert gps.position(.9996) == (3, 100)
    assert gps.position(1.0) == gps.position(1.9996) == (4, 101)
    assert gps.position(2.0) == (None, None)


def test_recover_interrupted_job(client, clip):
    api, store = client
    job_id = upload(api, clip)
    job = finished(api, job_id)
    job['status'] = 'running'
    store.save(job)
    reloaded = video.VideoJobs(store.root)
    reloaded.recover()
    recovered = reloaded.get(job_id)
    assert recovered['status'] == 'failed'
    assert 'restarted' in recovered['error']
    assert reloaded.records(job_id)


def test_limits_and_missing_job(client, clip, monkeypatch):
    api, _ = client
    monkeypatch.setattr(video.settings, 'video_max_bytes', 5)
    assert api.post('/video/jobs', files={'file': ('large.mp4', clip)}).status_code == 413
    assert not video.slot.locked()
    assert api.get('/video/jobs/not-a-job').status_code == 404
    assert api.post('/video/jobs', files={'file': ('clip.mp4', clip)}, data={'interval_seconds': 0}).status_code == 422


def test_image_contract_still_returns_annotations(client, monkeypatch):
    api, _ = client
    import inference
    monkeypatch.setattr(inference, 'run_inference', video.run_inference)
    monkeypatch.setattr(main.settings, 'mock_mode', False)
    _, encoded = cv2.imencode('.jpg', np.zeros((64, 96, 3), np.uint8))
    result = api.post('/detect', files={'file': ('photo.jpg', encoded.tobytes())})
    assert result.status_code == 200
    assert result.json()['annotated_image']
    assert result.json()['detections'] == []
