export function getNodeStandaloneBotCode(): string {
  return `// bot.mjs — ربات مستقل نوبت‌یاب و رزرو خودکار پذیرش۲۴ (Node.js 20+)
// اجرا: TELEGRAM_BOT_TOKEN="YOUR_BOT_TOKEN" PAZIRESH_SESSION_TOKEN="YOUR_SESSION_TOKEN" node bot.mjs
// اجرای دائمی ۲۴ ساعته با PM2 روی سرور: pm2 start bot.mjs --name nobatyab && pm2 save

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const SESSION_TOKEN = process.env.PAZIRESH_SESSION_TOKEN || "";
const TERMINAL_ID = process.env.PAZIRESH_TERMINAL_ID || "";

if (!TOKEN) {
  console.error("لطفاً متغیر محیطی TELEGRAM_BOT_TOKEN را تنظیم کنید.");
  process.exit(1);
}

const TG = \`https://api.telegram.org/bot\${TOKEN}\`;
const APIGW = "https://apigw.paziresh24.com/v1";
const BOOKING_GW = "https://apigw.paziresh24.com/booking/v2";

const orders = []; // { chatId, patient, slug, doctorName, centerId, userCenterId, serviceId, serverId, centerName, bookingUrl, status }
const wizard = new Map();
const searchCache = new Map();
let offset = 0;

function formatShamsi(unixSec) {
  if (!unixSec) return null;
  return new Intl.DateTimeFormat("fa-IR-u-ca-persian", {
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Tehran",
  }).format(new Date(unixSec * 1000));
}

async function tg(method, body) {
  const res = await fetch(\`\${TG}/\${method}\`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.json();
}

async function searchDoctors(query) {
  const res = await fetch(\`\${APIGW}/search?text=\${encodeURIComponent(query)}&page=1\`);
  const json = await res.json();
  return (json?.search?.result || []).slice(0, 5).map((d) => ({
    slug: decodeURIComponent((d.url || "").replace(/^\\/dr\\//, "").replace(/\\/$/, "")),
    title: d.title,
    expertise: d.display_expertise || "پزشک",
  }));
}

async function getProfile(slug) {
  const res = await fetch(\`\${APIGW}/full-profile/\${encodeURIComponent(slug)}\`);
  const json = await res.json();
  const root = json.data || json;
  return {
    slug: root.slug || slug,
    title: root.display_name || slug,
    centers: (root.centers || []).map((c) => {
      const s = (c.services || [])[0];
      return {
        id: String(c.id),
        name: c.name,
        userCenterId: c.user_center_id || s?.user_center_id || null,
        serviceId: s?.id || null,
        serverId: c.server_id || 1,
        freeturn: c.freeturn || null,
        freeturnText: c.freeturn_text || formatShamsi(c.freeturn),
        bookingUrl: \`https://www.paziresh24.com/dr/\${encodeURIComponent(slug)}/\`,
      };
    }),
  };
}

async function tryBookOrder(order) {
  const prof = await getProfile(order.slug);
  const center = prof.centers.find((c) => c.id === order.centerId) || prof.centers[0];
  if (!center || !center.freeturn) return { done: false, reason: "نوبت باز نیست" };
  if (!SESSION_TOKEN) {
    return {
      done: false,
      reason: "نوبت باز پیدا شد ولی PAZIRESH_SESSION_TOKEN تنظیم نشده است",
      slotText: center.freeturnText,
      url: center.bookingUrl,
    };
  }

  const headers = {
    "Content-Type": "application/json",
    Authorization: \`Bearer \${SESSION_TOKEN}\`,
    Cookie: TERMINAL_ID ? \`token=\${SESSION_TOKEN}; terminal_id=\${TERMINAL_ID}\` : \`token=\${SESSION_TOKEN}\`,
  };
  const from = center.freeturn;
  const to = from + 1200;

  const suspendRes = await fetch(\`\${BOOKING_GW}/suspend\`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      center_id: center.id,
      user_center_id: center.userCenterId,
      service_id: center.serviceId,
      from,
      to,
      terminal_id: TERMINAL_ID || undefined,
    }),
  }).then((r) => r.json()).catch(() => ({}));

  const bookRes = await fetch(\`\${BOOKING_GW}/book\`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      center_id: center.id,
      user_center_id: center.userCenterId,
      service_id: center.serviceId,
      server_id: center.serverId,
      request_code: suspendRes.request_code || suspendRes.result?.request_code,
      from,
      to,
      first_name: order.patient.firstName,
      last_name: order.patient.lastName,
      national_code: order.patient.nationalCode,
      cell: order.patient.cell,
    }),
  });
  const body = await bookRes.json().catch(() => ({}));
  if (bookRes.ok && (body.status === 1 || body.ref_id || body.tracking_code)) {
    order.status = "booked";
    return { done: true, ref: body.ref_id || body.tracking_code || "ثبت شد", slotText: center.freeturnText, url: center.bookingUrl };
  }
  return { done: false, reason: body.message || "خطای رزرو", slotText: center.freeturnText, url: center.bookingUrl };
}

async function handleText(chatId, text) {
  if (text === "/start") {
    wizard.delete(chatId);
    return tg("sendMessage", {
      chat_id: chatId,
      text: "سلام! برای ثبت اطلاعات بیمار و رزرو خودکار دستور /book را بفرستید.",
    });
  }
  if (text === "/book") {
    wizard.set(chatId, { step: "name" });
    return tg("sendMessage", { chat_id: chatId, text: "نام و نام خانوادگی بیمار را بنویسید:" });
  }
  const st = wizard.get(chatId);
  if (st) {
    if (st.step === "name") {
      const parts = text.trim().split(/\\s+/);
      st.firstName = parts[0] || text;
      st.lastName = parts.slice(1).join(" ") || "-";
      st.step = "nc";
      return tg("sendMessage", { chat_id: chatId, text: "کد ملی ۱۰ رقمی بیمار را وارد کنید:" });
    }
    if (st.step === "nc") {
      st.nationalCode = text.trim();
      st.step = "cell";
      return tg("sendMessage", { chat_id: chatId, text: "شماره موبایل بیمار (09...) را وارد کنید:" });
    }
    if (st.step === "cell") {
      st.cell = text.trim();
      st.step = "doc";
      return tg("sendMessage", { chat_id: chatId, text: "نام پزشک یا تخصص را بفرستید:" });
    }
    if (st.step === "doc") {
      const docs = await searchDoctors(text.trim());
      if (!docs.length) return tg("sendMessage", { chat_id: chatId, text: "پزشکی یافت نشد، دوباره بنویسید:" });
      searchCache.set(chatId, docs);
      return tg("sendMessage", {
        chat_id: chatId,
        text: "پزشک مورد نظر را انتخاب کنید:",
        reply_markup: {
          inline_keyboard: docs.map((d, i) => [{ text: d.title, callback_data: \`bdoc:\${i}\` }]),
        },
      });
    }
  }
}

setInterval(async () => {
  for (const order of orders.filter((o) => o.status === "queued")) {
    const res = await tryBookOrder(order).catch(() => null);
    if (res?.done) {
      await tg("sendMessage", {
        chat_id: order.chatId,
        text: \`✅ نوبت رزرو شد!\\nبیمار: \${order.patient.firstName} \${order.patient.lastName}\\nپزشک: \${order.doctorName}\\nزمان: \${res.slotText}\\nکد رهگیری: \${res.ref}\`,
      });
    }
  }
}, 45000);

async function loop() {
  while (true) {
    try {
      const data = await tg("getUpdates", { offset, timeout: 20 });
      for (const u of data.result || []) {
        offset = u.update_id + 1;
        if (u.message?.text) await handleText(u.message.chat.id, u.message.text);
        if (u.callback_query?.data?.startsWith("bdoc:")) {
          const chatId = u.callback_query.message.chat.id;
          const doc = (searchCache.get(chatId) || [])[Number(u.callback_query.data.slice(5))];
          const st = wizard.get(chatId);
          if (doc && st) {
            const prof = await getProfile(doc.slug);
            const c = prof.centers[0];
            const order = {
              chatId,
              patient: { firstName: st.firstName, lastName: st.lastName, nationalCode: st.nationalCode, cell: st.cell },
              slug: prof.slug,
              doctorName: prof.title,
              centerId: c?.id || "default",
              centerName: c?.name || "مطب",
              status: "queued",
            };
            orders.push(order);
            wizard.delete(chatId);
            const attempt = await tryBookOrder(order);
            await tg("sendMessage", {
              chat_id: chatId,
              text: attempt.done
                ? \`✅ رزرو انجام شد! کد: \${attempt.ref}\`
                : \`📝 سفارش در صف ثبت شد (\${attempt.reason})\`,
              reply_markup: attempt.url ? { inline_keyboard: [[{ text: "لینک پذیرش۲۴", url: attempt.url }]] } : undefined,
            });
          }
          await tg("answerCallbackQuery", { callback_query_id: u.callback_query.id });
        }
      }
    } catch {
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

loop();
`;
}

