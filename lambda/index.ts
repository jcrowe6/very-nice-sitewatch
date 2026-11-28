import puppeteer, { Browser, Page } from "puppeteer-core";
import parse from "node-html-parser";
import { S3Client, GetObjectCommand } from "@aws-sdk/client-s3";

import { SNSClient, PublishCommand } from "@aws-sdk/client-sns";

type Cookie = {
  name: string;
  value: string;
};

type Config = {
  pages: Array<{
    page_id: string;
    enabled: boolean;
    target_url: string;
    entry_url: string | null;
    selector_string: string;
    // If set, target_url is treated as JSON and this dotted path (e.g. "available",
    // "variants.0.available") is read instead of using selector_string.
    json_field?: string | null;
    // If true, fetch target_url with a plain HTTP GET instead of rendering it in
    // Chromium. No JavaScript runs, and entry_url is ignored.
    browserless_mode?: boolean;
    positive_value_trigger_string: string | null;
    negative_value_trigger_string: string | null;
    cookies: Array<Cookie>;
    user_agent: string | null;
  }>;
};

type PageConfig = Config["pages"][0];

enum PageState {
  NORMAL = "normal",
  TRIGGERED = "triggered",
  ERROR = "error",
}

type StateFile = {
  [page_id: string]: PageState;
};

async function loadOrCreateStateFile(
  s3Client: S3Client,
  bucketName: string,
  stateKey: string
): Promise<StateFile> {
  try {
    const command = new GetObjectCommand({
      Bucket: bucketName,
      Key: stateKey,
    });
    const data = await s3Client.send(command);
    return JSON.parse((await data.Body?.transformToString()) || "{}");
  } catch (error) {
    if ((error as any).name === "NoSuchKey") {
      console.log("State file does not exist, creating new empty state");
      return {};
    }
    throw error;
  }
}

async function handleStateTransition(
  pageConfig: Config["pages"][0],
  newState: PageState,
  currentState: StateFile,
  isLocal: boolean,
  snsClient: SNSClient | null,
  message: string
): Promise<void> {
  const previousState = currentState[pageConfig.page_id] ?? PageState.NORMAL;

  // Only notify if transitioning TO error or triggered states
  if (
    previousState !== newState &&
    (newState === PageState.ERROR || newState === PageState.TRIGGERED)
  ) {
    console.log(
      `Sending notification for state transition: ${previousState} -> ${newState}`
    );
    const stateType = newState === PageState.ERROR ? "Error" : "State change";
    await sendSnsMessage(
      isLocal,
      `very-nice-sitewatch: ${stateType} on ${pageConfig.page_id}`,
      message,
      snsClient
    );
  } else {
    console.log(
      `No notification needed for state transition: ${previousState} -> ${newState}`
    );
  }

  // Update the state
  currentState[pageConfig.page_id] = newState;
}

async function sendSnsMessage(
  isLocal: boolean,
  subject: string,
  message: string,
  snsClient: SNSClient | null = null
): Promise<void> {
  if (isLocal) {
    console.log("Running locally, not sending SNS");
    console.log("Subject:", subject);
    console.log("Message:", message);
    return;
  }

  if (!snsClient) {
    snsClient = new SNSClient({
      region: process.env.AWS_REGION,
    });
  }

  const topicArn = process.env.SNS_TOPIC_ARN;
  const publishCommand = new PublishCommand({
    TopicArn: topicArn,
    Subject: subject,
    Message: message,
  });

  const response = await snsClient.send(publishCommand);
  console.log("SNS publish response:", response);
}

