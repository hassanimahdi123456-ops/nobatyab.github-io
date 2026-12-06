import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import {
  addOrUpdateWatch,
  checkSingleWatch,
  createAutoBookingOrder,
  createOrUpdatePatient,
  createWebSessionForUser,
  disableTelegramWebhookAndStartPolling,
  enableTelegramWebhook,
  ensureTelegramConnectionAlive,
  executeBookingOrder,
  getBotStatus,
  handleBotCommandOrCallback,
  processTelegramUpdate,
  refreshTelegramWebhookInfo,
  resolveWebSessionUser,
  revokeWebSession,
  runMonitorCycle,
  sendOrderReceiptToTelegram,
  startMonitorLoop,
  startTelegramPolling,
  stopMonitorLoop,
  stopTelegramPolling,
  upsertUserAfterPazireshLogin,
  verifyTelegramWebhookSecret,
} from './server/botEngine.ts';
import { getNodeStandaloneBotCode, getPythonStandaloneBotCode } from './server/codeTemplates.ts';
import {
  extractDoctorSlug,
  fetchDoctorFullProfile,
  requestPazireshOtp,
  searchPazireshDoctors,
  verifyPazireshLogin,
} from './server/paziresh.ts';
import {
  loadState,
  saveState,
  toPublicPatient,
  toPublicUser,
  type StoredUserAccount,
} from './server/store.ts';

const PORT = 3000;

interface AuthenticatedRequest extends Request {
  authUser?: StoredUserAccount;
  authToken?: string;
}

function extractBearerToken(req: Request): string {
  const authHeader = req.headers.authorization;
  if (!authHeader || typeof authHeader !== 'string') return '';
  if (!authHeader.startsWith('Bearer ')) return '';
  return authHeader.slice('Bearer '.length).trim();
}

function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  const user = resolveWebSessionUser(token);
  if (!user) {
    res.status(401).json({ error: 'برای ادامه لطفاً با شماره موبایل خود وارد شوید.' });
    return;
  }
  req.authUser = user;
  req.authToken = token;
  next();
}

function buildUserStatePayload(user: StoredUserAccount) {
  const state = loadState();
  return {
    user: toPublicUser(user),
    status: getBotStatus(user),
    watches: state.watches.filter((w) => w.ownerUserId === user.id),
    alerts: state.alerts.filter((a) => a.ownerUserId === user.id),
    patients: state.patients.filter((p) => p.ownerUserId === user.id).map(toPublicPatient),
    bookingOrders: state.bookingOrders.filter((o) => o.ownerUserId === user.id),
  };
}

