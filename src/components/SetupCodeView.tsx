import {
  Activity,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Download,
  Globe,
  Info,
  Play,
  RefreshCw,
  Square,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { TelegramBotStatus } from '../types/bot';
import { parseApiJson } from '../utils/api';
import { formatFaNumber } from '../utils/format';

interface SetupCodeViewProps {
  status: TelegramBotStatus;
  apiFetch: (input: string, init?: RequestInit) => Promise<Response>;
  onTogglePolling: (enable: boolean) => Promise<void>;
  onRefreshState: () => Promise<void>;
}

function formatUptime(totalSeconds: number): string {
  if (!totalSeconds || totalSeconds < 60) {
    return `${formatFaNumber(Math.max(0, totalSeconds))} ثانیه`;
  }
  const hours = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  if (hours > 0) {
    return `${formatFaNumber(hours)} ساعت و ${formatFaNumber(mins)} دقیقه`;
  }
  return `${formatFaNumber(mins)} دقیقه`;
}

export default function SetupCodeView({
  status,
  apiFetch,
  onTogglePolling,
  onRefreshState,
}: SetupCodeViewProps) {
  const [lang, setLang] = useState<'node' | 'python'>('node');
  const [nodeCode, setNodeCode] = useState('');
  const [pythonCode, setPythonCode] = useState('');
  const [copied, setCopied] = useState(false);
  const [copiedCron, setCopiedCron] = useState(false);
  const [toggling, setToggling] = useState(false);

  const defaultOrigin =
    status.publicAppUrl ||
    (typeof window !== 'undefined' && window.location.protocol === 'https:'
      ? window.location.origin
      : '');

  const [webhookBaseUrl, setWebhookBaseUrl] = useState(defaultOrigin);
  const [webhookBusy, setWebhookBusy] = useState(false);
  const [webhookError, setWebhookError] = useState<string | null>(null);
  const [webhookNotice, setWebhookNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!webhookBaseUrl && defaultOrigin) {
      setWebhookBaseUrl(defaultOrigin);
    }
  }, [defaultOrigin, webhookBaseUrl]);

  useEffect(() => {
    void (async () => {
      try {
        const res = await apiFetch('/api/templates');
        if (!res.ok) return;
        const data = await parseApiJson<{ nodeCode?: string; pythonCode?: string }>(res);
        setNodeCode(data.nodeCode || '');
        setPythonCode(data.pythonCode || '');
      } catch {
        // Ignore
      }
    })();
  }, [apiFetch]);

  const activeCode = lang === 'node' ? nodeCode : pythonCode;
  const fileName = lang === 'node' ? 'bot.mjs' : 'bot.py';
  const cronTickUrl = `${(webhookBaseUrl || defaultOrigin || '').replace(/\/+$/, '')}/api/cron/tick`;

  async function handleCopy() {
    if (!activeCode) return;
    await navigator.clipboard.writeText(activeCode);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  async function handleCopyCronUrl() {
    if (!cronTickUrl || cronTickUrl === '/api/cron/tick') return;
    await navigator.clipboard.writeText(cronTickUrl);
    setCopiedCron(true);
    setTimeout(() => setCopiedCron(false), 2000);
  }

  function handleDownload() {
    if (!activeCode) return;
    const blob = new Blob([activeCode], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handlePollingClick() {
    setToggling(true);
    setWebhookError(null);
    setWebhookNotice(null);
    try {
      await onTogglePolling(!status.pollingRunning);
    } finally {
      setToggling(false);
    }
  }

  async function handleEnableWebhook(e: React.FormEvent) {
    e.preventDefault();
    setWebhookBusy(true);
    setWebhookError(null);
    setWebhookNotice(null);
    try {
      const res = await apiFetch('/api/telegram/webhook/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseUrl: webhookBaseUrl.trim() }),
      });
      const data = await parseApiJson<{ error?: string }>(res);
      if (!res.ok) {
        throw new Error(data.error || 'خطا در فعال‌سازی Webhook');
      }
      setWebhookNotice('حالت Webhook با موفقیت فعال شد و پیام‌های تلگرام به سرور هدایت می‌شوند.');
      await onRefreshState();
    } catch (err) {
      setWebhookError(err instanceof Error ? err.message : 'خطا در ثبت Webhook');
    } finally {
      setWebhookBusy(false);
    }
  }

  async function handleDisableWebhook() {
    setWebhookBusy(true);
    setWebhookError(null);
    setWebhookNotice(null);
    try {
      const res = await apiFetch('/api/telegram/webhook/disable', { method: 'POST' });
      const data = await parseApiJson<{ error?: string }>(res);
      if (!res.ok) {
        throw new Error(data.error || 'خطا در تغییر حالت به Polling');
      }
      setWebhookNotice('ربات به حالت دریافت خودکار (Polling) بازگشت.');
      await onRefreshState();
    } catch (err) {
      setWebhookError(err instanceof Error ? err.message : 'خطا در تغییر وضعیت');
    } finally {
      setWebhookBusy(false);
    }
  }

  async function handleRefreshWebhook() {
    setWebhookBusy(true);
    setWebhookError(null);
    try {
      await apiFetch('/api/telegram/webhook/refresh', { method: 'POST' });
      await onRefreshState();
    } finally {
      setWebhookBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Telegram Bot Token & Server Connection Status */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">اتصال به ربات تلگرام واقعی</h2>
            <p className="mt-1 text-xs text-slate-500">
              وضعیت ارتباط سرور برنامه با Telegram Bot API · زمان روشنی سرور:{' '}
              <span className="tabular-nums">{formatUptime(status.uptimeSeconds)}</span>
            </p>
          </div>

          {status.telegramConfigured && status.botMode !== 'webhook' && (
            <button
              type="button"
              disabled={toggling}
              onClick={handlePollingClick}
              className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                status.pollingRunning
                  ? 'bg-slate-100 text-slate-800 hover:bg-slate-200'
                  : 'bg-teal-700 text-white hover:bg-teal-800'
              }`}
            >
              {status.pollingRunning ? (
                <>
                  <Square className="w-3.5 h-3.5" />
                  <span>توقف ربات تلگرام</span>
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5" />
                  <span>شروع دریافت پیام‌های تلگرام</span>
                </>
              )}
            </button>
          )}
        </div>

        {status.telegramConfigured ? (
          <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-900 space-y-1.5">
            <div className="flex items-center gap-2 font-semibold">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>
                ربات تلگرام متصل است
                {status.botUsername ? ` (@${status.botUsername})` : ''}
              </span>
            </div>
            <p className="text-emerald-800">
              حالت فعلی:{' '}
              {status.botMode === 'webhook'
                ? 'Webhook (پاسخ‌گویی آنی)'
                : status.pollingRunning
                  ? 'Polling خودکار با بازیابی خطا'
                  : 'متوقف'}{' '}
              · تعداد کاربران ثبت‌شده: {formatFaNumber(status.subscriberCount)} نفر
            </p>
            {status.lastPollingError && (
              <p className="text-red-700 pt-1">آخرین خطا: {status.lastPollingError}</p>
            )}
          </div>
        ) : (
          <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-700 space-y-2 leading-6">
            <p className="font-semibold text-slate-900">
              توکن ربات تلگرام هنوز روی سرور تنظیم نشده است
            </p>
            <ol className="list-decimal list-inside space-y-1">
              <li>
                در تلگرام به <code dir="ltr" className="font-mono-tabular">@BotFather</code> پیام
                بدهید و دستور <code dir="ltr" className="font-mono-tabular">/newbot</code> را ارسال
                کنید تا توکن ربات بگیرید.
              </li>
              <li>
                در تنظیمات محیط (بخش <strong>Secrets</strong>)، متغیری با نام دقیق{' '}
                <code
                  dir="ltr"
                  className="font-mono-tabular bg-white px-1.5 py-0.5 border border-slate-200 rounded"
                >
                  TELEGRAM_BOT_TOKEN
                </code>{' '}
                بسازید.
              </li>
            </ol>
          </div>
        )}

        <div className="flex items-start gap-2.5 text-xs text-slate-600 leading-6 pt-1">
          <Info className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
          <p>
            هر کاربر با شماره موبایل خود و کد پیامکی پذیرش۲۴ هم در وب و هم در تلگرام (با دستور{' '}
            <code dir="ltr" className="font-mono-tabular bg-slate-100 px-1.5 py-0.5 rounded">
              /login
            </code>
            ) وارد می‌شود و نشست شخصی پذیرش۲۴ او به‌صورت مجزا روی سرور نگهداری می‌شود.
          </p>
        </div>
      </section>

      {/* Always-On 24/7 Setup Section */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <Activity className="w-4 h-4 text-teal-700 shrink-0 mt-1" />
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                فعال ماندن دائمی ربات (۲۴ ساعته)
              </h2>
              <p className="mt-1 text-xs text-slate-500 leading-6">
                وقتی برنامه فقط در پنجره پیش‌نمایش باز باشد، پس از مدتی بیکاری سرور به خواب می‌رود.
                برای اینکه ربات همیشه آنلاین بماند، برنامه را منتشر (Deploy) کرده و از یکی از روش‌های
                زیر استفاده کنید:
              </p>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* Option 1: Webhook + Keep-Alive Ping on Deployed App */}
          <div className="border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Globe className="w-4 h-4 text-teal-700" />
                <h3 className="text-sm font-semibold text-slate-900">
                  روش ۱: بیدار نگه داشتن همین سرور (Webhook + Cron)
                </h3>
              </div>
              {status.telegramConfigured && (
                <button
                  type="button"
                  disabled={webhookBusy}
                  onClick={() => void handleRefreshWebhook()}
                  title="بررسی وضعیت فعلی"
                  className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${webhookBusy ? 'animate-spin' : ''}`} />
                </button>
              )}
            </div>

            <p className="text-xs text-slate-600 leading-6">
              پس از انتشار عمومی اپ (با دکمه Share/Publish)، با فعال کردن Webhook هر پیام تلگرام
              مستقیماً سرور را بیدار می‌کند؛ همچنین با ثبت آدرس زیر در سرویس‌های مانیتورینگ رایگان
              (مثل UptimeRobot یا cron-job.org روی بازه هر ۱ تا ۵ دقیقه)، پایش نوبت‌ها بدون وقفه ادامه
              می‌یابد:
            </p>

            {cronTickUrl && cronTickUrl !== '/api/cron/tick' && (
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-700">
                  آدرس بیدارباش و اجرای پایش (Keep-Alive URL)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    dir="ltr"
                    value={cronTickUrl}
                    className="flex-1 px-3 py-2 text-xs font-mono-tabular bg-slate-50 border border-slate-200 rounded-lg text-slate-800 text-left"
                  />
                  <button
                    type="button"
                    onClick={() => void handleCopyCronUrl()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    {copiedCron ? (
                      <Check className="w-3.5 h-3.5 text-emerald-700" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedCron ? 'کپی شد' : 'کپی'}</span>
                  </button>
                </div>
              </div>
            )}

            {status.telegramConfigured && (
              <form onSubmit={handleEnableWebhook} className="space-y-3 pt-2 border-t border-slate-100">
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-slate-700">
                    آدرس عمومی سایت برای Webhook تلگرام
                  </label>
                  <input
                    type="url"
                    dir="ltr"
                    value={webhookBaseUrl}
                    onChange={(e) => setWebhookBaseUrl(e.target.value)}
                    placeholder="https://your-published-app.run.app"
                    className="w-full px-3 py-2 text-xs font-mono-tabular bg-slate-50 border border-slate-200 rounded-lg text-slate-900 text-left focus:outline-none focus:border-teal-600 focus:bg-white"
                  />
                </div>

                {status.webhookUrl && (
                  <p className="text-xs text-emerald-700 font-mono-tabular break-all" dir="ltr">
                    Webhook active: {status.webhookUrl} ({status.pendingUpdateCount} pending)
                  </p>
                )}

                {webhookError && (
                  <div className="p-2.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800">
                    {webhookError}
                  </div>
                )}

                {webhookNotice && (
                  <div className="p-2.5 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-800">
                    {webhookNotice}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="submit"
                    disabled={webhookBusy || !webhookBaseUrl.trim()}
                    className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors disabled:opacity-60 whitespace-nowrap shrink-0"
                  >
                    {webhookBusy ? 'در حال ثبت...' : 'فعال‌سازی حالت Webhook'}
                  </button>

                  {status.botMode === 'webhook' && (
                    <button
                      type="button"
                      disabled={webhookBusy}
                      onClick={() => void handleDisableWebhook()}
                      className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
                    >
                      بازگشت به حالت Polling
                    </button>
                  )}
                </div>
              </form>
            )}
          </div>

          {/* Option 2: Standalone VPS / PM2 */}
          <div className="border border-slate-200 rounded-xl p-5 flex flex-col justify-between space-y-4">
            <div className="space-y-3">
              <h3 className="text-sm font-semibold text-slate-900">
                روش ۲: اجرای دائمی روی سرور شخصی (VPS) با PM2
              </h3>
              <p className="text-xs text-slate-600 leading-6">
                اگر می‌خواهید ربات کاملاً مستقل و بدون نیاز به باز ماندن مرورگر یا بیدارباش اجرا شود،
                فایل <code dir="ltr" className="font-mono-tabular">bot.mjs</code> یا{' '}
                <code dir="ltr" className="font-mono-tabular">bot.py</code> را از باکس زیر دانلود
                کرده و روی هر سرور لینوکس با دستور زیر به‌صورت دائمی (۲۴/۷) اجرا کنید:
              </p>
              <pre
                dir="ltr"
                className="p-3 bg-slate-950 text-slate-100 text-xs font-mono-tabular rounded-lg overflow-x-auto leading-6"
              >
                <code>{`npm i -g pm2
TELEGRAM_BOT_TOKEN="YOUR_TOKEN" pm2 start bot.mjs --name nobatyab
pm2 save && pm2 startup`}</code>
              </pre>
            </div>
            <p className="text-xs text-slate-500 leading-5">
              نکته: در این حالت ربات به‌صورت خودکار پس از هر خطای شبکه یا ریستارت سرور دوباره بالا
              می‌آید و هرگز متوقف نمی‌شود.
            </p>
          </div>
        </div>
      </section>

      {/* Standalone Code Exporter */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <Code2 className="w-4 h-4 text-slate-500" />
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                دریافت سورس‌کد مستقل ربات (برای اجرای شخصی روی سرور)
              </h3>
              <p className="text-xs text-slate-500">
                دارای جستجوی زنده، دکمه شیشه‌ای و حلقه پایش خودکار پذیرش۲۴
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => setLang('node')}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  lang === 'node'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Node.js (bot.mjs)
              </button>
              <button
                type="button"
                onClick={() => setLang('python')}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  lang === 'python'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Python (bot.py)
              </button>
            </div>

            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'کپی شد' : 'کپی کد'}</span>
            </button>

            <button
              type="button"
              onClick={handleDownload}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>دانلود {fileName}</span>
            </button>
          </div>
        </div>

        <pre
          dir="ltr"
          className="p-5 bg-slate-950 text-slate-100 text-xs font-mono-tabular overflow-x-auto leading-6 max-h-[460px]"
        >
          <code>{activeCode || 'در حال بارگذاری سورس‌کد...'}</code>
        </pre>
      </section>
    </div>
  );
}
