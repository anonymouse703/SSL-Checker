const { httpGet } = require('../utils/http');
const { getErrorCode } = require('../utils/error-codes');
const { TIMEOUTS, GRADE_ORDER, ENDPOINTS, SSL_LABS } = require('../config/constants');

async function runSSLLabs(domain, context) {
  const { wait, newTab, DEBUG, paths, sslDelay } = context;
  const start = Date.now();
  
  
  // Apply stagger delay if specified
  if (sslDelay > 0) {
    await wait(sslDelay);
  }

  const isCapacityError = (d) => {
    if (!d || typeof d !== "object") return false;
    if (
      Array.isArray(d.errors) &&
      d.errors.some(
        (e) =>
          typeof e.message === "string" &&
          (e.message.toLowerCase().includes("capacity") ||
            e.message.toLowerCase().includes("try again") ||
            e.message.toLowerCase().includes("overloaded") ||
            e.message.toLowerCase().includes("too many")),
      )
    )
      return true;
    if (
      d.status === "ERROR" &&
      typeof d.statusMessage === "string" &&
      (d.statusMessage.toLowerCase().includes("capacity") ||
        d.statusMessage.toLowerCase().includes("try again"))
    )
      return true;
    if (
      typeof d.message === "string" &&
      (d.message.toLowerCase().includes("capacity") ||
        d.message.toLowerCase().includes("try again"))
    )
      return true;
    return false;
  };

  const sslFetch = async (url, label, maxRetries = SSL_LABS.MAX_RETRIES) => {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      let data;
      try {
        data = await httpGet(url);
      } catch (e) {
        if (attempt < maxRetries) {
          await wait(10000);
          continue;
        }
        return null;
      }
      if (!isCapacityError(data)) return data;
      const waitMs = Math.min(SSL_LABS.BASE_RETRY_DELAY * Math.pow(1.5, attempt - 1), 60000);
      if (attempt < maxRetries) await wait(waitMs);
    }
    return null;
  };

  const parseReady = (sslData) => {
    const endpoints = (sslData.endpoints || []).map((ep) => ({
      ipAddress: ep.ipAddress,
      grade: ep.grade,
      hasWarnings: ep.hasWarnings,
      isExceptional: ep.isExceptional,
      statusMessage: ep.statusMessage,
    }));
    const overallGrade =
      endpoints.length > 0
        ? endpoints.reduce(
            (worst, ep) =>
              GRADE_ORDER.indexOf(ep.grade) > GRADE_ORDER.indexOf(worst)
                ? ep.grade
                : worst,
            endpoints[0].grade,
          )
        : "N/A";
    return {
      overallGrade,
      host: sslData.host,
      status: sslData.status,
      endpoints,
      summary: {
        totalEndpoints: endpoints.length,
        allGrades: [...new Set(endpoints.map((e) => e.grade))].join(", "),
        anyWarnings: endpoints.some((e) => e.hasWarnings),
        anyExceptional: endpoints.some((e) => e.isExceptional),
      },
    };
  };

  async function runSSLLabsBrowser() {
    const tab = await newTab();
    try {
      const url = `${ENDPOINTS.SSL_LABS_WEB}?d=${domain}&hideResults=on&latest`;
      await tab.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });

      const deadline = Date.now() + TIMEOUTS.SSL_BROWSER;
      let pageState = "pending";
      let elapsedSec = 0;

      while (Date.now() < deadline) {
        await wait(SSL_LABS.POLL_INTERVAL);
        elapsedSec += SSL_LABS.POLL_INTERVAL / 1000;

        pageState = await tab.evaluate(() => {
          // Check for rating/grade first
          const rating = document.querySelector("#rating");
          if (rating && rating.innerText.trim().length > 0) {
            const gradeMatch = rating.innerText.match(/[A+][A-]?|[A-F]/);
            if (gradeMatch) return "ready";
          }

          // Check for endpoint data
          const endpointRows = document.querySelectorAll("#endpointData tr");
          if (endpointRows.length > 0) return "ready";

          // Check for error conditions
          const errBox = document.querySelector("#errorbox, #warningBox");
          if (errBox) {
            const errText = errBox.innerText.toLowerCase();
            if (errText.includes("no secure protocols")) return "nossl";
            if (errText.includes("dns resolution failed")) return "dns_fail";
            if (errText.includes("assessment failed")) return "failed";
            return "error";
          }

          // Check body text for common messages
          const body = document.body
            ? document.body.innerText.toLowerCase()
            : "";
          if (body.includes("assessment failed")) return "failed";
          if (body.includes("unable to connect")) return "failed";
          if (body.includes("no secure protocols")) return "nossl";
          if (body.includes("dns resolution failed")) return "dns_fail";

          return "pending";
        });

        const remaining = Math.round((deadline - Date.now()) / 1000);

        if (pageState !== "pending") break;
      }

      if (pageState === "pending") {
        throw new Error(
          `Browser scan timed out after ${TIMEOUTS.SSL_BROWSER / 60000} min`,
        );
      }

      if (pageState === "nossl") {
        return {
          overallGrade: "F",
          source: "browser",
          endpoints: [],
          summary: {
            totalEndpoints: 0,
            allGrades: "F",
            anyWarnings: true,
            anyExceptional: false,
          },
        };
      }

      if (pageState === "dns_fail") {
        throw new Error("DNS resolution failed — domain may not exist");
      }

      // Wait a bit more for any dynamic content
      await wait(3000);

      // Enhanced scraping with multiple strategies
      const scraped = await tab.evaluate(() => {
        const isGrade = (t) =>
          /^(A\+|A-|A|B|C|D|E|F|T|M)$/.test((t || "").trim());

        // Strategy 1: Get endpoints from table
        const endpoints = [];
        const endpointRows = document.querySelectorAll("#endpointData tr");
        for (const row of endpointRows) {
          const tds = Array.from(row.querySelectorAll("td"));
          if (tds.length < 2) continue;

          const ip = tds[0]?.innerText?.trim() || "";
          let grade = "";

          const gradeCell = tds[1];
          if (gradeCell) {
            grade = gradeCell.innerText.trim().split("\n")[0].trim();
            const gradeSpan = gradeCell.querySelector(
              ".grade, .rating, .score",
            );
            if (gradeSpan) grade = gradeSpan.innerText.trim();
          }

          if (ip && isGrade(grade)) {
            endpoints.push({ ipAddress: ip, grade });
          }
        }

        // Strategy 2: Look for rating box
        let ratingGrade = null;
        const ratingBox = document.querySelector("#rating");
        if (ratingBox) {
          const ratingText = ratingBox.innerText;
          const gradeMatch = ratingText.match(/(A\+|A-|A|B|C|D|E|F|T|M)/);
          if (gradeMatch) ratingGrade = gradeMatch[1];
        }

        // Strategy 3: Look for any grade in the page
        let pageGrade = null;
        if (!ratingGrade && endpoints.length === 0) {
          const bodyText = document.body ? document.body.innerText : "";

          const patterns = [
            /Overall Rating\s*[:\-]?\s*(A\+|A-|A|B|C|D|E|F|T|M)/i,
            /Grade\s*[:\-]?\s*(A\+|A-|A|B|C|D|E|F|T|M)/i,
            /Rating\s*[:\-]?\s*(A\+|A-|A|B|C|D|E|F|T|M)/i,
            /SSL Score:\s*(A\+|A-|A|B|C|D|E|F|T|M)/i,
            /Certificate:\s*(A\+|A-|A|B|C|D|E|F|T|M)/i,
          ];

          for (const pattern of patterns) {
            const match = bodyText.match(pattern);
            if (match) {
              pageGrade = match[1];
              break;
            }
          }
        }

        const bodyText = (
          document.body ? document.body.innerText : ""
        ).substring(0, 2000);

        return {
          endpoints,
          ratingGrade,
          pageGrade,
          bodyText,
        };
      });

      let overallGrade = "N/A";

      if (scraped.endpoints.length > 0) {
        overallGrade = scraped.endpoints.reduce(
          (worst, ep) =>
            GRADE_ORDER.indexOf(ep.grade) > GRADE_ORDER.indexOf(worst)
              ? ep.grade
              : worst,
          scraped.endpoints[0].grade,
        );
      } else if (scraped.ratingGrade) {
        overallGrade = scraped.ratingGrade;
      } else if (scraped.pageGrade) {
        overallGrade = scraped.pageGrade;
      }


      if (overallGrade === "N/A" && DEBUG) {
      }

      return {
        overallGrade,
        source: "browser",
        endpoints: scraped.endpoints,
        summary: {
          totalEndpoints: scraped.endpoints.length,
          allGrades:
            [...new Set(scraped.endpoints.map((e) => e.grade))].join(", ") ||
            overallGrade,
          anyWarnings: false,
          anyExceptional: false,
        },
      };
    } catch (err) {
      throw new Error(`Browser scrape failed: ${err.message}`);
    } finally {
      await tab.close();
    }
  }

  try {
    let sslData = await sslFetch(
      `${ENDPOINTS.SSL_LABS_API}?host=${domain}&fromCache=on&maxAge=24&all=done`,
      "cache",
      3,
    );

    if (sslData && sslData.status === "READY") {
      const data = parseReady(sslData);
      return {
        status: "SUCCESS",
        data,
        error: null,
        errorCode: null,
        url: `${ENDPOINTS.SSL_LABS_WEB}?d=${domain}`,
        screenshot: null
      };
    }

    sslData = await sslFetch(
      `${ENDPOINTS.SSL_LABS_API}?host=${domain}&startNew=on&all=done`,
      "startnew",
      3,
    );

    if (sslData && sslData.status !== null) {
      let apiAttempts = 0;
      while (
        sslData &&
        sslData.status !== "READY" &&
        sslData.status !== "ERROR" &&
        apiAttempts < SSL_LABS.MAX_API_POLLS
      ) {
        apiAttempts++;
        const pct = sslData.endpoints?.[0]?.progress || 0;

        if (
          sslData &&
          sslData.status === "IN_PROGRESS" &&
          pct === 100 &&
          apiAttempts > 10
        ) {
          const endpointData = sslData.endpoints || [];
          if (endpointData.length > 0) {
            const allHaveGrades = endpointData.every((ep) => ep.grade);
            if (allHaveGrades) {
              sslData.status = "READY";
              break;
            }
          }
        }

        await wait(TIMEOUTS.SSL_API_POLL);
        sslData = await sslFetch(
          `${ENDPOINTS.SSL_LABS_API}?host=${domain}&all=done`,
          `poll${apiAttempts}`,
          2,
        );
      }

      if (sslData && sslData.status === "READY") {
        const data = parseReady(sslData);
        return {
          status: "SUCCESS",
          data,
          error: null,
          errorCode: null,
          url: `${ENDPOINTS.SSL_LABS_WEB}?d=${domain}`,
          screenshot: null
        };
      }
    } else {
    }

    const browserResult = await runSSLLabsBrowser();
    return {
      status: "SUCCESS",
      data: browserResult,
      error: null,
      errorCode: null,
      url: `${ENDPOINTS.SSL_LABS_WEB}?d=${domain}`,
      screenshot: null
    };
  } catch (err) {
    
    await wait(10000);
    
    try {
      const browserResult = await runSSLLabsBrowser();
      return {
        status: "SUCCESS",
        data: browserResult,
        error: null,
        errorCode: null,
        url: `${ENDPOINTS.SSL_LABS_WEB}?d=${domain}`,
        screenshot: null
      };
    } catch (retryErr) {
      console.error(
        `   🔒 ${retryErr.message} (${formatDuration(Date.now() - start)})`,
      );
      return {
        status: "FAILED",
        data: { overallGrade: "N/A", error: retryErr.message },
        error: retryErr.message,
        errorCode: getErrorCode({ error: retryErr.message }),
        url: `${ENDPOINTS.SSL_LABS_WEB}?d=${domain}`,
        screenshot: null
      };
    }
  }
}

function formatDuration(ms) {
  const totalSec = Math.round(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return mins === 0 ? `${secs} sec` : `${mins} min ${secs} sec`;
}

module.exports = { runSSLLabs };