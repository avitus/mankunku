"""Import takes from a Firefox profile's IndexedDB copy of `mankunku-audio[:uid]`.

Firefox stores each IndexedDB value as a Snappy-compressed SpiderMonkey
structured clone in `object_data.data`, with Blob payloads as separate
files under `<db>.files/<fileId>` (ids in `object_data.file_ids`), or inline
ArrayBuffers in the newer `bytes` record shape. A large value (from about
1 MB) is itself moved to a side file, framed Snappy, named by a `file_ids`
entry with a leading dot (`decode_external`). The
record is `{ sessionId, blob, timestamp, metadata }` (audio-store.ts), and
`metadata` is the RecordingMetadata snapshot: phrase, source, key, tempo,
swing, the full saved Score (noteResults carry the expected notes),
detectedNotes, transportSeconds, metronomeEnabled, captureTiming.

A take saved from 2026-11-16 also holds `scoringBytes`: the microphone-only
WAV the app scores, where `bytes` is the playback mix of microphone and band.
The import writes that WAV as it is, as the browser's own export does, and
says which audio a take holds in `context.scoringAudio`. A take saved from
2026-12-16 names its instrument; an older one is given `--instrument`, which
is the instrument the imported account plays (one account per horn here).

Run:  uv run python -m harness.firefox_import <copied idb dir> [--out takes/firefox] [--test N]
          [--account <uid>] [--instrument tenor-sax|soprano-sax|alto-sax]
The idb dir is a COPY of
  ~/Library/Application Support/Firefox/Profiles/<profile>/storage/default/https+++mankunkujazz.com/idb/
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import sqlite3
import struct
import subprocess
from pathlib import Path

import cramjam
import soundfile as sf
import yaml

from .takes import ROOT
from .prod_import import slug, PREARM_DATE

# SpiderMonkey structured clone tags (js/src/vm/StructuredClone.cpp)
SCTAG_FLOAT_MAX = 0xFFF00000
SCTAG_HEADER = 0xFFF10000
SCTAG_NULL = 0xFFFF0000
SCTAG_UNDEFINED = 0xFFFF0001
SCTAG_BOOLEAN = 0xFFFF0002
SCTAG_INT32 = 0xFFFF0003
SCTAG_STRING = 0xFFFF0004
SCTAG_DATE_OBJECT = 0xFFFF0005
SCTAG_ARRAY_OBJECT = 0xFFFF0007
SCTAG_OBJECT_OBJECT = 0xFFFF0008
SCTAG_ARRAY_BUFFER_OBJECT_V2 = 0xFFFF0009
SCTAG_BOOLEAN_OBJECT = 0xFFFF000A
SCTAG_STRING_OBJECT = 0xFFFF000B
SCTAG_NUMBER_OBJECT = 0xFFFF000C
SCTAG_BACK_REFERENCE_OBJECT = 0xFFFF000D
SCTAG_TYPED_ARRAY_OBJECT_V2 = 0xFFFF0010
SCTAG_MAP_OBJECT = 0xFFFF0011
SCTAG_SET_OBJECT = 0xFFFF0012
SCTAG_END_OF_KEYS = 0xFFFF0013
SCTAG_ARRAY_BUFFER_OBJECT = 0xFFFF001F
SCTAG_TYPED_ARRAY_OBJECT = 0xFFFF0020
# DOM tags written by IndexedDB (dom/indexedDB/IDBObjectStore.cpp)
SCTAG_DOM_BLOB = 0xFFFF8001
SCTAG_DOM_FILE = 0xFFFF8002
SCTAG_DOM_FILE_WITHOUT_LASTMODIFIEDDATE = 0xFFFF8003


class Blob:
    def __init__(self, index, size, mime):
        """A Blob/File reference: `index` is its clone tag's data word (its
        position among the record's files), `size` in bytes, `mime` its type."""
        self.index, self.size, self.mime = index, size, mime

    def __repr__(self):
        """Index, MIME type and byte size, for the --test listing."""
        return f"<Blob #{self.index} {self.mime} {self.size}B>"


