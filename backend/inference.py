import numpy as np
from ultralytics import YOLO

from config import settings

CLASSES = [
    "bacterial-leaf-blight",
    "bacterial-leaf-streak",
    "blast",
    "brown-spot",
    "dead-heart",
    "downy-mildew",
    "normal",
    "tungro",
]

_model: YOLO | None = None


def get_model() -> YOLO:
    global _model
    if _model is None:
        _model = YOLO(settings.model_path)
    return _model


def run_inference(image: np.ndarray) -> list[dict]:
    results = get_model()(image, verbose=False)[0]
    detections = []
    for box in results.boxes:
        cls_id = int(box.cls[0])
        conf = float(box.conf[0])
        x1, y1, x2, y2 = box.xyxy[0].tolist()
        detections.append({
            "class": CLASSES[cls_id] if cls_id < len(CLASSES) else f"class_{cls_id}",
            "confidence": round(conf, 4),
            "bbox": {"x1": round(x1, 1), "y1": round(y1, 1),
                     "x2": round(x2, 1), "y2": round(y2, 1)},
        })
    return detections
