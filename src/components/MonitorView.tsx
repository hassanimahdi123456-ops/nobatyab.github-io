import {
  AlertCircle,
  Bell,
  CheckCircle2,
  Clock,
  ExternalLink,
  Pause,
  Play,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import type { AlertLogItem, TelegramBotStatus, WatchItem } from '../types/bot';
import { formatFaNumber, formatShamsiDateTime, isSafeExternalUrl } from '../utils/format';

interface MonitorViewProps {
  watches: WatchItem[];
  alerts: AlertLogItem[];
  status: TelegramBotStatus;
  checkingIds: Record<string, boolean>;
  onCheckWatch: (id: string) => void;
  onToggleWatch: (id: string, active: boolean) => void;
  onChangeInterval: (id: string, intervalSeconds: number) => void;
  onDeleteWatch: (id: string) => void;
  onGoToSearch: () => void;
  onGoToSimulator: () => void;
}

type StatusFilter = 'all' | 'available' | 'waiting' | 'paused';

export default function MonitorView({
  watches,
  alerts,
  status,
  checkingIds,
  onCheckWatch,
  onToggleWatch,
  onChangeInterval,
  onDeleteWatch,
  onGoToSearch,
  onGoToSimulator,
}: MonitorViewProps) {
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [query, setQuery] = useState('');

  const availableCount = watches.filter((w) => w.status === 'available').length;

  const filteredWatches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return watches.filter((w) => {
      const matchesFilter =
        filter === 'all' ||
        (filter === 'available' && w.status === 'available') ||
        (filter === 'waiting' && w.status === 'waiting') ||
        (filter === 'paused' && (w.status === 'paused' || w.status === 'error'));
      const matchesQuery =
        !q ||
        w.doctorName.toLowerCase().includes(q) ||
        w.expertise.toLowerCase().includes(q) ||
        w.centerName.toLowerCase().includes(q);
      return matchesFilter && matchesQuery;
    });
  }, [watches, filter, query]);

  return (
    <div className="space-y-6">
      {/* 4-column unified metric strip */}
      <section
        aria-label="آمار پایش نوبت"
        className="grid grid-cols-2 lg:grid-cols-4 bg-white border border-slate-200 rounded-xl divide-y lg:divide-y-0 lg:divide-x lg:divide-x-reverse divide-slate-200"
      >
        <div className="p-5">
          <p className="text-xs text-slate-500">پزشکان تحت پایش</p>
          <p className="mt-1.5 text-2xl font-semibold text-slate-900 tabular-nums">
            {formatFaNumber(watches.length)}
          </p>
        </div>
        <div className="p-5">
          <p className="text-xs text-slate-500">نوبت‌های باز فعلی</p>
          <p className="mt-1.5 text-2xl font-semibold text-emerald-700 tabular-nums">
            {formatFaNumber(availableCount)}
          </p>
        </div>
        <div className="p-5">
          <p className="text-xs text-slate-500">تعداد استعلام‌های ثبت‌شده</p>
          <p className="mt-1.5 text-2xl font-semibold text-slate-900 tabular-nums">
            {formatFaNumber(status.totalChecks)}
          </p>
        </div>
        <div className="p-5">
          <p className="text-xs text-slate-500">هشدارهای شکار نوبت</p>
          <p className="mt-1.5 text-2xl font-semibold text-teal-700 tabular-nums">
            {formatFaNumber(alerts.length)}
          </p>
        </div>
      </section>

      {/* Watchlist container */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">صف پایش پزشکان پذیرش۲۴</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              بررسی خودکار باز شدن نوبت جدید یا جلو افتادن زمان نوبت‌ها
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="فیلتر نام پزشک یا مرکز..."
                className="w-52 pr-9 pl-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-teal-600 focus:bg-white transition-colors"
              />
            </div>

            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {(
                [
                  { key: 'all', label: 'همه' },
                  { key: 'available', label: 'نوبت باز' },
                  { key: 'waiting', label: 'در انتظار' },
                  { key: 'paused', label: 'متوقف' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setFilter(tab.key)}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    filter === tab.key
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {watches.length === 0 ? (
          <div className="py-14 px-6 text-center max-w-md mx-auto">
            <Clock className="w-9 h-9 text-slate-300 mx-auto" />
            <h3 className="mt-3 text-sm font-semibold text-slate-900">
              هنوز پزشکی در صف پایش ثبت نشده است
            </h3>
            <p className="mt-1.5 text-xs text-slate-500 leading-6">
              نام پزشک یا تخصص مورد نظر را از پذیرش۲۴ جستجو کنید یا لینک صفحه پزشک را وارد کنید تا
              ربات به محض باز شدن نوبت به شما اطلاع دهد.
            </p>
            <div className="mt-5 flex items-center justify-center gap-3">
              <button
                type="button"
                onClick={onGoToSearch}
                className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                جستجو و افزودن پزشک
              </button>
              <button
                type="button"
                onClick={onGoToSimulator}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                آزمایش در شبیه‌ساز تلگرام
              </button>
            </div>
          </div>
        ) : filteredWatches.length === 0 ? (
          <div className="py-10 px-6 text-center text-xs text-slate-500">
            موردی مطابق فیلتر انتخابی پیدا نشد.
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {filteredWatches.map((w) => {
              const isChecking = Boolean(checkingIds[w.id]);
              return (
                <div
                  key={w.id}
                  className="p-4 sm:px-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-slate-50/70 transition-colors"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <h3 className="text-sm font-semibold text-slate-900 truncate">
                        {w.doctorName}
                      </h3>
                      <span className="text-slate-300" aria-hidden="true">
                        ·
                      </span>
                      <span className="text-xs text-slate-600">{w.expertise}</span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                      <span>{w.centerName}</span>
                      <span aria-hidden="true">·</span>
                      <span>{w.centerType === 3 ? 'ویزیت آنلاین' : 'مطب / حضوری'}</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        آخرین بررسی: {formatShamsiDateTime(w.lastCheckedAt)}
                      </span>
                      {w.alertsSent > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-teal-700 tabular-nums">
                            {formatFaNumber(w.alertsSent)} هشدار ارسال‌شده
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 shrink-0">
                    {/* Explicit status with icon + text (never hue-only) */}
                    <div className="min-w-[165px]">
                      {w.status === 'available' ? (
                        <div className="flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                          <CheckCircle2 className="w-4 h-4 shrink-0" />
                          <span className="truncate">
                            {w.lastFreeturnText || 'نوبت باز موجود است'}
                          </span>
                        </div>
                      ) : w.status === 'waiting' ? (
                        <div className="flex items-center gap-1.5 text-xs font-medium text-amber-700">
                          <Clock className="w-4 h-4 shrink-0" />
                          <span>در انتظار باز شدن نوبت</span>
                        </div>
                      ) : w.status === 'paused' ? (
                        <div className="flex items-center gap-1.5 text-xs font-medium text-slate-500">
                          <Pause className="w-4 h-4 shrink-0" />
                          <span>پایش متوقف است</span>
                        </div>
                      ) : (
                        <div
                          className="flex items-center gap-1.5 text-xs font-medium text-red-700"
                          title={w.errorMessage || undefined}
                        >
                          <AlertCircle className="w-4 h-4 shrink-0" />
                          <span>خطا در استعلام</span>
                        </div>
                      )}
                    </div>

                    <select
                      aria-label="فاصله بررسی"
                      value={w.intervalSeconds}
                      onChange={(e) => onChangeInterval(w.id, Number(e.target.value))}
                      className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-700 focus:outline-none focus:border-teal-600 tabular-nums"
                    >
                      <option value={30}>هر ۳۰ ثانیه</option>
                      <option value={60}>هر ۶۰ ثانیه</option>
                      <option value={180}>هر ۳ دقیقه</option>
                      <option value={300}>هر ۵ دقیقه</option>
                    </select>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onCheckWatch(w.id)}
                        disabled={isChecking}
                        title="بررسی لحظه‌ای"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors disabled:opacity-60 whitespace-nowrap shrink-0"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${isChecking ? 'animate-spin' : ''}`} />
                        <span>بررسی</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onToggleWatch(w.id, !w.active)}
                        title={w.active ? 'توقف پایش' : 'ادامه پایش'}
                        className="p-2 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors"
                      >
                        {w.active ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                      </button>

                      {isSafeExternalUrl(w.bookingUrl) && (
                        <a
                          href={w.bookingUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          title="باز کردن صفحه رزرو در پذیرش۲۴"
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
                        >
                          <span>رزرو</span>
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}

                      <button
                        type="button"
                        onClick={() => onDeleteWatch(w.id)}
                        title="حذف از پایش"
                        className="p-2 text-slate-400 hover:text-red-700 hover:bg-red-50 rounded-lg transition-colors"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Alert log section */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-5 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">تاریخچه هشدارهای نوبت</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              گزارش لحظه‌هایی که نوبت جدید یا زودتر توسط ربات شناسایی شده است
            </p>
          </div>
          <Bell className="w-4 h-4 text-slate-400" />
        </div>

        {alerts.length === 0 ? (
          <div className="py-10 px-6 text-center text-xs text-slate-500">
            هنوز هشداری ثبت نشده است. به محض باز شدن یا جلو افتادن نوبت یک پزشک، گزارش آن اینجا و در
            تلگرام ثبت می‌شود.
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {alerts.slice(0, 10).map((alert) => (
              <div
                key={alert.id}
                className="px-6 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
              >
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-semibold text-slate-900">{alert.doctorName}</span>
                  <span className="text-slate-300" aria-hidden="true">
                    ·
                  </span>
                  <span className="text-slate-600">{alert.centerName}</span>
                  <span className="text-slate-300" aria-hidden="true">
                    ·
                  </span>
                  <span className="text-emerald-700 font-medium">{alert.freeturnText}</span>
                </div>

                <div className="flex items-center gap-4 shrink-0 text-slate-500 tabular-nums">
                  <span>
                    {alert.deliveredToTelegram
                      ? 'ارسال‌شده به تلگرام'
                      : 'ثبت‌شده در پنل (بدون گیرنده تلگرام)'}
                  </span>
                  <span>{formatShamsiDateTime(alert.createdAt)}</span>
                  {isSafeExternalUrl(alert.bookingUrl) && (
                    <a
                      href={alert.bookingUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-teal-700 hover:underline font-medium"
                    >
                      لینک رزرو
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
