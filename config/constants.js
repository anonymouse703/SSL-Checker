module.exports = {

  USER_AGENT: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",

  TIMEOUTS: {
    SSL_API_POLL: 20000,
    SSL_BROWSER: 600000,
    PAGE_LOAD: 60000,
    SELECTOR_WAIT: 45000,
  },

  GRADE_ORDER: ["A+", "A", "A-", "B", "C", "D", "E", "F", "T", "M"],

  ENDPOINTS: {
    SSL_LABS_API: "https://api.ssllabs.com/api/v3/analyze",
    SSL_LABS_WEB: "https://www.ssllabs.com/ssltest/analyze.html",
    SUCURI_API: "https://sitecheck.sucuri.net/api/v3",
    PAGESPEED_API: "https://www.googleapis.com/pagespeedonline/v5/runPagespeed",
    PAGERANK_API: "https://openpagerank.com/api/v1.0/getPageRank",
    WHATSMYDNS: "https://www.whatsmydns.net/#A",
    DNS_CHECKER: "https://dnschecker.org/#A",
    PINGDOM: "https://tools.pingdom.com/",
  },

  SSH_CONFIG: {
    host: '65.49.9.241',
    port: '44781',
    user: 'ind'
  },

  SSL_LABS: {
    MAX_RETRIES: 4,
    MAX_API_POLLS: 15,
    POLL_INTERVAL: 8000,
    BASE_RETRY_DELAY: 15000,
  },

};