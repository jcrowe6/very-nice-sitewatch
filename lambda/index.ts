import puppeteer, { Browser } from "puppeteer-core";
import chromium from "@sparticuz/chromium-min";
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
    positive_value_trigger_string: string | null;
    negative_value_trigger_string: string | null;
    cookies: Array<Cookie>;
    user_agent: string | null;
  }>;
};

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

  const browser: Browser = isLocal
    ? // if we are running locally, use the puppeteer that is installed in the node_modules folder
      await require("puppeteer").launch(launchOptions)
    : // if we are running in AWS, download and use a compatible version of chromium at runtime
      await puppeteer.launch({
        ...launchOptions,
        executablePath: await chromium.executablePath(
          "https://github.com/Sparticuz/chromium/releases/download/v119.0.2/chromium-v119.0.2-pack.tar"
        ),
        headless: chromium.headless,
      });
  console.log("Browser is up");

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

    const page = await browser.newPage();
    if (pageConfig.user_agent) {
      page.setUserAgent(pageConfig.user_agent);
    }

    await page.setExtraHTTPHeaders({
      "Accept-Language": "en-US,en;q=0.9",
      Accept:
        "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
      "sec-ch-ua":
        '"Google Chrome";v="119", "Chromium";v="119", "Not?A_Brand";v="24"',
      "sec-ch-ua-mobile": "?0",
      "sec-ch-ua-platform": '"Windows"',
    });

    if (pageConfig.entry_url) {
      console.log("Navigating to entry url...");
      await page.goto(pageConfig.entry_url);
      new Promise((r) => setTimeout(r, 5000));
    }

    if (pageConfig.cookies.length > 0) {
      const base_domain = new URL(pageConfig.target_url).origin
        .toString()
        .replace("https://", "")
        .replace("http://", "");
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
      const errorMessage =
        "No response from page - puppeteer goto response was null";
      console.error(errorMessage);
      await handleStateTransition(
        pageConfig,
        PageState.ERROR,
        state,
        isLocal,
        snsClient,
        `Error occurred while checking ${pageConfig.page_id}:\n${errorMessage}\nURL: ${pageConfig.target_url}`
      );
      continue;
    }

    if (response.status() !== 200) {
      const title = await page.title();
      const errorMessage = `Non-200 response code: ${response.status()}\nPage title: ${title}`;
      console.error(errorMessage);
      await handleStateTransition(
        pageConfig,
        PageState.ERROR,
        state,
        isLocal,
        snsClient,
        `Error occurred while checking ${pageConfig.page_id}:\n${errorMessage}\nURL: ${pageConfig.target_url}`
      );
      continue;
    }

    const content = await page.content();
    const root = parse(content);
    const selected_node = root.querySelector(pageConfig.selector_string);
    if (!selected_node) {
      const errorMessage = `Node matching selector string "${pageConfig.selector_string}" not found on page ${pageConfig.page_id}`;
      console.error(errorMessage);
      await handleStateTransition(
        pageConfig,
        PageState.ERROR,
        state,
        isLocal,
        snsClient,
        `Error occurred while checking ${pageConfig.page_id}:\n${errorMessage}\nURL: ${pageConfig.target_url}`
      );
      continue;
    }
    const selected_text = selected_node.text.trim();
    console.log("Selected node text:", selected_text);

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
  console.log("All pages processed, saving state and closing browser");

  // Save state file
  if (!isLocal && s3Client) {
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
