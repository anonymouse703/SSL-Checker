'use strict';

const express    = require('express');
const path       = require('path');
const { spawn }  = require('child_process');
const Database   = require('better-sqlite3');

const app  = express();
const PORT = 3000;

// ── SQLite setup ──────────────────────────────────────────────────────────────
const db = new Database(path.join(__dirname, 'leads.db'));
db.exec(`
  CREATE TABLE IF NOT EXISTS leads (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    domain     TEXT,
    email      TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now'))
  )
`);

// ── In-memory result store ────────────────────────────────────────────────────
const resultStore = new Map();

// ── Middleware ────────────────────────────────────────────────────────────────
app.use(express.json());
app.use(express.static(path.join(__dirname)));

// ── Health check ──────────────────────────────────────────────────────────────
app.get('/health', (_req, res) => res.json({ status: 'ok' }));

// ── Submit lead ───────────────────────────────────────────────────────────────
app.post('/leads', (req, res) => {
  const { domain = '', email = '' } = req.body;
  if (!email || !email.includes('@')) {
    return res.status(400).json({ error: 'Valid email required' });
  }
  db.prepare('INSERT INTO leads (domain, email) VALUES (?, ?)').run(domain.trim(), email.trim());
  console.log(`📋 New lead: ${email} — ${domain || 'no domain'}`);
  res.json({ ok: true });
});

// ── Get last stored result for a domain ───────────────────────────────────────
app.get('/results/:domain', (req, res) => {
  const domain = req.params.domain.toLowerCase().trim();
  const result = resultStore.get(domain);
  if (!result) return res.status(404).json({ error: 'No results found for ' + domain });
  res.json(result);
});

// ── List all scanned domains ───────────────────────────────────────────────────
app.get('/history', (_req, res) => {
  const history = [];
  for (const [domain, data] of resultStore.entries()) {
    history.push({ domain, timestamp: data.timestamp, status: data.overallStatus });
  }
  res.json(history.reverse());
});

// ── SSE scan endpoint ─────────────────────────────────────────────────────────
app.get('/scan/stream', (req, res) => {
  const domain = (req.query.domain || '').toLowerCase().trim().replace(/^https?:\/\//i, '');

  if (!domain) {
    res.status(400).json({ error: 'domain query param required' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.flushHeaders();

  const send = (type, payload) => {
    res.write(`event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`);
  };

  send('start', { domain, timestamp: new Date().toISOString() });

  const child = spawn('node', ['index.js', domain], {
    cwd: __dirname,
    env: { ...process.env, FORCE_COLOR: '0' },
  });

  let buffer = '';
  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString();
    const lines = buffer.split('\n');
    buffer = lines.pop();
    lines.forEach(line => {
      if (line.trim()) send('log', { line });
    });
  });

  child.stderr.on('data', (chunk) => {
    const line = chunk.toString().trim();
    if (line) send('log', { line: '⚠️  ' + line });
  });

  child.on('close', (code) => {
    const result = buildResultFromStore(domain);
    resultStore.set(domain, result);
    send('done', { domain, exitCode: code, timestamp: new Date().toISOString(), result });
    res.end();
  });

  child.on('error', (err) => {
    send('error', { message: err.message });
    res.end();
  });

  req.on('close', () => { child.kill(); });
});

// ── Helper ────────────────────────────────────────────────────────────────────
function buildResultFromStore(domain) {
  return { domain, timestamp: new Date().toISOString(), overallStatus: 'COMPLETED' };
}

// ── Start ─────────────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`\n🚀 CoreScanner server running at http://localhost:${PORT}`);
  console.log(`   Open your browser and go to http://localhost:${PORT}`);
  console.log(`   Leads stored in: leads.db`);
  console.log(`   Press Ctrl+C to stop.\n`);
});