export function getPythonStandaloneBotCode(): string {
  return `# bot.py — ربات مستقل نوبت‌یاب و رزرو خودکار پذیرش۲۴ (Python 3.10+)
# نصب پیش‌نیاز: pip install python-telegram-bot==21.6 httpx
# اجرا: TELEGRAM_BOT_TOKEN="YOUR_TOKEN" PAZIRESH_SESSION_TOKEN="YOUR_SESSION" python bot.py
# اجرای دائمی ۲۴ ساعته با PM2 روی سرور: pm2 start bot.py --interpreter python3 --name nobatyab && pm2 save

import os
import urllib.parse
import httpx
from telegram import InlineKeyboardButton, InlineKeyboardMarkup, Update
from telegram.ext import (
    Application,
    CallbackQueryHandler,
    CommandHandler,
    ContextTypes,
    MessageHandler,
    filters,
)

TOKEN = os.environ.get("TELEGRAM_BOT_TOKEN")
SESSION_TOKEN = os.environ.get("PAZIRESH_SESSION_TOKEN", "")
TERMINAL_ID = os.environ.get("PAZIRESH_TERMINAL_ID", "")

if not TOKEN:
    raise RuntimeError("متغیر محیطی TELEGRAM_BOT_TOKEN تنظیم نشده است.")

APIGW = "https://apigw.paziresh24.com/v1"
BOOKING_GW = "https://apigw.paziresh24.com/booking/v2"
WIZARD: dict[int, dict] = {}
SEARCH_CACHE: dict[int, list[dict]] = {}
ORDERS: list[dict] = []


async def start(update: Update, context: ContextTypes.DEFAULT_TYPE):
    WIZARD.pop(update.effective_chat.id, None)
    await update.message.reply_text(
        "سلام! برای ثبت اطلاعات بیمار و پزشک جهت رزرو خودکار دستور /book را بفرستید."
    )


async def book_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    WIZARD[update.effective_chat.id] = {"step": "name"}
    await update.message.reply_text("نام و نام خانوادگی بیمار را بنویسید:")


async def handle_message(update: Update, context: ContextTypes.DEFAULT_TYPE):
    chat_id = update.effective_chat.id
    text = (update.message.text or "").strip()
    st = WIZARD.get(chat_id)
    if not st:
        return
    if st["step"] == "name":
        parts = text.split()
        st["first_name"] = parts[0] if parts else text
        st["last_name"] = " ".join(parts[1:]) if len(parts) > 1 else "-"
        st["step"] = "nc"
        await update.message.reply_text("کد ملی ۱۰ رقمی بیمار را وارد کنید:")
    elif st["step"] == "nc":
        st["national_code"] = text
        st["step"] = "cell"
        await update.message.reply_text("شماره موبایل بیمار (09...) را وارد کنید:")
    elif st["step"] == "cell":
        st["cell"] = text
        st["step"] = "doc"
        await update.message.reply_text("نام پزشک یا تخصص را بفرستید:")
    elif st["step"] == "doc":
        async with httpx.AsyncClient(timeout=10) as client:
            res = await client.get(f"{APIGW}/search", params={"text": text, "page": 1})
            items = res.json().get("search", {}).get("result", [])[:5]
        if not items:
            await update.message.reply_text("پزشکی یافت نشد، دوباره تلاش کنید:")
            return
        docs = [
            {
                "slug": urllib.parse.unquote(i.get("url", "").replace("/dr/", "").strip("/")),
                "title": i.get("title", ""),
            }
            for i in items
        ]
        SEARCH_CACHE[chat_id] = docs
        kb = [[InlineKeyboardButton(d["title"], callback_data=f"bdoc:{idx}")] for idx, d in enumerate(docs)]
        await update.message.reply_text("پزشک را انتخاب کنید:", reply_markup=InlineKeyboardMarkup(kb))


async def attempt_book(order: dict) -> dict:
    async with httpx.AsyncClient(timeout=12) as client:
        prof = await client.get(f"{APIGW}/full-profile/{urllib.parse.quote(order['slug'])}")
        data = prof.json().get("data") or prof.json()
        center = (data.get("centers") or [{}])[0]
        ft = center.get("freeturn")
        if not ft:
            return {"done": False, "reason": "نوبت باز نیست"}
        if not SESSION_TOKEN:
            return {"done": False, "reason": "نوبت باز پیدا شد ولی PAZIRESH_SESSION_TOKEN تنظیم نشده است"}
        headers = {
            "Authorization": f"Bearer {SESSION_TOKEN}",
            "Cookie": f"token={SESSION_TOKEN}; terminal_id={TERMINAL_ID}",
        }
        srv = (center.get("services") or [{}])[0]
        susp = await client.post(
            f"{BOOKING_GW}/suspend",
            headers=headers,
            json={
                "center_id": center.get("id"),
                "user_center_id": center.get("user_center_id"),
                "service_id": srv.get("id"),
                "from": ft,
                "to": ft + 1200,
            },
        )
        req_code = susp.json().get("request_code") if susp.is_success else None
        book = await client.post(
            f"{BOOKING_GW}/book",
            headers=headers,
            json={
                "center_id": center.get("id"),
                "user_center_id": center.get("user_center_id"),
                "service_id": srv.get("id"),
                "server_id": center.get("server_id", 1),
                "request_code": req_code,
                "from": ft,
                "to": ft + 1200,
                "first_name": order["patient"]["first_name"],
                "last_name": order["patient"]["last_name"],
                "national_code": order["patient"]["national_code"],
                "cell": order["patient"]["cell"],
            },
        )
        body = book.json()
        if book.is_success and (body.get("status") == 1 or body.get("ref_id")):
            order["status"] = "booked"
            return {"done": True, "ref": body.get("ref_id") or "ثبت شد"}
        return {"done": False, "reason": body.get("message", "خطای رزرو")}


async def on_callback(update: Update, context: ContextTypes.DEFAULT_TYPE):
    q = update.callback_query
    await q.answer()
    chat_id = q.message.chat.id
    if q.data.startswith("bdoc:"):
        idx = int(q.data.split(":")[1])
        doc = SEARCH_CACHE.get(chat_id, [])[idx]
        st = WIZARD.pop(chat_id, None)
        if not st:
            return
        order = {
            "chat_id": chat_id,
            "slug": doc["slug"],
            "doctor": doc["title"],
            "patient": {
                "first_name": st["first_name"],
                "last_name": st["last_name"],
                "national_code": st["national_code"],
                "cell": st["cell"],
            },
            "status": "queued",
        }
        ORDERS.append(order)
        res = await attempt_book(order)
        msg = f"✅ رزرو انجام شد! کد: {res['ref']}" if res["done"] else f"📝 در صف رزرو ثبت شد ({res['reason']})"
        await q.message.reply_text(msg)


async def monitor_job(context: ContextTypes.DEFAULT_TYPE):
    for order in ORDERS:
        if order["status"] == "queued":
            res = await attempt_book(order)
            if res["done"]:
                await context.bot.send_message(
                    chat_id=order["chat_id"],
                    text=f"✅ نوبت رزرو شد! پزشک: {order['doctor']} | کد: {res['ref']}",
                )


def main():
    app = Application.builder().token(TOKEN).build()
    app.add_handler(CommandHandler("start", start))
    app.add_handler(CommandHandler("book", book_cmd))
    app.add_handler(CallbackQueryHandler(on_callback))
    app.add_handler(MessageHandler(filters.TEXT & ~filters.COMMAND, handle_message))
    app.job_queue.run_repeating(monitor_job, interval=45, first=15)
    app.run_polling()


if __name__ == "__main__":
    main()
`;
}
