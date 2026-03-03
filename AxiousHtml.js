// Description: Node.js HTML client (Users)
// requires: npm install express ejs axios body-parser

const express = require('express');
const axios = require('axios');
var bodyParser = require('body-parser');
const path = require("path");
const app = express();

// Base URL for API
const base_url = "http://localhost:4000";
const thbCurrencyFormatter = new Intl.NumberFormat("th-TH", {
  style: "currency",
  currency: "THB",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
});
const monthLabelFormatter = new Intl.DateTimeFormat("en-US", {
  month: "long",
  year: "numeric"
});
const allowedNoticeTypes = new Set(["info", "success", "warning", "error"]);

// [FORMAT] Convert numeric values into THB currency format.
function formatTHB(value, fallback = "-") {
  const numericValue = Number.parseFloat(value);
  if (!Number.isFinite(numericValue)) return fallback;
  return thbCurrencyFormatter.format(numericValue);
}

// [FORMAT] Normalize different delivery date inputs into YYYY-MM keys.
function toDeliveryDateKey(rawValue) {
  const value = String(rawValue || "").trim();
  if (!value) return "unknown";

  const isoMatch = value.match(/^(\d{4})-(\d{2})/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}`;

  const parsed = new Date(value);
  if (!Number.isNaN(parsed.getTime())) {
    const year = parsed.getUTCFullYear();
    const month = String(parsed.getUTCMonth() + 1).padStart(2, "0");
    return `${year}-${month}`;
  }

  return "unknown";
}

// [FORMAT] Convert normalized delivery date keys into readable labels.
function toDeliveryDateLabel(monthKey) {
  if (!/^\d{4}-\d{2}$/.test(monthKey)) return "Unknown";
  const [year, month] = monthKey.split("-").map((part) => Number.parseInt(part, 10));
  const utcDate = new Date(Date.UTC(year, month - 1, 1));
  return monthLabelFormatter.format(utcDate);
}

// [REPORT] Aggregate deliveries/payments into per-month report rows.
function buildMonthlyDeliveryReport(deliveries, payments) {
  const safeDeliveries = Array.isArray(deliveries) ? deliveries : [];
  const safePayments = Array.isArray(payments) ? payments : [];
  const paymentsByDeliveryId = {};

  safePayments.forEach((payment) => {
    const deliveryId = String(payment.delivery_id || "").trim();
    if (!deliveryId) return;
    paymentsByDeliveryId[deliveryId] = paymentsByDeliveryId[deliveryId] || [];
    paymentsByDeliveryId[deliveryId].push(payment);
  });

  const monthlyReportMap = {};
  safeDeliveries.forEach((delivery) => {
    const monthKey = toDeliveryDateKey(delivery.delivery_date);
    const status = String(delivery.status || "").toLowerCase().trim();
    const deliveryId = String(delivery.delivery_id || delivery.id || "").trim();
    const amount = Number.parseFloat(delivery.amount);
    const normalizedAmount = Number.isFinite(amount) ? amount : 0;
    const linkedPayments = deliveryId ? (paymentsByDeliveryId[deliveryId] || []) : [];
    const dueDate = String(delivery.due_date || "").trim();
    const dueDateTs = dueDate ? new Date(dueDate).getTime() : NaN;

    if (!monthlyReportMap[monthKey]) {
      monthlyReportMap[monthKey] = {
        monthKey,
        monthLabel: toDeliveryDateLabel(monthKey),
        deliveriesCount: 0,
        paidDeliveriesCount: 0,
        unpaidDeliveriesCount: 0,
        overdueDeliveriesCount: 0,
        paymentsCount: 0,
        totalAmount: 0,
        paidAmount: 0,
        outstandingAmount: 0,
        minDeliveryAmount: null,
        maxDeliveryAmount: null,
        dueWindowStart: null,
        dueWindowEnd: null,
        dueWindowStartTs: null,
        dueWindowEndTs: null
      };
    }

    const monthSummary = monthlyReportMap[monthKey];
    monthSummary.deliveriesCount += 1;
    monthSummary.paymentsCount += linkedPayments.length;
    monthSummary.totalAmount += normalizedAmount;
    if (monthSummary.minDeliveryAmount === null || normalizedAmount < monthSummary.minDeliveryAmount) {
      monthSummary.minDeliveryAmount = normalizedAmount;
    }
    if (monthSummary.maxDeliveryAmount === null || normalizedAmount > monthSummary.maxDeliveryAmount) {
      monthSummary.maxDeliveryAmount = normalizedAmount;
    }
    if (Number.isFinite(dueDateTs)) {
      if (monthSummary.dueWindowStartTs === null || dueDateTs < monthSummary.dueWindowStartTs) {
        monthSummary.dueWindowStartTs = dueDateTs;
        monthSummary.dueWindowStart = dueDate;
      }
      if (monthSummary.dueWindowEndTs === null || dueDateTs > monthSummary.dueWindowEndTs) {
        monthSummary.dueWindowEndTs = dueDateTs;
        monthSummary.dueWindowEnd = dueDate;
      }
    }

    if (status === "paid") {
      monthSummary.paidDeliveriesCount += 1;
      monthSummary.paidAmount += normalizedAmount;
      return;
    }

    if (status === "overdue") {
      monthSummary.overdueDeliveriesCount += 1;
    } else {
      monthSummary.unpaidDeliveriesCount += 1;
    }
    monthSummary.outstandingAmount += normalizedAmount;
  });

  return Object.values(monthlyReportMap).map((summary) => {
    const deliveriesCount = summary.deliveriesCount || 0;
    const totalAmount = summary.totalAmount || 0;
    const paidAmount = summary.paidAmount || 0;

    return {
      monthKey: summary.monthKey,
      monthLabel: summary.monthLabel,
      deliveriesCount: summary.deliveriesCount,
      paidDeliveriesCount: summary.paidDeliveriesCount,
      unpaidDeliveriesCount: summary.unpaidDeliveriesCount,
      overdueDeliveriesCount: summary.overdueDeliveriesCount,
      paymentsCount: summary.paymentsCount,
      totalAmount: summary.totalAmount,
      paidAmount: summary.paidAmount,
      outstandingAmount: summary.outstandingAmount,
      minDeliveryAmount: summary.minDeliveryAmount === null ? 0 : summary.minDeliveryAmount,
      maxDeliveryAmount: summary.maxDeliveryAmount === null ? 0 : summary.maxDeliveryAmount,
      avgDeliveryAmount: deliveriesCount ? (totalAmount / deliveriesCount) : 0,
      paidRate: deliveriesCount ? ((summary.paidDeliveriesCount / deliveriesCount) * 100) : 0,
      collectionRate: totalAmount ? ((paidAmount / totalAmount) * 100) : 0,
      dueWindowStart: summary.dueWindowStart,
      dueWindowEnd: summary.dueWindowEnd
    };
  }).sort((left, right) => {
    const leftIsDated = /^\d{4}-\d{2}$/.test(left.monthKey);
    const rightIsDated = /^\d{4}-\d{2}$/.test(right.monthKey);

    if (leftIsDated && rightIsDated) {
      return right.monthKey.localeCompare(left.monthKey);
    }
    if (leftIsDated) return -1;
    if (rightIsDated) return 1;
    return left.monthKey.localeCompare(right.monthKey);
  });
}

// [AUTH] Restrict incoming roles to admin/user.
function normalizeRole(role) {
  return role === "admin" ? "admin" : "user";
}

// [SESSION] Parse cookie header into an object map.
function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader) return cookies;

  cookieHeader.split(";").forEach((part) => {
    const separatorIndex = part.indexOf("=");
    if (separatorIndex < 0) return;

    const key = part.slice(0, separatorIndex).trim();
    const value = part.slice(separatorIndex + 1).trim();
    if (!key) return;

    cookies[key] = decodeURIComponent(value);
  });

  return cookies;
}

// [AUTH] Prevent unsafe external redirects.
function safeRedirectPath(rawPath) {
  const path = String(rawPath || "").trim();
  if (!path.startsWith("/") || path.startsWith("//")) return "/";
  return path;
}

// [NOTICE] Normalize notice type to supported values.
function normalizeNoticeType(rawType, fallback = "warning") {
  const type = String(rawType || "").trim().toLowerCase();
  return allowedNoticeTypes.has(type) ? type : fallback;
}

// [NOTICE] Trim and clamp notice text length.
function sanitizeNoticeText(rawText) {
  const text = String(rawText || "").trim();
  if (!text) return null;
  if (text.length <= 220) return text;
  return `${text.slice(0, 217)}...`;
}

// [NOTICE] Append notice message/type query params to a path.
function withNotice(rawPath, message, type = "warning") {
  const path = safeRedirectPath(rawPath);
  const text = sanitizeNoticeText(message);
  if (!text) return path;

  const separator = path.includes("?") ? "&" : "?";
  const noticeType = normalizeNoticeType(type, "warning");
  return `${path}${separator}notice=${encodeURIComponent(text)}&noticeType=${encodeURIComponent(noticeType)}`;
}

// [USER] Build a fallback username from user data.
function deriveUsername(user) {
  const explicitUsername = String(user && user.username ? user.username : "").trim();
  if (explicitUsername) return explicitUsername;

  const email = String(user && user.email ? user.email : "").trim().toLowerCase();
  if (email.includes("@")) {
    const localPart = email.split("@")[0];
    const normalized = localPart.replace(/[^a-z0-9._-]/gi, "_").trim();
    if (normalized) return normalized;
  }

  const name = String(user && user.name ? user.name : "").trim().toLowerCase();
  if (name) {
    const normalized = name.replace(/\s+/g, ".").replace(/[^a-z0-9._-]/gi, "");
    if (normalized) return normalized;
  }

  const userId = String(user && (user.user_id || user.id) ? (user.user_id || user.id) : "").trim();
  if (userId) return `user${userId}`;
  return "unknown";
}

// [SESSION] Set auth cookies after successful login.
function setAuthCookies(res, user) {
  const maxAge = 60 * 60 * 24 * 30;
  const role = normalizeRole(user.role);
  const name = String(user.name || "").trim();
  const email = String(user.email || "").trim();
  const userId = String(user.user_id || "").trim();

  res.setHeader("Set-Cookie", [
    `auth_uid=${encodeURIComponent(userId)}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax`,
    `auth_role=${encodeURIComponent(role)}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax`,
    `auth_name=${encodeURIComponent(name)}; Path=/; Max-Age=${maxAge}; SameSite=Lax`,
    `auth_email=${encodeURIComponent(email)}; Path=/; Max-Age=${maxAge}; SameSite=Lax`
  ]);
}

// [SESSION] Clear all auth cookies on logout.
function clearAuthCookies(res) {
  res.setHeader("Set-Cookie", [
    "auth_uid=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax",
    "auth_role=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax",
    "auth_name=; Path=/; Max-Age=0; SameSite=Lax",
    "auth_email=; Path=/; Max-Age=0; SameSite=Lax"
  ]);
}

// [AUTH] Middleware: allow admin users only.
function requireAdmin(req, res, next) {
  if (!req.currentUser) {
    const nextPath = encodeURIComponent(req.originalUrl || "/");
    return res.redirect(
      withNotice(`/login?next=${nextPath}`, "Please log in to continue.", "warning")
    );
  }

  if (req.currentRole === "admin") return next();

  const message = "Administrator access is required for this page.";
  const accepts = (req.get("accept") || "").toLowerCase();

  if (accepts.includes("application/json")) {
    return res.status(403).json({ message });
  }

  res.locals.notice = {
    type: "warning",
    text: message
  };
  return res.status(403).render("access-denied", { message });
}

// [AUTH] Middleware: require authenticated user.
function requireAuth(req, res, next) {
  if (req.currentUser) return next();

  const accepts = (req.get("accept") || "").toLowerCase();
  if (accepts.includes("application/json")) {
    return res.status(401).json({ message: "Authentication required" });
  }

  const nextPath = encodeURIComponent(req.originalUrl || "/");
  return res.redirect(
    withNotice(`/login?next=${nextPath}`, "Please log in to continue.", "warning")
  );
}

// Set template engine
app.set("views", path.join(__dirname, "/public/views"));
app.set('view engine', 'ejs');

app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: false }));

app.use((req, res, next) => {
  const cookies = parseCookies(req.headers.cookie || "");
  const userId = Number.parseInt(cookies.auth_uid, 10);
  const role = normalizeRole(cookies.auth_role);
  const userName = String(cookies.auth_name || "").trim();
  const userEmail = String(cookies.auth_email || "").trim();
  const isAuthenticated = Number.isFinite(userId) && userId > 0 && !!userName;

  const currentUser = isAuthenticated
    ? {
      user_id: userId,
      name: userName,
      email: userEmail || null,
      role
    }
    : null;

  req.currentUser = currentUser;
  req.currentRole = currentUser ? role : "guest";

  res.locals.currentUser = currentUser;
  res.locals.isAuthenticated = !!currentUser;
  res.locals.role = req.currentRole;
  res.locals.isAdmin = !!currentUser && role === "admin";
  res.locals.roleLabel = !currentUser
    ? "Guest"
    : role === "admin"
      ? "Administrator"
      : "General User";
  const noticeText = sanitizeNoticeText(req.query.notice);
  const noticeType = normalizeNoticeType(req.query.noticeType, "warning");
  res.locals.notice = noticeText
    ? {
      type: noticeType,
      text: noticeText
    }
    : null;
  res.locals.rolePath = (targetPath) => targetPath;
  res.locals.formatTHB = formatTHB;
  next();
});

// Serve static files
app.use(express.static(path.join(__dirname, 'public')));

// ================= ROUTES =================

// [AUTH] Render login page.
app.get('/login', (req, res) => {
  if (req.currentUser) return res.redirect('/');
  res.render('login', {
    error: req.query.error || null,
    next: safeRedirectPath(req.query.next)
  });
});

// [AUTH] Authenticate and start user session.
app.post('/login', async (req, res) => {
  if (req.currentUser) return res.redirect('/');

  const email = String(req.body.email || '').trim();
  const password = String(req.body.password || '');
  const nextPath = safeRedirectPath(req.body.next || req.query.next);

  try {
    const loginResp = await axios.post(`${base_url}/auth/login`, {
      email,
      password
    });
    const user = loginResp.data && loginResp.data.user;
    if (!user || !user.user_id) {
      throw new Error('Invalid login response');
    }

    setAuthCookies(res, user);
    return res.redirect(nextPath);
  } catch (err) {
    const apiMessage = err.response && err.response.data && err.response.data.message;
    const backendOffline = err.code === 'ECONNREFUSED';
    const message = backendOffline
      ? 'Backend API is offline on http://localhost:4000. Start it with: npm run backend'
      : apiMessage || 'Login failed';
    return res.status(401).render('login', {
      error: message,
      next: nextPath
    });
  }
});

// [USER] Render registration page.
app.get('/register', (req, res) => {
  if (req.currentUser) return res.redirect('/');

  res.render('register', {
    error: req.query.error || null,
    values: {
      name: req.query.name || '',
      email: req.query.email || '',
      phone: req.query.phone || ''
    }
  });
});

// [USER] Register a new user and log in immediately.
app.post('/register', async (req, res) => {
  if (req.currentUser) return res.redirect('/');

  const name = String(req.body.name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const phone = String(req.body.phone || '').trim();

  if (!name || !email || !password) {
    return res.status(400).render('register', {
      error: 'Name, email and password are required.',
      values: { name, email, phone }
    });
  }

  try {
    await axios.post(`${base_url}/users`, {
      name,
      email,
      password,
      phone: phone || null,
      role: 'user'
    });

    const loginResp = await axios.post(`${base_url}/auth/login`, { email, password });
    const user = loginResp.data && loginResp.data.user;
    if (!user || !user.user_id) {
      throw new Error('Invalid login response');
    }

    setAuthCookies(res, user);
    return res.redirect('/');
  } catch (err) {
    const apiMessage = err.response && err.response.data && err.response.data.message;
    const fallback = 'Registration failed';
    const message = apiMessage || fallback;
    return res.status(400).render('register', {
      error: message,
      values: { name, email, phone }
    });
  }
});

// [AUTH] Log out and clear auth cookies.
app.get('/logout', (req, res) => {
  clearAuthCookies(res);
  res.redirect('/login');
});

// [DASHBOARD] Render role-based landing dashboard.
app.get('/', async (req, res) => {
  if (!req.currentUser) {
    return res.redirect('/register');
  }

  if (req.currentRole === "admin") {
    try {
      const [usersResp, packagesResp, deliveriesResp, paymentsResp, deliveryServicesResp] = await Promise.all([
        axios.get(`${base_url}/users`),
        axios.get(`${base_url}/packages`),
        axios.get(`${base_url}/deliveries`),
        axios.get(`${base_url}/payments`),
        axios.get(`${base_url}/delivery-services`)
      ]);

      const users = usersResp.data || [];
      const packages = packagesResp.data || [];
      const deliveries = deliveriesResp.data || [];
      const payments = paymentsResp.data || [];
      const deliveryServices = deliveryServicesResp.data || [];

      const openDeliveries = deliveries.filter((d) => {
        const status = String(d.status || "").toLowerCase();
        return status === "unpaid" || status === "overdue";
      });
      const outstandingAmount = openDeliveries.reduce((sum, delivery) => {
        const amount = Number.parseFloat(delivery.amount);
        return sum + (Number.isFinite(amount) ? amount : 0);
      }, 0);
      const urgentDeliveries = [...openDeliveries].sort((a, b) => {
        const left = new Date(a.due_date || 0).getTime();
        const right = new Date(b.due_date || 0).getTime();
        return left - right;
      }).slice(0, 5);
      const recentPayments = [...payments].sort((a, b) => {
        const left = new Date(a.payment_date || 0).getTime();
        const right = new Date(b.payment_date || 0).getTime();
        return right - left;
      }).slice(0, 5);

      return res.render('index', {
        home: {
          mode: "admin",
          error: null,
          summary: {
            usersCount: users.length,
            packagesCount: packages.length,
            deliveryServicesCount: deliveryServices.length,
            openDeliveriesCount: openDeliveries.length,
            outstandingAmount
          },
          urgentDeliveries,
          recentPayments
        }
      });
    } catch (err) {
      console.error('Home dashboard (admin) load failed:', err.message);
      return res.render('index', {
        home: {
          mode: "admin",
          error: "Unable to load latest admin metrics right now.",
          summary: {
            usersCount: 0,
            packagesCount: 0,
            deliveryServicesCount: 0,
            openDeliveriesCount: 0,
            outstandingAmount: 0
          },
          urgentDeliveries: [],
          recentPayments: []
        }
      });
    }
  }

  try {
    const [packagesResp, deliveriesResp, paymentsResp] = await Promise.all([
      axios.get(`${base_url}/packages`),
      axios.get(`${base_url}/deliveries`),
      axios.get(`${base_url}/payments`)
    ]);

    const allPackages = packagesResp.data || [];
    const allDeliveries = deliveriesResp.data || [];
    const allPayments = paymentsResp.data || [];

    const myPackages = allPackages.filter((p) => String(p.user_id) === String(req.currentUser.user_id));
    const packageIds = new Set(myPackages.map((p) => String(p.package_id)));
    const myDeliveries = allDeliveries.filter((d) => packageIds.has(String(d.package_id)));
    const deliveryIds = new Set(myDeliveries.map((d) => String(d.delivery_id)));
    const myPayments = allPayments.filter((p) => deliveryIds.has(String(p.delivery_id)));

    const openDeliveries = myDeliveries.filter((d) => {
      const status = String(d.status || "").toLowerCase();
      return status === "unpaid" || status === "overdue";
    });
    const dueAmount = openDeliveries.reduce((sum, delivery) => {
      const amount = Number.parseFloat(delivery.amount);
      return sum + (Number.isFinite(amount) ? amount : 0);
    }, 0);

    const recentDeliveries = [...myDeliveries].sort((a, b) => {
      const left = new Date(a.due_date || a.created_at || 0).getTime();
      const right = new Date(b.due_date || b.created_at || 0).getTime();
      return left - right;
    }).slice(0, 5);
    const recentPayments = [...myPayments].sort((a, b) => {
      const left = new Date(a.payment_date || 0).getTime();
      const right = new Date(b.payment_date || 0).getTime();
      return right - left;
    }).slice(0, 5);

    return res.render('index', {
      home: {
        mode: "user",
        error: null,
        summary: {
          packagesCount: myPackages.length,
          deliveriesCount: myDeliveries.length,
          openDeliveriesCount: openDeliveries.length,
          paymentsCount: myPayments.length,
          dueAmount
        },
        recentDeliveries,
        recentPayments
      }
    });
  } catch (err) {
    console.error('Home dashboard (user) load failed:', err.message);
    return res.render('index', {
      home: {
        mode: "user",
        error: "Unable to load your latest dashboard data right now.",
        summary: {
          packagesCount: 0,
          deliveriesCount: 0,
          openDeliveriesCount: 0,
          paymentsCount: 0,
          dueAmount: 0
        },
        recentDeliveries: [],
        recentPayments: []
      }
    });
  }
});

// [DASHBOARD] Render full admin operational metrics.
app.get('/admin-dashboard', requireAdmin, async (req, res) => {
  try {
    const [usersResp, packagesResp, deliveriesResp, paymentsResp, deliveryServicesResp] = await Promise.all([
      axios.get(`${base_url}/users`),
      axios.get(`${base_url}/packages`),
      axios.get(`${base_url}/deliveries`),
      axios.get(`${base_url}/payments`),
      axios.get(`${base_url}/delivery-services`)
    ]);

    const users = usersResp.data || [];
    const packages = packagesResp.data || [];
    const deliveries = deliveriesResp.data || [];
    const payments = paymentsResp.data || [];
    const deliveryServices = deliveryServicesResp.data || [];

    const overdueDeliveries = deliveries.filter((d) => String(d.status || "").toLowerCase() === "overdue");
    const unpaidDeliveries = deliveries.filter((d) => String(d.status || "").toLowerCase() === "unpaid");
    const paidDeliveries = deliveries.filter((d) => String(d.status || "").toLowerCase() === "paid");

    const totalDeliveredAmount = deliveries.reduce((sum, delivery) => {
      const amount = Number.parseFloat(delivery.amount);
      return sum + (Number.isFinite(amount) ? amount : 0);
    }, 0);

    const recentUsers = [...users].sort((a, b) => {
      const left = new Date(a.created_at || 0).getTime();
      const right = new Date(b.created_at || 0).getTime();
      return right - left;
    }).slice(0, 8);

    const recentPayments = [...payments].sort((a, b) => {
      const left = new Date(a.payment_date || 0).getTime();
      const right = new Date(b.payment_date || 0).getTime();
      return right - left;
    }).slice(0, 8);

    const urgentDeliveries = [...deliveries].filter((delivery) => {
      const status = String(delivery.status || "").toLowerCase();
      return status === "unpaid" || status === "overdue";
    }).sort((a, b) => {
      const left = new Date(a.due_date || 0).getTime();
      const right = new Date(b.due_date || 0).getTime();
      return left - right;
    }).slice(0, 10);

    res.render('admin-dashboard', {
      summary: {
        usersCount: users.length,
        packagesCount: packages.length,
        deliveryServicesCount: deliveryServices.length,
        deliveriesCount: deliveries.length,
        paymentsCount: payments.length,
        paidDeliveriesCount: paidDeliveries.length,
        unpaidDeliveriesCount: unpaidDeliveries.length,
        overdueDeliveriesCount: overdueDeliveries.length,
        totalDeliveredAmount
      },
      recentUsers,
      recentPayments,
      urgentDeliveries
    });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Error loading admin dashboard');
  }
});

// [DASHBOARD] Render user dashboard and monthly report.
app.get('/user-dashboard', requireAuth, async (req, res) => {
  try {
    const [packagesResp, deliveriesResp, paymentsResp] = await Promise.all([
      axios.get(`${base_url}/packages`),
      axios.get(`${base_url}/deliveries`),
      axios.get(`${base_url}/payments`)
    ]);

    const allPackages = packagesResp.data || [];
    const allDeliveries = deliveriesResp.data || [];
    const allPayments = paymentsResp.data || [];
    const isAdmin = req.currentRole === "admin";

    const packages = isAdmin
      ? allPackages
      : allPackages.filter((p) => String(p.user_id) === String(req.currentUser.user_id));

    const packageIds = new Set(packages.map((p) => String(p.package_id)));
    const deliveries = allDeliveries.filter((d) => packageIds.has(String(d.package_id)));
    const deliveryIds = new Set(deliveries.map((d) => String(d.delivery_id)));
    const payments = allPayments.filter((p) => deliveryIds.has(String(p.delivery_id)));

    const paidDeliveriesCount = deliveries.filter((d) => String(d.status || "").toLowerCase() === "paid").length;
    const overdueDeliveriesCount = deliveries.filter((d) => String(d.status || "").toLowerCase() === "overdue").length;
    const unpaidDeliveries = deliveries.filter((d) => {
      const status = String(d.status || "").toLowerCase();
      return status === "unpaid" || status === "overdue";
    });
    const totalDue = unpaidDeliveries.reduce((sum, delivery) => {
      const amount = Number.parseFloat(delivery.amount);
      return sum + (Number.isFinite(amount) ? amount : 0);
    }, 0);

    const recentDeliveries = [...deliveries].sort((a, b) => {
      const left = new Date(a.due_date || a.created_at || 0).getTime();
      const right = new Date(b.due_date || b.created_at || 0).getTime();
      return right - left;
    }).slice(0, 8);

    const recentPayments = [...payments].sort((a, b) => {
      const left = new Date(a.payment_date || 0).getTime();
      const right = new Date(b.payment_date || 0).getTime();
      return right - left;
    }).slice(0, 8);
    const monthlyReport = buildMonthlyDeliveryReport(deliveries, payments);

    res.render('user-dashboard', {
      summary: {
        packagesCount: packages.length,
        deliveriesCount: deliveries.length,
        paidDeliveriesCount,
        overdueDeliveriesCount,
        unpaidDeliveriesCount: unpaidDeliveries.length,
        totalDue
      },
      recentDeliveries,
      recentPayments,
      monthlyReport,
      error: null
    });
  } catch (err) {
    const apiMessage = err.response && err.response.data && err.response.data.message;
    const backendOffline = err.code === 'ECONNREFUSED';
    const message = backendOffline
      ? 'Cannot reach backend API on http://localhost:4000. Start it with: npm run backend'
      : apiMessage
        ? `Unable to load dashboard data: ${apiMessage}`
        : 'Unable to load dashboard data right now.';

    console.error('User dashboard load failed:', err.message);
    return res.render('user-dashboard', {
      summary: {
        packagesCount: 0,
        deliveriesCount: 0,
        paidDeliveriesCount: 0,
        overdueDeliveriesCount: 0,
        unpaidDeliveriesCount: 0,
        totalDue: 0
      },
      recentDeliveries: [],
      recentPayments: [],
      monthlyReport: [],
      error: message
    });
  }
});

// [USER] List all users for admin management.
app.get('/users', requireAdmin, async (req, res) => {
  try {
    const response = await axios.get(base_url + '/users');
    res.render('users', { users: response.data });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Error loading users');
  }
});

// [USER][REPORT] Show one user with deliveries, payments, and monthly report.
app.get('/user/:id', requireAdmin, async (req, res) => {
  try {
    const printMode = String(req.query.print || "").trim() === "1";

    // Fetch user
    const userResp = await axios.get(`${base_url}/users/${req.params.id}`);
    const user = userResp.data;

    // Fetch all packages and filter for this user
    const packagesResp = await axios.get(`${base_url}/packages`);
    const allPackages = packagesResp.data || [];
    const userPackages = allPackages.filter(p => String(p.user_id) === String(user.id || user.user_id));

    // Fetch delivery services to map service_id to name
    const servicesResp = await axios.get(`${base_url}/delivery-services`);
    const deliveryServices = servicesResp.data || [];
    const serviceMap = {};
    deliveryServices.forEach(s => { serviceMap[s.service_id] = s.service_name; });

    // Attach service_name to each package
    userPackages.forEach(p => { p.service_name = serviceMap[p.service_id] || null; });

    // Fetch deliveries and link to packages
    const deliveriesResp = await axios.get(`${base_url}/deliveries`);
    const allDeliveries = deliveriesResp.data || [];
    // deliveries by package id
    const deliveriesByPackage = {};
    allDeliveries.forEach(d => {
      const pid = String(d.package_id);
      deliveriesByPackage[pid] = deliveriesByPackage[pid] || [];
      deliveriesByPackage[pid].push(d);
    });

    // Attach deliveries to each user package
    userPackages.forEach(p => { p.deliveries = deliveriesByPackage[String(p.package_id)] || []; });

    // Fetch payments
    const paymentsResp = await axios.get(`${base_url}/payments`);
    const allPayments = paymentsResp.data || [];
    const userDeliveries = [];
    userPackages.forEach((pack) => {
      const packageDeliveries = Array.isArray(pack.deliveries) ? pack.deliveries : [];
      packageDeliveries.forEach((delivery) => {
        userDeliveries.push(delivery);
      });
    });
    const userDeliveryIdSet = new Set(
      userDeliveries
        .map((delivery) => String(delivery.delivery_id || delivery.id || "").trim())
        .filter((deliveryId) => !!deliveryId)
    );
    const userPayments = allPayments.filter((payment) =>
      userDeliveryIdSet.has(String(payment.delivery_id || "").trim())
    );
    const monthlyReport = buildMonthlyDeliveryReport(userDeliveries, userPayments);
    const generatedAt = new Intl.DateTimeFormat("en-US", {
      dateStyle: "medium",
      timeStyle: "short"
    }).format(new Date());

    res.render('user', {
      user,
      packages: userPackages,
      payments: userPayments,
      monthlyReport,
      printMode,
      generatedAt
    });
  } catch (err) {
    console.error(err && err.message ? err.message : err);
    res.status(500).send('Error loading user');
  }
});

// [DELIVERY][PAYMENT] Print open shipping invoices for one user.
app.get('/user/:id/invoices', requireAdmin, async (req, res) => {
  const printMode = String(req.query.print || "").trim() === "1";

  try {
    const [userResp, packagesResp, deliveriesResp, deliveryServicesResp] = await Promise.all([
      axios.get(`${base_url}/users/${req.params.id}`),
      axios.get(`${base_url}/packages`),
      axios.get(`${base_url}/deliveries`),
      axios.get(`${base_url}/delivery-services`)
    ]);

    const user = userResp.data || {};
    const userId = String(user.user_id || user.id || "").trim();
    const packages = (packagesResp.data || []).filter(
      (pack) => String(pack.user_id) === userId
    );
    const packageById = {};
    packages.forEach((pack) => {
      packageById[String(pack.package_id)] = pack;
    });
    const packageIds = new Set(Object.keys(packageById));

    const serviceNameById = {};
    (deliveryServicesResp.data || []).forEach((service) => {
      serviceNameById[String(service.service_id)] = service.service_name;
    });

    const openDeliveries = (deliveriesResp.data || [])
      .filter((delivery) => {
        const packageId = String(delivery.package_id || "").trim();
        const status = String(delivery.status || "").toLowerCase().trim();
        return packageIds.has(packageId) && (status === "unpaid" || status === "overdue");
      })
      .map((delivery) => {
        const packageId = String(delivery.package_id || "").trim();
        const pack = packageById[packageId] || null;
        const serviceName = pack ? serviceNameById[String(pack.service_id)] || null : null;
        return {
          ...delivery,
          tracking_number: pack ? (pack.tracking_number || pack.meter_reading || null) : null,
          service_name: serviceName
        };
      })
      .sort((left, right) => {
        const leftTime = new Date(left.due_date || 0).getTime();
        const rightTime = new Date(right.due_date || 0).getTime();
        return leftTime - rightTime;
      });

    const totalDue = openDeliveries.reduce((sum, delivery) => {
      const amount = Number.parseFloat(delivery.amount);
      return sum + (Number.isFinite(amount) ? amount : 0);
    }, 0);
    const generatedAt = new Intl.DateTimeFormat("en-US", {
      dateStyle: "medium",
      timeStyle: "short"
    }).format(new Date());

    return res.render('user-invoices', {
      user,
      deliveries: openDeliveries,
      totalDue,
      generatedAt,
      printMode
    });
  } catch (err) {
    const status = err.response && err.response.status;
    if (status === 404) {
      return res.status(404).send('User not found');
    }

    console.error('User shipping invoice collection load failed:', err.message);
    return res.status(500).send('Error loading user shipping invoices');
  }
});

// [PACKAGE] List all packages with delivery service labels.
app.get('/packages', requireAdmin, async (req, res) => {
  try {
    const resp = await axios.get(`${base_url}/packages`);
    const packages = resp.data || [];
    const servicesResp = await axios.get(`${base_url}/delivery-services`);
    const deliveryServices = servicesResp.data || [];
    const serviceMap = {};
    deliveryServices.forEach(s => { serviceMap[s.service_id] = s.service_name; });
    packages.forEach(p => { p.service_name = serviceMap[p.service_id] || null; });
    res.render('packages', { packages });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Error loading packages');
  }
});

// [DELIVERY] List deliveries (filtered by ownership for non-admins).
app.get('/deliveries', requireAuth, async (req, res) => {
  try {
    const resp = await axios.get(`${base_url}/deliveries`);
    let deliveries = resp.data || [];

    if (!req.currentUser.role || req.currentUser.role !== "admin") {
      const packagesResp = await axios.get(`${base_url}/packages`);
      const myPackageIds = new Set(
        (packagesResp.data || [])
          .filter((p) => String(p.user_id) === String(req.currentUser.user_id))
          .map((p) => String(p.package_id))
      );
      deliveries = deliveries.filter((d) => myPackageIds.has(String(d.package_id)));
    }

    res.render('deliveries', {
      deliveries,
      message: req.query.message || null
    });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Error loading deliveries');
  }
});

// [DELIVERY][REPORT] Render single shipping invoice (with print mode).
app.get('/invoice/:deliveryId', requireAuth, async (req, res) => {
  const printMode = String(req.query.print || "").trim() === "1";

  try {
    const deliveryResp = await axios.get(`${base_url}/deliveries/${req.params.deliveryId}`);
    const delivery = deliveryResp.data || null;
    if (!delivery) {
      return res.status(404).send('Shipping Invoice not found');
    }

    const [packagesResp, deliveryServicesResp, paymentsResp] = await Promise.all([
      axios.get(`${base_url}/packages`),
      axios.get(`${base_url}/delivery-services`),
      axios.get(`${base_url}/payments`)
    ]);

    const pack = (packagesResp.data || []).find(
      (p) => String(p.package_id) === String(delivery.package_id)
    ) || null;

    if (req.currentUser.role !== "admin") {
      const ownsDelivery = pack && String(pack.user_id) === String(req.currentUser.user_id);
      if (!ownsDelivery) {
        return res.status(403).render('access-denied', {
          message: "You can only print shipping invoices for your own deliveries."
        });
      }
    }

    const service = (deliveryServicesResp.data || []).find(
      (s) => String(s.service_id) === String(pack && pack.service_id)
    ) || null;
    const payment = (paymentsResp.data || []).find(
      (p) => String(p.delivery_id) === String(delivery.delivery_id)
    ) || null;

    let accountUser = null;
    if (pack && pack.user_id) {
      try {
        const userResp = await axios.get(`${base_url}/users/${pack.user_id}`);
        accountUser = userResp.data || null;
      } catch (userErr) {
        accountUser = null;
      }
    }

    if (!accountUser && req.currentUser) {
      accountUser = req.currentUser;
    }

    const accountUsername = deriveUsername(accountUser || {});
    const generatedAt = new Intl.DateTimeFormat("en-US", {
      dateStyle: "medium",
      timeStyle: "short"
    }).format(new Date());

    return res.render('invoice', {
      delivery,
      package: pack,
      deliveryService: service,
      payment,
      accountUser,
      accountUsername,
      generatedAt,
      printMode
    });
  } catch (err) {
    const status = err.response && err.response.status;
    if (status === 404) {
      return res.status(404).send('Shipping Invoice not found');
    }
    console.error('Shipping Invoice load failed:', err.message);
    return res.status(500).send('Error loading shipping invoice');
  }
});

// [DELIVERY SERVICE] List delivery service types.
app.get('/delivery-services', requireAdmin, async (req, res) => {
  try {
    const resp = await axios.get(`${base_url}/delivery-services`);
    res.render('delivery-services', { deliveryServices: resp.data || [] });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Error loading delivery services');
  }
});

// [DELIVERY SERVICE] Render create-delivery-service form.
app.get("/create-delivery-service", requireAdmin, (req, res) => {
  res.render("create-delivery-service");
});

// [DELIVERY SERVICE] Create a delivery service record.
app.post("/create-delivery-service", requireAdmin, async (req, res) => {
  try {
    const data = {
      service_name: req.body.service_name
    };
    await axios.post(base_url + '/delivery-services', data);
    res.redirect("/delivery-services");
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Error creating delivery service');
  }
});

// [PAYMENT] List payments (filtered for non-admin users).
app.get('/payments', requireAuth, async (req, res) => {
  try {
    const resp = await axios.get(`${base_url}/payments`);
    let payments = resp.data || [];

    if (!req.currentUser.role || req.currentUser.role !== "admin") {
      const [packagesResp, deliveriesResp] = await Promise.all([
        axios.get(`${base_url}/packages`),
        axios.get(`${base_url}/deliveries`)
      ]);
      const myPackageIds = new Set(
        (packagesResp.data || [])
          .filter((p) => String(p.user_id) === String(req.currentUser.user_id))
          .map((p) => String(p.package_id))
      );
      const myDeliveryIds = new Set(
        (deliveriesResp.data || [])
          .filter((d) => myPackageIds.has(String(d.package_id)))
          .map((d) => String(d.delivery_id))
      );
      payments = payments.filter((p) => myDeliveryIds.has(String(p.delivery_id)));
    }

    const successMessage = req.query.paid === "1"
      ? "Payment completed and delivery marked as paid."
      : null;
    res.render('payments', {
      payments,
      message: req.query.message || successMessage
    });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Error loading payments');
  }
});

// [PAYMENT] Render pay-delivery page with ownership validation.
app.get('/pay-delivery/:deliveryId', requireAuth, async (req, res) => {
  try {
    const deliveryResp = await axios.get(`${base_url}/deliveries/${req.params.deliveryId}`);
    const delivery = deliveryResp.data;

    if (req.currentUser.role !== "admin") {
      const packagesResp = await axios.get(`${base_url}/packages`);
      const ownsDelivery = (packagesResp.data || []).some(
        (p) =>
          String(p.package_id) === String(delivery.package_id) &&
          String(p.user_id) === String(req.currentUser.user_id)
      );

      if (!ownsDelivery) {
        return res.status(403).render('access-denied', {
          message: "You can only pay your own deliveries."
        });
      }
    }

    const paymentsResp = await axios.get(`${base_url}/payments`);
    const existingPayment = (paymentsResp.data || []).find(
      (p) => String(p.delivery_id) === String(delivery.delivery_id)
    ) || null;

    res.render('pay-delivery', {
      delivery,
      existingPayment,
      error: req.query.error || null
    });
  } catch (err) {
    const status = err.response && err.response.status;
    if (status === 404) {
      return res.status(404).send('Delivery not found');
    }
    console.error(err.message);
    res.status(500).send('Error loading payment page');
  }
});

// [PAYMENT] Submit payment and update delivery status.
app.post('/pay-delivery/:deliveryId', requireAuth, async (req, res) => {
  try {
    if (req.currentUser.role !== "admin") {
      const [deliveryResp, packagesResp] = await Promise.all([
        axios.get(`${base_url}/deliveries/${req.params.deliveryId}`),
        axios.get(`${base_url}/packages`)
      ]);
      const delivery = deliveryResp.data;
      const ownsDelivery = (packagesResp.data || []).some(
        (p) =>
          String(p.package_id) === String(delivery.package_id) &&
          String(p.user_id) === String(req.currentUser.user_id)
      );

      if (!ownsDelivery) {
        return res.status(403).render('access-denied', {
          message: "You can only pay your own deliveries."
        });
      }
    }

    const payload = {
      delivery_id: req.params.deliveryId,
      payment_method: req.body.payment_method,
      transaction_ref: req.body.transaction_ref
    };
    await axios.post(`${base_url}/payments`, payload);
    res.redirect(withNotice(
      '/payments',
      'Payment completed and delivery marked as paid.',
      'success'
    ));
  } catch (err) {
    const apiMessage = err.response && err.response.data && err.response.data.message;
    const message = apiMessage || 'Payment failed';
    res.redirect(withNotice(`/pay-delivery/${req.params.deliveryId}`, message, "error"));
  }
});

// [USER] Render create-user form.
app.get("/create", requireAdmin, (req, res) => {
  res.render("create");
});

// [USER] Create a new user account.
app.post("/create", requireAdmin, async (req, res) => {
  try {
    const data = {
      name: req.body.name,
      email: req.body.email,
      password: req.body.password,
      phone: req.body.phone,
      role: normalizeRole(req.body.role)
    };
    await axios.post(base_url + '/users', data);
    res.redirect("/");
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Error creating user');
  }
});

// [USER] Render update-user form.
app.get("/update/:id", requireAdmin, async (req, res) => {
  try {
    const response = await axios.get(base_url + '/users/' + req.params.id);
    res.render("update", { user: response.data });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Error loading update page');
  }
});

// [USER] Update existing user fields and role.
app.post("/update/:id", requireAdmin, async (req, res) => {
  try {
    const data = {
      name: req.body.name,
      email: req.body.email,
      phone: req.body.phone,
      role: normalizeRole(req.body.role)
    };
    await axios.put(base_url + '/users/' + req.params.id, data);
    res.redirect("/");
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Error updating user');
  }
});

// [USER] Delete user by id.
app.get("/delete/:id", requireAdmin, async (req, res) => {
  try {
    await axios.delete(base_url + '/users/' + req.params.id);
    res.redirect("/");
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Error deleting user');
  }
});

// [PACKAGE] Render create-package form with user/delivery service options.
app.get("/create-package", requireAdmin, async (req, res) => {
  try {
    const usersResp = await axios.get(base_url + '/users');
    const servicesResp = await axios.get(base_url + '/delivery-services');
    res.render("create-package", {
      users: usersResp.data,
      deliveryServices: servicesResp.data,
      error: null,
      values: {
        tracking_number: "",
        user_id: "",
        service_id: ""
      }
    });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Error loading create package page');
  }
});

// [PACKAGE] Validate and create a package record.
app.post("/create-package", requireAdmin, async (req, res) => {
  const trackingNumber = String(req.body.tracking_number || req.body.meter_reading || "").trim();
  const userId = String(req.body.user_id || "").trim();
  const serviceId = String(req.body.service_id || "").trim();
  const data = {
    tracking_number: trackingNumber,
    user_id: userId,
    service_id: serviceId
  };

  try {
    await axios.post(base_url + '/packages', data);
    res.redirect("/packages");
  } catch (err) {
    const apiMessage = err.response && err.response.data && err.response.data.message;
    const message = apiMessage || "Error creating package";
    console.error('Create package failed:', message);

    try {
      const [usersResp, servicesResp] = await Promise.all([
        axios.get(base_url + '/users'),
        axios.get(base_url + '/delivery-services')
      ]);
      return res.status(400).render("create-package", {
        users: usersResp.data || [],
        deliveryServices: servicesResp.data || [],
        error: message,
        values: data
      });
    } catch (loadErr) {
      console.error('Create package fallback load failed:', loadErr.message);
      return res.status(500).send(message);
    }
  }
});

// [DELIVERY] Render create-delivery form.
app.get("/create-delivery", requireAdmin, async (req, res) => {
  try {
    const packagesResp = await axios.get(base_url + '/packages');
    res.render("create-delivery", { packages: packagesResp.data });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Error loading create delivery page');
  }
});

// [DELIVERY] Create delivery record for a package.
app.post("/create-delivery", requireAdmin, async (req, res) => {
  try {
    const data = {
      package_id: req.body.package_id,
      delivery_date: req.body.delivery_date,
      amount: req.body.amount,
      due_date: req.body.due_date,
      status: req.body.status || 'unpaid'
    };
    await axios.post(base_url + '/deliveries', data);
    res.redirect("/deliveries");
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Error creating delivery');
  }
});

app.listen(5500, () => {
  console.log(`Client running at http://localhost:5500`);
});
