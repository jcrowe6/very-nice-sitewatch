#!/bin/bash

# Exit on any error
set -e

# Directory setup
SCRIPT_DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" &> /dev/null && pwd )"
TERRAFORM_DIR="$SCRIPT_DIR/terraform"

# Get terraform outputs
cd "$TERRAFORM_DIR"
CONFIG_BUCKET_NAME=$(terraform output -raw s3_bucket_name)

if [ -z "$CONFIG_BUCKET_NAME" ]; then
    echo "❌ Error: Could not get required Terraform outputs. Please ensure Terraform has been applied."
    exit 1
fi

# Display usage if no arguments provided
if [ $# -eq 0 ]; then
    echo "Usage: $0 [config|state]"
    echo "  config - View the remote config file"
    echo "  state  - View the remote state file"
    exit 1
fi

# Process command
case $1 in
    config )
        echo "📥 Retrieving remote config..."
        AWS_PAGER="" aws s3 cp "s3://$CONFIG_BUCKET_NAME/config.json" -
        ;;
    state )
        echo "📥 Retrieving remote state..." >&2
        AWS_PAGER="" aws s3 cp "s3://$CONFIG_BUCKET_NAME/state.json" -
        ;;
    * )
        echo "❌ Invalid argument: $1"
        echo "Usage: $0 [config|state]"
        exit 1
esac
