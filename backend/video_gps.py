"""Aircraft positions indexed by the recording-relative times in DJI subtitles."""
import re
from bisect import bisect_right
from itertools import groupby
from typing import BinaryIO


_CLOCK = rb"(\d{2,}:[0-5]\d:[0-5]\d[,\.]\d{3})"
_INTERVAL = re.compile(rb"^\s*" + _CLOCK + rb"\s*-->\s*" + _CLOCK + rb"\s*$", re.MULTILINE)
_NUMBER = rb"\s*:\s*([+-]?\d+(?:\.\d+)?)\s*\]"
_LAT = re.compile(rb"\[\s*latitude" + _NUMBER, re.IGNORECASE)
_LNG = re.compile(rb"\[\s*longitude" + _NUMBER, re.IGNORECASE)


def _milliseconds(clock: bytes) -> int:
    hours, minutes, seconds, milliseconds = map(int, re.split(rb"[:,.]", clock))
    return ((hours * 60 + minutes) * 60 + seconds) * 1000 + milliseconds


class VideoGPS:
    def __init__(self, subtitles: BinaryIO):
        cues = []
        for nonempty, lines in groupby(subtitles, key=lambda line: bool(line.strip())):
            if not nonempty:
                continue
            block = b"".join(lines)
            times = _INTERVAL.search(block)
            lat, lng = _LAT.search(block), _LNG.search(block)
            if not (times and lat and lng):
                continue
            start, end = map(_milliseconds, times.groups())
            latitude, longitude = float(lat[1]), float(lng[1])
            if (start < end and -90 <= latitude <= 90 and -180 <= longitude <= 180
                    and (latitude, longitude) != (0, 0)):
                cues.append((start / 1000, end / 1000, latitude, longitude))
        self.cues = sorted(cues)
        self.starts = [cue[0] for cue in self.cues]

    def position(self, video_seconds: float) -> tuple[float | None, float | None]:
        index = bisect_right(self.starts, video_seconds) - 1
        if index >= 0:
            _, end, latitude, longitude = self.cues[index]
            if video_seconds < end:
                return latitude, longitude
        return None, None
