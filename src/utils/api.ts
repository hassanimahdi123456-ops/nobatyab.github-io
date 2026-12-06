export function getApiBaseUrl(): string {
  const raw = (import.meta.env.VITE_API_BASE_URL as string | undefined) || '';
  return raw.trim().replace(/\/+$/, '');
}

export function resolveApiUrl(path: string): string {
  if (!path.startsWith('/')) return path;
  const base = getApiBaseUrl();
  return base ? `${base}${path}` : path;
}

const MISSING_BACKEND_MESSAGE =
  'سرور بک‌اند روی این آدرس فعال نیست. در نتلیفای فقط بخش ظاهری (Static) اجرا شده و سرور Node.js بالا نیست؛ برای استفاده کامل باید بک‌اند برنامه (server.ts) را روی یک هاست Node.js (مانند Render، Railway یا سرور شخصی) اجرا کنید و آدرس آن را در متغیر VITE_API_BASE_URL نتلیفای قرار دهید.';

export async function parseApiJson<T>(res: Response): Promise<T> {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const rawText = await res.text();
  const trimmed = rawText.trim();

  if (
    contentType.includes('text/html') ||
    trimmed.startsWith('<!DOCTYPE') ||
    trimmed.startsWith('<html') ||
    trimmed.startsWith('<')
  ) {
    throw new Error(MISSING_BACKEND_MESSAGE);
  }

  if (!trimmed) {
    return {} as T;
  }

  try {
    return JSON.parse(trimmed) as T;
  } catch {
    throw new Error(MISSING_BACKEND_MESSAGE);
  }
}