// Debug helper for "selector not found": shows what we actually got
// (bot-check page, redirect, JS-rendered content missing, etc).
// Locally: writes the HTML (+ screenshot in browser mode) to ../debug/.
// In Lambda: logs a text excerpt.
async function dumpPageForDebug(
  page: Page | null,
  pageId: string,
  html: string,
  isLocal: boolean
): Promise<void> {
  try {
    const bodyText = page
      ? await page.evaluate(() => document.body?.innerText ?? "")
      : parse(html).querySelector("body")?.text ?? html;
    console.log(`Page HTML length: ${html.length} chars`);
    console.log(
      `Visible text excerpt: ${bodyText.replace(/\s+/g, " ").trim().slice(0, 1500)}`
    );

    if (isLocal) {
      const fs = require("fs");
      const path = require("path");
      const debugDir = path.join(__dirname, "../debug");
      fs.mkdirSync(debugDir, { recursive: true });
      const base = path.join(debugDir, pageId.replace(/[^a-z0-9]+/gi, "_"));
      fs.writeFileSync(`${base}.html`, html);
      if (page) {
        await page.screenshot({ path: `${base}.png`, fullPage: true });
        console.log(`Saved debug HTML + screenshot to ${base}.{html,png}`);
      } else {
        console.log(`Saved debug HTML to ${base}.html`);
      }
    }
  } catch (err) {
    console.error("Failed to dump page for debug:", err);
  }
}

const FETCH_TIMEOUT_MS = 30_000;

const BASE_HEADERS = {
  "Accept-Language": "en-US,en;q=0.9",
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
};

type LoadedPage = {
  // Response body exactly as the server sent it (used for json_field)
  raw: string;
  // HTML to run selector_string against: rendered DOM in browser mode, raw body otherwise
  html: string;
  // Browser page, if one was used (for debug screenshots)
  page: Page | null;
};

type LoadResult = { ok: true; loaded: LoadedPage } | { ok: false; error: string };

