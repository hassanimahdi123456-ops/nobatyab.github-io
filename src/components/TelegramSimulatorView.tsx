import { ExternalLink, Send, Terminal } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { SimulatorInlineButton, SimulatorMessage, TelegramBotStatus } from '../types/bot';
import { parseApiJson } from '../utils/api';
import { isSafeExternalUrl } from '../utils/format';

interface TelegramSimulatorViewProps {
  status: TelegramBotStatus;
  apiFetch: (input: string, init?: RequestInit) => Promise<Response>;
  onSyncWatchlist: () => void;
}

const INITIAL_MESSAGES: SimulatorMessage[] = [
  {
    id: 'init-1',
    sender: 'bot',
    text:
      'سلام! این شبیه‌ساز زنده به هسته واقعی ربات متصل است.\n' +
      'هر دستوری بفرستید (مثل /search قلب) مستقیماً از API پذیرش۲۴ استعلام می‌گیرد و صف پایش واقعی را به‌روز می‌کند.',
    timestamp: 'اکنون',
    inlineKeyboard: [
      [
        { text: '🔍 تست جستجو (قلب)', callbackData: 'sample:heart' },
        { text: '📋 لیست پایش من', callbackData: 'menu:list' },
      ],
      [{ text: '⚡ بررسی فوری نوبت‌ها', callbackData: 'menu:check' }],
    ],
  },
];

const QUICK_COMMANDS = [
  { label: '/book', value: '/book', desc: 'ثبت اطلاعات بیمار و سفارش رزرو خودکار' },
  { label: '/orders', value: '/orders', desc: 'مشاهده وضعیت سفارش‌های رزرو خودکار' },
  { label: '/patients', value: '/patients', desc: 'لیست بیماران ذخیره‌شده' },
  { label: '/search قلب', value: '/search قلب', desc: 'جستجوی زنده متخصص قلب' },
  { label: '/list', value: '/list', desc: 'نمایش لیست پزشکان تحت پایش' },
  { label: '/check', value: '/check', desc: 'استعلام لحظه‌ای نوبت همه موارد' },
];

