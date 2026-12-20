"""Checks for firefox_import that need no recorded audio.

Run:  uv run python -m harness.firefox_import_selftest

Firefox keeps a small IndexedDB value in `object_data.data`, raw-Snappy
compressed. A large one (seen from about 1 MB: any take with microphone audio
longer than about eight seconds) goes to `<db>.files/<id>` as a Snappy FRAMED
stream, the row's `data` is an integer and its `file_ids` reads `.<id>`, with
a leading dot. Until 2026-12-14 the importer could not read those and skipped
them with "decode failed": 129 of 300 takes in one account's database, every
long lick among them.

The writer (`write_takes`, which the Safari import uses too) is checked on
made-up records: the microphone audio is a few silent samples built here, and
ffmpeg, which decodes a playback mix, is stood in for.
"""
from __future__ import annotations

import contextlib
import io
import json
import sqlite3
import struct
import tempfile
import wave
from pathlib import Path
from unittest import mock

import cramjam
import yaml

from . import firefox_import as fx

TIMESTAMP = 1797638400000  # 2026-12-19 00:00 UTC, in milliseconds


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


def _wav(samples: int) -> bytes:
    """A mono 16-bit 48 kHz WAV of `samples` silent samples: the length is
    what tells one from another."""
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(48000)
        w.writeframes(b"\0\0" * samples)
    return out.getvalue()


MIC_WAV, MIX_WAV, OTHER_WAV = _wav(480), _wav(960), _wav(1440)


def _take(session_id: str, mix: bytes | None = None, mic: bytes | None = None, instrument: str | None = "soprano-sax",
          timestamp: int = TIMESTAMP) -> dict:
    """One decoded record as `load_records` returns it: a scored take of
    "Blue Step" with its playback mix, its microphone audio, or both inline."""
    score = {"overall": 0.9, "grade": "great", "notesHit": 3, "notesTotal": 3, "noteResults": [{"expected": {}}]}
    md = {"phraseName": "Blue Step", "source": "ear-training", "score": score}
    if instrument:
        md["instrumentId"] = instrument
    rec = {"sessionId": session_id, "timestamp": timestamp, "metadata": md}
    if mix is not None:
        rec["bytes"] = mix
    if mic is not None:
        rec["scoringBytes"] = mic
    return {"db": "mankunku-audio:test", "file": None, "rec": rec}


def _stem(session_id: str) -> str:
    """The file name `write_takes` gives a `_take`, without its extension."""
    return f"2026-12-19-blue-step-{session_id[:6]}"


def _write(recs: list[dict], out: Path) -> tuple[str, int]:
    """`write_takes` over `recs` into `out`, with ffmpeg stood in for: where
    ffmpeg would write its decode of a mix, MIX_WAV is written. Returns what
    the run printed and how many times it called ffmpeg."""
    calls = []

    def ffmpeg(argv, **_):
        calls.append(argv)
        Path(argv[-1]).write_bytes(MIX_WAV)

    printed = io.StringIO()
    with mock.patch.object(fx.subprocess, "run", ffmpeg), contextlib.redirect_stdout(printed):
        fx.write_takes(recs, out, None, "tenor-sax")
    return printed.getvalue(), len(calls)


def _audio_source(export: Path) -> str:
    """The `context.scoringAudio` an export JSON states."""
    return json.loads(export.read_text())["context"]["scoringAudio"]


def check_wav_source() -> None:
    """A WAV is kept only for the audio its export names. A take imported
    while only its playback mix was read kept that WAV when its microphone
    audio was imported later, under a JSON that said 'microphone'."""
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "takes" / "firefox"
        wav, export = out / f"{_stem('take-one')}.wav", out / f"{_stem('take-one')}.json"
        mix_only, with_mic = _take("take-one", mix=b"webm"), _take("take-one", mix=b"webm", mic=MIC_WAV)

        _, decodes = _write([mix_only], out)
        assert decodes == 1 and wav.read_bytes() == MIX_WAV and _audio_source(export) == "mixed-legacy"
        # The same recording from the same audio: the WAV is kept, not decoded again.
        _, decodes = _write([mix_only], out)
        assert decodes == 0 and wav.read_bytes() == MIX_WAV

        _write([with_mic], out)
        assert _audio_source(export) == "microphone"
        assert wav.read_bytes() == MIC_WAV, "the mix's WAV was kept under an export that names the microphone audio"
        # Kept again while both still match: a WAV put in its place stays.
        wav.write_bytes(OTHER_WAV)
        _write([with_mic], out)
        assert wav.read_bytes() == OTHER_WAV, "a WAV whose export names this recording and this audio must be kept"

        # And the other way: the microphone WAV does not stand in for the mix.
        _, decodes = _write([mix_only], out)
        assert decodes == 1 and wav.read_bytes() == MIX_WAV and _audio_source(export) == "mixed-legacy"