// browserless_mode: plain HTTP GET, no JavaScript execution.
async function loadWithFetch(pageConfig: PageConfig): Promise<LoadResult> {
  if (pageConfig.entry_url) {
    console.warn("entry_url is ignored in browserless_mode");
  }

  const headers: Record<string, string> = { ...BASE_HEADERS };
  if (pageConfig.user_agent) {
    headers["User-Agent"] = pageConfig.user_agent;
  }
  if (pageConfig.cookies.length > 0) {
    headers["Cookie"] = pageConfig.cookies
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");
  }

  console.log("Fetching target url (browserless)...");
  let response: Response;
  try {
    response = await fetch(pageConfig.target_url, {
      headers,
      redirect: "follow",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    return { ok: false, error: `Fetch failed: ${(err as Error).message}` };
  }

  const body = await response.text();
  if (response.status !== 200) {
    return {
      ok: false,
      error: `Non-200 response code: ${response.status}\nBody starts with: ${body.slice(0, 200)}`,
    };
  }

  console.log(
    `Loaded: status=${response.status} url=${response.url} content-type=${response.headers.get("content-type")}`
  );
  return { ok: true, loaded: { raw: body, html: body, page: null } };
}

// Default mode: full Chromium render via puppeteer.
async function loadWithBrowser(
  pageConfig: PageConfig,
  browser: Browser
): Promise<LoadResult> {
  const page = await browser.newPage();
  if (pageConfig.user_agent) {
    await page.setUserAgent(pageConfig.user_agent);
  }

  await page.setExtraHTTPHeaders({
    ...BASE_HEADERS,
    "sec-ch-ua":
      '"Google Chrome";v="119", "Chromium";v="119", "Not?A_Brand";v="24"',
    "sec-ch-ua-mobile": "?0",
    "sec-ch-ua-platform": '"Windows"',
  });

  if (pageConfig.entry_url) {
    console.log("Navigating to entry url...");
    await page.goto(pageConfig.entry_url);
    await new Promise((r) => setTimeout(r, 5000));
  }

  if (pageConfig.cookies.length > 0) {
    const base_domain = new URL(pageConfig.target_url).host;
    for (const cookie of pageConfig.cookies) {
      await page.setCookie({
        name: cookie.name,
        value: cookie.value,
        domain: base_domain,
        path: "/",
      });
    }
  }

  console.log("Navigating to target page...");
  const response = await page.goto(pageConfig.target_url);
  if (!response) {
    return {
      ok: false,
      error: "No response from page - puppeteer goto response was null",
    };
  }

  if (response.status() !== 200) {
    const title = await page.title();
    return {
      ok: false,
      error: `Non-200 response code: ${response.status()}\nPage title: ${title}`,
    };
  }

  console.log(
    `Loaded: status=${response.status()} url=${page.url()} title="${await page.title()}"`
  );
  return {
    ok: true,
    loaded: { raw: await response.text(), html: await page.content(), page },
  };
}

// Pull the value to compare against trigger strings, via json_field or selector_string.
async function extractText(
  pageConfig: PageConfig,
  loaded: LoadedPage,
  isLocal: boolean
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  if (pageConfig.json_field) {
    let data: any;
    try {
      data = JSON.parse(loaded.raw);
    } catch {
      return {
        ok: false,
        error: `Response is not valid JSON (starts with: ${loaded.raw.slice(0, 200)})`,
      };
    }
    const value = pageConfig.json_field
      .split(".")
      .reduce((obj: any, key: string) => (obj == null ? undefined : obj[key]), data);
    if (value === undefined) {
      return { ok: false, error: `JSON field "${pageConfig.json_field}" not found` };
    }
    return {
      ok: true,
      text: typeof value === "string" ? value.trim() : JSON.stringify(value),
    };
  }

  if (!pageConfig.selector_string) {
    return { ok: false, error: "Neither json_field nor selector_string is set" };
  }
  const node = parse(loaded.html).querySelector(pageConfig.selector_string);
  if (!node) {
    await dumpPageForDebug(loaded.page, pageConfig.page_id, loaded.html, isLocal);
    return {
      ok: false,
      error: `Node matching selector string "${pageConfig.selector_string}" not found`,
    };
  }
  return { ok: true, text: node.text.trim() };
}

async function launchBrowser(isLocal: boolean): Promise<Browser> {
  const launchOptions = {
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-accelerated-2d-canvas",
      "--disable-gpu",
      "--single-process",
      "--window-size=1920x1080",
    ],
    defaultViewport: { width: 1920, height: 1080 },
  };

  if (isLocal) {
    // locally, use the full puppeteer (with its own Chrome) from node_modules
    const browser: Browser = await require("puppeteer").launch(launchOptions);
    console.log("Browser is up");
    return browser;
  }

  // In AWS, use the chromium binary shipped in the Lambda layer (no network download).
  // Imported lazily so browserless-only runs never depend on the layer.
  const chromium = (await import("@sparticuz/chromium")).default;
  const browser = await puppeteer.launch({
    ...launchOptions,
    executablePath: await chromium.executablePath(),
    headless: chromium.headless,
  });
  console.log("Browser is up");
  return browser;
}

export const handler = async (): Promise<any> => {
  // identify whether we are running locally or in AWS
  const isLocal = process.env.AWS_EXECUTION_ENV === undefined;
  const s3Client = isLocal
    ? null
    : new S3Client({ region: process.env.AWS_REGION });
  const bucketName = process.env.CONFIG_BUCKET;

  // load config from ../config/config.json if running locally
  const config: Config = isLocal
    ? require("../config/config.json")
    : await (async () => {
        console.log("Loading config from S3");
        const command = new GetObjectCommand({
          Bucket: bucketName,
          Key: process.env.CONFIG_KEY,
        });
        const data = await s3Client!.send(command);
        return JSON.parse((await data.Body?.transformToString()) || "{}");
      })();

  // Load or create state file
  const state = isLocal
    ? (() => {
        const fs = require("fs");
        const path = require("path");
        const localStatePath = path.join(__dirname, "../config/state.json");
        try {
          const loadedState = JSON.parse(
            fs.readFileSync(localStatePath, "utf8")
          );
          console.log("Loaded state from local file");
          return loadedState;
        } catch (error) {
          console.log("No local state file found, creating new empty state");
          return {};
        }
      })()
    : await loadOrCreateStateFile(
        s3Client!,
        bucketName!,
        process.env.STATE_KEY!
      );
  // Snapshot so we only write state back when something actually changed
  const initialStateJson = JSON.stringify(state);

  if (!config) {
    console.error("Config not found");
    return;
  }
  if (
    !config.pages ||
    config.pages.length === 0 ||
    config.pages.every((p) => !p.enabled)
  ) {
    console.error("No pages to check in config or all disabled");
    return;
  }

  // Chromium is only downloaded/launched if a page actually needs it
  let browser: Browser | null = null;
  let snsClient: SNSClient | null = null;

  for (const pageConfig of config.pages) {
    console.log(`Processing page: ${pageConfig.page_id}`);
    if (!pageConfig.enabled) {
      console.log("Page is disabled, skipping");
      continue;
    }

    const currentState = state[pageConfig.page_id];
    if (
      currentState === PageState.ERROR ||
      currentState === PageState.TRIGGERED
    ) {
      console.log(
        `Skipping ${pageConfig.page_id}: already in ${currentState} state`
      );
      continue;
    }

    if (
      !pageConfig.positive_value_trigger_string &&
      !pageConfig.negative_value_trigger_string
    ) {
      console.log("No trigger strings defined, skipping");
      continue;
    }

    const reportError = (errorMessage: string) => {
      console.error(errorMessage);
      return handleStateTransition(
        pageConfig,
        PageState.ERROR,
        state,
        isLocal,
        snsClient,
        `Error occurred while checking ${pageConfig.page_id}:\n${errorMessage}\nURL: ${pageConfig.target_url}`
      );
    };

    let loadResult: LoadResult;
    if (pageConfig.browserless_mode) {
      loadResult = await loadWithFetch(pageConfig);
    } else {
      browser ??= await launchBrowser(isLocal);
      loadResult = await loadWithBrowser(pageConfig, browser);
    }
    if (!loadResult.ok) {
      await reportError(loadResult.error);
      continue;
    }

    const extracted = await extractText(pageConfig, loadResult.loaded, isLocal);
    await loadResult.loaded.page?.close();
    if (!extracted.ok) {
      await reportError(extracted.error);
      continue;
    }
    const selected_text = extracted.text;
    console.log("Selected text:", selected_text);


    const isTriggered =
      (pageConfig.positive_value_trigger_string &&
        selected_text.includes(pageConfig.positive_value_trigger_string)) ||
      (pageConfig.negative_value_trigger_string &&
        !selected_text.includes(pageConfig.negative_value_trigger_string));

    const triggerReason = `${
      pageConfig.positive_value_trigger_string &&
      selected_text.includes(pageConfig.positive_value_trigger_string)
        ? `Text includes: "${pageConfig.positive_value_trigger_string}"`
        : ""
    }\n${
      pageConfig.negative_value_trigger_string &&
      !selected_text.includes(pageConfig.negative_value_trigger_string)
        ? `Text does not include: "${pageConfig.negative_value_trigger_string}"`
        : ""
    }`;

    await handleStateTransition(
      pageConfig,
      isTriggered ? PageState.TRIGGERED : PageState.NORMAL,
      state,
      isLocal,
      snsClient,
      `The page with ID ${pageConfig.page_id} has met the trigger condition.\n\nTrigger reason: ${triggerReason}\n\nText is: ${selected_text}`
    );
  }
  console.log("All pages processed");
  if (browser) {
    await browser.close();
    console.log("Browser closed");
  }

  // Save state file (skipped when unchanged, which is most runs)
  if (JSON.stringify(state) === initialStateJson) {
    console.log("State unchanged, not saving");
  } else if (!isLocal && s3Client) {
    const { PutObjectCommand } = await import("@aws-sdk/client-s3");
    const putCommand = new PutObjectCommand({
      Bucket: bucketName,
      Key: process.env.STATE_KEY,
      Body: JSON.stringify(state),
      ContentType: "application/json",
    });
    await s3Client.send(putCommand);
    console.log("State file saved to S3");
  } else {
    const fs = require("fs");
    const path = require("path");
    const localStatePath = path.join(__dirname, "../config/state.json");
    fs.writeFileSync(localStatePath, JSON.stringify(state, null, 2));
    console.log("State file saved locally to:", localStatePath);
  }
  console.log("Execution completed");
};
