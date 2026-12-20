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
import math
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


def fetch_near(centers=None):
    seen = {}
    now = time.time()
    for i, (lat, lon) in enumerate(centers or NEAR):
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


state = {"active": False, "mine": ""}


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


# ───────── 후쿠오카 → 한국 비행 기록 ─────────
# 후쿠오카 공항에서 떠오르는 비행기를 알아채서, 한국에 내릴 때까지 위치를 모아 둔다.
# 사이트를 보는 사람이 없어도 PC 가 켜져 있으면 계속 기록한다.
TEST = os.environ.get("FG_TEST") == "1"  # 시험용: 인천에서 뜨는 모든 비행기를 기록
SET = "test" if TEST else "fuk"
ORIGIN = ("인천", 37.4602, 126.4407, "ICN") if TEST else ("후쿠오카", 33.5859, 130.4507, "FUK")
KOREA = [("인천", 37.4602, 126.4407), ("김포", 37.5583, 126.7906), ("김해(부산)", 35.1795, 128.9382),
         ("제주", 33.5113, 126.4930), ("대구", 35.8941, 128.6589), ("청주", 36.7166, 127.4991),
         ("무안", 34.9914, 126.3828), ("양양", 38.0613, 128.6692), ("광주", 35.1264, 126.8089),
         ("울산", 35.5935, 129.3518)]
REC_FILE = os.path.join(HERE, "flights-%s.json" % SET)
rec = {"live": {}, "done": []}  # live: hex → 비행, done: 끝난 비행(요약만)
if os.path.exists(REC_FILE):
    try:
        with open(REC_FILE, encoding="utf-8") as f:
            rec = json.load(f)
    except Exception:
        pass


def km(lat1, lon1, lat2, lon2):
    a, b = math.radians(lat1), math.radians(lat2)
    h = math.sin((b - a) / 2) ** 2 + math.cos(a) * math.cos(b) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 12742 * math.asin(math.sqrt(h))


def lookup(cs):
    """편명으로 평소 노선 찾기 (adsbdb). 없으면 빈 값."""
    try:
        raw, _ = http("https://api.adsbdb.com/v0/callsign/" + urllib.parse.quote(cs), timeout=10)
        fr = json.loads(raw)["response"]["flightroute"]
        d = fr["destination"]
        return {"dest": d.get("municipality") or d.get("name"), "iata": d.get("iata_code"),
                "from": (fr.get("origin") or {}).get("iata_code"),
                "kr": d.get("country_iso_name") == "KR", "airline": (fr.get("airline") or {}).get("name")}
    except urllib.error.HTTPError as e:
        return {} if e.code == 404 else None  # 404 = 그런 편명 없음
    except Exception:
        return None  # 연결 실패: 다음에 다시 묻는다


routes = {}  # 편명 → 노선 (한 번 찾은 것은 다시 묻지 않는다)
wrong = {}  # 편명 → 시각. 노선표와 달리 실제로는 다른 구간을 날고 있던 편


def route_of(cs):
    if cs not in routes:
        r = lookup(cs)
        if r is None:
            return {}
        routes[cs] = r
    return routes[cs]


def backfill(f):
    """인터넷이 끊겼던 동안이나 이륙 장면을 놓쳤을 때, OpenSky 의 항적으로 빈 곳을 메운다.
    돌려주는 값: True = 출발 공항에서 시작한 항적이 맞다, False = 아니다, None = 받지 못했다."""
    try:
        path = fetch_track(f["hex"])["path"]
    except Exception as e:
        log("빈 구간 메우기 실패 %s: %s" % (f["cs"] or f["hex"], e))
        return None
    # 이번 비행의 항적이 맞는지: 출발 공항 쪽에서 시작해야 한다(수신이 늦게 잡혀 조금 떨어진 곳부터일 수 있다).
    if not path:
        return None
    if not f.get("mine") and km(path[0][1], path[0][2], ORIGIN[1], ORIGIN[2]) > 150:
        return False
    have = [p[0] for p in f["pts"]]
    add = [[int(t), lat, lon, int(alt), None] for t, lat, lon, alt in path if all(abs(t - h) > 20 for h in have)]
    if not add:
        return True
    p = f["pts"] = sorted(f["pts"] + add, key=lambda x: x[0])
    f["dep"] = min(f["dep"], p[0][0])
    f["km"] = round(sum(km(p[i - 1][1], p[i - 1][2], p[i][1], p[i][2]) for i in range(1, len(p))), 1)
    f["n"], f["top"], f["dirty"] = len(p), max(x[3] for x in p), True
    log("빈 구간 메움 %s: %d점 추가" % (f["cs"] or f["hex"], len(add)))
    return True


