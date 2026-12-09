require('dotenv').config();

const express = require('express');
const path = require('path');
const { randomBytes, createHmac, timingSafeEqual, scrypt: scryptCallback } = require('crypto');
const { promisify } = require('util');
const {
  connectDatabase,
  User,
  DashboardDetail,
  Appointment,
  defaultUsers,
  defaultDashboard,
} = require('./db');

const app = express();
const PORT = process.env.PORT || 5000;
const SESSION_COOKIE = 'air_mechanic_session';
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;
const scrypt = promisify(scryptCallback);
const eventClients = new Set();
const sessionSecret = process.env.SESSION_SECRET || randomBytes(32).toString('hex');
const production = process.env.NODE_ENV === 'production';
if (production && !process.env.SESSION_SECRET) {
  throw new Error('SESSION_SECRET must be configured in production.');
}
if (!process.env.SESSION_SECRET) {
  console.warn('SESSION_SECRET is unset; sessions will expire when this server restarts.');
}

let mongoConnected = false;
const fallbackUsers = defaultUsers.map((user, index) => ({ ...user, id: `seed-${index + 1}` }));
const demoCredentials = {
  'john@example.com': 'UserPass123!',
  'jane@example.com': 'UserPass123!',
  'michael@example.com': 'PartnerPass123!',
};
let fallbackDashboard = { ...defaultDashboard, lastUpdated: new Date() };
const fallbackAppointments = [];

async function hydrateFallbackUsers() {
  for (const user of fallbackUsers) {
    const email = user.email.toLowerCase();
    const demoPassword = demoCredentials[email];
    if (demoPassword && !user.passwordHash) {
      user.passwordHash = await hashPassword(demoPassword);
    }
  }
}

app.disable('x-powered-by');
app.use(express.json({ limit: '32kb' }));
app.use((req, res, next) => {
  const firstSegment = req.path.split('/').filter(Boolean)[0]?.toLowerCase();
  if (['node_modules', '.git', 'server.js', 'db.js', 'seed.js', 'package.json', 'package-lock.json'].includes(firstSegment)
      || firstSegment?.startsWith('.env')) {
    return res.sendStatus(404);
  }
  return next();
});
app.use(express.static(path.join(__dirname)));

function emitEvent(type, payload) {
  const message = `event: ${type}\n` + `data: ${JSON.stringify(payload)}\n\n`;
  for (const client of [...eventClients]) {
    try {
      client.write(message);
    } catch {
      eventClients.delete(client);
    }
  }
}

app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
  eventClients.add(res);
  res.write('retry: 1000\n\n');
  req.on('close', () => eventClients.delete(res));
});

