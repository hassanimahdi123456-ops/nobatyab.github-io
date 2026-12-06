export function formatShamsiDateTime(isoOrUnix: string | number | null | undefined): string {
  if (!isoOrUnix) return '—';
  const date =
    typeof isoOrUnix === 'number' ? new Date(isoOrUnix * 1000) : new Date(isoOrUnix);
  if (Number.isNaN(date.getTime())) return '—';
  try {
    return new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(date);
  } catch {
    return date.toLocaleString('fa-IR');
  }
}

export function formatFaNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '۰';
  return new Intl.NumberFormat('fa-IR').format(value);
}

export function formatToman(value: number | null | undefined): string {
  if (!value || !Number.isFinite(value)) return 'نامشخص';
  return `${new Intl.NumberFormat('fa-IR').format(value)} تومان`;
}

export function isSafeExternalUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}