async function createApp() {
  const app = express();
  app.use('/api', (req, res, next) => {
    const allowedOrigin = (process.env.CORS_ORIGIN || '*').trim() || '*';
    res.header('Access-Control-Allow-Origin', allowedOrigin);
    res.header('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });
  app.use(express.json({ limit: '128kb' }));

  // Auth endpoints (Paziresh24 SMS OTP -> per-user session for both Paziresh24 & Web/Bot)
  app.post('/api/auth/request-otp', async (req, res) => {
    const body = req.body as Record<string, unknown>;
    const cell = typeof body?.cell === 'string' ? body.cell.trim() : '';
    const terminalId =
      typeof body?.terminalId === 'string' && body.terminalId.trim().length <= 128
        ? body.terminalId.trim()
        : undefined;
    const retryCount =
      typeof body?.retryCount === 'number' && Number.isFinite(body.retryCount)
        ? Math.max(1, Math.min(5, Math.floor(body.retryCount)))
        : undefined;

    if (!cell) {
      res.status(400).json({ error: 'لطفاً شماره موبایل خود را وارد کنید.' });
      return;
    }

    try {
      const otpResult = await requestPazireshOtp({ cell, terminalId, retryCount });
      res.json(otpResult);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'خطا در ارسال کد تایید پذیرش۲۴',
      });
    }
  });

  app.post('/api/auth/verify-otp', async (req, res) => {
    const body = req.body as Record<string, unknown>;
    const cell = typeof body?.cell === 'string' ? body.cell.trim() : '';
    const password = typeof body?.password === 'string' ? body.password.trim() : '';
    const terminalId =
      typeof body?.terminalId === 'string' ? body.terminalId.trim() : '';

    if (!cell || !password || !terminalId) {
      res.status(400).json({ error: 'شماره موبایل، کد تایید و شناسه ترمینال الزامی است.' });
      return;
    }

    try {
      const loginResult = await verifyPazireshLogin({ cell, password, terminalId });
      const user = upsertUserAfterPazireshLogin({ cell, loginResult });
      const token = createWebSessionForUser(user.id);
      res.json({
        token,
        user: toPublicUser(user),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'کد تایید نادرست است.',
      });
    }
  });

  app.get('/api/auth/session', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ user: toPublicUser(req.authUser!) });
  });

  app.post('/api/auth/logout', (req, res) => {
    const token = extractBearerToken(req);
    if (token) {
      revokeWebSession(token);
    }
    res.json({ loggedOut: true });
  });

  app.get('/api/state', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json(buildUserStatePayload(req.authUser!));
  });

  app.get('/api/paziresh/search', requireAuth, async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const city = typeof req.query.city === 'string' ? req.query.city.trim() : '';
    const turnTypeRaw = typeof req.query.turnType === 'string' ? req.query.turnType : 'all';
    const turnType =
      turnTypeRaw === 'consult' || turnTypeRaw === 'presence' ? turnTypeRaw : 'all';

    if (!q || q.length > 100) {
      res.status(400).json({ error: 'عبارت جستجو نامعتبر است.' });
      return;
    }

    try {
      const doctors = await searchPazireshDoctors(q, { city, turnType });
      res.json({ doctors });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'خطا در دریافت اطلاعات از پذیرش۲۴',
      });
    }
  });

  app.get('/api/paziresh/profile', requireAuth, async (req, res) => {
    const target = typeof req.query.target === 'string' ? req.query.target.trim() : '';
    const slug = extractDoctorSlug(target);
    if (!slug) {
      res.status(400).json({ error: 'آدرس یا اسلاگ صفحه پزشک پذیرش۲۴ معتبر نیست.' });
      return;
    }

    try {
      const doctor = await fetchDoctorFullProfile(slug);
      res.json({ doctor });
    } catch (err) {
      res.status(404).json({
        error: err instanceof Error ? err.message : 'پزشک یافت نشد.',
      });
    }
  });

  app.post('/api/patients', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.authUser!;
    const body = req.body as Record<string, unknown>;
    try {
      const patient = createOrUpdatePatient({
        ownerUserId: user.id,
        firstName: typeof body?.firstName === 'string' ? body.firstName : '',
        lastName: typeof body?.lastName === 'string' ? body.lastName : '',
        nationalCode: typeof body?.nationalCode === 'string' ? body.nationalCode : '',
        cell: typeof body?.cell === 'string' ? body.cell : '',
        gender: body?.gender === 'female' ? 'female' : 'male',
        isForeigner: Boolean(body?.isForeigner),
      });
      res.status(201).json({ patient: toPublicPatient(patient) });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'اطلاعات بیمار معتبر نیست.',
      });
    }
  });

  app.delete('/api/patients/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.authUser!;
    const patientId = req.params.id;
    const state = loadState();
    const prevLen = state.patients.length;
    state.patients = state.patients.filter(
      (p) => !(p.id === patientId && p.ownerUserId === user.id)
    );
    if (state.patients.length === prevLen) {
      res.status(404).json({ error: 'پرونده بیمار یافت نشد.' });
      return;
    }
    saveState(state);
    res.json({ deleted: true });
  });

  app.post('/api/booking-orders', requireAuth, async (req: AuthenticatedRequest, res) => {
    const user = req.authUser!;
    const body = req.body as Record<string, unknown>;
    const slugInput = typeof body?.slug === 'string' ? body.slug.trim() : '';
    const centerId = typeof body?.centerId === 'string' ? body.centerId.trim() : 'default';
    const patientId = typeof body?.patientId === 'string' ? body.patientId.trim() : '';
    const autoExecute = body?.autoExecute !== false;

    const slug = extractDoctorSlug(slugInput);
    if (!slug) {
      res.status(400).json({ error: 'شناسه پزشک معتبر نیست.' });
      return;
    }

    try {
      const state = loadState();
      let patient = patientId
        ? state.patients.find((p) => p.id === patientId && p.ownerUserId === user.id)
        : undefined;

      if (!patient && body?.patient && typeof body.patient === 'object') {
        const pObj = body.patient as Record<string, unknown>;
        patient = createOrUpdatePatient({
          ownerUserId: user.id,
          firstName: typeof pObj.firstName === 'string' ? pObj.firstName : '',
          lastName: typeof pObj.lastName === 'string' ? pObj.lastName : '',
          nationalCode: typeof pObj.nationalCode === 'string' ? pObj.nationalCode : '',
          cell: typeof pObj.cell === 'string' ? pObj.cell : '',
          gender: pObj.gender === 'female' ? 'female' : 'male',
          isForeigner: Boolean(pObj.isForeigner),
        });
      }

      if (!patient) {
        res.status(400).json({ error: 'لطفاً ابتدا اطلاعات بیمار را انتخاب یا ثبت کنید.' });
        return;
      }

      const doctor = await fetchDoctorFullProfile(slug);
      const order = createAutoBookingOrder({
        ownerUserId: user.id,
        patient,
        doctor,
        centerId,
        autoExecute,
        chatId: user.telegramChatIds[0] || `sim:${user.id}`,
      });

      const executed = await executeBookingOrder(order.id);
      res.status(201).json({
        order: executed || order,
        patient: toPublicPatient(patient),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'خطا در ثبت سفارش رزرو خودکار.',
      });
    }
  });

  app.post(
    '/api/booking-orders/:id/execute',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      const user = req.authUser!;
      const orderId = req.params.id;
      const state = loadState();
      const target = state.bookingOrders.find(
        (o) => o.id === orderId && o.ownerUserId === user.id
      );
      if (!target) {
        res.status(404).json({ error: 'سفارش رزرو یافت نشد.' });
        return;
      }
      const updated = await executeBookingOrder(target.id);
      if (!updated) {
        res.status(404).json({ error: 'سفارش رزرو یافت نشد.' });
        return;
      }
      res.json({ order: updated });
    }
  );

  app.post(
    '/api/booking-orders/:id/receipt',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      const user = req.authUser!;
      const orderId = req.params.id;
      const state = loadState();
      const target = state.bookingOrders.find(
        (o) => o.id === orderId && o.ownerUserId === user.id
      );
      if (!target) {
        res.status(404).json({ error: 'سفارش رزرو یافت نشد.' });
        return;
      }
      try {
        const result = await sendOrderReceiptToTelegram(target.id, user.id);
        res.json({ ok: true, ...result });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'خطا در ارسال رسید به تلگرام',
        });
      }
    }
  );

  app.patch('/api/booking-orders/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.authUser!;
    const orderId = req.params.id;
    const body = req.body as Record<string, unknown>;
    const state = loadState();
    const order = state.bookingOrders.find(
      (o) => o.id === orderId && o.ownerUserId === user.id
    );
    if (!order) {
      res.status(404).json({ error: 'سفارش رزرو یافت نشد.' });
      return;
    }
    if (typeof body?.autoExecute === 'boolean') {
      order.autoExecute = body.autoExecute;
      if (order.status !== 'booked') {
        order.status = order.autoExecute ? 'queued' : 'paused';
      }
    }
    saveState(state);
    res.json({ order });
  });

  app.delete('/api/booking-orders/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.authUser!;
    const orderId = req.params.id;
    const state = loadState();
    const prevLen = state.bookingOrders.length;
    state.bookingOrders = state.bookingOrders.filter(
      (o) => !(o.id === orderId && o.ownerUserId === user.id)
    );
    if (state.bookingOrders.length === prevLen) {
      res.status(404).json({ error: 'سفارش رزرو یافت نشد.' });
      return;
    }
    saveState(state);
    res.json({ deleted: true });
  });

  app.post('/api/watches', requireAuth, async (req: AuthenticatedRequest, res) => {
    const user = req.authUser!;
    const body = req.body as Record<string, unknown>;
    const slugInput = typeof body?.slug === 'string' ? body.slug.trim() : '';
    const centerId = typeof body?.centerId === 'string' ? body.centerId.trim() : 'default';
    const intervalRaw = Number(body?.intervalSeconds);
    const intervalSeconds =
      Number.isFinite(intervalRaw) && intervalRaw >= 15 && intervalRaw <= 3600
        ? Math.round(intervalRaw)
        : 60;

    const slug = extractDoctorSlug(slugInput);
    if (!slug) {
      res.status(400).json({ error: 'شناسه پزشک معتبر نیست.' });
      return;
    }

    try {
      const doctor = await fetchDoctorFullProfile(slug);
      const { watch, created } = addOrUpdateWatch({
        ownerUserId: user.id,
        doctor,
        centerId,
        intervalSeconds,
        chatId: user.telegramChatIds[0] || `sim:${user.id}`,
      });
      res.status(created ? 201 : 200).json({ watch, created });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'افزودن پزشک به پایش ناموفق بود.',
      });
    }
  });

  app.post('/api/watches/:id/check', requireAuth, async (req: AuthenticatedRequest, res) => {
    const user = req.authUser!;
    const watchId = req.params.id;
    const state = loadState();
    const target = state.watches.find((w) => w.id === watchId && w.ownerUserId === user.id);
    if (!target) {
      res.status(404).json({ error: 'مورد پایش یافت نشد.' });
      return;
    }
    const updated = await checkSingleWatch(target.id);
    if (!updated) {
      res.status(404).json({ error: 'مورد پایش یافت نشد.' });
      return;
    }
    res.json({ watch: updated });
  });

  app.patch('/api/watches/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.authUser!;
    const watchId = req.params.id;
    const body = req.body as Record<string, unknown>;
    const state = loadState();
    const watch = state.watches.find((w) => w.id === watchId && w.ownerUserId === user.id);
    if (!watch) {
      res.status(404).json({ error: 'مورد پایش یافت نشد.' });
      return;
    }

    if (typeof body?.active === 'boolean') {
      watch.active = body.active;
      watch.status = watch.active
        ? watch.lastFreeturn || watch.lastFreeturnText
          ? 'available'
          : 'waiting'
        : 'paused';
    }

    if (body?.intervalSeconds !== undefined) {
      const nextInt = Number(body.intervalSeconds);
      if (Number.isFinite(nextInt) && nextInt >= 15 && nextInt <= 3600) {
        watch.intervalSeconds = Math.round(nextInt);
      }
    }

    saveState(state);
    res.json({ watch });
  });

  app.delete('/api/watches/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.authUser!;
    const watchId = req.params.id;
    const state = loadState();
    const prevLen = state.watches.length;
    state.watches = state.watches.filter(
      (w) => !(w.id === watchId && w.ownerUserId === user.id)
    );
    if (state.watches.length === prevLen) {
      res.status(404).json({ error: 'مورد پایش یافت نشد.' });
      return;
    }
    saveState(state);
    res.json({ deleted: true });
  });

  app.post('/api/monitor/run', requireAuth, async (req: AuthenticatedRequest, res) => {
    const user = req.authUser!;
    await runMonitorCycle(true, user.id);
    res.json(buildUserStatePayload(user));
  });

  app.post('/api/monitor/toggle', requireAuth, (req: AuthenticatedRequest, res) => {
    const body = req.body as Record<string, unknown>;
    const enable = Boolean(body?.enable);
    if (enable) {
      startMonitorLoop();
    } else {
      stopMonitorLoop();
    }
    res.json({ status: getBotStatus(req.authUser!) });
  });

  app.get('/api/health', (_req, res) => {
    const summary = getBotStatus();
    res.json({
      ok: true,
      botMode: summary.botMode,
      monitorRunning: summary.monitorRunning,
      uptimeSeconds: summary.uptimeSeconds,
    });
  });

  const handleCronTick = async (_req: Request, res: Response) => {
    await ensureTelegramConnectionAlive();
    await runMonitorCycle(false);
    const summary = getBotStatus();
    res.json({
      ok: true,
      botMode: summary.botMode,
      monitorRunning: summary.monitorRunning,
      uptimeSeconds: summary.uptimeSeconds,
    });
  };

  app.get('/api/cron/tick', handleCronTick);
  app.post('/api/cron/tick', handleCronTick);

  app.post('/api/telegram/webhook', (req, res) => {
    const secretHeader = req.header('x-telegram-bot-api-secret-token');
    if (!verifyTelegramWebhookSecret(secretHeader)) {
      res.status(403).json({ ok: false });
      return;
    }

    const body = req.body as {
      update_id?: number;
      message?: { chat?: { id?: number }; text?: string };
      callback_query?: { id: string; data?: string; message?: { chat?: { id?: number } } };
    };
    if (!body || typeof body.update_id !== 'number') {
      res.status(400).json({ ok: false });
      return;
    }

    res.status(200).json({ ok: true });
    void processTelegramUpdate({
      update_id: body.update_id,
      message: body.message,
      callback_query: body.callback_query,
    }).catch(() => {
      // Avoid unhandled rejection after 200 ACK
    });
  });

  app.post('/api/polling/toggle', requireAuth, async (req: AuthenticatedRequest, res) => {
    const body = req.body as Record<string, unknown>;
    const enable = Boolean(body?.enable);
    if (enable) {
      await startTelegramPolling(true);
    } else {
      stopTelegramPolling(true);
    }
    res.json({ status: getBotStatus(req.authUser!) });
  });

  app.post(
    '/api/telegram/webhook/setup',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      const body = req.body as Record<string, unknown>;
      const baseUrl = typeof body?.baseUrl === 'string' ? body.baseUrl.trim() : '';
      try {
        await enableTelegramWebhook(baseUrl);
        res.json({ status: getBotStatus(req.authUser!) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'خطا در فعال‌سازی Webhook تلگرام',
        });
      }
    }
  );

  app.post(
    '/api/telegram/webhook/disable',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        await disableTelegramWebhookAndStartPolling();
        res.json({ status: getBotStatus(req.authUser!) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'خطا در بازگشت به حالت Polling',
        });
      }
    }
  );

  app.post(
    '/api/telegram/webhook/refresh',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      await refreshTelegramWebhookInfo();
      res.json({ status: getBotStatus(req.authUser!) });
    }
  );

  app.post('/api/bot/simulate', requireAuth, async (req: AuthenticatedRequest, res) => {
    const user = req.authUser!;
    const body = req.body as Record<string, unknown>;
    const text = typeof body?.text === 'string' ? body.text.slice(0, 300) : undefined;
    const callbackData =
      typeof body?.callbackData === 'string' ? body.callbackData.slice(0, 100) : undefined;

    if (!text && !callbackData) {
      res.status(400).json({ error: 'پیام یا دکمه انتخابی ارسال نشده است.' });
      return;
    }

    try {
      const reply = await handleBotCommandOrCallback({
        chatId: `sim:${user.id}`,
        text,
        callbackData,
        authenticatedUserId: user.id,
      });
      res.json({ reply });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'خطا در پردازش دستور ربات',
      });
    }
  });

  app.get('/api/templates', requireAuth, (_req, res) => {
    res.json({
      nodeCode: getNodeStandaloneBotCode(),
      pythonCode: getPythonStandaloneBotCode(),
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.resolve(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    startMonitorLoop();
    void startTelegramPolling();
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

void createApp();