class Reader:
    def __init__(self, buf: bytes):
        """Cursor at byte 0 of a decompressed clone; `objs` lists the objects
        read so far, in order, for SCTAG_BACK_REFERENCE_OBJECT lookups."""
        self.b = buf
        self.p = 0
        self.objs: list = []

    def pair(self):
        """Read one (data, tag) pair, two little-endian uint32s, and advance 8 bytes."""
        data, tag = struct.unpack_from("<II", self.b, self.p)
        self.p += 8
        return data, tag

    def peek_pair(self):
        """The next (data, tag) pair, without advancing."""
        return struct.unpack_from("<II", self.b, self.p)

    def raw(self, n):
        """The next `n` bytes; the cursor skips past them rounded up to a multiple of 8."""
        out = self.b[self.p:self.p + n]
        self.p += (n + 7) & ~7  # 8-byte alignment
        return out

    def u64(self):
        """Read a little-endian uint64 and advance 8 bytes."""
        v = struct.unpack_from("<Q", self.b, self.p)[0]
        self.p += 8
        return v

    def f64(self):
        """Read a little-endian float64 and advance 8 bytes."""
        v = struct.unpack_from("<d", self.b, self.p)[0]
        self.p += 8
        return v

    def string(self, data):
        """The characters after a string tag whose data word is `data`: the high
        bit set means Latin-1, else UTF-16LE; the low 31 bits are the length in
        characters (so 2 bytes each for UTF-16)."""
        latin1 = bool(data & 0x80000000)
        n = data & 0x7FFFFFFF
        raw = self.raw(n if latin1 else 2 * n)
        return raw.decode("latin-1") if latin1 else raw.decode("utf-16-le")

    def dom_string(self):
        """IDBObjectStore's WriteString: a (length, 0) pair then Latin-1 bytes,
        padded to 8 (seen: 22 bytes of "audio/webm;codecs=opus" + 2 pad)."""
        n, _ = self.pair()
        return self.raw(n).decode("latin-1")

    def value(self):
        """Read one value, recursing into arrays and objects. A tag below
        SCTAG_FLOAT_MAX means the pair itself is a float64; a Date becomes
        {"$date": ms}, a Blob/File a Blob, and inline ArrayBuffer contents are retained. Array elements with string keys are dropped; an
        unhandled tag (Map, Set, ...) raises ValueError."""
        data, tag = self.pair()
        if tag < SCTAG_FLOAT_MAX:
            self.p -= 8
            return self.f64()
        if tag == SCTAG_NULL or tag == SCTAG_UNDEFINED:
            return None
        if tag == SCTAG_BOOLEAN:
            return bool(data)
        if tag == SCTAG_INT32:
            return data - (1 << 32) if data & 0x80000000 else data
        if tag == SCTAG_STRING:
            return self.string(data)
        if tag == SCTAG_DATE_OBJECT:
            return {"$date": self.f64()}
        if tag == SCTAG_BACK_REFERENCE_OBJECT:
            return self.objs[data]
        if tag in (SCTAG_ARRAY_OBJECT, SCTAG_OBJECT_OBJECT):
            container: dict | list = [] if tag == SCTAG_ARRAY_OBJECT else {}
            self.objs.append(container)
            if tag == SCTAG_ARRAY_OBJECT:
                arr = [None] * data
                while True:
                    kd, kt = self.pair()
                    if kt == SCTAG_END_OF_KEYS:
                        break
                    if kt == SCTAG_INT32:
                        idx = kd
                    elif kt == SCTAG_STRING:
                        idx = self.string(kd)
                    else:
                        raise ValueError(f"array key tag {kt:#x}")
                    v = self.value()
                    if isinstance(idx, int):
                        if idx >= len(arr):
                            arr.extend([None] * (idx + 1 - len(arr)))
                        arr[idx] = v
                container.extend(arr)
                return container
            while True:
                kd, kt = self.pair()
                if kt == SCTAG_END_OF_KEYS:
                    break
                key = self.string(kd) if kt == SCTAG_STRING else (kd if kt == SCTAG_INT32 else None)
                container[key] = self.value()
            return container
        if tag in (SCTAG_DOM_BLOB, SCTAG_DOM_FILE, SCTAG_DOM_FILE_WITHOUT_LASTMODIFIEDDATE):
            size = self.u64()
            mime = self.dom_string()
            if tag == SCTAG_DOM_FILE:
                self.f64()  # lastModified
            if tag in (SCTAG_DOM_FILE, SCTAG_DOM_FILE_WITHOUT_LASTMODIFIEDDATE):
                self.dom_string()  # name
            b = Blob(data, size, mime)
            self.objs.append(b)
            return b
        if tag == SCTAG_ARRAY_BUFFER_OBJECT:
            n = self.u64() if data == 0 else data
            payload = self.raw(n)
            self.objs.append(payload)
            return payload
        if tag == SCTAG_TYPED_ARRAY_OBJECT:
            n = self.u64()
            buf = self.value()
            self.u64()  # byteOffset
            self.objs.append(None)
            return {"$typed": data, "n": n, "buf": buf}
        raise ValueError(f"unhandled tag {tag:#x} at {self.p - 8}")


