/**
 * index.js
 * Main entry point for domain audit tool.
 * Console output format matches the regex patterns in Index.html parseLogLine().
 */

process.setMaxListeners(20);

const originalTimeout = setTimeout;
global.setTimeout = function(callback, ms) {
  return originalTimeout(callback, Math.max(1, ms || 0));
};

// Internal modules
const { loadEnv }         = require('./config/env-loader');
const { launchBrowser, createNewPage } = require('./utils/browser');

// Services
const { runSSLLabs }      = require('./services/ssl-labs');
const { runSucuri }       = require('./services/sucuri');
const { runPageSpeed }    = require('./services/pagespeed');
const { runPingdom }      = require('./services/pingdom');
const { runWhatsMyDNS }   = require('./services/dns');
const { runPageRank }     = require('./services/pagerank');
const { runServerChecks } = require('./services/server-checks');

// Load environment variables
loadEnv();

// Parse command line arguments
const domain = process.argv[2];
const DEBUG  = process.argv.includes('--debug');

if (!domain) {
  console.log(JSON.stringify({ error: 'No domain provided' }));
  process.exit(1);
}

const sslDelay = parseInt(process.env.SSL_QUEUE_DELAY_MS || '0', 10);

// ─── Tool definitions ─────────────────────────────────────────────────────────

