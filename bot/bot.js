// Telegram alerts. Reuses the signal engine embedded in index.html so the bot and the app follow the same rules.
const fs = require("fs"), path = require("path");
const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
const { run, MODES, isOpen, HALF } = new Function(html.match(/<script id="engine">([\s\S]*?)<\/script>/)[1] + ";return{run,MODES,isOpen,HALF}")();
const M = MODES.E, TPS = M.tps, // a quarter of the lot closes at each target
  HOUR = 36e5, DAY = 864e5;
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

// What to do with the stop after the latest target.
const advice = (o, price) => o.X == o.S ? `⏸ اترك SL كما هو عند ${f(o.S)}`
  : o.s * (price - o.X) <= 0 ? `⚠️ السعر رجع إلى ${f(price)} وتجاوز مستوى التأمين ${f(o.X)}. أغلق الباقي الآن`
  : `🔒 أمّن الصفقة: انقل SL إلى ${f(o.X)} (${o.X == o.e ? "سعر الدخول" : "مستوى TP2"})`;

// Pure step: prices + previous state -> messages to send + new state.
function step(raw, st, now) {
  const { trades, open } = run(raw, M, replayStart(raw.at(-1).t)), price = raw.at(-1).c, msgs = [], first = !st, d = new Date(now);
  st = { open: null, hit: 0, warned: 0, day: "", fails: 0, ...st, };
  if (!first && st.mode != "E2") { // settings changed: never announce the trade already open under the new rules
    msgs.push("⚙️ تم تحديث الإعدادات: الوقف 50$ والأهداف 15 و40 و60 و80$، مع سحب 0.01 عند كل هدف من لوت 0.04.\nسأخبرك بعد كل هدف هل تنقل SL وإلى أين.\nيبدأ العمل بها من الإشارة القادمة.");
    st.open = open ? open.t : null; st.hit = TPS.length;
  }
  st.mode = "E2";
  if (st.fails >= 6) msgs.push("✅ عاد الاتصال بالأسعار.");
  st.fails = 0;
  if (st.open && (!open || open.t != st.open)) {
    const x = trades.find(q => q.t == st.open);
    if (x) {
      const n = x.n;
      const head = { TP: "✅ TP4 done\n🏁 اكتملت كل الأهداف", SL: x.X != x.S ? `🔒 أغلق الباقي على SL المؤمّن بعد TP${n}` : n ? `🛑 SL done بعد TP${n}` : "❌ SL done", time: "⏰ إغلاق نهاية الأسبوع" }[x.why];
      msgs.push(`${head}\n${x.s > 0 ? "Buy" : "Sell"} ${f(x.e)} ← ${f(x.x)}\nالنتيجة التقديرية: ${usd(x.p * 4)} بلوت 0.04 مع السحب عند كل هدف`);
    }
    st.open = null; st.hit = 0;
  }
  if (open && open.t != st.open) {
    const age = Math.max(0, Math.round((now - open.t) / 6e4)), ok = age <= 60 && Math.abs(price - open.e) <= 3;
    if (!first) msgs.push(ok
      ? `${signal(open)}\n\nالسعر الآن ${f(price)}\nلوت 0.04: اسحب 0.01 عند كل هدف`
      : `⚪ إشارة ${side(open.s)} فات وقت دخولها، لا تلحقها\nبدأت قبل ${age} دقيقة من ${f(open.e)}، والسعر الآن ${f(price)}`);
    st.open = open.t; st.hit = first || !ok ? TPS.length : 0; // follow targets only for a signal that could be taken
  }
  if (open) {
    const n = open.n;
    if (n > st.hit) { msgs.push(`✅ TP${n} done (${f(open.e + open.s * TPS[n - 1])})\n${advice(open, price)}\nالمتبقي المفتوح: ${(0.04 - n * 0.01).toFixed(2)} لوت`); st.hit = n; }
  }
  if (open && d.getUTCDay() == 5 && d.getUTCHours() == 20 && st.warned != open.t) { msgs.push("⏰ أغلق صفقة الذهب المفتوحة الآن. السوق يقترب من إغلاق نهاية الأسبوع."); st.warned = open.t; }
  const status = open ? `صفقة ${side(open.s)} مفتوحة من ${f(open.e)}. إن لم تكن داخلها فلا تلحقها.` : "لا توجد صفقة، انتظر الإشارة.";
  const day = d.toISOString().slice(0, 10);
  if (first) { msgs.push(`👋 تم ربط تنبيهات الذهب بنجاح.\nالوضع: أربعة أهداف (الوقف 50$ والأهداف 15 و40 و60 و80$)\nالسعر الآن: ${f(price)}\n${status}`); st.day = day; }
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
