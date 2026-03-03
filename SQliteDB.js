const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const app = express();

app.use(express.json());

const ALLOWED_USER_ROLES = new Set(['admin', 'user']);

// [AUTH] Normalize role input to supported values.
function normalizeUserRole(role) {
  const input = String(role || '').toLowerCase().trim();
  return ALLOWED_USER_ROLES.has(input) ? input : 'user';
}

// ==========================
// CONNECT DATABASE
// ==========================
const db = new sqlite3.Database("./Database/postal_delivery.db");

db.serialize(() => {
  db.run("PRAGMA foreign_keys = ON");

  // USERS
  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      user_id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password TEXT NOT NULL,
      phone TEXT,
      role TEXT NOT NULL DEFAULT 'user',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Backward compatibility for existing DBs created before role existed.
  db.run(`ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user'`, (alterErr) => {
    const message = String(alterErr && alterErr.message ? alterErr.message : '').toLowerCase();
    const duplicateColumn = message.includes('duplicate column name');
    if (alterErr && !duplicateColumn) {
      console.error('Failed to ensure users.role column:', alterErr.message);
    }

    db.run(
      `INSERT INTO users (name,email,password,phone,role)
       SELECT ?,?,?,?,?
       WHERE NOT EXISTS (SELECT 1 FROM users WHERE lower(email) = lower(?))`,
      ['System Administrator', 'admin@postal.local', 'admin123', null, 'admin', 'admin@postal.local']
    );

    db.run(
      `INSERT INTO users (name,email,password,phone,role)
       SELECT ?,?,?,?,?
       WHERE NOT EXISTS (SELECT 1 FROM users WHERE lower(email) = lower(?))`,
      ['Normal User', 'user@postal.local', 'user123', null, 'user', 'user@postal.local']
    );
  });

  // DELIVERY_SERVICES (formerly utilities)
  db.run(`
    CREATE TABLE IF NOT EXISTS delivery_services (
      service_id INTEGER PRIMARY KEY AUTOINCREMENT,
      service_name TEXT NOT NULL UNIQUE
    )
  `);

  // PACKAGES (formerly meters)
  db.run(`
    CREATE TABLE IF NOT EXISTS packages (
      package_id INTEGER PRIMARY KEY AUTOINCREMENT,
      tracking_number TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL,
      service_id INTEGER NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE,
      FOREIGN KEY (service_id) REFERENCES delivery_services(service_id)
    )
  `);

  // DELIVERIES (formerly bills)
  db.run(`
    CREATE TABLE IF NOT EXISTS deliveries (
      delivery_id INTEGER PRIMARY KEY AUTOINCREMENT,
      package_id INTEGER NOT NULL,
      delivery_date DATE NOT NULL,
      amount REAL NOT NULL,
      due_date DATE NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('paid','unpaid','overdue')),
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (package_id) REFERENCES packages(package_id) ON DELETE CASCADE
    )
  `);

  // PAYMENTS
  db.run(`
    CREATE TABLE IF NOT EXISTS payments (
      payment_id INTEGER PRIMARY KEY AUTOINCREMENT,
      delivery_id INTEGER NOT NULL UNIQUE,
      payment_method TEXT NOT NULL,
      payment_date DATETIME DEFAULT CURRENT_TIMESTAMP,
      transaction_ref TEXT UNIQUE,
      FOREIGN KEY (delivery_id) REFERENCES deliveries(delivery_id) ON DELETE CASCADE
    )
  `);
});

// ==========================
// GENERIC CRUD FUNCTION
// ==========================

// [CRUD] Return all rows from a table.
function getAll(table, res) {
  db.all(`SELECT * FROM ${table}`, [], (err, rows) => {
    if (err) return res.status(500).json(err);
    res.json(rows);
  });
}

// [CRUD] Return one row by id field.
function getById(table, idField, id, res) {
  db.get(`SELECT * FROM ${table} WHERE ${idField} = ?`, [id], (err, row) => {
    if (err) return res.status(500).json(err);
    if (!row) return res.status(404).json({ message: "Not found" });
    res.json(row);
  });
}

// [CRUD] Delete one row by id field.
function deleteById(table, idField, id, res) {
  db.run(`DELETE FROM ${table} WHERE ${idField} = ?`, [id], function (err) {
    if (err) return res.status(500).json(err);
    res.json({ deleted: this.changes });
  });
}

// ==========================
// USERS ROUTES
// ==========================
// [USER] Get all users (safe fields only).
app.get('/users', (req, res) => {
  db.all(
    `SELECT user_id, name, email, phone, role, created_at
     FROM users
     ORDER BY user_id ASC`,
    [],
    (err, rows) => {
      if (err) return res.status(500).json(err);
      res.json(rows);
    }
  );
});

