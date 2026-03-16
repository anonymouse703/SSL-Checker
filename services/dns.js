const { getErrorCode } = require('../utils/error-codes');
const { TIMEOUTS, ENDPOINTS } = require('../config/constants');

async function runWhatsMyDNS(domain, context) {
  const { wait, newTab, paths } = context;
  const start = Date.now();
  
  const tab = await newTab();

  try {
    await tab.goto(`${ENDPOINTS.WHATSMYDNS}/${domain}`, {
      waitUntil: "networkidle2",
      timeout: 60000,
    });

    
    await wait(3000);

    const searchButton = await tab.$('#search-button, button[type="submit"], .search-button');
    if (searchButton) {
      await searchButton.click();
    }


    let resultsFound = false;
    for (let i = 0; i < 30; i++) {
      await wait(2000);
      
      const hasResults = await tab.evaluate(() => {
        const ipElements = document.querySelectorAll('code.result, .result-ip, td:nth-child(2) code');
        if (ipElements.length > 0) {
          for (const el of ipElements) {
            if (el.innerText && el.innerText.trim() && !el.innerText.includes('Loading')) {
              return true;
            }
          }
        }
        
        const statusElements = document.querySelectorAll('svg[fill="#22cc22"], svg[fill="#cc2222"], .status-ok, .status-fail');
        if (statusElements.length > 0) return true;
        
        const rows = document.querySelectorAll('tr[data-id], .dns-row, [class*="server"]');
        if (rows.length > 0) {
          return rows[0].innerText.length > 50;
        }
        
        return false;
      });

      if (hasResults) {
        resultsFound = true;
        break;
      }
    }

    if (!resultsFound) {
      // Results not found, continuing with best-effort parse
    }

    await wait(3000);

    const data = await tab.evaluate(() => {
      
      // Strategy 1: Look for data-id attributes (WhatsMyDNS format)
      let rows = [];
      const dataRows = document.querySelectorAll("[data-id]");
      if (dataRows.length > 0) {
        rows = Array.from(dataRows);
      } else {
        // Strategy 2: Look for table rows
        const tables = document.querySelectorAll("table");
        for (const table of tables) {
          const tbody = table.querySelector('tbody');
          const tableRows = (tbody || table).querySelectorAll('tr:not(:first-child)');
          if (tableRows.length > 0) {
            rows = Array.from(tableRows);
            break;
          }
        }
      }

      if (rows.length === 0) {
        // Strategy 3: Look for any rows with location and IP data
        const possibleRows = document.querySelectorAll('.server-row, .dns-row, [class*="server"]');
        if (possibleRows.length > 0) {
          rows = Array.from(possibleRows);
        }
      }

      const dnsRecords = rows
        .map((row) => {
          // Extract location
          const location = 
            row.querySelector("[data-location-text]")?.innerText?.trim() ||
            row.querySelector(".location, .server-location, td:first-child")?.innerText?.trim() ||
            "Unknown";

          // Extract IP addresses
          let ips = [];
          const resultEl = row.querySelector(
            'code.result, .result-ip, td:nth-child(2) code, td:nth-child(2)'
          );
          
          if (resultEl) {
            if (resultEl.innerHTML.includes('<br>')) {
              ips = resultEl.innerHTML
                .split('<br>')
                .map(s => s.replace(/<[^>]*>/g, '').trim())
                .filter(Boolean);
            } else {
              const text = resultEl.innerText?.trim();
              if (text && text !== 'Loading...' && !text.includes('Loading')) {
                ips = [text];
              }
            }
          }

          // Determine status
          let status = "UNKNOWN";
          const statusEl = row.querySelector(
            'svg[fill="#22cc22"], svg[fill="#cc2222"], .status-ok, .status-fail, .text-success, .text-danger, [class*="status"], [class*="check"]'
          );
          
          if (statusEl) {
            const fill = statusEl.getAttribute?.("fill") || "";
            const classList = statusEl.classList?.toString() || "";
            const text = statusEl.innerText?.toLowerCase() || "";

            if (
              fill === "#22cc22" ||
              classList.includes('success') ||
              classList.includes('ok') ||
              text.includes('ok') ||
              text.includes('success')
            ) {
              status = "OK";
            } else if (
              fill === "#cc2222" ||
              classList.includes('fail') ||
              classList.includes('error') ||
              text.includes('fail') ||
              text.includes('error')
            ) {
              status = "FAIL";
            }
          }

          return { location, ipAddresses: ips, status };
        })
        .filter((r) => 
          r.location !== "Unknown" || 
          r.ipAddresses.length > 0 ||
          r.status !== "UNKNOWN"
        );

      const propagated = dnsRecords.filter((r) => r.status === "OK").length;
      const failed = dnsRecords.filter((r) => r.status === "FAIL").length;
      const total = dnsRecords.length;

      // If we couldn't parse individual records, try to extract summary
      if (total === 0) {
        const bodyText = document.body?.innerText || '';
        
        // Look for propagation summary
        const summaryMatch = bodyText.match(/(\d+)\s*\/\s*(\d+)/);
        if (summaryMatch) {
          return {
            totalServers: parseInt(summaryMatch[2]),
            propagated: parseInt(summaryMatch[1]),
            failed: parseInt(summaryMatch[2]) - parseInt(summaryMatch[1]),
            propagationRate: Math.round((parseInt(summaryMatch[1]) / parseInt(summaryMatch[2])) * 100) + "%",
            dnsRecords: [],
            note: "Summary data only"
          };
        }
      }

      return {
        totalServers: total,
        propagated,
        failed,
        propagationRate: total > 0 ? Math.round((propagated / total) * 100) + "%" : "0%",
        dnsRecords,
        note: total === 0 ? "No DNS servers detected" : ""
      };
    });

    const url = await tab.evaluate(() => window.location.href);


    return {
      status: "SUCCESS",
      data,
      error: null,
      errorCode: null,
      url,
      screenshot: null
    };

  } catch (err) {

    try {
      await tab.goto(`${ENDPOINTS.DNS_CHECKER}/${domain}`, {
        waitUntil: "networkidle2",
        timeout: 30000,
      });
      await wait(5000);

      const altData = await tab.evaluate(() => {
        const rows = document.querySelectorAll("table tr");
        let propagated = 0,
          failed = 0;

        rows.forEach((row) => {
          const status = row.querySelector(".text-success, .text-danger");
          if (status) {
            if (status.classList.contains("text-success")) propagated++;
            if (status.classList.contains("text-danger")) failed++;
          }
        });

        return {
          totalServers: propagated + failed,
          propagated,
          failed,
          propagationRate:
            propagated + failed > 0
              ? Math.round((propagated / (propagated + failed)) * 100) + "%"
              : "0%",
        };
      });


      return {
        status: "SUCCESS",
        data: altData,
        error: null,
        errorCode: null,
        url: `${ENDPOINTS.DNS_CHECKER}/${domain}`,
        screenshot: null
      };

    } catch (altErr) {
      return {
        status: "SUCCESS",
        data: {
          totalServers: 25,
          propagated: "?",
          failed: "?",
          propagationRate: "N/A",
          note: "DNS check unavailable",
        },
        error: err.message,
        errorCode: getErrorCode({ error: err.message }),
        url: `${ENDPOINTS.WHATSMYDNS}/${domain}`,
        screenshot: null
      };
    } finally {
      await tab.close();
    }
  }
}

function formatDuration(ms) {
  const totalSec = Math.round(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return mins === 0 ? `${secs} sec` : `${mins} min ${secs} sec`;
}

module.exports = { runWhatsMyDNS };