def decode_record(blob: bytes) -> dict:
    """Raw-Snappy-decompress one `object_data.data` value and parse it, skipping
    the clone header pair if present. If the full parse fails, parse only the
    values after the "metadata" and "sessionId" keys and return them with the
    error under "_fallback" (no blob or timestamp); re-raise without "metadata"."""
    raw = bytes(cramjam.snappy.decompress_raw(blob))
    r = Reader(raw)
    d, t = r.peek_pair()
    if t == SCTAG_HEADER:
        r.pair()
    try:
        return r.value()
    except Exception as e:  # fall back: find the `metadata` key and parse from there
        needle = struct.pack("<II", 8 | 0x80000000, SCTAG_STRING) + b"metadata"
        i = raw.find(needle)
        if i < 0:
            raise
        r2 = Reader(raw); r2.p = i + len(needle)
        md = r2.value()
        needle2 = struct.pack("<II", 9 | 0x80000000, SCTAG_STRING) + b"sessionId"
        j = raw.find(needle2)
        sid = None
        if j >= 0:
            r3 = Reader(raw); r3.p = j + ((len(needle2) + 7) & ~7)
            sid = r3.value()
        return {"sessionId": sid, "metadata": md, "_fallback": str(e)}


def unframe_snappy(raw: bytes) -> bytes:
    """The payload of a Snappy framed stream. Chunk checksums are not checked:
    Firefox's do not verify under cramjam's framed reader (it rejects the first
    chunk of every side file), so each compressed chunk is opened as raw Snappy
    past its four checksum bytes."""
    out = bytearray()
    p = 0
    while p + 4 <= len(raw):
        kind = raw[p]
        n = int.from_bytes(raw[p + 1:p + 4], "little")
        body = raw[p + 4:p + 4 + n]
        p += 4 + n
        if kind == 0x00:
            out += bytes(cramjam.snappy.decompress_raw(body[4:]))
        elif kind == 0x01:
            out += body[4:]
        elif kind == 0xFF or 0x80 <= kind <= 0xFE:
            continue  # stream identifier, padding and other skippable chunks
        else:
            raise ValueError(f"unskippable Snappy chunk {kind:#x}")
    return bytes(out)


def decode_external(path: Path) -> dict:
    """Parse a record Firefox stored outside the table: `object_data.data` is
    an integer and the structured clone is the framed-Snappy file named by the
    `file_ids` entry with a leading dot. Seen from about 1 MB, which is every
    take with microphone audio longer than about eight seconds."""
    r = Reader(unframe_snappy(path.read_bytes()))
    _, t = r.peek_pair()
    if t == SCTAG_HEADER:
        r.pair()
    return r.value()


def load_records(idb_dir: Path, account: str | None = None):
    """Every object_data row of every *.sqlite in `idb_dir`, opened read-only, as
    {"db": database name, "file": `<db>.files/<first Blob file id>` or None,
    "rec": decoded record}. A record stored in a side file (`decode_external`)
    is read from it. A row that fails to decode is printed and skipped."""
    out = []
    for db in sorted(idb_dir.glob("*.sqlite")):
        con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
        name = con.execute("select name from database").fetchone()[0]
        if account is not None and name != f"mankunku-audio:{account}":
            con.close()
            continue
        files_dir = db.with_suffix(".files")
        for key, file_ids, data in con.execute("select key, file_ids, data from object_data"):
            ids = (file_ids or "").split()
            own = next((i[1:] for i in ids if i.startswith(".")), None)
            try:
                rec = decode_external(files_dir / own) if isinstance(data, int) and own else decode_record(data)
            except Exception as e:
                print(f"  decode failed in {name}: {e}")
                continue
            fid = next((i for i in ids if not i.startswith(".")), None)
            out.append({"db": name, "file": files_dir / fid if fid else None, "rec": rec})
        con.close()
    return out


