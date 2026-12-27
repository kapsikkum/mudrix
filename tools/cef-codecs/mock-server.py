#!/usr/bin/env python3
"""Loopback-only synthetic Matrix homeserver for the CEF codec acceptance test.

Serves one synthetic room ("CEF Codec QA (synthetic)") whose timeline is the
generated fixtures from generate-fixtures.mjs: VP9 WebM, H.264+AAC MP4, AAC
tone. Media is served in full, with Range/206 support; thumbnails 404.
Logs method+path (+ media range/auth presence) only; no bodies or secrets.
The account/token are synthetic constants for this offline mock only.

Usage: python3 tools/cef-codecs/mock-server.py <port> <log-file> <media-dir>
Adapted from the proven #434 scratch mock (podman video QA, 2026-12-27).
"""
import json, os, sys, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, unquote

USER = "@qa:127.0.0.1:8765"
PEER = "@peer:127.0.0.1:8765"
DEVICE = "QADEVICE01"
TOKEN = "qa-synthetic-token"
ROOM = "!codecqa:127.0.0.1:8765"
MEDIA_DIR = sys.argv[3] if len(sys.argv) > 3 else "."
MEDIA = {
    "vp9clip": ("vp9.webm", "video/webm"),
    "h264aacclip": ("h264-aac.mp4", "video/mp4"),
    "aactone": ("tone.m4a", "audio/mp4"),
}
LOG = open(sys.argv[2], "a", buffering=1) if len(sys.argv) > 2 else sys.stdout
batch = [0]
TS = 1767225600000  # fixed synthetic origin_server_ts base


def media_size(media_id):
    fname = MEDIA[media_id][0]
    try:
        return os.path.getsize(os.path.join(MEDIA_DIR, fname))
    except OSError:
        return 0


def ev(etype, sender, content, i=0, state_key=None):
    e = {"type": etype, "event_id": f"$qa{i}:127.0.0.1:8765", "sender": sender,
         "origin_server_ts": TS + i * 1000, "content": content}
    if state_key is not None:
        e["state_key"] = state_key
    return e


def required_state():
    return [
        ev("m.room.create", PEER, {"creator": PEER, "room_version": "10", "type": "m.room.create"}, 1, ""),
        ev("m.room.name", PEER, {"name": "CEF Codec QA (synthetic)"}, 2, ""),
        ev("m.room.member", USER, {"membership": "join", "displayname": "QA Tester"}, 3, USER),
        ev("m.room.member", PEER, {"membership": "join", "displayname": "QA Peer"}, 4, PEER),
        ev("m.room.power_levels", PEER, {"users": {PEER: 100, USER: 100}, "users_default": 0,
                                         "events_default": 0, "state_default": 50, "ban": 50, "kick": 50,
                                         "redact": 50, "invite": 0, "historical": 0}, 5, ""),
        ev("m.room.join_rules", PEER, {"join_rule": "public"}, 6, ""),
        ev("m.room.history_visibility", PEER, {"history_visibility": "shared"}, 7, ""),
    ]


def timeline():
    return [
        ev("m.room.message", PEER, {"msgtype": "m.text",
            "body": "Synthetic codec clips: VP9 WebM, then H.264+AAC MP4, then AAC tone."}, 10),
        ev("m.room.message", PEER, {"msgtype": "m.video", "body": "vp9.webm",
            "url": "mxc://127.0.0.1/vp9clip",
            "info": {"mimetype": "video/webm", "size": media_size("vp9clip"), "w": 320, "h": 180, "duration": 3000}}, 11),
        ev("m.room.message", PEER, {"msgtype": "m.video", "body": "h264-aac.mp4",
            "url": "mxc://127.0.0.1/h264aacclip",
            "info": {"mimetype": "video/mp4", "size": media_size("h264aacclip"), "w": 320, "h": 180, "duration": 3000}}, 12),
        ev("m.room.message", PEER, {"msgtype": "m.audio", "body": "tone.m4a",
            "url": "mxc://127.0.0.1/aactone",
            "info": {"mimetype": "audio/mp4", "size": media_size("aactone"), "duration": 3000}}, 13),
    ]


