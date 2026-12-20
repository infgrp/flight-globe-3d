// 항공기 위치 보관소.
// 위치 자료의 출처(OpenSky, adsb.fi)는 클라우드 서버의 접속을 받지 않는다.
// 그래서 일반 인터넷에 있는 PC(feeder/feeder.py)가 자료를 받아서 여기에 올려 두고,
// 화면은 여기서 꺼내 간다. 보는 사람이 있을 때만 PC가 새 자료를 받도록 신호도 전해 준다.

const json = (o, status = 200, extra = {}) =>
  new Response(JSON.stringify(o), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-now": String(Date.now()),
      ...extra,
    },
  });

// 같은 서버 인스턴스 안에서 잠깐 기억해 두는 값(저장소를 덜 읽으려고)
const memo = {};
let seenPut = 0;

// 보는 사람이 있다는 표시를 25초에 한 번만 남긴다.
function markSeen(env, ctx) {
  if (Date.now() - seenPut < 25000) return;
  seenPut = Date.now();
  ctx.waitUntil(env.BUCKET.put("seen", String(seenPut)));
}

// "내 비행기" 편명. 모든 기기가 같이 보도록 여기에 두고, 위치 자료를 내줄 때 함께 알려 준다.
let mine = { v: "", at: 0 };
async function getMine(env) {
  if (Date.now() - mine.at > 5000) {
    const o = await env.BUCKET.get("mine");
    mine = { v: o ? (await o.text()).slice(0, 8) : "", at: Date.now() };
  }
  return mine.v;
}

// 보관된 자료 내주기. since 가 지금 자료와 같으면 내용 없이 204.
async function give(env, name, since) {
  const m = memo[name], my = await getMine(env);
  if (since && m && m.t === since && Date.now() - m.at < 2500) return new Response(null, { status: 204, headers: { "x-now": String(Date.now()), "x-t": m.t, "x-mine": my } });
  const o = await env.BUCKET.get(name);
  if (!o) return json({ error: "empty" }, 404);
  const t = (o.customMetadata && o.customMetadata.t) || "0";
  memo[name] = { t, at: Date.now() };
  const head = { "x-now": String(Date.now()), "x-t": t, "x-mine": my, "cache-control": "no-store" };
  if (since && since === t) {
    o.body.cancel();
    return new Response(null, { status: 204, headers: head });
  }
  return new Response(o.body, { headers: { ...head, ...ctype(o) }, ...manual(o) });
}

// 압축된 채로 보관한 자료는 압축된 그대로 내보낸다.
const gz = (o) => o.httpMetadata && o.httpMetadata.contentEncoding === "gzip";
const ctype = (o) => ({ "content-type": "application/json; charset=utf-8", ...(gz(o) ? { "content-encoding": "gzip" } : {}) });
const manual = (o) => (gz(o) ? { encodeBody: "manual" } : {});

async function readWant(env) {
  const o = await env.BUCKET.get("want");
  if (!o) return {};
  try {
    return await o.json();
  } catch (e) {
    return {};
  }
}

// 고른 비행기의 실제 항적. 없거나 오래됐으면 PC에 받아 달라고 적어 둔다.
async function track(env, hex) {
  const o = await env.BUCKET.get("track/" + hex);
  const fresh = o && Date.now() - o.uploaded.getTime() < 120000;
  if (!fresh) {
    const w = await readWant(env);
    const now = Date.now();
    for (const k of Object.keys(w)) if (now - w[k] > 120000) delete w[k];
    w[hex] = now;
    await env.BUCKET.put("want", JSON.stringify(w));
  }
  if (!o) return json({ pending: true }, 202);
  return new Response(o.body, {
    headers: { ...ctype(o), "cache-control": "no-store", "x-fresh": fresh ? "1" : "0" },
    ...manual(o),
  });
}

export default {
  async fetch(req, env, ctx) {
    const u = new URL(req.url);
    const p = u.pathname;
    if (!p.startsWith("/api/")) return new Response("Not found", { status: 404 });
    try {
      if (req.method === "GET" && p === "/api/states") {
        markSeen(env, ctx);
        return await give(env, "states", u.searchParams.get("since"));
      }
      if (req.method === "GET" && p === "/api/near") return await give(env, "near", u.searchParams.get("since"));
      // "내 비행기" 편명 바꾸기 (비우면 지움)
      if (req.method === "PUT" && p === "/api/mine") {
        const cs = String((await req.json()).cs || "").toUpperCase();
        if (!/^[A-Z0-9]{0,8}$/.test(cs)) return json({ error: "cs" }, 400);
        await env.BUCKET.put("mine", cs);
        mine = { v: cs, at: Date.now() };
        return json({ ok: true, cs });
      }
      // 기록해 둔 비행(후쿠오카 → 한국): 목록 또는 한 편의 항적
      if (req.method === "GET" && p === "/api/route") {
        const set = u.searchParams.get("set") === "test" ? "test" : "fuk";
        const id = u.searchParams.get("id");
        if (id && !/^[0-9a-f]{6}-\d{9,11}$/.test(id)) return json({ error: "id" }, 400);
        return await give(env, `${set}/${id || "index"}`, u.searchParams.get("since"));
      }
      if (req.method === "GET" && p === "/api/track") {
        const hex = (u.searchParams.get("hex") || "").toLowerCase();
        if (!/^[0-9a-f]{6}$/.test(hex)) return json({ error: "hex" }, 400);
        return await track(env, hex);
      }

      // 아래는 자료를 올리는 PC만 쓴다.
      if (p === "/api/feed" || p.startsWith("/api/feed/")) {
        if (!env.FEED_TOKEN || req.headers.get("x-feed-token") !== env.FEED_TOKEN) return json({ error: "forbidden" }, 403);
        if (req.method === "GET" && p === "/api/feed") {
          const s = await env.BUCKET.get("seen");
          return json({ now: Date.now(), seen: s ? Number(await s.text()) : 0, tracks: await readWant(env), mine: await getMine(env) });
        }
        if (req.method === "PUT") {
          const name = p.slice("/api/feed/".length);
          if (!/^(states|near|track\/[0-9a-f]{6}|(fuk|test)\/(index|[0-9a-f]{6}-\d{9,11}))$/.test(name)) return json({ error: "name" }, 400);
          await env.BUCKET.put(name, req.body, {
            customMetadata: { t: String(Date.now()) },
            httpMetadata: req.headers.get("content-encoding") === "gzip" ? { contentEncoding: "gzip" } : {},
          });
          delete memo[name];
          return json({ ok: true });
        }
      }
      return json({ error: "not found" }, 404);
    } catch (e) {
      return json({ error: String(e) }, 500);
    }
  },
};
