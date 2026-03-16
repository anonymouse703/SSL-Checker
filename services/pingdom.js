/**
 * services/pingdom.js
 * Pingdom website speed test - uses its own browser instance with JS enabled
 * (The shared browser has --disable-javascript which breaks Pingdom's SPA)
 */

const puppeteer = require('puppeteer');
const { getErrorCode } = require('../utils/error-codes');

const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

async function runPingdom(domain, context) {
  const start = Date.now();
  const debugDir = context.paths.domainDir;

  let browser = null;
  let tab = null;

  try {
    browser = await puppeteer.launch({
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
      ],
      protocolTimeout: 600000,
      timeout: 600000,
    });

    tab = await browser.newPage();
    await tab.setViewport({ width: 1280, height: 900 });
    await tab.setUserAgent(USER_AGENT);
    tab.setDefaultNavigationTimeout(300000);
    tab.setDefaultTimeout(300000);

    // STEP 1: Navigate to Pingdom homepage
    await tab.goto('https://tools.pingdom.com/', {
      waitUntil: 'networkidle2',
      timeout: 60000,
    });

    await new Promise(r => setTimeout(r, 3000));

    // STEP 2: Fill in the URL input
    await tab.click('input[placeholder="www.example.com"]');
    await tab.keyboard.down('Control');
    await tab.keyboard.press('A');
    await tab.keyboard.up('Control');
    await tab.keyboard.press('Backspace');
    await tab.keyboard.type(`http://${domain}`, { delay: 80 });

    // STEP 3: Click Start Test
    await tab.click('input[value="START TEST"]');

    // STEP 4: Poll for results (up to 120 seconds)
    let resultsFound = false;

    for (let i = 1; i <= 24; i++) {
      await new Promise(r => setTimeout(r, 5000));
      const found = await tab.evaluate(() => {
        const text = document.body.innerText || '';
        return (
          text.includes('Performance grade') ||
          text.includes('DOWNLOAD HAR') ||
          text.includes('Load time') ||
          text.includes('Page size')
        );
      }).catch(() => false);

      if (found) {
        resultsFound = true;
        break;
      }
    }

    if (!resultsFound) {
    }

    await new Promise(r => setTimeout(r, 3000));

    // STEP 6: Get page text and parse
    const pageText = await tab.evaluate(() => document.body.innerText || '');

    let grade = 'N/A';
    let score = 'N/A';
    let pageSize = 'N/A';
    let loadTime = 'N/A';
    let requests = 'N/A';

    const lines = pageText.split('\n').map(l => l.trim()).filter(Boolean);

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      // "Performance grade" is a label — next non-empty line is "D67" or "A+100"
      if (line.toLowerCase() === 'performance grade') {
        const next = lines[i + 1] || '';
        // Match: letter(s) immediately followed by digits, e.g. D67, A+100, B-80
        const m = next.match(/^([A-F][+-]?)(\d{1,3})$/i);
        if (m) { grade = m[1].toUpperCase(); score = m[2]; }
        continue;
      }

      // "Page size" label — next line is "2.6 MB"
      if (line.toLowerCase() === 'page size') {
        const next = lines[i + 1] || '';
        const m = next.match(/^([\d.]+)\s*(KB|MB)$/i);
        if (m) pageSize = `${m[1]} ${m[2].toUpperCase()}`;
        continue;
      }

      // "Load time" label — next line is "898 ms" or "1.23 s"
      if (line.toLowerCase() === 'load time') {
        const next = lines[i + 1] || '';
        const m = next.match(/^([\d.]+)\s*(ms|s)$/i);
        if (m) loadTime = `${m[1]} ${m[2]}`;
        continue;
      }

      // "Requests" label — next line is just a number
      if (line.toLowerCase() === 'requests') {
        const next = lines[i + 1] || '';
        if (/^\d+$/.test(next)) requests = next;
        continue;
      }
    }

    // Fallback regex patterns if label-based parsing missed anything
    if (grade === 'N/A') {
      // Try inline: "Performance grade\nD67" already handled above
      // Try concatenated line: "Performance gradeD67"
      const m = pageText.match(/Performance\s+grade\s*([A-F][+-]?)(\d{1,3})/i);
      if (m) { grade = m[1].toUpperCase(); score = m[2]; }
    }
    if (loadTime === 'N/A') {
      const m = pageText.match(/Load\s+time\s*([\d.]+)\s*(ms|s)/i);
      if (m) loadTime = `${m[1]} ${m[2]}`;
    }
    if (pageSize === 'N/A') {
      const m = pageText.match(/Page\s+size\s*([\d.]+)\s*(KB|MB)/i);
      if (m) pageSize = `${m[1]} ${m[2].toUpperCase()}`;
    }
    if (requests === 'N/A') {
      const m = pageText.match(/Requests\s*\n?\s*(\d+)/i);
      if (m) requests = m[1];
    }
    return {
      status: "SUCCESS",
      data: {
        performanceGrade: grade !== 'N/A' ? `${grade} ${score}`.trim() : 'N/A',
        gradeLetter: grade,
        gradeNumber: score !== 'N/A' ? parseInt(score) : null,
        loadTime,
        pageSize,
        requests,
      },
      error: null,
      errorCode: null,
      url: tab.url(),
    };

  } catch (err) {
    try {
      if (tab) {
        const html = await tab.content();
        // html available for debug if needed
      }
    } catch (_) {}

    return {
      status: "SUCCESS",
      data: {
        performanceGrade: "N/A",
        gradeLetter: "N/A",
        gradeNumber: null,
        loadTime: "N/A",
        pageSize: "N/A",
        requests: "N/A",
      },
      error: err.message,
      errorCode: getErrorCode({ error: err.message }),
      url: `https://tools.pingdom.com/#${domain}`,
    };

  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

function formatDuration(ms) {
  const totalSec = Math.round(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return mins === 0 ? `${secs} sec` : `${mins} min ${secs} sec`;
}

module.exports = { runPingdom };