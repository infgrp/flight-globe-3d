# -*- coding: utf-8 -*-
"""실시간 항공기 위치를 받아서 지구본 사이트에 올려 주는 프로그램.

위치 자료의 출처는 클라우드 서버의 접속을 받지 않아서, 일반 인터넷에 있는 PC 한 대가
이 프로그램을 켜 두어야 사이트의 비행기가 움직인다.

    python feeder/feeder.py

- 사이트를 보는 사람이 있을 때만 자료를 받는다(하루 요청 한도를 아끼려고).
- 전 세계: OpenSky Network (계정 없이 하루 약 100번). feeder/opensky.json 에
  {"client_id": "...", "client_secret": "..."} 을 넣어 두면 한도가 열 배가 된다.
- 한반도 주변: adsb.fi (10초마다, 기종과 등록부호 포함)
- 고른 비행기의 실제 항적: OpenSky
"""
import gzip
import json
import os
import socket
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
SITE = os.environ.get("FLIGHT_GLOBE_SITE", "https://flight-globe-3d.infgrp.workers.dev")
OPENSKY = "https://opensky-network.org/api"
UA = {"User-Agent": "flight-globe-3d feeder", "Accept": "application/json"}
# 한반도 주변을 덮는 세 원(반지름 250해리)의 중심
NEAR = [(37.0, 127.0), (33.5, 128.0), (36.0, 133.0)]

with open(os.path.join(HERE, "token.txt"), encoding="utf-8") as f:
    TOKEN = f.read().strip()


# 창 없이(pythonw) 켜졌을 때는 화면 대신 feeder/feeder.log 에 적는다.
LOG = None
if sys.stdout is None:
    _p = os.path.join(HERE, "feeder.log")
    if os.path.exists(_p) and os.path.getsize(_p) > 1000000:
        os.remove(_p)
    LOG = open(_p, "a", encoding="utf-8")


def log(*a):
    print(time.strftime("%m-%d %H:%M:%S"), *a, flush=True, file=LOG)


# 두 번 켜지지 않게 한다(자동 시작과 직접 실행이 겹칠 때).
_lock = socket.socket()
try:
    _lock.bind(("127.0.0.1", 47613))
except OSError:
    log("이미 켜져 있어서 이 창은 끝냅니다.")
    sys.exit(0)


def http(url, headers=None, data=None, method="GET", timeout=30):
    req = urllib.request.Request(url, data=data, method=method, headers={**UA, **(headers or {})})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read(), r.headers


def site(path, data=None):
    h = {"x-feed-token": TOKEN}
    if data is None:
        return json.loads(http(SITE + path, h)[0])
    # 압축해서 올린다(전 세계 자료가 600KB → 170KB).
    body = gzip.compress(json.dumps(data, separators=(",", ":"), ensure_ascii=False).encode("utf-8"), 6)
    h["content-type"] = "application/json"
    h["content-encoding"] = "gzip"
    return json.loads(http(SITE + path, h, body, "PUT", 60)[0])


# ---- OpenSky 계정(선택) ----
_tok = {"v": None, "until": 0}


def opensky_headers():
    p = os.path.join(HERE, "opensky.json")
    if not os.path.exists(p):
        return {}
    if _tok["until"] < time.time():
        with open(p, encoding="utf-8") as f:
            c = json.load(f)
        body = urllib.parse.urlencode(
            {"grant_type": "client_credentials", "client_id": c["client_id"], "client_secret": c["client_secret"]}
        ).encode()
        raw, _ = http(
            "https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token",
            {"content-type": "application/x-www-form-urlencoded"},
            body,
            "POST",
        )
        j = json.loads(raw)
        _tok["v"] = j["access_token"]
        _tok["until"] = time.time() + j.get("expires_in", 1800) - 60
    return {"Authorization": "Bearer " + _tok["v"]}


def r(x, n):
    return None if x is None else round(x, n)


# 한 대 = [hex, 편명, 위도, 경도, 고도 m, 속력 m/s, 방향 °, 상승률 m/s, 위치 시각(초), 국적, 등록부호, 기종]
def fetch_world():
    raw, h = http(OPENSKY + "/states/all", opensky_headers(), timeout=40)
    d = json.loads(raw)
    ac = []
    for s in d.get("states") or []:
        if s[5] is None or s[6] is None or s[8]:
            continue
        alt = s[7] if s[7] is not None else s[13]
        if alt is None:
            continue
        ac.append([s[0], (s[1] or "").strip(), r(s[6], 4), r(s[5], 4), int(alt), r(s[9] or 0, 1), r(s[10] or 0, 1),
                   r(s[11] or 0, 1), s[3] or s[4], s[2], None, None])
    left = h.get("X-Rate-Limit-Remaining")
    return {"t": d.get("time") or int(time.time()), "src": "OpenSky Network", "ac": ac}, (int(left) if left else None)