def check_wav_without_export() -> None:
    """A WAV with no export JSON beside it, or half of one, is what a run
    leaves when it is interrupted: nothing says what it holds, so it is
    written again."""
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "takes" / "firefox"
        out.mkdir(parents=True)
        wav, export = out / f"{_stem('take-one')}.wav", out / f"{_stem('take-one')}.json"
        wav.write_bytes(OTHER_WAV)
        _write([_take("take-one", mic=MIC_WAV)], out)
        assert wav.read_bytes() == MIC_WAV, "a WAV with no export beside it was kept"

        wav.write_bytes(OTHER_WAV)
        export.write_text(export.read_text()[:40])
        _write([_take("take-one", mic=MIC_WAV)], out)
        assert wav.read_bytes() == MIC_WAV, "a WAV beside a half-written export was kept"
        assert _audio_source(export) == "microphone"

        # A run that stops while it replaces a pair, after the new WAV and
        # before its export: the export still there describes the audio that
        # was replaced, and must not vouch for the new WAV in the next run.
        with mock.patch.object(fx.sf, "info", side_effect=RuntimeError("the run stops here")):
            try:
                _write([_take("take-one", mix=b"webm")], out)
            except RuntimeError:
                pass
            else:
                raise AssertionError("the stand-in for an interrupted run did not stop it")
        assert wav.read_bytes() == MIX_WAV
        _write([_take("take-one", mic=MIC_WAV)], out)
        assert wav.read_bytes() == MIC_WAV, "an export left from before an interrupted run vouched for the WAV that run wrote"


def check_shared_file_name() -> None:
    """Two recordings whose ids start with the same six characters, of one
    phrase on one day, come to one file name. The first to be written keeps
    it: the other is skipped, named and counted, and nothing of it is
    written, so one recording's files are never replaced by another's."""
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "takes" / "firefox"
        stem = _stem("abcdef")
        wav, export, truth = out / f"{stem}.wav", out / f"{stem}.json", out.parent / "truth-firefox.yaml"
        one, two = _take("abcdef-one", mic=MIC_WAV), _take("abcdef-two", mic=OTHER_WAV)
        two["rec"]["metadata"]["score"] = {"overall": 0.4, "grade": "fair", "notesHit": 1, "notesTotal": 3, "noteResults": [{"expected": {}}]}

        printed, _ = _write([one, two], out)
        assert json.loads(export.read_text())["recording"]["sessionId"] == "abcdef-one", "the second recording took the first one's file name"
        assert wav.read_bytes() == MIC_WAV, "the first recording's audio was replaced"
        assert sorted(p.name for p in out.iterdir()) == [f"{stem}.json", f"{stem}.wav"], sorted(out.iterdir())
        rows = yaml.safe_load(truth.read_text())
        assert sorted(rows) == [stem] and rows[stem]["hits"] == 3, rows
        assert f"skipped abcdef-two: the file name {stem} holds recording abcdef-one" in printed, printed
        assert "converted 1;" in printed and "'file_name_taken': 1" in printed and "replace" not in printed, printed

        # In a later run too, and for one id saved again at another time: a
        # recording is its id and its time.
        kept = export.read_text(), truth.read_text()
        for other in (two, _take("abcdef-one", mic=OTHER_WAV, timestamp=TIMESTAMP + 60_000)):
            printed, _ = _write([other], out)
            assert wav.read_bytes() == MIC_WAV and (export.read_text(), truth.read_text()) == kept, "a later run replaced another recording's files"
            assert "converted 0;" in printed and "'file_name_taken': 1" in printed, printed
        # The recording that holds the name is still its own to write again.
        printed, _ = _write([one], out)
        assert "converted 1;" in printed and "'file_name_taken': 0" in printed and wav.read_bytes() == MIC_WAV, printed


def check_logs_at_root() -> None:
    """The backing log and the bleed filter's log stand at the root of the
    export, as in the browser's own; the reference lick stays in `context`
    and the score's source in `scoring`."""
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "takes" / "firefox"
        take = _take("take-logs", mic=MIC_WAV)
        take["rec"]["metadata"].update(backingTrackLog={"tempo": 100}, bleedFilterLog={"filteredNotes": []},
                                       reference={"id": "lick"}, scoreSource="replay")
        _write([take], out)
        export = json.loads((out / f"{_stem('take-logs')}.json").read_text())
        assert export.get("backingTrackLog") == {"tempo": 100}, "the backing log is not at the export's root"
        assert export.get("bleedFilterLog") == {"filteredNotes": []}, "the bleed filter's log is not at the export's root"
        assert "backingTrackLog" not in export["context"] and "bleedFilterLog" not in export["context"]
        assert export["context"]["reference"] == {"id": "lick"} and export["scoring"]["scoreSource"] == "replay"


