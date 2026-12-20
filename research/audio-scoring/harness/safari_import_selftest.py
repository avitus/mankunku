"""Checks for safari_import that need no recorded audio.

Run:  uv run python -m harness.safari_import_selftest

Safari keeps IndexedDB in one SQLite file per database, under a folder per
site whose name is a salted hash, and writes each value in WebKit's own
serialisation (SerializedScriptValue), which shares nothing with Firefox's.
The bytes built here follow what a real store held on 2026-12-19 (format
version 15): the opening `0f 00 00 00 02 09 00 00 80 "sessionId" 10 …`, an
ArrayBuffer as tag 0x15 with a 64-bit length, an array closed by two
terminators, and a repeated string written as `fe ff ff ff` plus a one-byte
index into the strings seen so far.
"""
from __future__ import annotations

import contextlib
import io
import sqlite3
import struct
import tempfile
from pathlib import Path

import yaml

from . import firefox_import as fx
from . import safari_import as sx
from .firefox_import_selftest import MIC_WAV, OTHER_WAV

TERMINATOR = b"\xff\xff\xff\xff"


def _name(text: str) -> bytes:
    """A string's data as WebKit writes it the first time: 8-bit when it fits."""
    try:
        raw = text.encode("latin-1")
        return struct.pack("<I", len(raw) | 0x80000000) + raw
    except UnicodeEncodeError:
        return struct.pack("<I", len(text)) + text.encode("utf-16-le")


def _pooled(index: int) -> bytes:
    """A string already written, by its place among the strings so far."""
    return b"\xfe\xff\xff\xff" + bytes([index])


def _record(session_id: str, audio: bytes, mic: bytes | None) -> bytes:
    """One `recordings` value. Strings enter the pool in the order written:
    0 sessionId, 1 the id, 2 bytes, 3 type, 4 audio/webm, then the rest."""
    out = struct.pack("<I", 15) + b"\x02"
    out += _name("sessionId") + b"\x10" + _name(session_id)
    out += _name("bytes") + b"\x15" + struct.pack("<Q", len(audio)) + audio
    out += _name("type") + b"\x10" + _name("audio/webm")
    if mic is not None:
        out += _name("scoringBytes") + b"\x15" + struct.pack("<Q", len(mic)) + mic
    out += _name("timestamp") + b"\x0a" + struct.pack("<d", 1797638400000.0)
    out += _name("metadata") + b"\x02"
    out += _name("phraseName") + b"\x10" + _name("Caf\u00e9 \u266d5")  # 16-bit string
    out += _name("tempo") + b"\x05" + struct.pack("<i", 100)
    out += _name("swing") + b"\x0a" + struct.pack("<d", 0.5)
    out += _name("metronomeEnabled") + b"\x09"
    out += _name("backingTrackLog") + b"\x04"
    out += _name("note") + b"\x11"
    # [ {pitch: 57, offset: [0, 1]}, {pitch: -3, offset: [1, 2]} ]: the second
    # object's keys are pool references.
    # Strings so far: sessionId, the id, bytes, type, audio/webm, [scoringBytes],
    # timestamp, metadata, phraseName, its value, tempo, swing, metronomeEnabled,
    # backingTrackLog, note, noteResults; an empty string is a tag, not a string.
    pitch_at = 16 if mic is not None else 15
    out += _name("noteResults") + b"\x01" + struct.pack("<I", 2)
    out += struct.pack("<I", 0) + b"\x02" + _name("pitch") + b"\x05" + struct.pack("<i", 57)
    out += _name("offset") + b"\x01" + struct.pack("<I", 2) + struct.pack("<I", 0) + b"\x06" + struct.pack("<I", 1) + b"\x07" + TERMINATOR + TERMINATOR
    out += TERMINATOR
    out += struct.pack("<I", 1) + b"\x02" + _pooled(pitch_at) + b"\x05" + struct.pack("<i", -3)
    out += _pooled(pitch_at + 1) + b"\x01" + struct.pack("<I", 2) + struct.pack("<I", 0) + b"\x07" + struct.pack("<I", 1) + b"\x05" + struct.pack("<i", 2) + TERMINATOR + TERMINATOR
    out += TERMINATOR
    out += TERMINATOR + TERMINATOR  # the array's entries, then its named properties
    out += TERMINATOR  # metadata
    out += TERMINATOR  # the record
    return out


