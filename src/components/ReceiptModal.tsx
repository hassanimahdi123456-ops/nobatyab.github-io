import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Printer,
  Send,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { AutoBookingOrder } from '../types/bot';
import { parseApiJson } from '../utils/api';
import { formatShamsiDateTime, isSafeExternalUrl } from '../utils/format';

interface ReceiptModalProps {
  order: AutoBookingOrder | null;
  apiFetch: (input: string, init?: RequestInit) => Promise<Response>;
  onClose: () => void;
}

function buildReceiptPlainText(order: AutoBookingOrder): string {
  const receiptNumber = order.receiptNumber || `P24-${order.id.toUpperCase()}`;
  const issuedAt = formatShamsiDateTime(order.bookedAt || order.lastAttemptAt);
  const bookingTypeLabel =
    order.bookingType === 'online' ? 'نوبت اینترنتی (ویزیت آنلاین)' : 'مراجعه حضوری';
  const lines = [
    'رسید رسمی ثبت نوبت پذیرش۲۴',
    '──────────────────────────────',
    `شماره رسید: ${receiptNumber}`,
    'وضعیت: ثبت قطعی نوبت',
    `نوع نوبت: ${bookingTypeLabel}`,
    `بیمار: ${order.patientFullName}`,
    `کد ملی بیمار: ${order.patientNationalCodeMasked}`,
    `موبایل بیمار: ${order.patientCellMasked}`,
    `پزشک: ${order.doctorName} (${order.expertise})`,
    `مرکز درمانی: ${order.centerName}`,
  ];
  if (order.centerAddress) {
    lines.push(`نشانی مرکز: ${order.centerAddress}`);
  }
  if (order.centerPhone) {
    lines.push(`تلفن مرکز: ${order.centerPhone}`);
  }
  lines.push(
    `زمان نوبت: ${order.bookedSlotText || 'ثبت شده'}`,
    `کد رهگیری پذیرش۲۴: ${order.trackingCode || 'ثبت شد'}`,
    `تاریخ صدور رسید: ${issuedAt}`,
    '──────────────────────────────',
    `لینک پیگیری در پذیرش۲۴: ${order.bookingUrl}`
  );
  return lines.join('\n');
}

