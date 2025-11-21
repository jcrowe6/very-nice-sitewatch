output "lambda_function_name" {
  description = "Name of the created Lambda function"
  value       = aws_lambda_function.scraper.function_name
}

output "s3_bucket_name" {
  description = "Name of the S3 bucket storing configurations"
  value       = aws_s3_bucket.config.id
}

output "sns_topic_arn" {
  description = "ARN of the SNS topic for notifications"
  value       = aws_sns_topic.notifications.arn
}

output "cloudwatch_log_group" {
  description = "Name of the CloudWatch log group"
  value       = aws_cloudwatch_log_group.scraper.name
}

output "lambda_function_arn" {
  description = "ARN of the Lambda function"
  value       = aws_lambda_function.scraper.arn
}

output "aws_region" {
  description = "AWS region where resources are deployed"
  value       = var.aws_region
}
