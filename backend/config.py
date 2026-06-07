from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    mock_mode: bool = True
    model_path: str = "../fyp1_final/weights/best.pt"
    rtmp_url: str = "rtmp://localhost/live/drone"
    frame_interval: float = 2.0  # seconds between processed frames

    supabase_url: str = ""
    supabase_key: str = ""

    # UM Chemical Engineering Building rooftop farm
    mock_lat: float = 3.1209
    mock_lng: float = 101.6559

    class Config:
        env_file = ".env"


settings = Settings()
