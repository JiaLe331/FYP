from config import settings

_store: list[dict] = []


def _supabase_client():
    from supabase import create_client
    return create_client(settings.supabase_url, settings.supabase_key)


def insert_detection(event: dict) -> dict:
    _store.append(event)
    if settings.supabase_url and settings.supabase_key:
        try:
            row = {
                "disease":     event["disease"],
                "confidence":  event["confidence"],
                "gps_lat":     event.get("lat"),
                "gps_lng":     event.get("lng"),
                "frame_id":    event.get("frame_id"),
                "detected_at": event.get("timestamp"),
            }
            result = _supabase_client().table("disease_detections").insert(row).execute()
            return result.data[0]
        except Exception as exc:
            print(f"[db] Supabase insert failed: {exc}")
    return event


def get_detections(limit: int = 200) -> list[dict]:
    if not settings.supabase_url or not settings.supabase_key:
        return list(reversed(_store))[:limit]
    try:
        result = (
            _supabase_client()
            .table("disease_detections")
            .select("*")
            .order("detected_at", desc=True)
            .limit(limit)
            .execute()
        )
        return result.data
    except Exception as exc:
        print(f"[db] Supabase get failed: {exc}")
        return list(reversed(_store))[:limit]


def clear_store() -> None:
    _store.clear()
