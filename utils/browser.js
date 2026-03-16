/**
 * utils/browser.js
 * Puppeteer browser management utilities - MAX TIMEOUTS
 */

const puppeteer = require("puppeteer");
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

async function launchBrowser() {
  return await puppeteer.launch({
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      "--disable-web-security",
      "--disable-features=IsolateOrigins,site-per-process",
      "--disable-javascript", // Disable JS to prevent complex interactions
      "--blink-settings=imagesEnabled=false" // Disable images
    ],
    protocolTimeout: 600000, // 10 minutes
    timeout: 600000 // 10 minutes
  });
}

async function createNewPage(browser) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  await page.setUserAgent(USER_AGENT);
  
  // Set all timeouts to 10 minutes
  page.setDefaultNavigationTimeout(600000);
  page.setDefaultTimeout(600000);
  
  // Block unnecessary resources
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    const resourceType = request.resourceType();
    if (['image', 'stylesheet', 'font', 'media', 'analytics', 'tracking'].includes(resourceType)) {
      request.abort();
    } else {
      request.continue();
    }
  });
  
  return page;
}

module.exports = { launchBrowser, createNewPage };