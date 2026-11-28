locals {
  resource_prefix = "${var.project_name}-${var.environment}"
  lambda_runtime  = "nodejs18.x"
}