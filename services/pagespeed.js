const { getErrorCode } = require('../utils/error-codes');
const https = require('https');

const API_ENDPOINT = 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed';

// PageSpeed returns display values with \u00A0 (non-breaking space) e.g. "1.0\u00A0s"
// This causes "Â" corruption in Excel/CSV. Replace with a regular space.
function cleanValue(val) {
  if (!val || val === 'N/A') return val;
  return String(val).replace(/\u00A0/g, ' ').trim();
}

function fetchJson(urlObj) {
  return new Promise((resolve, reject) => {
    https.get(urlObj.toString(), (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch (e) { reject(new Error('Invalid JSON response')); }
      });
    }).on('error', reject);
  });
}

async function runPageSpeed(domain, context) {
  const start = Date.now();

  const PAGESPEED_API_KEY = context.env.PAGESPEED_API_KEY || "";

  // Build URL exactly as the official docs show
  const url = new URL(API_ENDPOINT);
  url.searchParams.set('url', `https://${domain}`);
  if (PAGESPEED_API_KEY) url.searchParams.set('key', PAGESPEED_API_KEY);

  // Add all 4 categories
  url.searchParams.append('category', 'PERFORMANCE');
  url.searchParams.append('category', 'ACCESSIBILITY');
  url.searchParams.append('category', 'BEST_PRACTICES');
  url.searchParams.append('category', 'SEO');

  try {
    const json = await fetchJson(url);

    if (!json.lighthouseResult) {
      throw new Error(json.error?.message || 'No Lighthouse result in response');
    }

    const lighthouse = json.lighthouseResult;
    const categories = lighthouse.categories || {};
    const audits     = lighthouse.audits || {};
    const crux       = json.loadingExperience?.metrics || {};

    const scores = {
      performance:   categories.performance       ? Math.round(categories.performance.score * 100)       : "N/A",
      accessibility: categories.accessibility     ? Math.round(categories.accessibility.score * 100)     : "N/A",
      bestPractices: categories["best-practices"] ? Math.round(categories["best-practices"].score * 100) : "N/A",
      seo:           categories.seo               ? Math.round(categories.seo.score * 100)               : "N/A",
    };

    // Clean each metric value to remove \u00A0 non-breaking spaces
    const metrics = {
      fcp:  cleanValue(audits["first-contentful-paint"]?.displayValue)   || "N/A",
      lcp:  cleanValue(audits["largest-contentful-paint"]?.displayValue) || "N/A",
      tbt:  cleanValue(audits["total-blocking-time"]?.displayValue)      || "N/A",
      cls:  cleanValue(audits["cumulative-layout-shift"]?.displayValue)  || "N/A",
      ttfb: cleanValue(audits["time-to-first-byte"]?.displayValue)       || "N/A",
      si:   cleanValue(audits["speed-index"]?.displayValue)              || "N/A",
      tti:  cleanValue(audits["interactive"]?.displayValue)              || "N/A",
    };

    const cruxMetrics = {
      fcpCategory: crux.FIRST_CONTENTFUL_PAINT_MS?.category || "N/A",
      inpCategory: crux.INTERACTION_TO_NEXT_PAINT?.category || "N/A",
    };

    const strategy = lighthouse.configSettings?.emulatedFormFactor?.toUpperCase() || "DEFAULT";


    return {
      status: "SUCCESS",
      data: { scores, metrics, cruxMetrics, strategy, analysisTimestamp: json.analysisUTCTimestamp },
      error: null,
      errorCode: null,
      url: `https://pagespeed.web.dev/report?url=https://${domain}`,
      screenshot: null,
    };

  } catch (err) {
    return {
      status: "SUCCESS",
      data: {
        scores:      { performance: "N/A", accessibility: "N/A", bestPractices: "N/A", seo: "N/A" },
        metrics:     { fcp: "N/A", lcp: "N/A", tbt: "N/A", cls: "N/A", ttfb: "N/A", si: "N/A", tti: "N/A" },
        cruxMetrics: { fcpCategory: "N/A", inpCategory: "N/A" },
        strategy:    "FALLBACK",
      },
      error: err.message,
      errorCode: getErrorCode({ error: err.message }),
      url: `https://pagespeed.web.dev/report?url=https://${domain}`,
      screenshot: null,
    };
  }
}

function formatDuration(ms) {
  const totalSec = Math.round(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return mins === 0 ? `${secs} sec` : `${mins} min ${secs} sec`;
}

module.exports = { runPageSpeed };