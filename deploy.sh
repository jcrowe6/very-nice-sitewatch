#!/bin/bash

# Exit on any error
set -e

# Parse command line arguments
DEPLOY_LAMBDA=false
DEPLOY_CONFIG=false
DEPLOY_STATE=false

# If no arguments provided, deploy all
if [ $# -eq 0 ]; then
    DEPLOY_LAMBDA=true
    DEPLOY_CONFIG=true
    DEPLOY_STATE=true
    echo "🚀 Starting full deployment (Lambda, Config, and State)..."
else
    # Process arguments
    while [ "$1" != "" ]; do
        case $1 in
            lambda )    DEPLOY_LAMBDA=true
                        echo "Starting Lambda deployment..."
                        ;;
            config )    DEPLOY_CONFIG=true
                        echo "Starting Config deployment..."
                        ;;
            state )     DEPLOY_STATE=true
                        echo "Starting State deployment..."
                        ;;
            * )         echo "Invalid argument: $1"
                        echo "Usage: $0 [lambda] [config] [state]"
                        echo "  Default (no args): Deploy all three"
                        exit 1
        esac
        shift
    done
fi

# Directory setup
SCRIPT_DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" &> /dev/null && pwd )"
LAMBDA_DIR="$SCRIPT_DIR/lambda"
BUILD_DIR="/tmp/lambda_build"
TERRAFORM_DIR="$SCRIPT_DIR/terraform"

# Get terraform outputs (needed for both deployments)
cd "$TERRAFORM_DIR"
LAMBDA_FUNCTION_NAME=$(terraform output -raw lambda_function_name)
CONFIG_BUCKET_NAME=$(terraform output -raw s3_bucket_name)
AWS_REGION=$(terraform output -raw aws_region)

if [ -z "$LAMBDA_FUNCTION_NAME" ] || [ -z "$CONFIG_BUCKET_NAME" ] || [ -z "$AWS_REGION" ]; then
    echo "Error: Could not get required Terraform outputs. Please ensure Terraform has been applied."
    exit 1
fi

# Lambda deployment function
deploy_lambda() {
    echo "Preparing build directory..."
    rm -rf "$BUILD_DIR"
    mkdir -p "$BUILD_DIR"

    echo "Copying Lambda code..."
    cp -r "$LAMBDA_DIR"/* "$BUILD_DIR/"

    echo "Compiling TypeScript..."
    cd "$BUILD_DIR"
    npx tsc --outDir ./dist

    echo "Installing dependencies..."
    cd "$BUILD_DIR"
    npm install

    echo "Creating deployment package..."
    cd "$BUILD_DIR/dist"
    cp ../package*.json .
    # Runtime deps only: @sparticuz/chromium comes from the Lambda layer, and
    # puppeteer (full) is only for local runs.
    npm install --omit=dev
    zip -r9 lambda_function.zip ./*

    echo "Moving deployment package..."
    mv lambda_function.zip "$TERRAFORM_DIR/"

    echo "Updating Lambda function..."
    cd "$TERRAFORM_DIR"
    AWS_PAGER="" aws lambda update-function-code \
        --region "$AWS_REGION" \
        --function-name "$LAMBDA_FUNCTION_NAME" \
        --zip-file fileb://lambda_function.zip \
        --publish
}

# S3 deployment functions
deploy_config() {
    local config_file="$SCRIPT_DIR/config/config.json"
    
    if [ ! -f "$config_file" ]; then
        echo "Error: Config file not found at $config_file"
        exit 1
    fi
    
    echo "☁️ Uploading config file to S3..."
    AWS_PAGER="" aws s3 cp "$config_file" "s3://$CONFIG_BUCKET_NAME/config.json"
}

deploy_state() {
    local state_file="$SCRIPT_DIR/config/state.json"
    
    if [ ! -f "$state_file" ]; then
        echo "Error: State file not found at $state_file"
        exit 1
    fi
    
    echo "☁️ Uploading state file to S3..."
    AWS_PAGER="" aws s3 cp "$state_file" "s3://$CONFIG_BUCKET_NAME/state.json"
}

# Execute deployments based on flags
if [ "$DEPLOY_CONFIG" = true ]; then
    deploy_config
fi

if [ "$DEPLOY_STATE" = true ]; then
    deploy_state
fi

if [ "$DEPLOY_LAMBDA" = true ]; then
    deploy_lambda
fi

# Print completion message
echo "✅ Deployment completed successfully!"
if [ "$DEPLOY_LAMBDA" = true ] && [ "$DEPLOY_CONFIG" = true ] && [ "$DEPLOY_STATE" = true ]; then
    echo "Completed full deployment (Lambda, Config, and State)"
else
    components=()
    [ "$DEPLOY_LAMBDA" = true ] && components+=("Lambda")
    [ "$DEPLOY_CONFIG" = true ] && components+=("Config")
    [ "$DEPLOY_STATE" = true ] && components+=("State")
    echo "Completed deployment of: ${components[*]}"
fi