function signSession(userId) {
  const payload = Buffer.from(JSON.stringify({
    userId: String(userId),
    expiresAt: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS,
  })).toString('base64url');
  const signature = createHmac('sha256', sessionSecret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

function verifySession(token) {
  if (!token) return null;
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return null;
  const expected = createHmac('sha256', sessionSecret).update(payload).digest();
  let supplied;
  try {
    supplied = Buffer.from(signature, 'base64url');
  } catch {
    return null;
  }
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return null;

  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return data.expiresAt > Math.floor(Date.now() / 1000) ? data.userId : null;
  } catch {
    return null;
  }
}

function setSessionCookie(res, userId) {
  res.cookie(SESSION_COOKIE, signSession(userId), {
    httpOnly: true,
    sameSite: 'lax',
    secure: production,
    maxAge: SESSION_TTL_SECONDS * 1000,
    path: '/',
  });
}

function safeUser(user) {
  return {
    id: String(user._id || user.id),
    name: user.name,
    email: user.email,
    phone: user.phone,
    role: user.role,
    status: user.status,
  };
}

function requireRole(...roles) {
  return async (req, res, next) => {
    const userId = verifySession(req.cookies?.[SESSION_COOKIE] || readCookie(req, SESSION_COOKIE));
    if (!userId) return res.status(401).json({ message: 'Please sign in to continue.' });

    try {
      const user = mongoConnected
        ? await User.findById(userId).select('+passwordHash').lean()
        : fallbackUsers.find((item) => String(item.id) === userId);
      if (!user || user.status !== 'Active') {
        return res.status(401).json({ message: 'This account is unavailable. Please sign in again.' });
      }
      if (roles.length && !roles.includes(user.role)) {
        return res.status(403).json({ message: 'You do not have permission to perform this action.' });
      }
      req.authUser = user;
      return next();
    } catch (error) {
      console.error('Unable to verify session:', error);
      return res.status(500).json({ message: 'Unable to verify your session.' });
    }
  };
}

function readCookie(req, name) {
  const cookies = req.headers.cookie || '';
  const prefix = `${name}=`;
  const entry = cookies.split(';').map((cookie) => cookie.trim()).find((cookie) => cookie.startsWith(prefix));
  return entry ? decodeURIComponent(entry.slice(prefix.length)) : '';
}

function validText(value, maximum = 200) {
  return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= maximum;
}

function appointmentView(appointment) {
  const record = appointment.toObject ? appointment.toObject() : appointment;
  return {
    trackingCode: record.trackingCode,
    name: record.name,
    email: record.email,
    phone: record.phone,
    aircraft: record.aircraft,
    serviceType: record.serviceType,
    preferredDate: record.preferredDate,
    notes: record.notes,
    status: record.status,
    mechanicName: record.mechanicName,
    assignedPartnerId: record.assignedPartnerId ? String(record.assignedPartnerId) : null,
    createdAt: record.createdAt,
  };
}

async function findUserByEmail(email) {
  return mongoConnected
    ? User.findOne({ email }).select('+passwordHash')
    : fallbackUsers.find((user) => user.email === email);
}

async function createUser(data) {
  if (mongoConnected) return User.create(data);
  const user = { ...data, id: randomBytes(12).toString('hex'), createdAt: new Date() };
  fallbackUsers.unshift(user);
  return user;
}

async function hashPassword(password) {
  const salt = randomBytes(16);
  const derivedKey = await scrypt(password, salt, 64);
  return `${salt.toString('base64url')}:${derivedKey.toString('base64url')}`;
}

async function verifyPassword(password, storedHash) {
  if (!storedHash) return false;
  const [saltText, keyText] = storedHash.split(':');
  if (!saltText || !keyText) return false;
  const expected = Buffer.from(keyText, 'base64url');
  const actual = await scrypt(password, Buffer.from(saltText, 'base64url'), expected.length);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    persistence: mongoConnected ? 'mongodb' : 'memory',
    adminConfigured: Boolean(process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD),
    timestamp: new Date().toISOString(),
  });
});