def _origin(host: str) -> bytes:
    part = lambda s: struct.pack("<I", len(s)) + b"\x01" + s.encode()
    one = part("https") + part(host) + b"\x00"
    return one + one


def _site(root: Path, folder: str, host: str, databases: dict[str, list[bytes]]) -> None:
    site = root / "Default" / folder / folder
    site.mkdir(parents=True)
    (site / "origin").write_bytes(_origin(host))
    for n, (name, values) in enumerate(databases.items()):
        d = site / "IndexedDB" / f"{n:064X}"
        d.mkdir(parents=True)
        con = sqlite3.connect(d / "IndexedDB.sqlite3")
        con.execute("create table IDBDatabaseInfo (key text, value)")
        con.execute("insert into IDBDatabaseInfo values ('DatabaseName', ?)", (name.encode("utf-16-le"),))
        con.execute("create table Records (objectStoreID integer, key, value, recordID integer primary key)")
        for v in values:
            con.execute("insert into Records (objectStoreID, key, value) values (1, ?, ?)", (b"k", v))
        con.commit()
        con.close()


def check_shared_truth_manifest() -> None:
    """A Safari import writes into the corpus the Firefox import fills, and
    its truth rows into the same file: the rows already there stay, also when
    the Safari run has no take to write."""
    with tempfile.TemporaryDirectory() as tmp:
        _site(Path(tmp) / "webkit", "AAAA", "mankunkujazz.com", {"mankunku-audio:sop": [_record("safari-1", b"a", MIC_WAV)]})
        out = Path(tmp) / "takes" / "firefox"
        out.mkdir(parents=True)
        truth = out.parent / "truth-firefox.yaml"
        firefox_row = {"hits": 6, "total": 8, "real_extras": 0, "verified": True, "note": "firefox import: ear-training, saved 0.753 good, 6/8"}
        truth.write_text("# Takes imported from the Firefox IndexedDB store\n" + yaml.safe_dump({"2026-07-16-altissimo-shake-aaaaaa": firefox_row}, sort_keys=True, width=200))
        before = truth.read_text()
        records = sx.load_records(Path(tmp) / "webkit")
        assert [r["rec"]["sessionId"] for r in records] == ["safari-1"], records

        # As built, the record has no saved score: nothing is written.
        with contextlib.redirect_stdout(io.StringIO()):
            fx.write_takes(records, out, None, "soprano-sax", "safari")
        assert truth.read_text() == before, "a Safari run that wrote no take rewrote the truth manifest"

        records[0]["rec"]["metadata"]["score"] = {"overall": 0.9, "grade": "great", "notesHit": 2, "notesTotal": 2, "noteResults": [{"expected": {}}]}
        with contextlib.redirect_stdout(io.StringIO()):
            fx.write_takes(records, out, None, "soprano-sax", "safari")
        rows = yaml.safe_load(truth.read_text())
        assert sorted(rows) == ["2026-07-16-altissimo-shake-aaaaaa", "2026-12-19-caf-5-safari"], sorted(rows)
        assert rows["2026-07-16-altissimo-shake-aaaaaa"] == firefox_row, rows
        assert rows["2026-12-19-caf-5-safari"]["note"].startswith("safari import"), rows
        assert (out / "2026-12-19-caf-5-safari.wav").read_bytes() == MIC_WAV


def check_file_name_kept_across_runs() -> None:
    """A take is never written over another recording's files. One run writes
    a recording and its truth row is then marked verified by hand; a later
    run offers another recording that comes to the same file name. The first
    one's WAV, JSON and row stay as they were and the second is skipped."""
    score = {"overall": 0.9, "grade": "great", "notesHit": 2, "notesTotal": 2, "noteResults": [{"expected": {}}]}
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "takes" / "firefox"
        stem = "2026-12-19-caf-5-safari"
        wav, export, truth = out / f"{stem}.wav", out / f"{stem}.json", out.parent / "truth-firefox.yaml"
        printed = {}
        for run, (session_id, mic) in {"first": ("safari-1", MIC_WAV), "second": ("safari-2", OTHER_WAV)}.items():
            _site(Path(tmp) / run, "AAAA", "mankunkujazz.com", {"mankunku-audio:sop": [_record(session_id, b"a", mic)]})
            records = sx.load_records(Path(tmp) / run)
            records[0]["rec"]["metadata"]["score"] = dict(score)
            with contextlib.redirect_stdout(io.StringIO()) as said:
                fx.write_takes(records, out, None, "soprano-sax", "safari")
            printed[run] = said.getvalue()
            if run == "first":
                rows = yaml.safe_load(truth.read_text())
                assert sorted(rows) == [stem] and rows[stem]["verified"] is False, rows
                rows[stem]["verified"] = True
                truth.write_text(fx.TRUTH_HEADER + yaml.safe_dump(rows, sort_keys=True, width=200))
                kept = wav.read_bytes(), export.read_text(), truth.read_text()
        assert wav.read_bytes() == kept[0] == MIC_WAV, "a later run replaced another recording's audio"
        assert export.read_text() == kept[1], "a later run replaced another recording's export"
        assert truth.read_text() == kept[2] and yaml.safe_load(truth.read_text())[stem]["verified"] is True, "a later run replaced a verified truth row"
        assert f"skipped safari-2: the file name {stem} holds recording safari-1" in printed["second"], printed["second"]
        assert "converted 0;" in printed["second"] and "'file_name_taken': 1" in printed["second"], printed["second"]


