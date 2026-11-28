variable "aws_region" {
  description = "AWS region for all resources"
  type        = string
  default     = "us-east-1"
}

variable "project_name" {
  description = "Project name used for resource naming"
  type        = string
  default     = "very-nice-sitewatch"
}

variable "environment" {
  description = "Environment name (e.g., dev, prod)"
  type        = string
  default     = "prod"
}

variable "notification_emails" {
  description = "Email addresses subscribed to SNS notifications (each must confirm via the email AWS sends)"
  type        = list(string)
  nullable    = false
}

variable "lambda_memory_size" {
  description = "Memory allocation for Lambda function (MB)"
  type        = number
  default     = 2048
}

variable "lambda_timeout" {
  description = "Lambda function timeout (seconds)"
  type        = number
  default     = 300
}

variable "lambda_schedule_expression" {
  description = "CloudWatch Events/EventBridge schedule expression"
  type        = string
  default     = "rate(30 minutes)"
}

variable "chromium_version" {
  description = "@sparticuz/chromium layer version. Must match scripts/fetch-chromium.sh and lambda/package.json, and be compatible with puppeteer-core."
  type        = string
  default     = "119.0.2"
}

variable "log_retention_days" {
  description = "Number of days to retain CloudWatch logs"
  type        = number
  default     = 14
}