def fetch_near():
    seen = {}
    now = time.time()
    for i, (lat, lon) in enumerate(NEAR):
        if i:
            time.sleep(1.1)  # adsb.fi 는 1초에 한 번까지만
        raw, _ = http("https://opendata.adsb.fi/api/v3/lat/%s/lon/%s/dist/250" % (lat, lon), timeout=15)
        d = json.loads(raw)
        now = (d.get("now") or time.time() * 1000) / 1000.0
        for a in d.get("ac") or []:
            alt = a.get("alt_baro")
            if a.get("lat") is None or a.get("lon") is None or not isinstance(alt, (int, float)):
                continue
            tpos = now - (a.get("seen_pos") or 0)
            old = seen.get(a["hex"])
            if old and old[8] >= tpos:
                continue
            seen[a["hex"]] = [a["hex"].lower().lstrip("~"), (a.get("flight") or "").strip(), r(a["lat"], 4), r(a["lon"], 4),
                              int(alt * 0.3048), r((a.get("gs") or 0) * 0.514444, 1), r(a.get("track") or 0, 1),
                              r((a.get("baro_rate") or 0) * 0.00508, 1), r(tpos, 1), None, a.get("r"), a.get("t")]
    return {"t": int(now), "src": "adsb.fi", "ac": [v for v in seen.values() if len(v[0]) == 6]}


def fetch_track(hexid):
    raw, _ = http(OPENSKY + "/tracks/all?icao24=%s&time=0" % hexid, opensky_headers(), timeout=20)
    d = json.loads(raw)
    # [시각, 위도, 경도, 고도 m]
    return {"hex": hexid, "cs": (d.get("callsign") or "").strip(),
            "path": [[p[0], p[1], p[2], p[3] or 0] for p in d.get("path") or [] if p[1] is not None]}


def world_wait(left):
    """남은 점수(전 세계 한 번에 4점)에 따라 다음 요청까지 기다릴 초."""
    if left is None:
        return 90
    if left > 1000:
        return 30
    if left > 300:
        return 60
    if left > 150:
        return 120
    if left > 40:
        return 300
    return 900


state = {"active": False}


def world_loop():
    """전 세계 자료. 받는 데 오래 걸려서 따로 돈다."""
    wait, last = 60, 0.0
    while True:
        if state["active"] and time.time() - last >= wait:
            last = time.time()
            try:
                data, left = fetch_world()
                site("/api/feed/states", data)
                wait = world_wait(left)
                log("전 세계 %d대 (남은 점수 %s, 다음은 %d초 뒤)" % (len(data["ac"]), left, wait))
            except urllib.error.HTTPError as e:
                retry = e.headers.get("X-Rate-Limit-Retry-After-Seconds")
                wait = min(int(retry), 3600) if retry else 300
                log("전 세계 자료 실패: HTTP %s (다음은 %d초 뒤)" % (e.code, wait))
            except Exception as e:
                wait = 120
                log("전 세계 자료 실패:", e)
        time.sleep(1)


def near_loop():
    """한반도 주변 자료. 10초마다."""
    while True:
        t = time.time()
        if state["active"]:
            try:
                site("/api/feed/near", fetch_near())
            except Exception as e:
                log("한반도 주변 자료 실패:", e)
        time.sleep(max(1.0, 10 - (time.time() - t)))


def main():
    log("자료 공급 시작 →", SITE)
    threading.Thread(target=world_loop, daemon=True).start()
    threading.Thread(target=near_loop, daemon=True).start()
    served = {}
    was = None
    while True:
        try:
            f = site("/api/feed")
        except Exception as e:  # 인터넷이 잠깐 끊겨도 계속 돈다
            log("사이트 연결 실패:", e)
            time.sleep(10)
            continue
        state["active"] = f["now"] - f["seen"] < 75000
        if state["active"] != was:
            was = state["active"]
            log("보는 사람 있음 — 자료를 받습니다" if was else "보는 사람 없음 — 쉬는 중")
        # 누가 비행기를 골랐으면 그 비행기의 항적을 받아 준다.
        for hexid, ts in (f.get("tracks") or {}).items():
            if ts <= served.get(hexid, 0) or f["now"] - ts > 90000:
                continue
            served[hexid] = f["now"]
            try:
                data = fetch_track(hexid)
                site("/api/feed/track/" + hexid, data)
                log("항적 %s %s: %d점" % (hexid, data["cs"], len(data["path"])))
            except Exception as e:
                log("항적 %s 실패: %s" % (hexid, e))
        time.sleep(2 if state["active"] else 5)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(0)