export default function ReceiptModal({ order, apiFetch, onClose }: ReceiptModalProps) {
  const [copied, setCopied] = useState(false);
  const [sendingTelegram, setSendingTelegram] = useState(false);
  const [telegramFeedback, setTelegramFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    if (!order) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [order, onClose]);

  if (!order) return null;

  const receiptNumber = order.receiptNumber || `P24-${order.id.toUpperCase()}`;
  const issuedAtText = formatShamsiDateTime(order.bookedAt || order.lastAttemptAt);

  async function handleCopy() {
    if (!order) return;
    try {
      await navigator.clipboard.writeText(buildReceiptPlainText(order));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setTelegramFeedback({
        type: 'error',
        text: 'دسترسی به کلیپ‌بورد در این مرورگر مجاز نبود.',
      });
    }
  }

  function handleDownload() {
    if (!order) return;
    const content = '\uFEFF' + buildReceiptPlainText(order);
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `receipt-${receiptNumber}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function handlePrint() {
    window.print();
  }

  async function handleSendTelegram() {
    if (!order) return;
    setSendingTelegram(true);
    setTelegramFeedback(null);
    try {
      const res = await apiFetch(`/api/booking-orders/${encodeURIComponent(order.id)}/receipt`, {
        method: 'POST',
      });
      const data = await parseApiJson<{ message?: string; error?: string }>(res);
      if (!res.ok) {
        throw new Error(data.error || 'خطا در ارسال رسید به تلگرام');
      }
      setTelegramFeedback({
        type: 'success',
        text: data.message || 'رسید ثبت نوبت به تلگرام شما ارسال شد.',
      });
    } catch (err) {
      setTelegramFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'خطا در ارسال رسید به تلگرام',
      });
    } finally {
      setSendingTelegram(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="receipt-modal-title"
      onClick={onClose}
    >
      <div
        className="receipt-print-area max-w-lg w-full bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Header */}
        <div className="bg-teal-700 text-white px-6 py-5 flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-white/15 flex items-center justify-center shrink-0 mt-0.5">
              <CheckCircle2 className="w-5 h-5 text-white" />
            </div>
            <div>
              <h2 id="receipt-modal-title" className="text-base font-semibold">
                رسید رسمی ثبت نوبت پذیرش۲۴
              </h2>
              <p className="mt-1 text-xs text-teal-100 tabular-nums">
                شماره رسید:{' '}
                <span dir="ltr" className="font-mono-tabular font-semibold text-white">
                  {receiptNumber}
                </span>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="بستن رسید"
            className="receipt-no-print p-1.5 rounded-lg text-teal-100 hover:text-white hover:bg-white/15 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tracking Code Highlight */}
        <div className="px-6 py-4 bg-emerald-50/70 border-b border-emerald-100 flex items-center justify-between gap-4">
          <div>
            <p className="text-xs text-emerald-800 font-medium">کد رهگیری پذیرش۲۴</p>
            <p className="mt-0.5 text-lg font-bold font-mono-tabular text-emerald-950 tracking-wide">
              {order.trackingCode || 'ثبت شد'}
            </p>
          </div>
          <div className="text-left">
            <p className="text-xs text-slate-500">وضعیت ثبت</p>
            <p className="mt-0.5 text-xs font-semibold text-emerald-700">ثبت قطعی انجام شد</p>
          </div>
        </div>

        {/* Structured Details */}
        <div className="p-6 space-y-5 text-xs">
          {/* Patient Block */}
          <div className="space-y-2">
            <h3 className="font-semibold text-slate-500">اطلاعات بیمار</h3>
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <span className="text-slate-500 block">نام و نام خانوادگی</span>
                <span className="mt-0.5 font-semibold text-slate-900 block">
                  {order.patientFullName}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <span className="text-slate-500 block">کد ملی</span>
                  <span dir="ltr" className="mt-0.5 font-mono-tabular text-slate-900 block text-right">
                    {order.patientNationalCodeMasked}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">موبایل</span>
                  <span dir="ltr" className="mt-0.5 font-mono-tabular text-slate-900 block text-right">
                    {order.patientCellMasked}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Doctor & Center Block */}
          <div className="space-y-2">
            <h3 className="font-semibold text-slate-500">پزشک و مرکز درمانی</h3>
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-2.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-sm font-semibold text-slate-900">{order.doctorName}</span>
                <span className="text-slate-600">{order.expertise}</span>
              </div>
              <div className="pt-2 border-t border-slate-200/80 space-y-1.5">
                <div>
                  <span className="text-slate-500">نوع نوبت: </span>
                  <span className="font-medium text-teal-800">
                    {order.bookingType === 'online'
                      ? 'نوبت اینترنتی (ویزیت آنلاین)'
                      : 'مراجعه حضوری'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500">مرکز درمانی: </span>
                  <span className="font-medium text-slate-900">{order.centerName}</span>
                </div>
                {order.centerAddress && (
                  <div>
                    <span className="text-slate-500">نشانی: </span>
                    <span className="text-slate-700 leading-5">{order.centerAddress}</span>
                  </div>
                )}
                {order.centerPhone && (
                  <div>
                    <span className="text-slate-500">تلفن مرکز: </span>
                    <span dir="ltr" className="font-mono-tabular text-slate-800">
                      {order.centerPhone}
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Slot & Issued Timestamp */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <span className="text-slate-500 block">زمان نوبت ثبت‌شده</span>
              <span className="mt-0.5 font-semibold text-teal-800 block">
                {order.bookedSlotText || 'ثبت شده'}
              </span>
            </div>
            <div>
              <span className="text-slate-500 block">تاریخ و ساعت صدور رسید</span>
              <span className="mt-0.5 font-medium text-slate-900 tabular-nums block">
                {issuedAtText}
              </span>
            </div>
          </div>

          {telegramFeedback && (
            <div
              className={`receipt-no-print p-3 rounded-lg border text-xs ${
                telegramFeedback.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-red-50 border-red-200 text-red-800'
              }`}
            >
              {telegramFeedback.text}
            </div>
          )}
        </div>

        {/* Actions Footer */}
        <div className="receipt-no-print px-6 py-4 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                  <span>کپی شد</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>کپی متن رسید</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleDownload}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>دانلود فایل رسید</span>
            </button>

            <button
              type="button"
              onClick={handlePrint}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>چاپ / PDF</span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleSendTelegram()}
              disabled={sendingTelegram}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{sendingTelegram ? 'در حال ارسال...' : 'ارسال به تلگرام'}</span>
            </button>

            {isSafeExternalUrl(order.bookingUrl) && (
              <a
                href={order.bookingUrl}
                target="_blank"
                rel="noopener noreferrer"
                title="مشاهده نوبت در سایت پذیرش۲۴"
                className="p-2 text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-lg transition-colors"
              >
                <ExternalLink className="w-4 h-4" />
              </a>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
