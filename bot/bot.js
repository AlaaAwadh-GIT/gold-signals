// Telegram alerts. Reuses the signal engine embedded in index.html so the bot and the app follow the same rules.
const fs = require("fs"), path = require("path");
const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
const { run, MODES, isOpen, HALF } = new Function(html.match(/<script id="engine">([\s\S]*?)<\/script>/)[1] + ";return{run,MODES,isOpen,HALF}")();
const TPS = [20, 30, 40, 50]; // $ from entry; TP4 is the app's target
const M = MODES.D, HOUR = 36e5, DAY = 864e5;
const API = "https://data-api.binance.vision/api/v3/klines?symbol=PAXGUSDT&interval=30m&limit=1000";
const f = x => x.toFixed(2), side = s => s > 0 ? "شراء" : "بيع";
const usd = x => (x < 0 ? "-" : "+") + Math.abs(x).toFixed(0) + "$";

async function getJson(url, opt) {
  for (let i = 0; ; i++) try {
    const r = await fetch(url, { ...opt, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw Error("HTTP " + r.status);
    return await r.json();
  } catch (e) { if (i == 2) throw Error(e.message); await new Promise(r => setTimeout(r, 2000 * (i + 1))); }
}
async function prices() {
  const row = k => ({ t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], b: +k[9] });
  const last = (await getJson(API)).map(row), z = last[0].t;
  const old = await Promise.all([...Array(11).keys()].map(i => getJson(API + "&endTime=" + (z - 1 - i * 1000 * HALF))));
  return [...new Map(old.flat().map(row).concat(last).map(x => [x.t, x])).values()].sort((a, b) => a.t - b.t);
}
function replayStart(t) { const d = new Date(t - 63 * DAY); d.setUTCHours(0, 0, 0, 0); while (d.getUTCDay() != 1) d.setUTCDate(d.getUTCDate() + 1); return +d; }
const signal = o => `${o.s > 0 ? "🟢 Buy" : "🔴 Sell"} Now at price ${f(o.e)}\n\nSL ${f(o.S)}\n` + TPS.map((x, i) => `TP${i + 1} ${f(o.e + o.s * x)}`).join("\n");
// How many targets were reached. On the bar that hit the stop, assume the stop came first.
function reached(raw, o, end) {
  if (o.why == "TP") return TPS.length;
  let best = 0; for (const b of raw) if (b.t >= o.t && isOpen(b.t) && (end == null || b.t < end || (b.t == end && o.why == "time"))) best = Math.max(best, o.s > 0 ? b.h - o.e : o.e - b.l);
  return TPS.filter(x => best >= x - 1e-9).length;
}

// Pure step: prices + previous state -> messages to send + new state.
function step(raw, st, now) {
  const { trades, open } = run(raw, M, replayStart(raw.at(-1).t)), price = raw.at(-1).c, msgs = [], first = !st, d = new Date(now);
  st = { open: null, hit: 0, warned: 0, day: "", fails: 0, ...st, };
  if (st.fails >= 6) msgs.push("✅ عاد الاتصال بالأسعار.");
  st.fails = 0;
  if (st.open && (!open || open.t != st.open)) {
    const x = trades.find(q => q.t == st.open);
    if (x) {
      const n = reached(raw, x, x.xt), total = TPS.reduce((q, y, i) => q + (i < n ? y : x.s * (x.x - x.e)), 0);
      const head = { TP: "✅ TP4 تحقق. اكتملت كل الأهداف", SL: n ? `🛑 SL بعد تحقق TP${n}` : "❌ SL ضرب الوقف", time: "⏰ إغلاق نهاية الأسبوع" }[x.why];
      msgs.push(`${head}\n${x.s > 0 ? "Buy" : "Sell"} ${f(x.e)} ← ${f(x.x)}\nالنتيجة قبل التكلفة: ${usd(total)} بلوت 0.04 مقسم على الأهداف الأربعة`);
    }
    st.open = null; st.hit = 0;
  }
  if (open && open.t != st.open) {
    const age = Math.max(0, Math.round((now - open.t) / 6e4)), ok = age <= 60 && Math.abs(price - open.e) <= 3;
    if (!first) msgs.push(ok
      ? `${signal(open)}\n\nالسعر الآن ${f(price)}`
      : `⚪ إشارة ${side(open.s)} فات وقت دخولها، لا تلحقها\nبدأت قبل ${age} دقيقة من ${f(open.e)}، والسعر الآن ${f(price)}`);
    st.open = open.t; st.hit = first || !ok ? TPS.length : 0; // follow targets only for a signal that could be taken
  }
  if (open) {
    const n = reached(raw, open);
    if (n > st.hit) { msgs.push(`✅ TP${n} تحقق عند ${f(open.e + open.s * TPS[n - 1])}`); st.hit = n; }
  }
  if (open && d.getUTCDay() == 5 && d.getUTCHours() == 20 && st.warned != open.t) { msgs.push("⏰ أغلق صفقة الذهب المفتوحة الآن. السوق يقترب من إغلاق نهاية الأسبوع."); st.warned = open.t; }
  const status = open ? `صفقة ${side(open.s)} مفتوحة من ${f(open.e)}. إن لم تكن داخلها فلا تلحقها.` : "لا توجد صفقة، انتظر الإشارة.";
  const day = d.toISOString().slice(0, 10);
  if (first) { msgs.push(`👋 تم ربط تنبيهات الذهب بنجاح.\nالوضع: الأفضل (الوقف 40$ والأهداف 20 و30 و40 و50$)\nالسعر الآن: ${f(price)}\n${status}`); st.day = day; }
  else if (isOpen(now) && d.getUTCHours() >= 5 && st.day != day) { msgs.push(`☀️ البوت يعمل.\nالسعر الآن: ${f(price)}\n${status}`); st.day = day; }
  return { msgs, st };
}

async function main() {
  const token = process.env.TELEGRAM_TOKEN?.trim(), chat = process.env.TELEGRAM_CHAT_ID?.trim(), file = process.env.STATE_FILE || "state/state.json";
  if (!token) return console.log("::notice::Add the TELEGRAM_TOKEN secret first");
  // This log is public: never print the token, a chat id or the raw Telegram reply.
  const tg = (m, body) => getJson(`https://api.telegram.org/bot${token}/${m}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!chat) {
    const ids = new Set((await tg("getUpdates", {})).result.filter(u => u.message?.chat.type == "private").map(u => u.message.chat.id));
    for (const id of ids) await tg("sendMessage", { chat_id: id, text: `رقمك هو:\n${id}\n\nأضفه في GitHub باسم TELEGRAM_CHAT_ID` });
    return console.log(ids.size ? "Sent the chat number in Telegram" : "::warning::Send /start to your bot, then run this again");
  }
  let st = null; try { st = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
  let out;
  try { out = step(await prices(), st, Date.now()); }
  catch (e) {
    console.log("::warning::Prices unavailable: " + e.message);
    if (!st) return;
    st.fails = (st.fails || 0) + 1; out = { st, msgs: st.fails == 6 ? ["⚠️ تعذر جلب أسعار الذهب منذ فترة. لا تعتمد على البوت حتى تصلك رسالة عودة الاتصال."] : [] };
  }
  for (const text of out.msgs) await tg("sendMessage", { chat_id: chat, text });
  fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(out.st));
  console.log("OK, messages sent: " + out.msgs.length);
}
module.exports = { step, TPS, prices, replayStart, run, M };
if (require.main === module) main().catch(e => { console.log("::error::" + e.message); process.exit(1); });
