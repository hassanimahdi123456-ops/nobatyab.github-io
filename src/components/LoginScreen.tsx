import { ArrowRight, KeyRound, LockKeyhole, Phone, RefreshCw, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { UserAccountSummary } from '../types/bot';
import { parseApiJson, resolveApiUrl } from '../utils/api';
import { formatFaNumber } from '../utils/format';

interface LoginScreenProps {
  onLoginSuccess: (token: string, user: UserAccountSummary) => void;
}

export default function LoginScreen({ onLoginSuccess }: LoginScreenProps) {
  const [step, setStep] = useState<'phone' | 'otp'>('phone');
  const [cell, setCell] = useState('');
  const [password, setPassword] = useState('');
  const [terminalId, setTerminalId] = useState('');
  const [hasStaticPassword, setHasStaticPassword] = useState(false);
  const [serverMessage, setServerMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [retryCount, setRetryCount] = useState(1);

  useEffect(() => {
    if (cooldown <= 0) return;
    const id = setInterval(() => {
      setCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(id);
  }, [cooldown]);

  async function handleRequestOtp(e: React.FormEvent) {
    e.preventDefault();
    if (!cell.trim()) return;
    setLoading(true);
    setError(null);

    try {
      const res = await fetch(resolveApiUrl('/api/auth/request-otp'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cell: cell.trim() }),
      });
      const data = await parseApiJson<{
        terminalId?: string;
        hasStaticPassword?: boolean;
        message?: string;
        error?: string;
      }>(res);
      if (!res.ok || !data.terminalId) {
        throw new Error(data.error || 'خطا در ارسال کد تایید پذیرش۲۴');
      }
      setTerminalId(data.terminalId);
      setHasStaticPassword(Boolean(data.hasStaticPassword));
      setServerMessage(data.message || 'کد تایید از طرف پذیرش۲۴ ارسال شد.');
      setRetryCount(1);
      setCooldown(60);
      setPassword('');
      setStep('otp');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ارتباط با سرور');
    } finally {
      setLoading(false);
    }
  }

  async function handleResendOtp() {
    if (cooldown > 0 || loading) return;
    setLoading(true);
    setError(null);
    const nextRetry = retryCount + 1;

    try {
      const res = await fetch(resolveApiUrl('/api/auth/request-otp'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cell: cell.trim(),
          terminalId,
          retryCount: nextRetry,
        }),
      });
      const data = await parseApiJson<{
        terminalId?: string;
        hasStaticPassword?: boolean;
        message?: string;
        error?: string;
      }>(res);
      if (!res.ok) {
        throw new Error(data.error || 'ارسال مجدد کد ناموفق بود.');
      }
      if (data.terminalId) setTerminalId(data.terminalId);
      setRetryCount(nextRetry);
      setServerMessage(data.message || 'کد تایید مجدداً ارسال شد.');
      setCooldown(60);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ارسال مجدد کد');
    } finally {
      setLoading(false);
    }
  }

  async function handleVerifyOtp(e: React.FormEvent) {
    e.preventDefault();
    if (!password.trim()) return;
    setLoading(true);
    setError(null);

    try {
      const res = await fetch(resolveApiUrl('/api/auth/verify-otp'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cell: cell.trim(),
          password: password.trim(),
          terminalId,
        }),
      });
      const data = await parseApiJson<{
        token?: string;
        user?: UserAccountSummary;
        error?: string;
      }>(res);
      if (!res.ok || !data.token || !data.user) {
        throw new Error(data.error || 'کد تایید یا رمز عبور نادرست است.');
      }
      onLoginSuccess(data.token, data.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در تایید ورود');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 space-y-6">
        <div className="space-y-2">
          <div className="w-10 h-10 rounded-xl bg-teal-50 border border-teal-100 flex items-center justify-center text-teal-700">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <h1 className="text-lg font-bold text-slate-900">
            ورود امن به نوبت‌یاب پذیرش۲۴
          </h1>
          <p className="text-xs text-slate-600 leading-6">
            برای حفظ حریم خصوصی بیماران و اتصال شخصی، با شماره موبایل خودتان هم‌زمان به حساب
            پذیرش۲۴ و پنل ربات وارد شوید.
          </p>
        </div>

        {step === 'phone' ? (
          <form onSubmit={handleRequestOtp} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="login-cell" className="block text-xs font-medium text-slate-700">
                شماره موبایل
              </label>
              <div className="relative">
                <Phone className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="login-cell"
                  type="tel"
                  dir="ltr"
                  autoComplete="tel"
                  value={cell}
                  onChange={(e) => setCell(e.target.value)}
                  placeholder="09123456789"
                  className="w-full pr-9 pl-3 py-2.5 text-sm font-mono-tabular bg-slate-50 border border-slate-200 rounded-lg text-slate-900 text-left focus:outline-none focus:border-teal-600 focus:bg-white transition-colors"
                />
              </div>
            </div>

            {error && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800 leading-5">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading || !cell.trim()}
              className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors disabled:opacity-60"
            >
              {loading ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>در حال ارسال کد به پذیرش۲۴...</span>
                </>
              ) : (
                <span>دریافت کد تایید پیامکی</span>
              )}
            </button>
          </form>
        ) : (
          <form onSubmit={handleVerifyOtp} className="space-y-4">
            {serverMessage && (
              <div className="p-3 bg-teal-50 border border-teal-200 rounded-lg text-xs text-teal-900 leading-5">
                {serverMessage}
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="login-otp" className="block text-xs font-medium text-slate-700">
                {hasStaticPassword ? 'رمز عبور یا کد تایید پیامکی' : 'کد تایید ۴ رقمی پیامک‌شده'}
              </label>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="login-otp"
                  type={hasStaticPassword ? 'password' : 'text'}
                  inputMode={hasStaticPassword ? 'text' : 'numeric'}
                  dir="ltr"
                  autoFocus
                  autoComplete="one-time-code"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={hasStaticPassword ? 'رمز عبور یا کد ۴ رقمی' : '----'}
                  className="w-full pr-9 pl-3 py-2.5 text-sm font-mono-tabular tracking-widest bg-slate-50 border border-slate-200 rounded-lg text-slate-900 text-center focus:outline-none focus:border-teal-600 focus:bg-white transition-colors"
                />
              </div>
            </div>

            {error && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800 leading-5">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading || !password.trim()}
              className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors disabled:opacity-60"
            >
              {loading ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>در حال تایید و اتصال...</span>
                </>
              ) : (
                <>
                  <LockKeyhole className="w-4 h-4" />
                  <span>تایید و ورود به حساب</span>
                </>
              )}
            </button>

            <div className="pt-2 flex items-center justify-between gap-2 text-xs">
              <button
                type="button"
                onClick={() => {
                  setStep('phone');
                  setError(null);
                  setPassword('');
                }}
                className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900"
              >
                <ArrowRight className="w-3.5 h-3.5" />
                <span>تغییر شماره موبایل</span>
              </button>

              <button
                type="button"
                disabled={cooldown > 0 || loading}
                onClick={() => void handleResendOtp()}
                className="text-teal-700 hover:text-teal-900 disabled:text-slate-400 tabular-nums"
              >
                {cooldown > 0
                  ? `ارسال مجدد (${formatFaNumber(cooldown)} ثانیه)`
                  : 'ارسال مجدد کد پیامکی'}
              </button>
            </div>
          </form>
        )}

        <div className="pt-4 border-t border-slate-100 text-xs text-slate-500 leading-6">
          در تلگرام نیز هر کاربر با دستور{' '}
          <code dir="ltr" className="font-mono-tabular text-slate-700 bg-slate-100 px-1.5 py-0.5 rounded">
            /login
          </code>{' '}
          یا{' '}
          <code dir="ltr" className="font-mono-tabular text-slate-700 bg-slate-100 px-1.5 py-0.5 rounded">
            /start
          </code>{' '}
          فقط به اطلاعات و نوبت‌های شماره موبایل خود دسترسی دارد.
        </div>
      </div>
    </div>
  );
}
