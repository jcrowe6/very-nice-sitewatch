# 📡 very-nice-sitewatch

> Simple, serverless website monitoring using Chromium on Lambda with SNS notifications

[![AWS](https://img.shields.io/badge/AWS-Lambda%20%2B%20EventBridge-FF9900?logo=amazonaws)](https://aws.amazon.com)
[![Node.js](https://img.shields.io/badge/Node.js-TypeScript-339933?logo=node.js)](https://nodejs.org)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Automatically monitor webpage elements for changes and get SNS notifications when they match your criteria - for example watching a product page for restock.

## Features

- Provision in minutes with provided Terraform configuration
- Target any number of webpages, target any element on each page with CSS selector
- Define alert conditions based on a keyword appearing (or not appearing) in the element
- Read a field from JSON endpoints instead of a CSS selector
- Optional browserless mode: plain HTTP fetch for data endpoints and static sites, no Chromium needed
- Configure cookies, an entry page to visit before the target, and User-Agent per target
- Eventbridge scheduling, SNS notification, and Cloudwatch monitoring

## Limitations

- Cannot access pages requiring login
- Targets only a single element per page
- Limited bot protection evasion

Feel free to open a PR if you have any contributions :)

## Quick Start

### Prerequisites

- AWS Account with appropriate permissions
- AWS CLI
- Terraform
- Node.js 22.12+ (the Lambda runs on `nodejs24.x`)

### Setup

1. **Clone repository:**

   ```bash
   git clone https://github.com/jcrowe6/very-nice-sitewatch.git
   cd very-nice-sitewatch
   cd lambda && npm install && cd ..
   ```

2. **Configure Terraform:**

   ```bash
   cd terraform
   cp terraform.tfvars.example terraform.tfvars
   ```

   Edit terraform.tfvars and add your email(s) for SNS notifications

3. **Fetch the Chromium Lambda layer:**

   ```bash
   cd ..
   ./scripts/fetch-chromium.sh
   cd terraform
   ```

   This downloads the pinned [`@sparticuz/chromium`](https://github.com/Sparticuz/chromium) layer zip once and verifies its checksum. Terraform uploads it to your S3 bucket and publishes it as a Lambda layer, so the function never downloads Chromium at runtime. See [Chromium layer](#chromium-layer).

4. **Provision AWS resources:**

   ```bash
   terraform init
   terraform plan
   terraform apply
   ```

5. **Configure monitoring targets and initial state:**

   ```bash
   cd ..
   cp config/config.example.json config/config.json
   cp config/state.example.json config/state.json
   ```

   Edit config.json to add the pages / elements you want to monitor and under what conditions you want to be alerted. See [Configuration](#configuration) for more information.

   Initialize state.json with the key/value `{page_id}: "normal"` for each page you have in config.json.

6. **Deploy the code to Lambda and configuration files to S3:**

   ```bash
   ./deploy.sh
   ```

Your monitoring is now active! The Lambda function will execute on the schedule defined in `terraform.tfvars` (by default every 30 minutes).

## Configuration

The `config.json` file defines the webpages you want to monitor and the conditions that trigger alerts. The file contains an array of page monitoring configurations.

Any number of pages can be configured for watching, each being checked in order each Lambda invocation, and their state tracked seperately by the `state.json` file.

### config.json Structure

The provided `config.example.json` demonstrates a configuration that watches `example.com`, alerting you if you ever need permission to use it in documentation examples.

```json
{
  "pages": [
    {
      "page_id": "Example Site ID",
      "enabled": true,
      "target_url": "https://example.com/",
      "entry_url": null,
      "selector_string": "p",
      "positive_value_trigger_string": null,
      "negative_value_trigger_string": "without needing permission",
      "cookies": [
        {
          "name": "exampleCookie",
          "value": "foo"
        }
      ],
      "user_agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36"
    }
  ]
}
```

### Field Reference

#### Required Fields

| Field             | Type   | Description                                                                             |
| ----------------- | ------ | --------------------------------------------------------------------------------------- |
| `page_id`         | string | Unique identifier for this monitoring target. Used in notifications and state tracking. |
| `target_url`      | string | The URL of the page to monitor.                                                         |
| `selector_string` | string | CSS selector for the element to monitor on the page. Ignored (may be `""`) when `json_field` is set. |

#### Conditional Fields

You must define **at least one** of the following trigger conditions:

| Field                           | Type           | Description                                                                                                            |
| ------------------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `positive_value_trigger_string` | string or null | Text to search for. Alert triggers when this text **IS found** in the selected element. Set to `null` if not used.     |
| `negative_value_trigger_string` | string or null | Text to search for. Alert triggers when this text **IS NOT found** in the selected element. Set to `null` if not used. |

#### Optional Fields

| Field        | Type           | Default | Description                                                                                                                                                        |
| ------------ | -------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `enabled`    | boolean        | `true`  | Enable/disable this monitoring target without removing it from config.                                                                                             |
| `browserless_mode` | boolean  | `false` | Fetch `target_url` with a plain HTTP request instead of rendering it in Chromium. See [Browserless mode](#browserless-mode). |
| `entry_url`  | string or null | `null`  | If set, the browser will navigate to this URL before the target page (useful for acquiring cookies from a homepage that is more permissive than your target page). Ignored in browserless mode. |
| `cookies`    | array          | `[]`    | Array of cookies to set before visiting the target page. Each element must be an object with `name` and `value` fields.                                            |
| `json_field` | string or null | `null`  | If set, `target_url` is treated as a JSON endpoint and this dotted path (e.g. `available`, `variants.0.available`) is read instead of `selector_string`. Useful for Shopify stores via `/products/<handle>.js`. |
| `user_agent` | string or null | `null`  | Custom User-Agent header for the request. If not set, uses a default Chrome user-agent.                                                                            |

### Browserless mode

By default each page is rendered in a headless Chromium, so content that only appears after JavaScript runs can be monitored. That's the right choice for modern client-rendered sites, but it's slow and heavy: each Lambda run downloads and launches a browser.

Setting `"browserless_mode": true` on a page skips the browser and fetches `target_url` with a plain HTTP GET instead. Prefer it whenever the data doesn't need rendering:

- **Data endpoints** — JSON APIs and the like, paired with `json_field`. For example, any Shopify store exposes `/products/<handle>.js`, whose `available` field reports stock.
- **Static or server-rendered sites** — pages without client-side hydration, where the element you want is already in the HTML the server sends. `selector_string` works as usual.

Runs are much faster and lighter, and if every enabled page is browserless, Chromium is never downloaded at all.

In browserless mode no JavaScript runs, `cookies` and `user_agent` are sent as request headers, and `entry_url` is ignored. Requests time out after 30 seconds. If a selector doesn't match, run locally and inspect the saved `debug/<page_id>.html` to see what the server actually returned.

Example — alert when a Shopify product comes back in stock:

```json
{
  "page_id": "Some Product",
  "enabled": true,
  "browserless_mode": true,
  "target_url": "https://example-store.com/products/some-product.js",
  "entry_url": null,
  "selector_string": "",
  "json_field": "available",
  "positive_value_trigger_string": "true",
  "negative_value_trigger_string": null,
  "cookies": [],
  "user_agent": null
}
```

### State Tracking

The `state.json` file tracks the current state of each monitored page. States are:

- `"normal"` - Page is operating normally and hasn't triggered
- `"triggered"` - Page has met the trigger condition
- `"error"` - An error occurred while checking the page

If a page transitions from `normal` to `triggered` or `error`, a SNS notification will be sent to the configured email.

Pages in the `triggered` or `error` state won't be checked again until they return to `normal`.

### View and Update remote configuration files

You can view the remote configuration with `./view.sh`

Usage:

```bash
./view.sh config
./view.sh state
```

You can overwrite the remote configuration with the local files with `./deploy`. This is useful for resetting pages in the `error` state.

Usage:

```bash
./deploy.sh config
./deploy.sh state
```

## Chromium layer

Browser-mode pages run Chromium from a Lambda layer built from the [`@sparticuz/chromium`](https://github.com/Sparticuz/chromium) release zip. `scripts/fetch-chromium.sh` downloads it into `terraform/chromium/` (gitignored) and checks it against a pinned SHA-256. `terraform apply` uploads it to the config bucket and attaches the layer to the function. Pages in [browserless mode](#browserless-mode) don't use it at all.

To fetch from a mirror instead of GitHub (for example a release in your own fork), set `CHROMIUM_BASE_URL`:

```bash
CHROMIUM_BASE_URL=https://github.com/<you>/<fork>/releases/download ./scripts/fetch-chromium.sh
```

### Upgrading Chromium

Pick a `puppeteer-core` release and the `@sparticuz/chromium` release for the same Chrome major version (see [Puppeteer's supported browsers](https://pptr.dev/supported-browsers)). Currently: puppeteer-core 25.19.0 ↔ Chrome 158 ↔ @sparticuz/chromium 158.0.0. Then keep these in sync:

1. `CHROMIUM_VERSION` and `CHROMIUM_SHA256` in `scripts/fetch-chromium.sh` (newer Sparticuz releases list each asset's `sha256` on the GitHub release page)
2. `chromium_version` in `terraform/variables.tf`
3. `@sparticuz/chromium`, `puppeteer-core`, and `puppeteer` in `lambda/package.json` (`@sparticuz/chromium` is for local types only; the layer provides it at runtime)

Also check the Sparticuz release notes for the Lambda Node runtimes it supports (`lambda_runtime` in `terraform/main.tf`).

Then run `./scripts/fetch-chromium.sh`, `terraform apply`, and `./deploy.sh lambda`. If the script and Terraform versions disagree, `terraform plan` fails because the expected zip filename isn't found.

## Credit

[This substack post](https://konarskis.substack.com/p/puppeteer-aws-lambda) by Robert Konarskis was essential for getting puppeteer to work in Lambda without too much of a headache.

## Todo

- More advanced target configuration
- Remote terraform state in S3