def check_wav_written_whole() -> None:
    """A WAV is written beside its place and moved in. A decode that stops
    part-way used to leave half a file where a readable WAV had been, with
    the JSON beside it already gone."""
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "takes" / "firefox"
        wav, export = out / f"{_stem('take-whole')}.wav", out / f"{_stem('take-whole')}.json"
        _write([_take("take-whole", mix=b"webm", mic=MIC_WAV)], out)
        assert wav.read_bytes() == MIC_WAV and _audio_source(export) == "microphone"

        def stops(argv, **_):
            Path(argv[-1]).write_bytes(MIX_WAV[:20])
            raise RuntimeError("the decode stopped")

        # The same recording read from its mix: the WAV is to be written again, and the decode fails.
        try:
            with mock.patch.object(fx.subprocess, "run", stops), contextlib.redirect_stdout(io.StringIO()):
                fx.write_takes([_take("take-whole", mix=b"webm")], out, None, "tenor-sax")
        except RuntimeError:
            pass
        else:
            raise AssertionError("the failed decode went unnoticed")
        assert wav.read_bytes() == MIC_WAV, "a decode that stopped left half a file in the WAV's place"
        assert _audio_source(export) == "microphone", "the export of the WAV still in place was removed"


def check_unknown_instrument() -> None:
    """A take that names an instrument the table lacks is refused before any
    file of it is written, and the run goes on: the takes after it are
    written and the truth rows of every take that was written are published."""
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "takes" / "firefox"
        recs = [_take("first-take", mic=MIC_WAV), _take("kazoo-take", mic=MIC_WAV, instrument="kazoo"),
                _take("third-take", mic=MIC_WAV, instrument=None)]
        printed, _ = _write(recs, out)
        kept = [_stem("first-take"), _stem("third-take")]
        assert sorted(p.name for p in out.iterdir()) == sorted(f"{stem}{ext}" for stem in kept for ext in (".json", ".wav")), sorted(out.iterdir())
        assert sorted(yaml.safe_load((out.parent / "truth-firefox.yaml").read_text())) == kept
        assert "skipped kazoo-take: unknown instrument 'kazoo'" in printed, printed
        assert "converted 2;" in printed and "'unknown_instrument': 1" in printed, printed
        # A take that stored no instrument is still given the run's, never a guess from the refused one.
        third = json.loads((out / f"{_stem('third-take')}.json").read_text())["context"]
        assert (third["instrument"]["id"], third["instrumentSource"]) == ("tenor-sax", "assumed"), third


def check_truth_rows_merged() -> None:
    """The truth manifest keeps the rows of takes a run did not write, as they
    were, takes this run's row for a take it did write, and is left alone by
    a run that writes nothing."""
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "takes" / "firefox"
        out.mkdir(parents=True)
        truth = out.parent / "truth-firefox.yaml"
        earlier = {"hits": 4, "total": 5, "real_extras": 1, "verified": True, "case": "slur", "note": "checked by ear"}
        stale = {"hits": 0, "total": 3, "real_extras": 0, "verified": False, "note": "an older import of take-one"}
        header = "# Takes imported from the Firefox IndexedDB store"
        truth.write_text(header + ", as an earlier run left it.\n"
                         + yaml.safe_dump({"2026-07-16-earlier-take-aaaaaa": earlier, _stem("take-one"): stale}, sort_keys=True, width=200))
        _write([_take("take-one", mic=MIC_WAV)], out)
        rows = yaml.safe_load(truth.read_text())
        assert sorted(rows) == ["2026-07-16-earlier-take-aaaaaa", _stem("take-one")], sorted(rows)
        assert rows["2026-07-16-earlier-take-aaaaaa"] == earlier, rows
        mine = rows[_stem("take-one")]
        assert (mine["hits"], mine["total"], mine["verified"]) == (3, 3, False) and mine["note"].startswith("firefox import"), mine
        assert truth.read_text().startswith(header + " by harness/firefox_import.py"), truth.read_text()[:80]

        # A run with no record, and one whose only record has no saved score.
        before = truth.read_text()
        unscored = {"db": "mankunku-audio:test", "file": None, "rec": {"sessionId": "no-score", "bytes": b"webm", "metadata": {"phraseName": "Blue Step"}}}
        for recs in ([], [unscored]):
            _write(recs, out)
            assert truth.read_text() == before, "a run that wrote no take rewrote the truth manifest"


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
    check_wav_source()
    check_wav_without_export()
    check_shared_file_name()
    check_unknown_instrument()
    check_logs_at_root()
    check_wav_written_whole()
    check_truth_rows_merged()
    print("firefox_import selftest: ok")


if __name__ == "__main__":
    main()
