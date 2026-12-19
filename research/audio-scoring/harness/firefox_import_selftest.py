"""Checks for firefox_import that need no recorded audio.

Run:  uv run python -m harness.firefox_import_selftest

Firefox keeps a small IndexedDB value in `object_data.data`, raw-Snappy
compressed. A large one (seen from about 1 MB: any take with microphone audio
longer than about eight seconds) goes to `<db>.files/<id>` as a Snappy FRAMED
stream, the row's `data` is an integer and its `file_ids` reads `.<id>`, with
a leading dot. Until 2026-12-14 the importer could not read those and skipped
them with "decode failed": 129 of 300 takes in one account's database, every
long lick among them.
"""
from __future__ import annotations

import sqlite3
import struct
import tempfile
from pathlib import Path

import cramjam

from . import firefox_import as fx


def _string(text: str) -> bytes:
    raw = text.encode("latin-1")
    return struct.pack("<II", len(raw) | 0x80000000, fx.SCTAG_STRING) + raw + b"\0" * (-len(raw) % 8)


def _clone(fields: dict[str, str]) -> bytes:
    """A structured clone of a plain object with string values."""
    body = struct.pack("<II", 0, fx.SCTAG_OBJECT_OBJECT)
    for key, value in fields.items():
        body += _string(key) + _string(value)
    return struct.pack("<II", 8, fx.SCTAG_HEADER) + body + struct.pack("<II", 0, fx.SCTAG_END_OF_KEYS)


def _framed(payload: bytes) -> bytes:
    """A Snappy framed stream as Firefox writes it: the stream identifier, one
    compressed chunk, one uncompressed chunk and a padding chunk. The checksums
    are zero on purpose: Firefox's do not verify under cramjam, so the reader
    must not depend on them."""
    def chunk(kind: int, body: bytes) -> bytes:
        return bytes([kind]) + len(body).to_bytes(3, "little") + body
    half = len(payload) // 2 // 8 * 8
    return (
        chunk(0xFF, b"sNaPpY")
        + chunk(0x00, b"\0\0\0\0" + bytes(cramjam.snappy.compress_raw(payload[:half])))
        + chunk(0x01, b"\0\0\0\0" + payload[half:])
        + chunk(0xFE, b"padding")
    )


def main() -> None:
    inline = _clone({"sessionId": "inline-take", "kind": "short"})
    external = _clone({"sessionId": "external-take", "kind": "long"})
    with tempfile.TemporaryDirectory() as tmp:
        idb = Path(tmp)
        db = idb / "123abc.sqlite"
        files = idb / "123abc.files"
        files.mkdir()
        (files / "7").write_bytes(_framed(external))
        con = sqlite3.connect(db)
        con.execute("create table database (name text)")
        con.execute("insert into database values ('mankunku-audio:test')")
        con.execute("create table object_data (key blob, file_ids text, data)")
        con.execute("insert into object_data values (?, ?, ?)", (b"a", None, bytes(cramjam.snappy.compress_raw(inline))))
        con.execute("insert into object_data values (?, ?, ?)", (b"b", ".7", 4294967296))
        con.commit()
        con.close()

        records = fx.load_records(idb)
        got = sorted((r["rec"]["sessionId"], r["rec"]["kind"]) for r in records)
        assert got == [("external-take", "long"), ("inline-take", "short")], got
        # The side file holds the record itself, not a Blob for ffmpeg.
        by_id = {r["rec"]["sessionId"]: r for r in records}
        assert by_id["external-take"]["file"] is None, by_id["external-take"]["file"]
    # The instrument a take names: the one stored with it (takes saved from
    # 2026-12-16), else the one the caller says the account plays.
    stored = fx.played_instrument({"instrumentId": "soprano-sax"}, "tenor-sax")
    assert stored == ({"id": "soprano-sax", "name": "Soprano Saxophone", "key": "Bb"}, "recording"), stored
    assumed = fx.played_instrument({}, "soprano-sax")
    assert assumed == ({"id": "soprano-sax", "name": "Soprano Saxophone", "key": "Bb"}, "assumed"), assumed
    try:
        fx.played_instrument({}, "kazoo")
    except ValueError:
        pass
    else:
        raise AssertionError("an instrument the table lacks must be refused")
    # The audio a take is replayed from: the microphone-only capture the app
    # scores (takes saved from 2026-11-16), else the playback mix.
    assert fx.scoring_audio({"bytes": b"mix", "scoringBytes": b"mic", "metadata": {"scoringAudio": "microphone"}}) == (b"mic", "microphone")
    assert fx.scoring_audio({"bytes": b"mix", "metadata": {"scoringAudio": "unavailable"}}) == (b"mix", "mixed-legacy")
    assert fx.scoring_audio({"bytes": b"mix", "metadata": {}}) == (b"mix", "mixed-legacy")
    assert fx.scoring_audio({"blob": object(), "metadata": {}}) == (None, "mixed-legacy")
    print("firefox_import selftest: ok")


if __name__ == "__main__":
    main()
