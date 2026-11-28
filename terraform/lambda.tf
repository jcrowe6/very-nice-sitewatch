# S3 bucket for configuration storage
resource "aws_s3_bucket" "config" {
  bucket = "very-nice-sitewatch-config"
}

resource "aws_s3_bucket_public_access_block" "config" {
  bucket = aws_s3_bucket.config.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# Lambda function
resource "aws_lambda_function" "scraper" {
  filename      = "${path.module}/dummy.zip"
  function_name = "${local.resource_prefix}-scraper"
  role          = aws_iam_role.lambda_role.arn
  handler       = "index.handler"
  runtime       = local.lambda_runtime
  layers        = [aws_lambda_layer_version.chromium.arn]
  timeout       = var.lambda_timeout
  memory_size   = var.lambda_memory_size

  environment {
    variables = {
      CONFIG_BUCKET = aws_s3_bucket.config.id
      CONFIG_KEY    = "config.json"
      STATE_KEY     = "state.json"
      SNS_TOPIC_ARN = aws_sns_topic.notifications.arn
    }
  }
}

# CloudWatch Event Rule
resource "aws_cloudwatch_event_rule" "scraper_schedule" {
  name                = "${local.resource_prefix}-schedule"
  description         = "Schedule for very-nice-sitewatch Lambda function"
  schedule_expression = var.lambda_schedule_expression
}

resource "aws_cloudwatch_event_target" "scraper_target" {
  rule      = aws_cloudwatch_event_rule.scraper_schedule.name
  target_id = "LambdaFunction"
  arn       = aws_lambda_function.scraper.arn
}

# Lambda permission for EventBridge
resource "aws_lambda_permission" "allow_eventbridge" {
  statement_id  = "AllowEventBridgeInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.scraper.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.scraper_schedule.arn
}

# SNS Topic for notifications
resource "aws_sns_topic" "notifications" {
  name = "${local.resource_prefix}-notifications"
}

resource "aws_sns_topic_subscription" "email" {
  for_each  = toset(var.notification_emails)
  topic_arn = aws_sns_topic.notifications.arn
  protocol  = "email"
  endpoint  = each.value
}

# CloudWatch Log Group
resource "aws_cloudwatch_log_group" "scraper" {
  name              = "/aws/lambda/${aws_lambda_function.scraper.function_name}"
  retention_in_days = var.log_retention_days
}
