terraform {
  required_version = ">= 1.6.0, < 2.0.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }

  # Production remote state backend example (uncomment and configure before production apply).
  # Supports AWS S3 with encryption & DynamoDB locking, or an S3-compatible MinIO endpoint.
  # Never commit real bucket names, account IDs, or credentials to Git.
  #
  # backend "s3" {
  #   bucket         = "REPLACE_WITH_TFSTATE_BUCKET"
  #   key            = "proptech-platform/prod/terraform.tfstate"
  #   region         = "ap-southeast-1"
  #   encrypt        = true
  #   dynamodb_table = "REPLACE_WITH_TFLOCK_TABLE"
  #
  #   # Uncomment only when storing state in MinIO instead of AWS S3:
  #   # endpoints = {
  #   #   s3 = "https://minio.example.com"
  #   # }
  #   # skip_credentials_validation = true
  #   # skip_metadata_api_check     = true
  #   # skip_region_validation      = true
  #   # skip_requesting_account_id  = true
  #   # use_path_style              = true
  # }
}

provider "aws" {
  region = var.aws_region

  default_tags {
    tags = local.common_tags
  }
}