def main() -> None:
    rec = sx.decode_record(_record("take-one", b"\x1aE\xdf\xa3webm", b"RIFFmic"))
    assert rec["sessionId"] == "take-one", rec["sessionId"]
    assert rec["bytes"] == b"\x1aE\xdf\xa3webm" and rec["scoringBytes"] == b"RIFFmic", rec
    assert rec["type"] == "audio/webm" and rec["timestamp"] == 1797638400000.0, rec
    md = rec["metadata"]
    assert md["phraseName"] == "Caf\u00e9 \u266d5", md["phraseName"]
    assert md["tempo"] == 100 and md["swing"] == 0.5, md
    assert md["metronomeEnabled"] is True and md["backingTrackLog"] is None and md["note"] == "", md
    assert md["noteResults"] == [{"pitch": 57, "offset": [0, 1]}, {"pitch": -3, "offset": [1, 2]}], md["noteResults"]

    # A value must be read to its last byte: a decoder that stops early has
    # misread something before it.
    try:
        sx.decode_record(_record("take-one", b"a", None) + b"\x00")
    except ValueError:
        pass
    else:
        raise AssertionError("bytes left over after the record must be refused")
    # A tag or a format version this reader was never checked against is
    # refused, not guessed at.
    for bad in (struct.pack("<I", 15) + b"\x2f", struct.pack("<I", 99) + b"\x02" + TERMINATOR):
        try:
            sx.decode_record(bad)
        except ValueError:
            pass
        else:
            raise AssertionError(f"must refuse {bad!r}")

    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        _site(root, "AAAA", "mankunkujazz.com", {
            "mankunku-audio:sop": [_record("live-1", b"a", b"RIFF1"), _record("live-2", b"b", None)],
            "mankunku-speaker-checks:sop": [_record("not-a-take", b"c", None)],
            "mankunku-audio:ten": [_record("other-account", b"d", None)],
        })
        _site(root, "BBBB", "preview.mankunkujazz.com", {"mankunku-audio:sop": [_record("staging-1", b"e", None)]})
        _site(root, "CCCC", "example.org", {"mankunku-audio:sop": [_record("other-site", b"f", None)]})
        # A site that only ends in the same letters is another site.
        _site(root, "DDDD", "notmankunkujazz.com", {"mankunku-audio:sop": [_record("lookalike", b"g", None)]})

        got = sorted((r["rec"]["sessionId"], r["db"], r["host"]) for r in sx.load_records(root, account="sop"))
        assert got == [
            ("live-1", "mankunku-audio:sop", "mankunkujazz.com"),
            ("live-2", "mankunku-audio:sop", "mankunkujazz.com"),
            ("staging-1", "mankunku-audio:sop", "preview.mankunkujazz.com"),
        ], got
        only_live = sx.load_records(root, account="sop", host="mankunkujazz.com")
        assert sorted(r["rec"]["sessionId"] for r in only_live) == ["live-1", "live-2"], only_live
        every = sx.load_records(root)
        assert sorted(r["rec"]["sessionId"] for r in every) == ["live-1", "live-2", "other-account", "staging-1"], every
        # The records feed the same writer the Firefox import uses.
        assert all(r["file"] is None for r in every)
        assert fx.scoring_audio(only_live[0]["rec"])[1] in ("microphone", "mixed-legacy")
    check_shared_truth_manifest()
    check_file_name_kept_across_runs()
    print("safari_import selftest: ok")


if __name__ == "__main__":
    main()