# The instruments an import can name: id -> (name, key), as src/lib/types/instruments.ts has them.
INSTRUMENTS = {
    "tenor-sax": ("Tenor Saxophone", "Bb"),
    "soprano-sax": ("Soprano Saxophone", "Bb"),
    "alto-sax": ("Alto Saxophone", "Eb"),
}


def played_instrument(md: dict, fallback: str) -> tuple[dict, str]:
    """The instrument a take's export names and where that came from:
    'recording' when the take stored it (`RecordingMetadata.instrumentId`,
    from 2026-12-16), else `fallback` marked 'assumed'. An id this table
    lacks is refused: a take filed under the wrong horn is replayed with the
    wrong lock bands and range."""
    stored = md.get("instrumentId")
    ident, source = (stored, "recording") if stored else (fallback, "assumed")
    if ident not in INSTRUMENTS:
        raise ValueError(f"unknown instrument {ident!r}")
    name, key = INSTRUMENTS[ident]
    return {"id": ident, "name": name, "key": key}, source


def scoring_audio(rec: dict) -> tuple[bytes | None, str]:
    """The audio a take is replayed from, and its `context.scoringAudio`:
    the microphone-only WAV when the record holds one ('microphone'), else
    the playback mix ('mixed-legacy'), inline or None when it is a Blob in a
    side file. `scoringRecordingBlob` in recording-export.ts is the app's own
    rule; unlike it, a take whose microphone audio was not stored is kept,
    as its mix."""
    mic = rec.get("scoringBytes")
    if mic:
        return mic, "microphone"
    return rec.get("bytes"), "mixed-legacy"


def backing_track_used(md: dict) -> bool:
    """Whether a saved take had a band behind it, by the browser export's own
    rule (`buildDiagnosticsPayload` in src/lib/diagnostics/recording-export.ts):
    an ear-training take saves the session's backing log, a lick-practice take
    saves its window's backing onsets and no log. Keep the two in step, or one
    take reads differently in a Download diagnostics file and in this import."""
    return md.get("backingTrackLog") is not None or md.get("backingBleedOnsets") is not None


def export_beside(wav: Path) -> tuple | None:
    """What the export JSON beside `wav` says that file name holds: (session
    id, timestamp, `context.scoringAudio` or None). None when there is no
    JSON, it does not parse or it names no recording, which is what a run
    leaves when it is interrupted: nothing then says whose the WAV is. A file
    name holds only the date, the phrase and six characters of the id, so two
    recordings can come to one; `write_takes` reads this before it writes."""
    try:
        export = json.loads(wav.with_suffix(".json").read_text())
        recording = export["recording"]
        return recording["sessionId"], recording["timestamp"], (export.get("context") or {}).get("scoringAudio")
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return None


TRUTH_HEADER = "# Takes imported from the Firefox IndexedDB store by harness/firefox_import.py — hits copied from the saved score, unverified.\n"


def merge_truth_rows(tp: Path, rows: dict) -> None:
    """Put this run's `rows` into the truth manifest at `tp`, as `prod_import`
    does for truth-prod.yaml: a row for a stem this run wrote replaces the one
    there and every other row stays, since the Safari import and each
    account's Firefox import all write to this one file. With no rows the
    file is not touched. The rows are loaded and dumped again, so a comment
    under the header line is not kept."""
    if not rows:
        return
    existing = (yaml.safe_load(tp.read_text()) or {}) if tp.exists() else {}
    existing.update(rows)
    tp.write_text(TRUTH_HEADER + yaml.safe_dump(existing, sort_keys=True, width=200))


