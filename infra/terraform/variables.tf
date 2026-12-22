variable "project_name" {
  description = "Project identifier used for resource naming and tagging."
  type        = string
  default     = "proptech-platform"

  validation {
    condition     = can(regex("^[a-z0-9-]+$", var.project_name))
    error_message = "project_name must contain only lowercase letters, numbers, and hyphens."
  }
}

variable "environment" {
  description = "Deployment environment name (dev, staging, or prod)."
  type        = string
  default     = "prod"

  validation {
    condition     = contains(["dev", "staging", "prod"], var.environment)
    error_message = "environment must be one of: dev, staging, prod."
  }
}

variable "aws_region" {
  description = "AWS region where resources will be provisioned."
  type        = string
  default     = "ap-southeast-1"
}

variable "availability_zone" {
  description = "Optional availability zone override. Leave empty to use the first available AZ in aws_region."
  type        = string
  default     = ""
}

variable "vpc_cidr" {
  description = "CIDR block for the dedicated VPC."
  type        = string
  default     = "10.20.0.0/16"

  validation {
    condition     = can(cidrhost(var.vpc_cidr, 0))
    error_message = "vpc_cidr must be a valid IPv4 CIDR block."
  }
}

variable "public_subnet_cidr" {
  description = "CIDR block for the public subnet hosting the reverse proxy / app VM."
  type        = string
  default     = "10.20.1.0/24"

  validation {
    condition     = can(cidrhost(var.public_subnet_cidr, 0))
    error_message = "public_subnet_cidr must be a valid IPv4 CIDR block."
  }
}

variable "instance_type" {
  description = "EC2 instance type for running docker-compose.prod.yml (recommend t3.medium / 2 vCPU, 4 GB RAM or higher)."
  type        = string
  default     = "t3.medium"

  validation {
    condition     = length(trimspace(var.instance_type)) > 0
    error_message = "instance_type must not be empty."
  }
}

variable "root_volume_size_gb" {
  description = "Encrypted root EBS volume size in GiB (stores OS, Docker images, Postgres/MinIO/Loki volumes)."
  type        = number
  default     = 40

  validation {
    condition     = var.root_volume_size_gb >= 20
    error_message = "root_volume_size_gb must be at least 20 GiB."
  }
}

variable "root_volume_type" {
  description = "EBS volume type for the root disk."
  type        = string
  default     = "gp3"

  validation {
    condition     = contains(["gp3", "gp2"], var.root_volume_type)
    error_message = "root_volume_type must be gp3 or gp2."
  }
}

variable "ssh_allowed_cidrs" {
  description = "List of IPv4 CIDR blocks permitted to reach TCP port 22 (SSH). WARNING: Do NOT use 0.0.0.0/0 in production; restrict to your admin/VPN static IP (e.g. [\"203.0.113.10/32\"])."
  type        = list(string)

  validation {
    condition     = length(var.ssh_allowed_cidrs) > 0 && alltrue([for cidr in var.ssh_allowed_cidrs : can(cidrhost(cidr, 0))])
    error_message = "ssh_allowed_cidrs must contain at least one valid IPv4 CIDR block."
  }
}

variable "http_allowed_cidrs" {
  description = "List of IPv4 CIDR blocks permitted to reach TCP port 80 (HTTP redirect to HTTPS)."
  type        = list(string)
  default     = ["0.0.0.0/0"]

  validation {
    condition     = length(var.http_allowed_cidrs) > 0 && alltrue([for cidr in var.http_allowed_cidrs : can(cidrhost(cidr, 0))])
    error_message = "http_allowed_cidrs must contain at least one valid IPv4 CIDR block."
  }
}

variable "https_allowed_cidrs" {
  description = "List of IPv4 CIDR blocks permitted to reach TCP port 443 (HTTPS/TLS)."
  type        = list(string)
  default     = ["0.0.0.0/0"]

  validation {
    condition     = length(var.https_allowed_cidrs) > 0 && alltrue([for cidr in var.https_allowed_cidrs : can(cidrhost(cidr, 0))])
    error_message = "https_allowed_cidrs must contain at least one valid IPv4 CIDR block."
  }
}

variable "ssh_public_key" {
  description = "SSH public key content installed on the EC2 key pair (never provide a private key)."
  type        = string

  validation {
    condition     = can(regex("^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521))\\s+", trimspace(var.ssh_public_key)))
    error_message = "ssh_public_key must be a valid OpenSSH public key string (ssh-ed25519, ssh-rsa, or ecdsa-sha2-nistp*)."
  }
}

variable "ssh_bootstrap_user" {
  description = "Default cloud image SSH user used for the initial Ansible setup-server.yml run (Ubuntu AMIs use 'ubuntu')."
  type        = string
  default     = "ubuntu"
}

variable "associate_elastic_ip" {
  description = "Allocate and attach a static Elastic IP to the server."
  type        = bool
  default     = true
}

variable "enable_termination_protection" {
  description = "Enable EC2 termination protection to prevent accidental deletion."
  type        = bool
  default     = true
}

variable "extra_tags" {
  description = "Optional additional tags merged into default resource tags."
  type        = map(string)
  default     = {}
}
