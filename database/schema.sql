-- Supabase schema for paddy disease detection system
-- Run this in Supabase SQL Editor (Dashboard → SQL Editor → New Query)

CREATE TABLE disease_detections (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  detected_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  disease      TEXT NOT NULL,
  confidence   NUMERIC(5,4) NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  gps_lat      NUMERIC(9,6),      -- latitude  (e.g. 3.120900)
  gps_lng      NUMERIC(9,6),      -- longitude (e.g. 101.655900)
  frame_id     TEXT,              -- e.g. DET-0042
  image_url    TEXT               -- Supabase Storage URL of annotated frame
);

CREATE INDEX ON disease_detections (detected_at DESC);
CREATE INDEX ON disease_detections (disease);
