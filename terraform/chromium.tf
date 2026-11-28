# Chromium for headless browser runs, served as a Lambda layer from our own
# S3 bucket so the function never downloads it from GitHub at runtime.
#
# The layer zip is fetched once by scripts/fetch-chromium.sh (which verifies
# its checksum) into terraform/chromium/, then uploaded here.

locals {
  chromium_layer_filename = "chromium-v${var.chromium_version}-layer.x64.zip"
  chromium_layer_path     = "${path.module}/chromium/${local.chromium_layer_filename}"
}

resource "aws_s3_object" "chromium_layer" {
  bucket      = aws_s3_bucket.config.id
  key         = "chromium/${local.chromium_layer_filename}"
  source      = local.chromium_layer_path
  source_hash = filemd5(local.chromium_layer_path)
}

resource "aws_lambda_layer_version" "chromium" {
  layer_name               = "${local.resource_prefix}-chromium"
  description              = "@sparticuz/chromium v${var.chromium_version}"
  s3_bucket                = aws_s3_object.chromium_layer.bucket
  s3_key                   = aws_s3_object.chromium_layer.key
  source_code_hash         = filebase64sha256(local.chromium_layer_path)
  compatible_runtimes      = [local.lambda_runtime]
  compatible_architectures = ["x86_64"]
}