// [USER] Get one user by id (safe fields only).
app.get('/users/:id', (req, res) => {
  db.get(
    `SELECT user_id, name, email, phone, role, created_at
     FROM users
     WHERE user_id = ?`,
    [req.params.id],
    (err, row) => {
      if (err) return res.status(500).json(err);
      if (!row) return res.status(404).json({ message: "Not found" });
      res.json(row);
    }
  );
});

// [AUTH] Validate credentials and return login payload.
app.post('/auth/login', (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');

  if (!email || !password) {
    return res.status(400).json({ message: 'Email and password are required' });
  }

  db.get(
    `SELECT user_id, name, email, phone, password, role FROM users WHERE lower(email) = lower(?)`,
    [email],
    (err, row) => {
      if (err) return res.status(500).json(err);
      if (!row || row.password !== password) {
        return res.status(401).json({ message: 'Invalid email or password' });
      }

      return res.json({
        user: {
          user_id: row.user_id,
          name: row.name,
          email: row.email,
          phone: row.phone,
          role: normalizeUserRole(row.role)
        }
      });
    }
  );
});

// [USER] Create a user with role normalization and duplicate checks.
app.post('/users', (req, res) => {
  const name = String(req.body.name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const phone = String(req.body.phone || '').trim() || null;
  const role = normalizeUserRole(req.body.role);

  if (!name || !email || !password) {
    return res.status(400).json({ message: 'name, email and password are required' });
  }

  db.run(
    `INSERT INTO users (name,email,password,phone,role) VALUES (?,?,?,?,?)`,
    [name, email, password, phone, role],
    function (err) {
      if (err) {
        const message = String(err.message || '').toLowerCase();
        if (message.includes('unique constraint failed: users.email')) {
          return res.status(409).json({ message: 'Email already exists' });
        }
        return res.status(500).json(err);
      }
      res.json({ user_id: this.lastID, role });
    }
  );
});

// [USER] Update user profile and role.
app.put('/users/:id', (req, res) => {
  const name = String(req.body.name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const phone = String(req.body.phone || '').trim() || null;
  const role = typeof req.body.role === 'undefined' ? null : normalizeUserRole(req.body.role);

  if (!name || !email) {
    return res.status(400).json({ message: 'name and email are required' });
  }

  db.run(
    `UPDATE users SET name=?, email=?, phone=?, role=COALESCE(?, role) WHERE user_id=?`,
    [name, email, phone, role, req.params.id],
    function (err) {
      if (err) return res.status(500).json(err);
      res.json({ updated: this.changes });
    }
  );
});

// [USER] Delete user by id.
app.delete('/users/:id', (req, res) =>
  deleteById('users', 'user_id', req.params.id, res)
);

// ==========================
// DELIVERY SERVICES ROUTES (formerly utilities)
// ==========================
// [SERVICE] Get all delivery services.
app.get('/delivery-services', (req, res) => getAll('delivery_services', res));

// [SERVICE] Create delivery service.
app.post('/delivery-services', (req, res) => {
  db.run(
    `INSERT INTO delivery_services (service_name) VALUES (?)`,
    [req.body.service_name],
    function (err) {
      if (err) return res.status(500).json(err);
      res.json({ service_id: this.lastID });
    }
  );
});

// [SERVICE] Delete delivery service by id.
app.delete('/delivery-services/:id', (req, res) =>
  deleteById('delivery_services', 'service_id', req.params.id, res)
);

// ==========================
// PACKAGES ROUTES (formerly meters)
// ==========================
// [PACKAGE] Get all packages.
app.get('/packages', (req, res) => getAll('packages', res));

// [PACKAGE] Create package with unique/FK validation.
app.post('/packages', (req, res) => {
  const trackingNumber = String(req.body.tracking_number || "").trim();
  const userId = Number.parseInt(req.body.user_id, 10);
  const serviceId = Number.parseInt(req.body.service_id, 10);

  if (!trackingNumber) {
    return res.status(400).json({ message: "tracking_number is required" });
  }
  if (!Number.isFinite(userId) || userId <= 0) {
    return res.status(400).json({ message: "user_id must be a positive integer" });
  }
  if (!Number.isFinite(serviceId) || serviceId <= 0) {
    return res.status(400).json({ message: "service_id must be a positive integer" });
  }

  db.run(
    `INSERT INTO packages (tracking_number,user_id,service_id) VALUES (?,?,?)`,
    [trackingNumber, userId, serviceId],
    function (err) {
      if (err) {
        const rawMessage = String(err.message || "").toLowerCase();
        if (rawMessage.includes("unique constraint failed: packages.tracking_number")) {
          return res.status(409).json({ message: "Tracking number already exists" });
        }
        if (rawMessage.includes("foreign key constraint failed")) {
          return res.status(400).json({ message: "Selected user or delivery service does not exist" });
        }
        if (rawMessage.includes("not null constraint failed")) {
          return res.status(400).json({ message: "tracking_number, user_id and service_id are required" });
        }
        return res.status(500).json(err);
      }
      res.json({ package_id: this.lastID });
    }
  );
});

// [PACKAGE] Delete package by id.
app.delete('/packages/:id', (req, res) =>
  deleteById('packages', 'package_id', req.params.id, res)
);

// ==========================
// DELIVERIES ROUTES (formerly bills)
// ==========================
// [DELIVERY] Get all deliveries.
app.get('/deliveries', (req, res) => getAll('deliveries', res));

// [DELIVERY] Get delivery by id.
app.get('/deliveries/:id', (req, res) => getById('deliveries', 'delivery_id', req.params.id, res));

// [DELIVERY] Create delivery.
app.post('/deliveries', (req, res) => {
  const { package_id, delivery_date, amount, due_date, status } = req.body;
  db.run(
    `INSERT INTO deliveries (package_id,delivery_date,amount,due_date,status)
     VALUES (?,?,?,?,?)`,
    [package_id, delivery_date, amount, due_date, status],
    function (err) {
      if (err) return res.status(500).json(err);
      res.json({ delivery_id: this.lastID });
    }
  );
});

// [DELIVERY] Delete delivery by id.
app.delete('/deliveries/:id', (req, res) =>
  deleteById('deliveries', 'delivery_id', req.params.id, res)
);

// ==========================
// PAYMENTS ROUTES
// ==========================
// [PAYMENT] Get all payments.
app.get('/payments', (req, res) => getAll('payments', res));

// [PAYMENT] Create payment transaction and mark delivery as paid.
app.post('/payments', (req, res) => {
  const { delivery_id, payment_method, transaction_ref } = req.body;
  const normalizedDeliveryId = Number.parseInt(delivery_id, 10);
  const normalizedMethod = String(payment_method || "").trim();
  const normalizedRef = String(transaction_ref || "").trim() || null;

  if (!Number.isFinite(normalizedDeliveryId) || normalizedDeliveryId <= 0) {
    return res.status(400).json({ message: "Invalid delivery_id" });
  }
  if (!normalizedMethod) {
    return res.status(400).json({ message: "payment_method is required" });
  }

  db.get(
    `SELECT delivery_id, status FROM deliveries WHERE delivery_id = ?`,
    [normalizedDeliveryId],
    (deliveryErr, delivery) => {
      if (deliveryErr) return res.status(500).json(deliveryErr);
      if (!delivery) return res.status(404).json({ message: "Delivery not found" });
      if (String(delivery.status || "").toLowerCase() === "paid") {
        return res.status(409).json({ message: "Delivery is already paid" });
      }

      db.serialize(() => {
        db.run("BEGIN TRANSACTION");

        db.run(
          `INSERT INTO payments (delivery_id,payment_method,transaction_ref)
           VALUES (?,?,?)`,
          [normalizedDeliveryId, normalizedMethod, normalizedRef],
          function (insertErr) {
            if (insertErr) {
              const status = String(insertErr.code || "").includes("CONSTRAINT") ? 409 : 500;
              const payload = status === 409
                ? { message: "Payment already exists or transaction reference is duplicated" }
                : insertErr;
              return db.run("ROLLBACK", () => res.status(status).json(payload));
            }

            const paymentId = this.lastID;
            db.run(
              `UPDATE deliveries SET status = 'paid' WHERE delivery_id = ?`,
              [normalizedDeliveryId],
              function (updateErr) {
                if (updateErr) {
                  return db.run("ROLLBACK", () => res.status(500).json(updateErr));
                }
                if (!this.changes) {
                  return db.run("ROLLBACK", () => res.status(404).json({ message: "Delivery not found during update" }));
                }

                db.run("COMMIT", (commitErr) => {
                  if (commitErr) {
                    return db.run("ROLLBACK", () => res.status(500).json(commitErr));
                  }
                  res.json({
                    payment_id: paymentId,
                    delivery_id: normalizedDeliveryId,
                    delivery_status: "paid"
                  });
                });
              }
            );
          }
        );
      });
    }
  );
});

// [PAYMENT] Delete payment by id.
app.delete('/payments/:id', (req, res) =>
  deleteById('payments', 'payment_id', req.params.id, res)
);

// ==========================
// START SERVER
// ==========================
const PORT = Number.parseInt(process.env.PORT, 10) || 4000;
const HOST = process.env.HOST || '0.0.0.0';

const server = app.listen(PORT, HOST, () => {
  console.log(`Postal Delivery System API running on http://localhost:${PORT} (pid: ${process.pid})`);
});

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Stop the existing process or choose another port.`);
  } else {
    console.error('Failed to start server:', err);
  }
  process.exit(1);
});