app.post('/api/auth/register', async (req, res) => {
  const { name, email, phone = '', password, role = 'User' } = req.body;
  const requestedRole = role === 'Partner' ? 'Partner' : role === 'User' ? 'User' : null;
  if (!validText(name, 100) || !validText(email, 254) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
      || !validText(password, 256) || password.length < 8 || !requestedRole
      || (requestedRole === 'Partner' && !validText(phone, 40))) {
    return res.status(400).json({
      message: 'Provide a valid name and email, a password of at least 8 characters, and a phone number for partner registration.',
    });
  }

  const normalizedEmail = email.trim().toLowerCase();
  try {
    if (await findUserByEmail(normalizedEmail)) {
      return res.status(409).json({ message: 'An account with this email already exists.' });
    }
    const user = await createUser({
      name: name.trim(),
      email: normalizedEmail,
      phone: phone.trim(),
      role: requestedRole,
      status: requestedRole === 'Partner' ? 'Pending' : 'Active',
      passwordHash: await hashPassword(password),
    });
    if (requestedRole === 'Partner') {
      emitEvent('user-updated', { type: 'partner-registration', userId: String(user._id || user.id) });
      return res.status(201).json({ message: 'Partner registration submitted. An owner must approve your account before sign-in.' });
    }
    setSessionCookie(res, user._id || user.id);
    emitEvent('user-updated', { type: 'account-created', userId: String(user._id || user.id) });
    return res.status(201).json({ user: safeUser(user) });
  } catch (error) {
    console.error('Unable to register account:', error);
    return res.status(500).json({ message: 'Unable to create your account right now.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  const { email, password, role } = req.body;
  if (!validText(email, 254) || typeof password !== 'string' || !['User', 'Partner', 'Owner'].includes(role)) {
    return res.status(400).json({ message: 'Enter your email and password.' });
  }
  try {
    const user = await findUserByEmail(email.trim().toLowerCase());
    if (!user || !(await verifyPassword(password, user.passwordHash))) {
      return res.status(401).json({ message: 'Email or password is incorrect.' });
    }
    if (user.role !== role) {
      return res.status(403).json({ message: 'This account cannot sign in to that workspace.' });
    }
    if (user.status === 'Pending') {
      return res.status(403).json({ message: 'Your partner account is waiting for owner approval.' });
    }
    if (user.status !== 'Active') {
      return res.status(403).json({ message: 'This account is disabled.' });
    }
    setSessionCookie(res, user._id || user.id);
    emitEvent('user-updated', { type: 'login', userId: String(user._id || user.id) });
    return res.json({ user: safeUser(user) });
  } catch (error) {
    console.error('Unable to sign in:', error);
    return res.status(500).json({ message: 'Unable to sign in right now.' });
  }
});

app.get('/api/auth/session', requireRole(), (req, res) => {
  res.json({ user: safeUser(req.authUser) });
});

app.post('/api/auth/logout', (req, res) => {
  res.clearCookie(SESSION_COOKIE, { httpOnly: true, sameSite: 'lax', secure: production, path: '/' });
  res.status(204).end();
});

app.get('/api/users', requireRole('Owner'), async (req, res) => {
  try {
    const users = mongoConnected
      ? await User.find().sort({ createdAt: -1 }).lean()
      : fallbackUsers;
    res.json(users.map(safeUser));
  } catch (error) {
    console.error('Unable to fetch users:', error);
    res.status(500).json({ message: 'Unable to fetch users.' });
  }
});

app.get('/api/partners', requireRole('Owner'), async (req, res) => {
  try {
    const partners = mongoConnected
      ? await User.find({ role: 'Partner' }).sort({ createdAt: -1 }).lean()
      : fallbackUsers.filter((user) => user.role === 'Partner');
    res.json(partners.map(safeUser));
  } catch (error) {
    console.error('Unable to fetch partners:', error);
    res.status(500).json({ message: 'Unable to fetch partners.' });
  }
});

app.patch('/api/users/:userId/status', requireRole('Owner'), async (req, res) => {
  const { status } = req.body;
  if (!['Active', 'Disabled'].includes(status)) {
    return res.status(400).json({ message: 'Status must be Active or Disabled.' });
  }
  try {
    const user = mongoConnected
      ? await User.findById(req.params.userId)
      : fallbackUsers.find((item) => String(item.id) === req.params.userId);
    if (!user) return res.status(404).json({ message: 'Account not found.' });
    if (user.role === 'Owner' || String(user._id || user.id) === String(req.authUser._id || req.authUser.id)) {
      return res.status(403).json({ message: 'Owner accounts and your current account cannot be changed here.' });
    }
    if (mongoConnected) {
      user.status = status;
      await user.save();
    } else {
      user.status = status;
    }
    emitEvent('user-updated', { userId: String(user._id || user.id), status });
    res.json(safeUser(user));
  } catch (error) {
    console.error('Unable to update account status:', error);
    res.status(500).json({ message: 'Unable to update account status.' });
  }
});

app.post('/api/appointments', async (req, res) => {
  const { name, email, phone, aircraft, serviceType, preferredDate, notes = '' } = req.body;
  const dateParts = typeof preferredDate === 'string' ? preferredDate.match(/^(\d{4})-(\d{2})-(\d{2})$/) : null;
  const parsedDate = dateParts
    ? new Date(Date.UTC(Number(dateParts[1]), Number(dateParts[2]) - 1, Number(dateParts[3])))
    : null;
  const validPreferredDate = Boolean(parsedDate)
    && parsedDate.toISOString().slice(0, 10) === preferredDate
    && preferredDate >= new Date().toISOString().slice(0, 10);
  if (![name, email, phone, aircraft, serviceType].every((value) => validText(value))
      || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
      || !validPreferredDate
      || typeof notes !== 'string' || notes.length > 2000) {
    return res.status(400).json({ message: 'Check the required appointment details and choose a valid future date.' });
  }

  const trackingCode = `AM-${randomBytes(3).toString('hex').toUpperCase()}`;
  const appointment = {
    trackingCode,
    name: name.trim(),
    email: email.trim().toLowerCase(),
    phone: phone.trim(),
    aircraft: aircraft.trim(),
    serviceType: serviceType.trim(),
    preferredDate,
    notes: notes.trim(),
    status: 'Request received',
    mechanicName: '',
  };

  try {
    const sessionUserId = verifySession(readCookie(req, SESSION_COOKIE));
    if (sessionUserId) {
      const customer = mongoConnected
        ? await User.findById(sessionUserId).lean()
        : fallbackUsers.find((user) => String(user.id) === sessionUserId);
      if (customer && customer.role === 'User' && customer.email === appointment.email) {
        appointment.customerId = customer._id || customer.id;
      }
    }
    if (mongoConnected) {
      const created = await Appointment.create(appointment);
      emitEvent('appointment-updated', { trackingCode: created.trackingCode, status: created.status });
      return res.status(201).json({ appointment: appointmentView(created), persistence: 'mongodb' });
    }
    const created = { ...appointment, createdAt: new Date().toISOString() };
    fallbackAppointments.unshift(created);
    emitEvent('appointment-updated', { trackingCode: created.trackingCode, status: created.status });
    return res.status(201).json({ appointment: appointmentView(created), persistence: 'memory' });
  } catch (error) {
    console.error('Unable to create appointment:', error);
    return res.status(500).json({ message: 'Unable to save appointment.' });
  }
});

app.get('/api/appointments/mine', requireRole('User'), async (req, res) => {
  try {
    const appointments = mongoConnected
      ? await Appointment.find({ customerId: req.authUser._id }).sort({ createdAt: -1 }).lean()
      : fallbackAppointments.filter((item) => item.customerId === String(req.authUser.id));
    res.json(appointments.map(appointmentView));
  } catch (error) {
    console.error('Unable to fetch customer appointments:', error);
    res.status(500).json({ message: 'Unable to fetch your appointments.' });
  }
});

app.get('/api/appointments', requireRole('Owner', 'Partner'), async (req, res) => {
  try {
    const filter = req.authUser.role === 'Partner' ? { assignedPartnerId: req.authUser._id || req.authUser.id } : {};
    const appointments = mongoConnected
      ? await Appointment.find(filter).sort({ createdAt: -1 }).lean()
      : fallbackAppointments.filter((item) => req.authUser.role === 'Owner'
        || item.assignedPartnerId === String(req.authUser.id));
    res.json(appointments.map(appointmentView));
  } catch (error) {
    console.error('Unable to fetch appointments:', error);
    res.status(500).json({ message: 'Unable to fetch appointments.' });
  }
});

app.patch('/api/appointments/:trackingCode', requireRole('Owner', 'Partner'), async (req, res) => {
  const { status, assignedPartnerId } = req.body;
  const allowedStatuses = ['Request received', 'Confirmed', 'In progress', 'Completed', 'Cancelled'];
  if (!allowedStatuses.includes(status)) {
    return res.status(400).json({ message: 'Choose a valid appointment status.' });
  }
  if (req.authUser.role === 'Partner' && !['In progress', 'Completed'].includes(status)) {
    return res.status(403).json({ message: 'Partners can only mark assigned work In progress or Completed.' });
  }
  if (req.authUser.role === 'Owner' && assignedPartnerId !== undefined
      && assignedPartnerId !== null && typeof assignedPartnerId !== 'string') {
    return res.status(400).json({ message: 'Invalid mechanic partner selection.' });
  }

  try {
    let partner = null;
    if (req.authUser.role === 'Owner' && assignedPartnerId) {
      partner = mongoConnected
        ? await User.findOne({ _id: assignedPartnerId, role: 'Partner', status: 'Active' }).lean()
        : fallbackUsers.find((user) => String(user.id) === assignedPartnerId
          && user.role === 'Partner' && user.status === 'Active');
      if (!partner) return res.status(400).json({ message: 'Choose an active, approved mechanic partner.' });
    }

    const filter = { trackingCode: req.params.trackingCode.toUpperCase() };
    if (req.authUser.role === 'Partner') {
      filter.assignedPartnerId = req.authUser._id || req.authUser.id;
    }
    const updates = { status };
    if (req.authUser.role === 'Owner') {
      updates.assignedPartnerId = partner ? partner._id || partner.id : null;
      updates.mechanicName = partner ? partner.name : '';
    }

    const appointment = mongoConnected
      ? await Appointment.findOneAndUpdate(filter, updates, { new: true, runValidators: true }).lean()
      : fallbackAppointments.find((item) => item.trackingCode === filter.trackingCode
        && (req.authUser.role === 'Owner'
          || item.assignedPartnerId === String(req.authUser.id)));
    if (!appointment) return res.status(404).json({ message: 'Appointment not found or not assigned to your account.' });
    if (!mongoConnected) Object.assign(appointment, updates);
    emitEvent('appointment-updated', { trackingCode: appointment.trackingCode, status: appointment.status });
    res.json(appointmentView(appointment));
  } catch (error) {
    console.error('Unable to update appointment:', error);
    res.status(500).json({ message: 'Unable to update appointment.' });
  }
});

app.get('/api/appointments/:trackingCode', async (req, res) => {
  const trackingCode = req.params.trackingCode.trim().toUpperCase();
  try {
    const appointment = mongoConnected
      ? await Appointment.findOne({ trackingCode }).select(
        'trackingCode aircraft serviceType preferredDate status mechanicName createdAt'
      ).lean()
      : fallbackAppointments.find((item) => item.trackingCode === trackingCode);
    if (!appointment) return res.status(404).json({ message: 'No appointment found for that tracking code.' });
    res.json({
      trackingCode: appointment.trackingCode,
      aircraft: appointment.aircraft,
      serviceType: appointment.serviceType,
      preferredDate: appointment.preferredDate,
      status: appointment.status,
      mechanicName: appointment.mechanicName,
      createdAt: appointment.createdAt,
    });
  } catch (error) {
    console.error('Unable to look up appointment:', error);
    res.status(500).json({ message: 'Unable to check appointment status.' });
  }
});

app.get('/api/dashboard', requireRole('Owner'), async (req, res) => {
  try {
    const [users, appointments, partners, dashboard] = mongoConnected
      ? await Promise.all([
        User.countDocuments({ role: 'User' }),
        Appointment.countDocuments({ status: { $nin: ['Completed', 'Cancelled'] } }),
        User.countDocuments({ role: 'Partner', status: 'Active' }),
        DashboardDetail.findOne().lean(),
      ])
      : [
        fallbackUsers.filter((user) => user.role === 'User').length,
        fallbackAppointments.filter((item) => !['Completed', 'Cancelled'].includes(item.status)).length,
        fallbackUsers.filter((user) => user.role === 'Partner' && user.status === 'Active').length,
        fallbackDashboard,
      ];
    res.json({
      ...defaultDashboard,
      ...dashboard,
      activeAircraft: dashboard?.activeAircraft ?? 128,
      maintenanceAlerts: appointments,
      onTimeRate: dashboard?.onTimeRate ?? defaultDashboard.onTimeRate,
      totalUsers: users,
      activePartners: partners,
    });
  } catch (error) {
    console.error('Unable to fetch dashboard:', error);
    res.status(500).json({ message: 'Unable to fetch dashboard data.' });
  }
});

app.put('/api/dashboard', requireRole('Owner'), async (req, res) => {
  const { activeAircraft, onTimeRate, systemStatus, inspectionWindow } = req.body;
  if (!Number.isInteger(activeAircraft) || activeAircraft < 0
      || typeof onTimeRate !== 'number' || onTimeRate < 0 || onTimeRate > 100
      || !validText(systemStatus, 80) || !validText(inspectionWindow, 120)) {
    return res.status(400).json({ message: 'Provide valid dashboard metric values.' });
  }
  const updates = { activeAircraft, onTimeRate, systemStatus: systemStatus.trim(), inspectionWindow: inspectionWindow.trim(), lastUpdated: new Date() };
  try {
    if (mongoConnected) {
      const dashboard = await DashboardDetail.findOneAndUpdate({}, updates, { upsert: true, new: true, runValidators: true });
      emitEvent('dashboard-updated', { dashboard: dashboard.toObject ? dashboard.toObject() : dashboard });
      return res.json(dashboard);
    }
    fallbackDashboard = { ...fallbackDashboard, ...updates };
    emitEvent('dashboard-updated', { dashboard: fallbackDashboard });
    return res.json(fallbackDashboard);
  } catch (error) {
    console.error('Unable to update dashboard:', error);
    res.status(500).json({ message: 'Unable to update dashboard data.' });
  }
});

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

async function initializeData() {
  mongoConnected = await connectDatabase();
  if (mongoConnected) {
    try {
      const seededUsers = await Promise.all(defaultUsers.map(async (user) => ({
        ...user,
        passwordHash: user.email && demoCredentials[user.email.toLowerCase()]
          ? await hashPassword(demoCredentials[user.email.toLowerCase()])
          : undefined,
      })));
      if (await User.countDocuments() === 0) {
        await User.insertMany(seededUsers);
      }
      if (!(await DashboardDetail.exists({}))) {
        await DashboardDetail.create({ ...defaultDashboard, lastUpdated: new Date() });
      }
    } catch (error) {
      console.error('Unable to initialize MongoDB data:', error);
      throw error;
    }
  } else {
    await hydrateFallbackUsers();
  }

  const configuredEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const configuredPassword = process.env.ADMIN_PASSWORD;

  if (configuredEmail && configuredPassword) {
    if (configuredPassword.length < 12) {
      throw new Error('ADMIN_PASSWORD must be at least 12 characters.');
    }
    const existing = await findUserByEmail(configuredEmail);
    if (existing && existing.role !== 'Owner') {
      throw new Error('ADMIN_EMAIL is already registered to a non-owner account.');
    }
    if (!existing) {
      await createUser({
        name: process.env.ADMIN_NAME || 'Air Mechanic Owner',
        email: configuredEmail,
        phone: '',
        role: 'Owner',
        status: 'Active',
        passwordHash: await hashPassword(configuredPassword),
      });
      console.log(`Configured owner account for ${configuredEmail}.`);
    }
  } else {
    const previewEmail = 'owner@airmechanic.example';
    const previewPassword = 'AirMechanic!2026';
    const existing = await findUserByEmail(previewEmail);
    if (existing && existing.role !== 'Owner') {
      throw new Error('The preview owner email is already registered to a non-owner account.');
    }
    if (!existing) {
      await createUser({
        name: 'Air Mechanic Owner',
        email: previewEmail,
        phone: '',
        role: 'Owner',
        status: 'Active',
        passwordHash: await hashPassword(previewPassword),
      });
      console.log(`Created default preview owner account for ${previewEmail}.`);
    }
    console.warn('ADMIN_EMAIL and ADMIN_PASSWORD are unset; using the preview owner account to keep the owner workspace accessible.');
  }
}

initializeData().then(() => {
  app.listen(PORT, () => {
    console.log(`Air Mechanic API running on http://localhost:${PORT}`);
  });
}).catch((error) => {
  console.error('Backend initialization failed:', error);
  process.exitCode = 1;
});
