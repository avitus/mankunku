"""Import takes from a copy of Safari's IndexedDB store of `mankunku-audio[:uid]`.

Safari keeps a site's storage under
  ~/Library/Containers/com.apple.Safari/Data/Library/WebKit/WebsiteData/Default/<hash>/<hash>/
where the folder name is a salted hash and the file `origin` beside the data
names the site. Each IndexedDB database is one SQLite file,
`IndexedDB/<hash>/IndexedDB.sqlite3`: its name is the UTF-16 `DatabaseName`
row of `IDBDatabaseInfo` and its values are the `value` column of `Records`,
each a WebKit SerializedScriptValue (Source/WebCore/bindings/js/
SerializedScriptValue.cpp). The record is the one audio-store.ts writes,
`{ sessionId, bytes, type, scoringBytes?, timestamp, metadata }`, with both
recordings inline as ArrayBuffers: the app has stored bytes and never a Blob
since 2026-10-23, because WebKit refused the Blob.

The reader was written against a real store on 2026-12-19, format version 15,
and holds only what that store uses: objects, arrays, strings (8- and 16-bit,
and references to one already written), numbers, booleans, null, undefined and
ArrayBuffers. Another version, or a tag outside that set (a Date, a Map, a
typed array, a reference to an object), is refused with its position, since a
guess at its length would misread everything after it.

A session cannot read Safari's folder (macOS refuses it), so the input is a
copy made with Finder, with Safari quit. The copy holds every site's storage;
this reads only the sites whose `origin` file names the Mankunku domain.

Run:  uv run python -m harness.safari_import <copied WebKit or WebsiteData dir> [--out takes/firefox]
          [--test N] [--account <uid>] [--host mankunkujazz.com] [--instrument soprano-sax]
The takes are written by `firefox_import.write_takes`, in the same form and
beside the Firefox ones; `context.importedFrom` says which browser and site.
"""
from __future__ import annotations

import argparse
import sqlite3
import struct
from pathlib import Path

from .firefox_import import INSTRUMENTS, write_takes
from .takes import ROOT

VERSION = 15  # the only CurrentVersion this reader has been checked against

TERMINATOR = 0xFFFFFFFF
STRING_POOL = 0xFFFFFFFE
IS_8BIT = 0x80000000

TAG_ARRAY = 1
TAG_OBJECT = 2
TAG_UNDEFINED = 3
TAG_NULL = 4
TAG_INT = 5
TAG_ZERO = 6
TAG_ONE = 7
TAG_FALSE = 8
TAG_TRUE = 9
TAG_DOUBLE = 10
TAG_STRING = 16
TAG_EMPTY_STRING = 17
TAG_ARRAY_BUFFER = 21

DOMAIN = "mankunkujazz.com"  # the site and any subdomain of it


class Reader:
    def __init__(self, raw: bytes):
        """Cursor over one serialised value; `strings` is every string read so
        far, in order, which is what a string reference indexes."""
        self.b, self.p, self.strings = raw, 0, []

    def take(self, fmt: str):
        """The next value of struct format `fmt` (little-endian)."""
        size = struct.calcsize(fmt)
        if self.p + size > len(self.b):
            raise ValueError(f"value ends inside a field at {self.p}")
        (v,) = struct.unpack_from(fmt, self.b, self.p)
        self.p += size
        return v

    def string(self) -> str | None:
        """A string's data, or None at a terminator (the end of an object's
        or an array's properties). A string written before comes as a
        reference: its index among the strings so far, in one byte while there
        are at most 255 of them, then two, then four."""
        n = self.take("<I")
        if n == TERMINATOR:
            return None
        if n == STRING_POOL:
            count = len(self.strings)
            index = self.take("<B" if count <= 0xFF else "<H" if count <= 0xFFFF else "<I")
            if index >= count:
                raise ValueError(f"string reference {index} of {count} at {self.p}")
            return self.strings[index]
        wide = not n & IS_8BIT
        n &= ~IS_8BIT
        size = n * 2 if wide else n
        if self.p + size > len(self.b):
            raise ValueError(f"string of {n} runs past the value at {self.p}")
        text = self.b[self.p:self.p + size].decode("utf-16-le" if wide else "latin-1")
        self.p += size
        self.strings.append(text)
        return text

    def properties(self, into: dict) -> dict:
        """Name and value pairs up to a terminator."""
        while (name := self.string()) is not None:
            into[name] = self.value()
        return into

    def value(self):
        """The next value. undefined reads as None, like null."""
        at = self.p
        tag = self.take("<B")
        if tag == TAG_OBJECT:
            return self.properties({})
        if tag == TAG_ARRAY:
            # Entries as (index, value) up to a terminator, then the array's
            # named properties up to another.
            n = self.take("<I")
            if n > len(self.b):
                raise ValueError(f"array of {n} at {at}")
            out = [None] * n
            while (i := self.take("<I")) != TERMINATOR:
                if i >= n:
                    raise ValueError(f"array index {i} of {n} at {self.p}")
                out[i] = self.value()
            self.properties({})
            return out
        if tag in (TAG_UNDEFINED, TAG_NULL):
            return None
        if tag == TAG_INT:
            return self.take("<i")
        if tag == TAG_ZERO:
            return 0
        if tag == TAG_ONE:
            return 1
        if tag == TAG_FALSE:
            return False
        if tag == TAG_TRUE:
            return True
        if tag == TAG_DOUBLE:
            return self.take("<d")
        if tag == TAG_STRING:
            text = self.string()
            if text is None:
                raise ValueError(f"terminator where a string was due at {at}")
            return text
        if tag == TAG_EMPTY_STRING:
            return ""
        if tag == TAG_ARRAY_BUFFER:
            n = self.take("<Q")
            if self.p + n > len(self.b):
                raise ValueError(f"ArrayBuffer of {n} runs past the value at {at}")
            buf = self.b[self.p:self.p + n]
            self.p += n
            return buf
        raise ValueError(f"unhandled tag {tag} at {at}")