def start(a, late):
    hexid, cs, tpos = a[0], a[1], a[8]
    f = {"id": "%s-%d" % (hexid, tpos), "hex": hexid, "cs": cs, "reg": a[10], "type": a[11], "dep": int(tpos),
         "live": True, "pts": [], "n": 0, "top": 0, "km": 0, "kr": None, "fill": late, "late": late}
    if cs:
        r = route_of(cs)
        f["plan"], f["airline"], f["kr"] = r.get("dest"), r.get("airline"), r.get("kr")
    if TEST:
        f["kr"] = True
    rec["live"][hexid] = f
    log("%s %s: %s → %s" % (ORIGIN[0], "출발편 발견(이륙 뒤)" if late else "이륙", cs or hexid, f.get("plan") or "?"))
    return f


def summary(f):
    return {k: f.get(k) for k in ("id", "hex", "cs", "reg", "type", "airline", "dep", "end", "to", "plan", "live", "n", "top", "km")}


def record(ac, now, gap=False):
    """gap: 방금까지 인터넷이 끊겨 있었다."""
    changed = False
    asked = 0
    if gap:
        for f in rec["live"].values():
            f["grace"], f["fill"] = now, True
    for a in ac:
        hexid, cs, lat, lon, alt, gs, trk, vr, tpos = a[:9]
        f = rec["live"].get(hexid)
        if not f:
            far = km(lat, lon, ORIGIN[1], ORIGIN[2])
            if cs and cs == state["mine"]:
                # 내 비행기는 어디서 떴든 기록한다.
                if not any(x["cs"] == cs and now - x["end"] < 3 * 3600 for x in rec["done"]):
                    f = start(a, True)
                    f["kr"], f["mine"] = True, True
            elif alt < 2000 and vr > 1.5 and gs > 50 and far < 14:
                f = start(a, False)  # 공항 가까이에서 낮게 올라가는 중 = 방금 떴다
            elif cs and far < 450 and (cs in routes or asked < 3):
                # 이륙 장면을 놓친 경우(인터넷이 끊겼거나 PC 가 늦게 켜졌을 때): 편명의 노선으로 알아챈다.
                asked += cs not in routes
                r = route_of(cs)
                again = any(x["cs"] == cs and now - x["end"] < 3 * 3600 for x in rec["done"])
                again = again or now - wrong.get(cs, 0) < 3 * 3600
                if r.get("from") == ORIGIN[3] and (r.get("kr") or TEST) and not again:
                    f = start(a, True)
            if not f:
                continue
        p = f["pts"]
        if p and tpos - p[-1][0] < 8:
            continue
        if p:
            f["km"] = round(f["km"] + km(p[-1][1], p[-1][2], lat, lon), 1)
        p.append([int(tpos), lat, lon, alt, gs])
        f["n"], f["top"], f["end"] = len(p), max(f["top"], alt), int(tpos)
        if cs and not f["cs"]:
            f["cs"] = cs
        if f["cs"] and f.get("kr") is None and not f.get("plan") and now - f.get("askAt", 0) > 60:
            # 이륙 때 편명이 아직 안 잡혔던 편: 편명이 들어오면 노선을 찾는다.
            f["askAt"] = now
            r = route_of(f["cs"])
            if r:
                f["plan"], f["airline"], f["kr"] = r.get("dest"), r.get("airline"), r.get("kr")
        f["dirty"] = changed = True
    # 끝난 비행 가리기
    for hexid, f in list(rec["live"].items()):
        if not f["pts"]:
            del rec["live"][hexid]
            continue
        t, lat, lon, alt = f["pts"][-1][:4]
        quiet = now - max(t, f.get("grace", 0))  # 우리 쪽 인터넷이 끊겼던 시간은 빼고 센다
        near = min(KOREA, key=lambda k: km(lat, lon, k[1], k[2]))
        d = km(lat, lon, near[1], near[2])
        up = t - f["dep"] > 600  # 뜬 지 10분은 지나야 착륙으로 본다
        landed = up and ((d < 8 and alt < 500) or (quiet > 150 and d < 30 and alt < 1800))
        if landed:
            f["to"], f["kr"] = near[0], True
            if any(b[0] - a[0] > 90 for a, b in zip(f["pts"], f["pts"][1:])):
                backfill(f)
        elif quiet < 600 and now - f["dep"] < 4 * 3600:
            continue
        f["live"] = False
        del rec["live"][hexid]
        changed = True
        if f.get("kr"):
            f["dirty"] = True
            push_flight(f)
            rec["done"].insert(0, summary(f))
            log("%s 도착: %s (%d분, %dkm)" % (f.get("to") or "범위 밖", f["cs"] or hexid, (f["end"] - f["dep"]) / 60, f["km"]))
    for hexid, f in list(rec["live"].items()):
        if not (f.get("fill") and f.get("kr") is not False and f["pts"]) or now - f.get("fillAt", 0) < 60:
            continue
        f["fillAt"] = now
        ok = backfill(f)
        changed = True
        if not f.get("late"):
            f["fill"] = False
        elif ok:  # 이륙 장면은 놓쳤지만 항적이 출발 공항에서 시작했다 = 맞다
            f["fill"] = f["late"] = False
        elif ok is False:  # 노선표와 달리 다른 구간을 날고 있다 = 버린다
            wrong[f["cs"]] = now
            del rec["live"][hexid]
            log("%s 출발편이 아니어서 뺌: %s" % (ORIGIN[0], f["cs"]))
        # None(항적을 받지 못함)이면 1분 뒤에 다시 확인한다.
    if not changed:
        return
    rec["done"] = [x for x in rec["done"] if now - x["dep"] < 14 * 86400][:300]
    for f in rec["live"].values():
        if f.get("kr") is not False:
            push_flight(f)
    # 한국행이 아닌 것으로 확인된 비행은 목록에 넣지 않는다.
    index = [summary(f) for f in rec["live"].values() if f.get("kr") is not False] + rec["done"]
    try:
        site("/api/feed/%s/index" % SET, {"t": int(now), "from": ORIGIN[0], "flights": index})
    except Exception as e:
        log("기록 목록 올리기 실패:", e)
    with open(REC_FILE, "w", encoding="utf-8") as fp:
        json.dump(rec, fp, ensure_ascii=False)


