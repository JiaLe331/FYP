from config import settings

# In-memory store used when mock_mode=True or Supabase credentials are absent
_store: list[dict] = []


def _supabase_client():
    from supabase import create_client
    return create_client(settings.supabase_url, settings.supabase_key)


def insert_detection(event: dict) -> dict:
    if settings.mock_mode or not settings.supabase_url:
        _store.append(event)
        return event
    result = _supabase_client().table("disease_detections").insert(event).execute()
    return result.data[0]


def get_detections(limit: int = 200) -> list[dict]:
    if settings.mock_mode or not settings.supabase_url:
        return list(reversed(_store))[:limit]
    result = (
        _supabase_client()
        .table("disease_detections")
        .select("*")
        .order("timestamp", desc=True)
        .limit(limit)
        .execute()
    )
    return result.data


def clear_store() -> None:
    """Clear in-memory store between sessions (mock mode only)."""
    _store.clear()
