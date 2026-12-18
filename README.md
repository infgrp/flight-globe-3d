# 실시간 항적 지구본

지금 하늘을 날고 있는 비행기를 3D 지구본 위에서 봅니다.

https://flight-globe-3d.infgrp.workers.dev

- 전 세계 비행기 약 7천 대가 고도별 색으로 표시되고, 받은 위치 사이는 속력·방향으로 계산해 움직입니다.
- 비행기를 누르면 편명·기종·고도·속력·노선과 이륙부터 지금까지의 실제 항적이 나옵니다.
- 지금 시각의 낮과 밤, 밤의 도시 불빛, 국경선, 주요 공항 이름이 함께 보입니다.
- 편명·등록부호로 찾기, 따라가기, 지역 바로 가기(한국·동아시아·유럽·북미)

## 후쿠오카 → 한국 비행 기록

자료 공급 PC가 켜져 있으면, 후쿠오카 공항에서 뜨는 한국행 비행기를 자동으로 알아채서 한국 공항에 내릴 때까지
10~15초마다 위치를 기록합니다(보는 사람이 없어도). 화면 아래 "🛫 후쿠오카→한국"을 누르면 기록된 비행 목록이 나오고,
고르면 항적·비행 시간·거리·최고 고도가 나옵니다. 날고 있는 편은 선이 계속 이어집니다. 기록은 14일 동안 남습니다.

## 구조

| 위치 | 하는 일 |
|---|---|
| `public/` | 화면 (three.js). `js/main.js` 한 파일 |
| `src/worker.js` | Cloudflare Worker. 위치 자료를 R2(`flight-globe`)에 보관했다가 화면에 내줌 |
| `feeder/feeder.py` | 위치 자료를 받아서 Worker에 올리는 프로그램 (PC에서 실행) |

위치 자료의 출처(OpenSky Network, adsb.fi)는 클라우드 서버의 접속을 받지 않습니다.
그래서 **일반 인터넷에 있는 PC 한 대가 `feeder.py`를 켜 두어야** 비행기가 움직입니다.
꺼져 있으면 화면에는 마지막으로 받은 모습이 멈춘 채로 보입니다.

## 자료 공급 켜기

`start-feeder.bat`을 두 번 누르거나:

```
python feeder/feeder.py
```

이 PC에는 윈도우 시작프로그램(`shell:startup`의 `flight-globe-feeder` 바로 가기)으로 등록해 두어서,
로그인하면 창 없이 자동으로 켜집니다. 기록은 `feeder/feeder.log`에 남고, 이미 켜져 있으면 두 번째는 바로 끝납니다.

- 사이트를 보는 사람이 있을 때만 자료를 받습니다.
- 전 세계 자료는 계정 없이 하루 약 100번까지 받을 수 있습니다(처음에는 1분마다, 한도가 줄면 2~15분마다).
  OpenSky 계정의 API 키를 `feeder/opensky.json`에 `{"client_id": "...", "client_secret": "..."}`로 넣으면 한도가 열 배가 됩니다.
- 한반도 주변은 adsb.fi에서 10초마다 받습니다.
- `feeder/token.txt`(올리기 암호)는 저장소에 올리지 않습니다. 다른 PC에서 돌리려면 이 파일을 옮기거나,
  새 암호를 파일에 적고 `npx wrangler secret put FEED_TOKEN`으로 같은 값을 등록합니다.

## 배포

```
npx wrangler deploy
```

## 자료 출처

OpenSky Network · adsb.fi · adsbdb(노선·기종) · NASA Blue Marble / Black Marble · Natural Earth(world-atlas)