def push_flight(f):
    if not f.pop("dirty", False):
        return
    try:
        site("/api/feed/%s/%s" % (SET, f["id"]), {**summary(f), "pts": f["pts"]})
    except Exception as e:
        f["dirty"] = True
        log("기록 올리기 실패:", e)


def fetch_mine(cs):
    """'내 비행기'는 어디에 있든(한반도 주변 밖이어도) 편명으로 찾아 온다."""
    raw, _ = http("https://opendata.adsb.fi/api/v2/callsign/" + urllib.parse.quote(cs), timeout=15)
    d = json.loads(raw)
    now = (d.get("now") or time.time() * 1000) / 1000.0
    out = []
    for a in d.get("ac") or []:
        alt = a.get("alt_baro")
        if a.get("lat") is None or a.get("lon") is None or not isinstance(alt, (int, float)):
            continue
        out.append([a["hex"].lower().lstrip("~"), (a.get("flight") or "").strip(), r(a["lat"], 4), r(a["lon"], 4),
                    int(alt * 0.3048), r((a.get("gs") or 0) * 0.514444, 1), r(a.get("track") or 0, 1),
                    r((a.get("baro_rate") or 0) * 0.00508, 1), r(now - (a.get("seen_pos") or 0), 1), None, a.get("r"), a.get("t")])
    return out


def near_loop():
    """한반도 주변 자료. 보는 사람이 있으면 10초마다, 없으면 기록용으로 15초마다 두 곳만."""
    last_ok = 0
    while True:
        t = time.time()
        active = state["active"]
        try:
            data = fetch_near(NEAR if active else NEAR[:2])
            # 내 비행기로 정한 편은(나중에 다른 편으로 바뀌어도, 기록 중이면) 계속 찾아 온다.
            want = {state["mine"]} | {f["cs"] for f in rec["live"].values() if f.get("mine")}
            for mine in want:
                if mine and not any(a[1] == mine for a in data["ac"]):
                    try:
                        time.sleep(1.1)
                        data["ac"] += fetch_mine(mine)
                    except Exception as e:
                        log("내 비행기 찾기 실패:", e)
            gap = last_ok and t - last_ok > 60
            if gap:
                log("인터넷이 %d초 동안 끊겼다가 돌아왔습니다" % (t - last_ok))
            last_ok = t
            record(data["ac"], time.time(), gap)
            if active:
                site("/api/feed/near", data)
        except Exception as e:
            log("한반도 주변 자료 실패:", e)
        time.sleep(max(1.0, (10 if active else 15) - (time.time() - t)))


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
        state["mine"] = f.get("mine") or ""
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