def decode_record(raw: bytes) -> dict:
    """One `Records.value`, read to its last byte."""
    r = Reader(raw)
    version = r.take("<I")
    if version != VERSION:
        raise ValueError(f"serialisation version {version}: this reader was checked against {VERSION} only")
    rec = r.value()
    if r.p != len(raw):
        raise ValueError(f"{len(raw) - r.p} bytes left after the record")
    return rec


def origin_host(origin_file: Path) -> str | None:
    """The host an `origin` file names: scheme and host as length, 8-bit flag
    and characters, written twice (the top frame's site, then the frame's)."""
    r = Reader(origin_file.read_bytes())
    try:
        parts = []
        for _ in range(2):
            n = r.take("<I")
            wide = not r.take("<B")
            size = n * 2 if wide else n
            parts.append(r.b[r.p:r.p + size].decode("utf-16-le" if wide else "latin-1"))
            r.p += size
        return parts[1]
    except (ValueError, struct.error, UnicodeDecodeError):
        return None


def load_records(root: Path, account: str | None = None, host: str | None = None):
    """Every recording under `root` (a copy of Safari's WebKit or WebsiteData
    folder, or any folder above the site folders), opened read-only, as
    {"db": database name, "host": site, "file": None, "rec": decoded record}.
    Only DOMAIN and its subdomains are opened, `host` narrowing them to one, and
    only databases named `mankunku-audio[:uid]`, `account` narrowing them to
    one uid. A row that fails to decode is printed and skipped."""
    out = []
    for origin in sorted(root.rglob("origin")):
        site = origin_host(origin)
        if site is None or not (site == DOMAIN or site.endswith("." + DOMAIN)) or (host is not None and site != host):
            continue
        for db in sorted(origin.parent.glob("IndexedDB/*/IndexedDB.sqlite3")):
            con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
            row = con.execute("select value from IDBDatabaseInfo where key = 'DatabaseName'").fetchone()
            name = bytes(row[0]).decode("utf-16-le") if row and isinstance(row[0], (bytes, memoryview)) else str(row[0]) if row else ""
            wanted = name == f"mankunku-audio:{account}" if account is not None else name.split(":")[0] == "mankunku-audio"
            if wanted:
                for (value,) in con.execute("select value from Records order by recordID"):
                    try:
                        rec = decode_record(bytes(value))
                    except Exception as e:
                        print(f"  decode failed in {name} ({site}): {e}")
                        continue
                    out.append({"db": name, "host": site, "file": None, "rec": rec})
            con.close()
    return out


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("webkit_dir")
    ap.add_argument("--out", default=str(ROOT / "takes" / "firefox"))
    ap.add_argument("--test", type=int)
    ap.add_argument("--account", help="Import only this account’s audio database")
    ap.add_argument("--host", help="Import only this site’s store, e.g. mankunkujazz.com")
    ap.add_argument("--instrument", default="soprano-sax", choices=sorted(INSTRUMENTS),
                    help="The instrument of takes that stored none (saved before 2026-12-16)")
    a = ap.parse_args()
    records = load_records(Path(a.webkit_dir), a.account, a.host)
    print(f"{len(records)} records decoded from {a.webkit_dir}")
    write_takes(records, Path(a.out), a.test, a.instrument, "safari")
