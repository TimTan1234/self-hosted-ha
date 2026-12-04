"""Fake openWakeWord server speaking the Wyoming framing, for test_wakeword.py.

Listens on 127.0.0.1 (ephemeral port, or the port of an earlier ``start`` after ``down``). Every hub connection is recorded in
``conns`` in accept order; each ``WyomingConn`` keeps every event the hub sent (``type``, ``data``, ``payload``).

Scripting: ``send_detection`` / ``send_raw`` / ``close_conn`` act on one hub connection (default: the newest). ``down``
stops listening and drops every connection (the hub gets refused connects); ``start`` listens again on the same port.
Framing: JSON header line + ``\\n``, then ``data_length`` bytes of JSON data, then ``payload_length`` bytes of payload.
Every await has a timeout. Background reader errors go to ``errors`` (the fixture fails the test on them).
"""

from __future__ import annotations

import asyncio
import json
import time
from dataclasses import dataclass, field
from typing import Any

TIMEOUT = 5.0


@dataclass
class Event:
    type: str
    data: dict[str, Any]
    payload: bytes


@dataclass
class WyomingConn:
    """One TCP connection from the hub."""

    writer: asyncio.StreamWriter
    accepted_at: float = field(default_factory=time.monotonic)
    events: list[Event] = field(default_factory=list)
    closed: asyncio.Event = field(default_factory=asyncio.Event)

    def of(self, kind: str) -> list[Event]:
        return [e for e in self.events if e.type == kind]

    def detect_names(self) -> list[list[str]]:
        return [e.data.get("names") for e in self.of("detect")]

    def audio_chunks(self) -> list[Event]:
        return self.of("audio-chunk")

    def audio_bytes(self) -> bytes:
        return b"".join(e.payload for e in self.audio_chunks())

    async def send(self, data: bytes) -> None:
        self.writer.write(data)
        await asyncio.wait_for(self.writer.drain(), TIMEOUT)


def encode(kind: str, data: dict[str, Any] | None = None, payload: bytes | None = None) -> bytes:
    body = json.dumps(data or {}).encode()
    head: dict[str, Any] = {"type": kind, "version": "1.8.0"}
    if data is not None:
        head["data_length"] = len(body)
    if payload:
        head["payload_length"] = len(payload)
    return json.dumps(head).encode() + b"\n" + (body if data is not None else b"") + (payload or b"")


async def read_event(reader: asyncio.StreamReader) -> Event | None:
    """One Wyoming event as the hub sent it (the fake has its own reader, independent of app code)."""
    line = await reader.readline()
    if not line:
        return None
    head = json.loads(line)
    n = int(head.get("data_length") or 0)
    p = int(head.get("payload_length") or 0)
    data = json.loads(await reader.readexactly(n)) if n else {}
    payload = await reader.readexactly(p) if p else b""
    return Event(str(head["type"]), data, payload)


class FakeWyoming:
    def __init__(self) -> None:
        self.port = 0
        self.conns: list[WyomingConn] = []
        self.errors: list[BaseException] = []
        self._server: asyncio.Server | None = None
        self._writers: set[asyncio.StreamWriter] = set()
        # one entry per accepted connection, in order: "keep" (default), "close" (drop at once) or "hold:<seconds>" (read
        # nothing, close after that many seconds)
        self.plan: list[str] = []

    @property
    def uri(self) -> str:
        return f"tcp://127.0.0.1:{self.port}"

    @property
    def listening(self) -> bool:
        return self._server is not None

    async def start(self) -> None:
        self._server = await asyncio.start_server(self._handle, "127.0.0.1", self.port)
        self.port = self._server.sockets[0].getsockname()[1]

    async def down(self) -> None:
        """Stop listening and drop every hub connection (the hub sees EOF, then refused connects)."""
        for w in list(self._writers):
            w.close()
        if self._server is not None:
            self._server.close()
            await asyncio.wait_for(self._server.wait_closed(), TIMEOUT)
            self._server = None

    async def stop(self) -> None:
        await self.down()

    async def wait_conns(self, n: int) -> None:
        async def poll() -> None:
            while len(self.conns) < n:
                await asyncio.sleep(0.02)

        await asyncio.wait_for(poll(), TIMEOUT)

    def _conn(self, index: int) -> WyomingConn:
        return self.conns[index]

    async def send_detection(self, name: str, index: int = -1, timestamp: int = 0) -> None:
        await self._conn(index).send(encode("detection", {"name": name, "timestamp": timestamp}))

    async def send_raw(self, data: bytes, index: int = -1) -> None:
        await self._conn(index).send(data)

    async def close_conn(self, index: int = -1) -> None:
        w = self._conn(index).writer
        w.close()
        await asyncio.wait_for(self._conn(index).closed.wait(), TIMEOUT)

    async def _handle(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        conn = WyomingConn(writer)
        self.conns.append(conn)
        self._writers.add(writer)
        mode = self.plan.pop(0) if self.plan else "keep"
        try:
            if mode == "close":
                return
            if mode.startswith("hold:"):
                await asyncio.sleep(float(mode[5:]))
                return
            while True:
                ev = await read_event(reader)
                if ev is None:
                    break
                conn.events.append(ev)
        except (asyncio.IncompleteReadError, ConnectionError, ValueError):
            pass  # hub went away or sent a frame the fake cannot parse; the test sees it in conn.events
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 - surfaced by the fixture
            self.errors.append(exc)
        finally:
            conn.closed.set()
            self._writers.discard(writer)
            writer.close()