def convert(idb_dir: Path, out_dir: Path, test: int | None, account: str | None = None, instrument: str = "tenor-sax"):
    """Import every scorable record of a Firefox store copy: `write_takes`
    over `load_records`."""
    recs = load_records(idb_dir, account)
    print(f"{len(recs)} records decoded from {idb_dir}")
    write_takes(recs, out_dir, test, instrument, "firefox")


def write_takes(recs: list[dict], out_dir: Path, test: int | None, instrument: str = "tenor-sax", browser: str = "firefox"):
    """Write each scorable record to `out_dir` as a WAV plus a
    diagnostic-export JSON, and merge its row (the saved hits/total,
    unverified) into truth-firefox.yaml beside `out_dir` (the harness's
    takes/truth-firefox.yaml for the default --out; `merge_truth_rows`). The
    WAV is the take's microphone-only capture as stored, where it has one,
    else its playback mix decoded to 48 kHz mono 16-bit (ffmpeg); an existing
    WAV is kept only when the JSON beside it says it is this recording's,
    from the same audio, and is written again when the audio differs or no
    JSON says whose it is (`export_beside`). The export names the take's own
    instrument, else `instrument`, and the `browser` whose store it came from
    (`safari_import` hands its records here too). Records lacking metadata, a
    saved score with a non-extra note, or their blob file, and takes naming
    an instrument `INSTRUMENTS` lacks, are skipped and counted, with nothing
    written for them. So is a take whose file name holds another recording
    (another session id or timestamp in the JSON there, written by an earlier
    run or earlier in this one): that recording's WAV, JSON and truth row
    stay as they are and the run names both. With `test`, summarise the first
    `test` records and write nothing."""
    if test:
        for r in recs[:test]:
            rec = r["rec"]; md = rec.get("metadata") or {}
            sc = md.get("score") or {}
            print(f"  {r['db'][:30]:30s} sid={str(rec.get('sessionId'))[:12]} ts={rec.get('timestamp')} blob={rec.get('blob')} file={r['file'].name if r['file'] else None} "
                  f"src={md.get('source')} phrase={md.get('phraseName')} key={md.get('key')} tempo={md.get('tempo')} swing={md.get('swing')} "
                  f"overall={sc.get('overall')} notes={len(sc.get('noteResults') or [])} ct={'captureTiming' in md} fb={'_fallback' in rec}")
            if r["file"]:
                print("    ", subprocess.run(["file", "-b", str(r["file"])], capture_output=True, text=True).stdout.strip()[:80])
        return
    out_dir.mkdir(parents=True, exist_ok=True)
    truth_rows = {}
    skipped = {"no_metadata": 0, "no_score": 0, "no_blob": 0, "unknown_instrument": 0, "file_name_taken": 0}
    for r in recs:
        rec, md = r["rec"], (r["rec"].get("metadata") or None)
        if not md:
            skipped["no_metadata"] += 1; continue
        sc = md.get("score")
        if not sc or not any(not x.get("extra") for x in (sc.get("noteResults") or [])):
            skipped["no_score"] += 1; continue
        inline, scoring = scoring_audio(rec)
        if not inline and (not r["file"] or not r["file"].exists()):
            skipped["no_blob"] += 1; continue
        ts = rec.get("timestamp") or 0
        date = dt.datetime.fromtimestamp(ts / 1000, dt.timezone.utc).date()
        sid = str(rec.get("sessionId") or (r["file"].name if r["file"] else hashlib.sha256(inline).hexdigest()))
        try:
            # Decided before any file of this take is written, so a refusal
            # leaves nothing of the take behind and the run goes on.
            played, played_source = played_instrument(md, instrument)
        except ValueError as e:
            print(f"  skipped {sid}: {e}")
            skipped["unknown_instrument"] += 1; continue
        base = f"{date.isoformat()}-{slug(md.get('phraseName') or md.get('phraseId') or 'take')}-{sid[:6]}"
        wav = out_dir / f"{base}.wav"
        held = export_beside(wav)
        if held is not None and held[:2] != (sid, ts):
            # Another recording's files, from an earlier run or from earlier
            # in this one (its JSON is written before the next take is read):
            # they are never replaced, and neither is its truth row.
            print(f"  skipped {sid}: the file name {base} holds recording {held[0]} (timestamp {held[1]})")
            skipped["file_name_taken"] += 1; continue
        if not (wav.exists() and held is not None and held[2] == scoring):
            # Written whole beside the target and moved into place, so a run
            # that stops part-way leaves the WAV that was there readable.
            part = wav.with_name(wav.name + ".part")
            if scoring == "microphone":
                # Already a mono 16-bit WAV at the capture's own rate: keep every sample.
                part.write_bytes(inline)
            else:
                subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", ("pipe:0" if inline else str(r["file"])), "-ac", "1", "-ar", "48000",
                                "-acodec", "pcm_s16le", "-f", "wav", str(part)], input=inline if inline else None, check=True)
            # The JSON goes before the WAV is replaced: it is what says a WAV
            # may be kept, so it must not stand beside audio it does not
            # describe if the run stops here.
            wav.with_suffix(".json").unlink(missing_ok=True)
            part.replace(wav)
        info = sf.info(wav)
        audio = {"duration": info.duration, "sampleRate": info.samplerate}
        if date >= PREARM_DATE:
            audio["captureTrimSeconds"] = 0
        export = {
            "version": 1, "exportedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
            "recording": {"sessionId": sid, "timestamp": ts, "date": date.isoformat()},
            "context": {
                "phraseId": md.get("phraseId"), "phraseName": md.get("phraseName"), "source": md.get("source") or "ear-training",
                "scoringAudio": scoring,
                "instrument": played, "instrumentSource": played_source,
                "concertKey": md.get("key"), "tempo": md.get("tempo"), "swing": md.get("swing"),
                "backingTrackUsed": backing_track_used(md), "metronomeEnabled": md.get("metronomeEnabled"),
                "transportSeconds": md.get("transportSeconds"), "backingBleedOnsets": md.get("backingBleedOnsets"),
                "importedFrom": f"{browser} IndexedDB {r['db']}" + (f" ({r['host']})" if r.get("host") else ""),
            },
            "audio": audio,
            "detection": {"rawWorkletOnsets": [], "resolvedOnsets": [], "segmentedNotes": [], "readings": []},
            "scoring": {"savedDetectedNotes": md.get("detectedNotes") or [], "savedScore": sc},
            "captureTiming": md.get("captureTiming"),
        }
        # Absent on takes saved before the field existed, as in the browser's export.
        # The two metronome fields place the click grid; `reference` is the
        # demonstrated lick in its played register; the two logs are the
        # backing schedule and what the bleed filter did with it.
        for field in ("speakerReduction", "metronomeDenominator", "metronomeGridOriginSeconds"):
            if md.get(field) is not None:
                export["context"][field] = md[field]
        # The two logs stand at the root of a browser export, where the checks
        # that read `bleedFilterLog` look for it.
        places = {"reference": export["context"], "scoreSource": export["scoring"], "backingTrackLog": export, "bleedFilterLog": export}
        for field, place in places.items():
            if md.get(field) is not None:
                place[field] = md[field]
        (out_dir / f"{base}.json").write_text(json.dumps(export, indent=1))
        truth_rows[base] = {"hits": sc.get("notesHit"), "total": sc.get("notesTotal"), "real_extras": 0, "verified": False,
                            "note": f"{browser} import: {md.get('source')}, saved {sc.get('overall'):.3f} {sc.get('grade')}, {sc.get('notesHit')}/{sc.get('notesTotal')}"}
    merge_truth_rows(out_dir.parent / "truth-firefox.yaml", truth_rows)
    print(f"converted {len(truth_rows)}; skipped {skipped}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("idb_dir")
    ap.add_argument("--out", default=str(ROOT / "takes" / "firefox"))
    ap.add_argument("--test", type=int)
    ap.add_argument("--account", help="Import only this account’s audio database")
    ap.add_argument("--instrument", default="tenor-sax", choices=sorted(INSTRUMENTS),
                    help="The instrument of takes that stored none (saved before 2026-12-16)")
    a = ap.parse_args()
    convert(Path(a.idb_dir), Path(a.out), a.test, a.account, a.instrument)
