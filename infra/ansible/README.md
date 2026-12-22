# Ansible Configuration Management & Deployment — PropTech Platform

These playbooks harden the server provisioned by Terraform (`infra/terraform/`) and deploy `docker-compose.prod.yml` in alignment with `P5-T1`–`P5-T4`:

- **`playbooks/setup-server.yml`** (idempotent):
  - Applies safe OS package upgrades and installs `ufw`, `fail2ban`, `curl`, `ca-certificates`, `gnupg`, `cron`, `util-linux` (`flock`), `openssl`, `python3`, and `logrotate`.
  - Creates the non-root `deploy` user, installs its SSH public key, and configures validated passwordless sudo (`/etc/sudoers.d/90-deploy`).
  - Hardens SSH via `/etc/ssh/sshd_config.d/99-proptech-hardening.conf` (`PermitRootLogin no`, `PasswordAuthentication no`, `KbdInteractiveAuthentication no`, `PubkeyAuthentication yes`) and validates with `sshd -t` (with automatic revert on error) before reloading.
  - Configures minimal `fail2ban` SSH protection.
  - Configures **UFW** firewall: default deny incoming, allow outgoing, and **allow only TCP `22`, `80`, `443`**.
  - Installs **Docker Engine** and the **Docker Compose plugin** from the official Docker repository and adds `deploy` to the `docker` group.
  - Creates `/opt/proptech-platform`, `/var/log/proptech-backup.log` (+ logrotate), and installs `/etc/cron.d/proptech-backup` matching `infra/scripts/crontab.example` (daily at `02:30 UTC` with `flock`).
- **`playbooks/deploy.yml`** (idempotent):
  - Syncs `docker-compose.prod.yml`, `infra/nginx/` (excluding private keys), `infra/observability/`, and `infra/scripts/` (preserving mode `0755` on shell scripts).
  - Renders `/opt/proptech-platform/.env` securely (`mode: 0600`, `no_log: true`) from Ansible Vault / environment variables.
  - Validates TLS certificates (supports copying via `tls_cert_source_dir` or staging-only `tls_generate_self_signed: true`).
  - Logs in to GHCR via `--password-stdin` (`no_log: true`, always logged out afterwards), runs a pre-deploy PostgreSQL backup via `backup-pg.sh` if the stack is already running, pulls images (`BACKEND_IMAGE`, `MIGRATOR_IMAGE`, `FRONTEND_IMAGE`), runs `prisma migrate deploy` via the `migrate` service, launches `docker-compose.prod.yml` (`--no-build --remove-orphans`), records `.current-images.env`/`.previous-images.env` for rollback, and verifies `https://localhost/api/health`.

## Files

| File | Purpose |
| :--- | :--- |
| `ansible.cfg` | Secure defaults (`host_key_checking = True`, pipelining, default inventory). |
| `inventory.ini.example` | Sample inventory (copy to gitignored `inventory.ini`). |
| `group_vars/all.yml.example` | Sample variables aligned with `.env.example` and `ci-cd.md` (copy to gitignored `group_vars/all.yml`). |
| `playbooks/setup-server.yml` | Server hardening, firewall, Docker installation, and backup cron setup. |
| `playbooks/deploy.yml` | Config sync, `.env` rendering, DB backup, migration, stack deployment, and health verification. |

## Prerequisites

- Server provisioned (see [`../terraform/README.md`](../terraform/README.md)).
- `ansible-core` installed locally (or run via Docker — see below).
- SSH host key recorded in `~/.ssh/known_hosts` (because `host_key_checking = True`):
  ```bash
  ssh-keyscan -H <SERVER_IP> >> ~/.ssh/known_hosts
  ```

## Step-by-Step Setup & Deployment

### 1. Prepare inventory & variables

```bash
cd infra/ansible
cp inventory.ini.example inventory.ini
cp group_vars/all.yml.example group_vars/all.yml
```

Update `inventory.ini` with the server IP from `terraform output -raw public_ip`.

### 2. Encrypt secrets with Ansible Vault (recommended)

Never put plaintext secrets inside `group_vars/all.yml` or commit unencrypted files. Create a Vault-encrypted file `group_vars/vault.yml`:

```bash
ansible-vault create group_vars/vault.yml
```

Example contents inside `group_vars/vault.yml`:

```yaml
vault_jwt_secret: "<min-32-char-random-secret>"
vault_postgres_password: "<strong-password>"
vault_redis_password: "<strong-password>"
vault_minio_root_user: "<minio-admin-user>"
vault_minio_root_password: "<strong-password>"
vault_minio_access_key: "<minio-access-key>"
vault_minio_secret_key: "<strong-password>"
vault_registry_password: "<optional-ghcr-read-packages-pat>"
vault_telegram_bot_token: "<optional-telegram-bot-token>"
```

Useful Vault commands:

```bash
ansible-vault edit group_vars/vault.yml
ansible-vault view group_vars/vault.yml
ansible-vault rekey group_vars/vault.yml
```

### 3. Bootstrap & harden the server (`setup-server.yml`)

For the very first run against a fresh Ubuntu VM, connect as the cloud bootstrap user (`ubuntu`) and pass your deploy SSH public key:

```bash
export DEPLOY_SSH_PUBLIC_KEY="$(cat ~/.ssh/proptech_ed25519.pub)"
ansible-playbook -i inventory.ini -u ubuntu playbooks/setup-server.yml
```

Once complete, verify you can SSH directly as `deploy`:

```bash
ssh -i ~/.ssh/proptech_ed25519 deploy@<SERVER_IP> "docker --version && sudo ufw status verbose"
```

Keep `ansible_user=deploy` in `inventory.ini` for all future runs.

### 4. Deploy the production stack (`deploy.yml`)

```bash
# Using Ansible Vault (prompts for vault password):
ansible-playbook -i inventory.ini playbooks/deploy.yml --ask-vault-pass

# Or override image tags for a specific release SHA:
ansible-playbook -i inventory.ini playbooks/deploy.yml --ask-vault-pass \
  -e backend_image=ghcr.io/<owner>/<repo>/backend:<short_sha> \
  -e migrator_image=ghcr.io/<owner>/<repo>/migrator:<short_sha> \
  -e frontend_image=ghcr.io/<owner>/<repo>/frontend:<short_sha>
```

> **Staging/test note:** If real TLS certificates are not yet provisioned in `/opt/proptech-platform/infra/nginx/certs/`, pass `-e tls_generate_self_signed=true -e healthcheck_validate_certs=false` for staging smoke tests only. Never use self-signed certs in production.

## Syntax Verification Without Local Ansible

From the repository root:

```bash
python3 -c "import yaml, glob; files = sorted(glob.glob('infra/ansible/**/*.yml', recursive=True)); assert files; [yaml.safe_load(open(f)) for f in files]; print('Ansible YAML valid:', files)"

docker run --rm -v "$(pwd):/workspace" -w /workspace python:3.12-slim sh -c \
  "pip install -q ansible-core && ansible-playbook -i infra/ansible/inventory.ini.example --syntax-check infra/ansible/playbooks/setup-server.yml infra/ansible/playbooks/deploy.yml"
```

## Notes

- Re-running `setup-server.yml` and `deploy.yml` is safe and idempotent.
- Ongoing automated deployments on push to `main` or `v*` tags are handled by `.github/workflows/ci-cd.yml` (see [`../../docs/ci-cd.md`](../../docs/ci-cd.md)).