export default function TelegramSimulatorView({
  status,
  apiFetch,
  onSyncWatchlist,
}: TelegramSimulatorViewProps) {
  const [messages, setMessages] = useState<SimulatorMessage[]>(INITIAL_MESSAGES);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  function nowTimeLabel(): string {
    return new Intl.DateTimeFormat('fa-IR', {
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date());
  }

  async function sendPayload(payload: { text?: string; callbackData?: string; userLabel?: string }) {
    setSending(true);
    if (payload.userLabel) {
      setMessages((prev) => [
        ...prev,
        {
          id: `${Date.now()}-u`,
          sender: 'user',
          text: payload.userLabel!,
          timestamp: nowTimeLabel(),
        },
      ]);
    }

    try {
      const res = await apiFetch('/api/bot/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: payload.text,
          callbackData: payload.callbackData,
        }),
      });
      const data = await parseApiJson<{
        reply?: { text: string; inlineKeyboard?: SimulatorInlineButton[][] };
        error?: string;
      }>(res);
      if (!res.ok || !data.reply) {
        throw new Error(data.error || 'خطا در پاسخ ربات');
      }

      setMessages((prev) => [
        ...prev,
        {
          id: `${Date.now()}-b`,
          sender: 'bot',
          text: data.reply!.text,
          timestamp: nowTimeLabel(),
          inlineKeyboard: data.reply!.inlineKeyboard,
        },
      ]);
      onSyncWatchlist();
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `${Date.now()}-err`,
          sender: 'bot',
          text: err instanceof Error ? err.message : 'خطا در ارتباط با سرور',
          timestamp: nowTimeLabel(),
        },
      ]);
    } finally {
      setSending(false);
    }
  }

  function handleFormSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || sending) return;
    setInput('');
    void sendPayload({ text: trimmed, userLabel: trimmed });
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
      {/* Telegram Chat Window */}
      <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col h-[620px]">
        <div className="px-5 py-3.5 bg-sky-700 text-white flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold">
              {status.botFirstName || 'ربات نوبت‌یاب پذیرش۲۴'}
            </h2>
            <p className="text-xs text-sky-100">
              {status.botUsername ? `@${status.botUsername} · ` : ''}
              شبیه‌ساز تعاملی متصل به API واقعی
            </p>
          </div>
          <span className="text-xs text-sky-100">ربات تلگرام</span>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-100">
          {messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex flex-col ${msg.sender === 'user' ? 'items-start' : 'items-end'}`}
            >
              <div
                className={`max-w-[85%] rounded-xl px-4 py-2.5 text-xs leading-6 whitespace-pre-wrap ${
                  msg.sender === 'user'
                    ? 'bg-teal-700 text-white'
                    : 'bg-white text-slate-900 border border-slate-200'
                }`}
              >
                <p>{msg.text}</p>
                <span
                  className={`block mt-1 text-[11px] tabular-nums ${
                    msg.sender === 'user' ? 'text-teal-100' : 'text-slate-400'
                  }`}
                >
                  {msg.timestamp}
                </span>
              </div>

              {msg.inlineKeyboard && msg.inlineKeyboard.length > 0 && (
                <div className="mt-1.5 space-y-1.5 w-full max-w-[85%]">
                  {msg.inlineKeyboard.map((row, rIdx) => (
                    <div key={rIdx} className="flex flex-wrap gap-1.5">
                      {row.map((btn, bIdx) =>
                        btn.url && isSafeExternalUrl(btn.url) ? (
                          <a
                            key={bIdx}
                            href={btn.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex-1 min-w-[140px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-sky-800 bg-white/95 hover:bg-white border border-slate-200 rounded-lg transition-colors"
                          >
                            <span className="truncate">{btn.text}</span>
                            <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                          </a>
                        ) : (
                          <button
                            key={bIdx}
                            type="button"
                            disabled={sending}
                            onClick={() =>
                              void sendPayload({
                                callbackData: btn.callbackData,
                                userLabel: `[کلیک دکمه: ${btn.text}]`,
                              })
                            }
                            className="flex-1 min-w-[140px] px-3 py-2 text-xs font-medium text-slate-800 bg-white/95 hover:bg-sky-50 border border-slate-200 rounded-lg transition-colors disabled:opacity-60"
                          >
                            {btn.text}
                          </button>
                        )
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
          <div ref={bottomRef} />
        </div>

        <form
          onSubmit={handleFormSubmit}
          className="p-3 bg-white border-t border-slate-200 flex items-center gap-2"
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="پیام یا دستور بنویسید (مثال: /search قلب یا لینک پزشک)..."
            className="flex-1 px-3.5 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-sky-600 focus:bg-white"
          />
          <button
            type="submit"
            disabled={sending || !input.trim()}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-sky-700 hover:bg-sky-800 rounded-lg transition-colors disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            <Send className="w-3.5 h-3.5" />
            <span>{sending ? 'صبر کنید...' : 'ارسال'}</span>
          </button>
        </form>
      </section>

      {/* Quick Commands & Workflow Guide */}
      <aside className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between space-y-6">
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">دستورات آماده ربات</h3>
            <Terminal className="w-4 h-4 text-slate-400" />
          </div>
          <p className="text-xs text-slate-500 leading-6">
            برای آزمایش سریع، روی هر دستور کلیک کنید تا نتیجه واقعی از سرور پذیرش۲۴ در پنجره چت
            نمایش داده شود.
          </p>

          <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
            {QUICK_COMMANDS.map((cmd) => (
              <button
                key={cmd.value}
                type="button"
                disabled={sending}
                onClick={() => void sendPayload({ text: cmd.value, userLabel: cmd.value })}
                className="w-full px-4 py-3 text-right hover:bg-slate-50 transition-colors flex items-center justify-between gap-3 disabled:opacity-60"
              >
                <span className="text-xs text-slate-600">{cmd.desc}</span>
                <code
                  dir="ltr"
                  className="text-xs font-mono-tabular text-teal-800 bg-slate-100 px-2 py-0.5 rounded shrink-0"
                >
                  {cmd.label}
                </code>
              </button>
            ))}
          </div>
        </div>

        <div className="pt-4 border-t border-slate-200 text-xs text-slate-600 leading-6 space-y-2">
          <p className="font-semibold text-slate-900">نحوه کار در تلگرام واقعی</p>
          <p>
            وقتی توکن ربات تلگرام را در بخش تنظیمات سرور (Secrets) اضافه کنید، همین موتور به صورت
            خودکار به پیام‌های کاربران در تلگرام پاسخ می‌دهد و لینک مستقیم رزرو را ارسال می‌کند.
          </p>
        </div>
      </aside>
    </div>
  );
}
