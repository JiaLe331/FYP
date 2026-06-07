import random

from config import settings


def get_gps() -> dict:
    """
    Returns current GPS coordinates.
    Mock mode: small random jitter around UM Chem Eng Building.
    FYP2 real mode: parse per-frame GPS from DJI SRT subtitle file.
    """
    if settings.mock_mode:
        return {
            "lat": round(settings.mock_lat + random.uniform(-0.0002, 0.0002), 6),
            "lng": round(settings.mock_lng + random.uniform(-0.0002, 0.0002), 6),
        }
    # FYP2: inject real GPS from DJI SRT parser here
    return {"lat": settings.mock_lat, "lng": settings.mock_lng}