room_sends = [0]


def room_obj():
    room_sends[0] += 1
    if room_sends[0] <= 9:
        return {"name": "CEF Codec QA (synthetic)", "initial": True, "membership": "join",
                "joined_count": 2, "invited_count": 0, "notification_count": 0, "highlights": 0,
                "required_state": required_state(), "timeline": timeline()}
    return {"name": "CEF Codec QA (synthetic)", "membership": "join",
            "joined_count": 2, "invited_count": 0, "notification_count": 0, "highlights": 0,
            "required_state": [], "timeline": []}


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def _send(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _media(self, media_id):
        ent = MEDIA.get(media_id)
        auth = "bearer" if (self.headers.get("Authorization") or "").startswith("Bearer ") else "none"
        if ent is None:
            LOG.write(f"MEDIA404 id={media_id} auth={auth}\n")
            return self._send(404, {"errcode": "M_NOT_FOUND", "error": "unknown media"})
        fname, ctype = ent
        data = open(os.path.join(MEDIA_DIR, fname), "rb").read()
        rng = self.headers.get("Range") or ""
        start, end, code = 0, len(data) - 1, 200
        if rng.startswith("bytes="):
            try:
                s, _, e = rng[6:].partition("-")
                start = int(s) if s else 0
                end = int(e) if e else len(data) - 1
                end = min(end, len(data) - 1)
                code = 206
            except Exception:
                start, end, code = 0, len(data) - 1, 200
        chunk = data[start:end + 1]
        LOG.write(f"MEDIA id={media_id} auth={auth} range={rng or '-'} status={code} bytes={len(chunk)}\n")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(chunk)))
        self.send_header("Accept-Ranges", "bytes")
        if code == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{len(data)}")
        self.end_headers()
        self.wfile.write(chunk)

    def _handle(self, write=False):
        u = urlparse(self.path)
        p = unquote(u.path)
        LOG.write(f"{self.command} {p}\n")
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b""
        req = {}
        if raw:
            try:
                req = json.loads(raw)
            except Exception:
                req = {}
        seg = p.split("/")
        # media download / thumbnail (authenticated v1 and legacy v3)
        if "/media/" in p and ("/download/" in p or "/thumbnail/" in p):
            if "/thumbnail/" in p:
                LOG.write("THUMBNAIL requested -> 404\n")
                return self._send(404, {"errcode": "M_NOT_FOUND", "error": "no thumbnail"})
            return self._media(seg[-1])
        if p == "/.well-known/matrix/server":
            return self._send(200, {"m.server": "127.0.0.1:8765"})
        if p == "/.well-known/matrix/client":
            return self._send(200, {"m.homeserver": {"base_url": "http://127.0.0.1:8765"}})
        if "auth_metadata" in p:
            return self._send(404, {"errcode": "M_NOT_FOUND", "error": "no auth metadata"})
        if p.endswith("/versions"):
            return self._send(200, {"versions": ["v1.1"], "unstable_features": {}})
        if p.endswith("/capabilities"):
            return self._send(200, {"capabilities": {"m.change_password": {"enabled": False}, "m.room_versions": {"default": "10", "available": {"10": None}}, "m.set_displayname": {"enabled": True}, "m.set_avatar": {"enabled": True}, "m.3pid": {"enabled": False}}})
        if p.endswith("/login") and self.command == "GET":
            return self._send(200, {"flows": [{"type": "m.login.password"}]})
        if p.endswith("/login"):
            return self._send(200, {"access_token": TOKEN, "device_id": DEVICE, "user_id": USER, "home_server": "127.0.0.1:8765"})
        if p.endswith("/whoami"):
            return self._send(200, {"user_id": USER, "device_id": DEVICE, "is_guest": False})
        if "/profile/" in p:
            who = PEER if PEER.split(":")[0] in p else USER
            return self._send(200, {"displayname": "QA Peer" if who == PEER else "QA Tester", "avatar_url": None})
        if "simplified_msc3575/sync" in p or "msc4186/sync" in p or p.endswith("/sync") and ("lists" in req or "room_subscriptions" in req):
            LOG.write(f"SYNC-REQ lists={list((req.get('lists') or {}).keys())} subs={list((req.get('room_subscriptions') or {}).keys())} exts={list((req.get('extensions') or {}).keys())} pos={req.get('pos')}\n")
            time.sleep(0.3)
            batch[0] += 1
            lists = {}
            for name, ldef in (req.get("lists") or {}).items():
                rng = [0, 0]
                try:
                    r = (ldef.get("ranges") or [[0, 0]])[0]
                    rng = [int(r[0]), int(r[1])]
                except Exception:
                    pass
                lists[name] = {"count": 1, "ops": [{"op": "SYNC", "gap": False, "range": rng, "lists": [[ROOM], []]}]}
            ext_ent = {"pos": str(batch[0]), "next_batch": str(batch[0]), "events": [], "data": {}, "device_lists": {"changed": [], "left": []}, "device_one_time_keys_count": {}, "device_updates": []}
            exts = {}
            for ename in (req.get("extensions") or {}):
                exts[ename] = ext_ent
                exts[f"org.matrix.msc3575.{ename}"] = ext_ent
            resp = {"pos": str(batch[0]), "next_pos": str(batch[0]), "lists": lists,
                    "rooms": {ROOM: room_obj()}, "extensions": exts}
            LOG.write(f"SYNC-RESP room=initial timeline={len(timeline())}\n")
            return self._send(200, resp)
        if p.endswith("/sync"):
            time.sleep(0.8)
            batch[0] += 1
            return self._send(200, {"next_batch": str(batch[0]), "presence": {"events": []}, "account_data": {"events": []}, "to_device": {"events": []}, "device_lists": {"changed": [], "left": []}, "rooms": {"join": {}, "invite": {}, "leave": {}}})
        if p.endswith("/joined_rooms"):
            return self._send(200, {"joined_rooms": [ROOM]})
        if "/joined_members" in p:
            return self._send(200, {"joined": {USER: {"display_name": "QA Tester", "avatar_url": None},
                                                PEER: {"display_name": "QA Peer", "avatar_url": None}}})
        if "/members" in p and ROOM.split(":")[0] in p:
            return self._send(200, {"chunk": [e for e in required_state() if e["type"] == "m.room.member"]})
        if "/messages" in p:
            chunk = list(reversed(timeline()))
            return self._send(200, {"chunk": chunk, "start": "qa-end", "end": "qa-start"})
        if "/state/m.room.name" in p:
            return self._send(200, {"name": "CEF Codec QA (synthetic)"})
        if "/state/m.room.create" in p:
            return self._send(200, {"creator": PEER, "room_version": "10", "type": "m.room.create"})
        if "/state/" in p:
            return self._send(404, {"errcode": "M_NOT_FOUND", "error": "qa mock: no such state"})
        if p.endswith("/pushrules") or "/pushrules/" in p:
            return self._send(200, {"ruleset": {"global": {"override": [], "content": [], "room": [], "sender": [], "underride": []}}})
        if "/filter" in p and self.command == "POST":
            return self._send(200, {"filter_id": "0"})
        if p.endswith("/keys/upload"):
            return self._send(200, {"one_time_keys": {}, "one_time_key_counts": {}})
        if p.endswith("/keys/query") or p.endswith("/keys/changes"):
            return self._send(200, {"device_keys": {}, "master_keys": {}, "self_signing_keys": {}, "user_signing_keys": {}, "device_lists": {"changed": [], "left": []}})
        if "/account_data/" in p:
            return self._send(200, {})
        if "receipt" in p or "read_markers" in p:
            return self._send(200, {})
        if "/send/" in p or "/state/" in p:
            return self._send(200, {"event_id": "$qasent:127.0.0.1:8765"})
        if self.command == "GET":
            return self._send(404, {"errcode": "M_NOT_FOUND", "error": "qa mock: unhandled GET"})
        return self._send(200, {})

    do_GET = lambda s: s._handle()
    do_POST = lambda s: s._handle(True)
    do_PUT = lambda s: s._handle(True)
    do_DELETE = lambda s: s._handle(True)


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever()
