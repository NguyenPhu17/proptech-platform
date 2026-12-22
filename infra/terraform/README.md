# Terraform Infrastructure — PropTech Platform

This directory provisions the foundational cloud infrastructure on **AWS** for running `docker-compose.prod.yml`:

- Dedicated VPC (`10.20.0.0/16`), Internet Gateway, public subnet, and route table.
- Security Group (`aws_security_group.app`) with **strict least-privilege ingress**:
  - `22/tcp` — SSH, restricted via `ssh_allowed_cidrs` (**never use `0.0.0.0/0` in production**).
  - `80/tcp` — HTTP (redirected to HTTPS by Nginx).
  - `443/tcp` — HTTPS/TLS (terminated by Nginx).
  - **Blocked / never opened:** PostgreSQL (`5432`), Redis (`6379`), MinIO (`9000` / `9001`), Backend (`3000`), and Loki (`3100`).
- EC2 Ubuntu 24.04 LTS server (`t3.medium` default, `gp3` **encrypted** root volume, **IMDSv2 required**, termination protection enabled by default, SSH password & root login disabled on first boot via `user_data`).
- Optional static Elastic IP (`associate_elastic_ip = true`) and SSH key pair from `var.ssh_public_key`.
- Standardized default tags: `Project`, `Environment`, `ManagedBy = "terraform"`.

## Files

| File | Purpose |
| :--- | :--- |
| `versions.tf` | Terraform/provider version constraints, AWS provider config, and commented remote S3/MinIO backend template. |
| `variables.tf` | Input variables with validation rules. |
| `main.tf` | VPC, subnet, routing, security group, SSH key pair, EC2 instance, and Elastic IP. |
| `outputs.tf` | Outputs `vpc_id`, `public_subnet_id`, `security_group_id`, `instance_id`, `public_ip`, `public_dns`, and a suggested Ansible inventory line. |
| `terraform.tfvars.example` | Safe placeholder variable file (copy to `terraform.tfvars`, which is gitignored). |

## Security Rules & State Management

1. **Never commit** `terraform.tfvars`, `*.tfstate`, `*.tfstate.backup`, `*.pem`, `*.key`, or AWS credentials.
2. **Track `.terraform.lock.hcl`** in Git (not ignored) so every engineer and CI runner uses identical verified provider versions and checksums.
3. **Production remote state:** Uncomment and configure the `backend "s3"` block in `versions.tf` (AWS S3 + DynamoDB lock table, or S3-compatible MinIO) before applying to production.
4. **Authentication:** Export standard AWS credentials (`AWS_PROFILE`, `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`, or IAM SSO) in your shell — never place secrets inside `.tf` or `.tfvars` files.

## Step-by-Step Usage

### 1. Prepare variables

```bash
cd infra/terraform
cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars:
# - Set ssh_allowed_cidrs to your admin/VPN static IP (e.g. ["<YOUR_IP>/32"])
# - Set ssh_public_key to the contents of your ~/.ssh/<key>.pub
```

### 2. Initialize, format-check, validate, and plan

```bash
terraform init
terraform fmt -check
terraform validate
terraform plan -out=tfplan
```

### 3. Apply

```bash
terraform apply tfplan
rm -f tfplan
```

Record the outputs for Ansible:

```bash
terraform output
terraform output -raw ansible_inventory_entry
```

### 4. Handoff to Ansible

1. Add the server's SSH host key to `~/.ssh/known_hosts`:
   ```bash
   ssh-keyscan -H "$(terraform output -raw public_ip)" >> ~/.ssh/known_hosts
   ```
2. Copy the `ansible_inventory_entry` output into `infra/ansible/inventory.ini`.
3. Proceed with [`../ansible/README.md`](../ansible/README.md) to run `setup-server.yml` and `deploy.yml`.

## Local Validation Without Native Terraform CLI

Run via the official `hashicorp/terraform` container from the repository root:

```bash
docker run --rm -v "$(pwd)/infra/terraform:/workspace" -w /workspace hashicorp/terraform:1.9 fmt -check
docker run --rm -v "$(pwd)/infra/terraform:/workspace" -w /workspace hashicorp/terraform:1.9 init -backend=false
docker run --rm -v "$(pwd)/infra/terraform:/workspace" -w /workspace hashicorp/terraform:1.9 validate
```

## Destroying Non-Production Environments

Termination protection (`enable_termination_protection`) defaults to `true`. For temporary `dev`/`staging` environments, set `enable_termination_protection = false` in `terraform.tfvars` before running `terraform destroy`.