const TOOLS = [
  { id: 'ssl',       label: 'SSL',        icon: '🔒' },
  { id: 'sucuri',    label: 'Security',   icon: '🛡️ ' },
  { id: 'pagespeed', label: 'Page Speed', icon: '📈' },
  { id: 'pingdom',   label: 'Page Ping',  icon: '📊' },
  { id: 'dns',       label: 'DNS',        icon: '🌐' },
  { id: 'pagerank',  label: 'Page Rank',  icon: '🔍' },
  { id: 'server',    label: 'Server',     icon: '🖥️ ' },
];

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatDuration(ms) {
  const totalSec = Math.round(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return mins === 0 ? `${secs} sec` : `${mins} min ${secs} sec`;
}

// ─── Per-tool summary lines — MUST match parseLogLine() regex in Index.html ──
//
//  SSL:       regex: /SSL.*?Grade[:\s]+([A-F][+-]?)/i
//  Sucuri:    regex: /Shield[:\s]+(CLEAN|INFECTED|BLACKLISTED|UNKNOWN)/i
//             regex: /Not Blacklisted/i  or  /Blacklisted on (\d+) provider/i
//  PageSpeed: regex: /Perf[:\s]+(\d+)/i  /Access[:\s]+(\d+)/i  /Best[:\s]+(\d+)/i  /SEO[:\s]+(\d+)/i
//  Pingdom:   regex: /Ping[:\s]+([A-F][+-]?\s*\d+)/i   /Load[:\s]+(\d[\d.]*\s*(?:ms|s))/i
//  DNS:       regex: /DNS[:\s]+(\d+)\/(\d+)(?:[^(]*\(([^)]+)\))?/i
//  Server:    regex: /IP[:\s]+([\d.]+)/   /SPF[:\s]+(OK|WARN|FAIL|Missing)/i   /DMARC[:\s]+(OK|WARN|FAIL|Missing)/i
//  PageRank:  regex: /Integer[:\s]+(\d+)/i  /Decimal[:\s]+([\d.]+)/i  /Rank[:\s]+(\d+)/i

function emitSummaryLine(id, result) {
  const ok = result.status !== 'FAILED';
  const d  = result.data || {};

  switch (id) {
    case 'ssl':
      // regex: /SSL.*?Grade[:\s]+([A-F][+-]?)/i
      console.log(`🔒 SSL Grade: ${d.overallGrade || 'N/A'} | Endpoints: ${d.summary?.totalEndpoints || 0}`);
      break;

    case 'sucuri': {
      const status = d.overallStatus || 'UNKNOWN';
      // regex: /Shield[:\s]+(CLEAN|INFECTED|BLACKLISTED|UNKNOWN)/i — status must come right after "Shield: "
      console.log(`🛡️  Shield: ${status} | ${d.malware?.status || 'N/A'}`);
      // Emit blacklist line so the regex picks it up
      if (d.blacklist?.isBlacklisted) {
        console.log(`Blacklisted on ${d.blacklist.blacklistedOn} provider(s)`);
      } else {
        console.log(`Not Blacklisted`);
      }
      break;
    }

    case 'pagespeed': {
      const s = d.scores || {};
      console.log(`📈 Speed: Perf: ${s.performance ?? 'N/A'} | Access: ${s.accessibility ?? 'N/A'} | Best: ${s.bestPractices ?? 'N/A'} | SEO: ${s.seo ?? 'N/A'}`);
      break;
    }

    case 'pingdom': {
      // regex: /Ping[:\s]+([A-F][+-]?\s*\d+)/i — grade must come right after "Ping: "
      // regex: /Load[:\s]+(\d[\d.]*\s*(?:ms|s))/i
      const grade = d.gradeLetter && d.gradeNumber != null ? `${d.gradeLetter}${d.gradeNumber}` : (d.performanceGrade || 'N/A');
      console.log(`📊 Ping: ${grade} | Load: ${d.loadTime || 'N/A'}`);
      break;
    }

    case 'dns':
      // regex: /DNS[:\s]+(\d+)\/(\d+)(?:[^(]*\(([^)]+)\))?/i
      console.log(`🌐 DNS: ${d.propagated ?? 0}/${d.totalServers ?? 0} (${d.propagationRate || '0%'})`);
      break;

    case 'pagerank':
      if (d.page_rank_integer != null) {
        // regex: /Integer[:\s]+(\d+)/i  /Decimal[:\s]+([\d.]+)/i  /Rank[:\s]+(\d+)/i
        console.log(`🔍 Rank: Integer: ${d.page_rank_integer} | Decimal: ${d.page_rank_decimal ?? 'N/A'} | Rank: ${d.rank ?? 'N/A'}`);
      } else {
        console.log(`🔍 Rank: SKIPPED — ${result.error || 'No API key'}`);
      }
      break;

    case 'server':
      // regex: /IP[:\s]+([\d.]+)/  /SPF[:\s]+(OK|WARN|FAIL|Missing)/i  /DMARC[:\s]+(OK|WARN|FAIL|Missing)/i
      console.log(`🖥️  Server: IP: ${d.ip || 'N/A'} | SPF: ${d.spf || 'Missing'} | DMARC: ${d.dmarc || 'Missing'} | MX: ${d.mx || 'Missing'}`);
      break;
  }
}

// ─── Progress line (shown as each tool completes) ────────────────────────────

let completedCount = 0;

function onToolDone(toolIndex, result, elapsed) {
  completedCount++;
  const tool  = TOOLS[toolIndex];
  const num   = toolIndex + 1;
  const ok    = result.status !== 'FAILED';
  const icon  = ok ? '✅' : '❌';
  const label = tool.label.padEnd(10);

  // Progress line (shown in terminal)
  console.log(`  ${num} of 7  ${tool.icon} ${label}  ${icon} done   (${elapsed})`);
  console.log(`  ${completedCount} of 7 complete`);

  // Data summary line (parsed by Index.html parseLogLine)
  emitSummaryLine(tool.id, result);
}

// ─── Run a single tool ────────────────────────────────────────────────────────

async function runTool(id, index, fn, ...args) {
  const start = Date.now();
  try {
    const result  = await fn(...args);
    const elapsed = formatDuration(Date.now() - start);
    onToolDone(index, result, elapsed);
    return result;
  } catch (err) {
    const elapsed    = formatDuration(Date.now() - start);
    const fakeResult = { status: 'FAILED', error: err.message, data: {} };
    onToolDone(index, fakeResult, elapsed);
    return fakeResult;
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`▶  Checking: ${domain}`);

  const browser = await launchBrowser();
  const newTab  = () => createNewPage(browser);
  const wait    = (ms) => new Promise(r => setTimeout(r, ms));

  const context = {
    domain,
    paths: {},
    DEBUG,
    wait,
    browser,
    newTab,
    sslDelay,
    env: process.env,
  };

  // All 7 tools run simultaneously; each prints its lines when done
  await Promise.all([
    runTool('ssl',       0, runSSLLabs,     domain, context),
    runTool('sucuri',    1, runSucuri,       domain, context),
    runTool('pagespeed', 2, runPageSpeed,    domain, context),
    runTool('pingdom',   3, runPingdom,      domain, context),
    runTool('dns',       4, runWhatsMyDNS,   domain, context),
    runTool('pagerank',  5, runPageRank,     domain, context),
    runTool('server',    6, runServerChecks, domain, context),
  ]);

  await browser.close();

  console.log(`\n  ✅ All done — ${domain}`);
}

main().catch(err => {
  console.error('\n❌ Fatal error:', err.message);
  process.exit(1);
});