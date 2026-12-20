# INSTALL.md — The Stand (Complete Installation & Deployment Guide)

Version: Master Deployment Specification

This document provides complete step‑by‑step instructions to install,
configure, deploy, secure, maintain, and update The Stand on a self‑hosted
Ubuntu server using a local PostgreSQL database.

Target Environment:

- Ubuntu Server 22.04 LTS or 24.04 LTS
- Local PostgreSQL
- Node.js LTS (22+; required by direct TypeScript reminder runners)
- Nginx reverse proxy
- systemd process management
- HTTPS via Certbot
- Optional Redis (for background jobs)

---

## SECTION 1 — SERVER PREPARATION

1.1 Update System

```
sudo apt update
sudo apt -y upgrade
sudo reboot
```

1.2 Install Base Utilities

```
sudo apt install -y git curl ca-certificates build-essential ufw unzip
```

1.3 Configure Firewall (UFW)

```
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
sudo ufw status
```

Only ports 22, 80, and 443 should be open.

---

## SECTION 2 — INSTALL POSTGRESQL (LOCAL DATABASE)

2.1 Install

```
sudo apt install -y postgresql postgresql-contrib
sudo systemctl enable postgresql
sudo systemctl start postgresql
```

2.2 Secure PostgreSQL

Ensure it listens locally only:

```
sudo nano /etc/postgresql/*/main/postgresql.conf
```

Set:

```
listen_addresses = 'localhost'
```

Restart:

```
sudo systemctl restart postgresql
```

2.3 Create Database and User

```
sudo -u postgres psql
```

```
CREATE USER stand_user WITH PASSWORD 'REPLACE_WITH_STRONG_PASSWORD';
CREATE DATABASE the_stand OWNER stand_user;
\q
```

2.4 Verify Connection

```
psql "postgresql://stand_user:REPLACE_WITH_STRONG_PASSWORD@localhost:5432/the_stand" -c "SELECT now();"
```

---

## SECTION 3 — INSTALL NODE.JS (LTS)

```
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
node -v
npm -v
```

Optional (if using pnpm):

```
sudo corepack enable
```

---

## SECTION 4 — OPTIONAL: INSTALL REDIS (FOR JOB QUEUES)

```
sudo apt install -y redis-server
sudo systemctl enable redis-server
sudo systemctl start redis-server
sudo systemctl status redis-server
```

---

## SECTION 4B — OPTIONAL: ENABLE SENTRY ERROR MONITORING

From the repository root, install Sentry for the Next.js workspace:

```
sudo -u the-stand -H bash -lc "cd /opt/the-stand/app && npm --workspace @the-stand/web install @sentry/nextjs"
```

Environment variables (add to `/opt/the-stand/app/.env`):

```
SENTRY_ENABLED=false
SENTRY_ORG=kalebhallcom
SENTRY_PROJECT=javascript-nextjs
SENTRY_DSN=
NEXT_PUBLIC_SENTRY_DSN=
```

Set `SENTRY_ENABLED=true` and provide DSNs when you are ready to send
telemetry. Leaving it `false` keeps Sentry disabled even when the package
is installed.

If `@sentry/nextjs` is not installed, the app now uses a built-in no-op
fallback module so production builds continue to succeed (including repos
that still contain Sentry wizard example files).

If you run the Sentry wizard manually and it adds `sentry-example` routes, either
remove those files or replace them with project-safe placeholders before
production build. Some wizard templates reference SDK exports that vary by
version and can fail strict builds.

---

## SECTION 5 — CREATE APPLICATION USER

```
sudo adduser --system --group --home /opt/the-stand the-stand
sudo mkdir -p /opt/the-stand/app
sudo chown -R the-stand:the-stand /opt/the-stand
```

---

## SECTION 6 — DEPLOY APPLICATION

6.1 Clone Repository

```
sudo -u the-stand -H bash -lc "cd /opt/the-stand && git clone https://github.com/kalebhall/the-stand.git app"
```

6.2 Install Dependencies

```
sudo -u the-stand -H bash -lc "cd /opt/the-stand/app && npm install"
```

6.3 Build Production Bundle

```
sudo -u the-stand -H bash -lc "cd /opt/the-stand/app && npm --workspace @the-stand/web run build"
```

---

## SECTION 7 — CONFIGURE ENVIRONMENT VARIABLES

Create environment file:

```
sudo -u the-stand -H bash -lc "nano /opt/the-stand/app/.env"
```

Example configuration (the complete variable inventory and explanations are in
[`docs/ENVIRONMENT.md`](ENVIRONMENT.md); use the repository `.env.example` as
the canonical template):

```
NODE_ENV=production
APP_BASE_URL=https://stand.yourdomain.com
NEXTAUTH_URL=https://stand.yourdomain.com
AUTH_URL=https://stand.yourdomain.com
PORT=3000

DATABASE_URL=postgresql://stand_user:REPLACE_WITH_STRONG_PASSWORD@localhost:5432/the_stand

SUPPORT_ADMIN_EMAIL=you@example.com

SESSION_SECRET=GENERATE_STRONG_RANDOM_SECRET
AUTH_SECRET=GENERATE_STRONG_RANDOM_SECRET
AUTH_GOOGLE_ID=your_google_client_id
AUTH_GOOGLE_SECRET=your_google_client_secret
PASSWORD_AUTH_ENABLED=true

ENCRYPTION_KEY=GENERATE_32_BYTE_SECRET

REDIS_URL=redis://127.0.0.1:6379

NOTIFICATION_WEBHOOK_URL=http://127.0.0.1:5678/webhook/the-stand

# Optional email notifications. SMTP is provider-neutral and does not require n8n.
NOTIFICATION_EMAIL_PROVIDER=disabled
# Set provider to smtp, then configure these values:
# NOTIFICATION_EMAIL_FROM=notifications@yourdomain.com
# SMTP_HOST=smtp.yourprovider.com
# SMTP_PORT=587
# SMTP_SECURE=false
# SMTP_USER=your-smtp-username
# SMTP_PASSWORD=your-smtp-password

# Logging verbosity for server-side diagnostics
# Available: debug | info | warn | error
LOG_LEVEL=info
```

Generate secure secret:

```
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

Secure the file:

```
sudo chown the-stand:the-stand /opt/the-stand/app/.env
sudo chmod 600 /opt/the-stand/app/.env
```

Log levels:

- `debug`: Most verbose; includes troubleshooting details for imports and API handlers.
- `info`: Standard operational events (default).
- `warn`: Only warnings and errors.
- `error`: Errors only.

Set `LOG_LEVEL` in `/opt/the-stand/app/.env` (or your deployment environment) and restart the app service for changes to take effect.

### Email notifications

Email is disabled by default. To enable it, configure a transactional SMTP account (for example SES, Brevo, Mailgun, Postmark, SMTP2GO, or a hosted mail provider), then set:

```
NOTIFICATION_EMAIL_PROVIDER=smtp
NOTIFICATION_EMAIL_FROM=notifications@yourdomain.com
SMTP_HOST=smtp.yourprovider.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=your-smtp-username
SMTP_PASSWORD=your-smtp-password
```

Use `SMTP_SECURE=true` with an implicit TLS provider/port such as 465. Keep `.env` mode `600`; never commit SMTP credentials. The background notification worker must be running, and users must independently enable Email in notification settings. Verify sender-domain DNS (SPF, DKIM, and DMARC) with the provider before enabling production delivery.

For this project, the Google OAuth callback route is:

```
/api/auth/callback/google
```

So the full callback URI should be:

```
https://stand.yourdomain.com/api/auth/callback/google
```

(replace with your actual APP_BASE_URL).

---

## SECTION 8 — RUN DATABASE MIGRATIONS

Example (Drizzle):

```
sudo -u the-stand -H bash -lc "cd /opt/the-stand/app && npm --workspace @the-stand/web run db:migrate"
```

Confirm:

- All tables created
- RLS enabled on ward tables

---

## SECTION 9 — SUPPORT ADMIN BOOTSTRAP

9.1 How the Automatic Bootstrap Works

When `PASSWORD_AUTH_ENABLED=true` and `SUPPORT_ADMIN_EMAIL` is set, the
app automatically creates a SUPPORT_ADMIN account on the first
credentials-related request (not on process startup). If no user with
the SUPPORT_ADMIN role exists:

- A secure random password (≥24 chars) is generated
- The password is hashed with Argon2id and stored in the database
- `must_change_password` is set to `true`
- The plaintext password is printed **once** to stdout

To capture the automatic password, search the service logs:

```
sudo journalctl -u the-stand --no-pager | grep "bootstrap credentials"
```

If the password is found, log in at `https://stand.yourdomain.com/login`
and you will be prompted to set a new password immediately.

9.2 Manually Setting the Support Admin Password

If the bootstrap password was not captured from the logs (for example,
logs rotated, the service was restarted, or you simply missed it), you
can manually set a new password.

Step 1 — Generate a password hash:

```
cd /opt/the-stand/app && node -e "
const argon2 = require('argon2');
const crypto = require('crypto');
const pw = process.argv[1] || crypto.randomBytes(16).toString('base64url');
argon2.hash(pw, { type: argon2.argon2id, memoryCost: 2**16, timeCost: 3, parallelism: 1 })
  .then(hash => {
    console.log('Password: ' + pw);
    console.log('Hash:     ' + hash);
  });
" 'YOUR_NEW_PASSWORD_HERE'
```

Replace `YOUR_NEW_PASSWORD_HERE` with a strong password (12+ chars).
If you omit it, a random password will be generated for you.

Step 2 — Update the database:

```
sudo -u postgres psql the_stand -c "
  UPDATE user_account
     SET password_hash = 'PASTE_HASH_HERE',
         must_change_password = false
   WHERE email = 'you@example.com';
"
```

Replace `PASTE_HASH_HERE` with the hash from Step 1, and
`you@example.com` with your `SUPPORT_ADMIN_EMAIL` value.

Step 3 — Verify the login works:

Visit `https://stand.yourdomain.com/login` and sign in with your
email and the password you set.

9.3 Resetting a Lost Password (Alternative: Re-bootstrap)

If you prefer to let the app generate a fresh password automatically,
you can remove the SUPPORT_ADMIN role assignment and restart:

```
sudo -u postgres psql the_stand -c "
  DELETE FROM user_global_role
   WHERE role_id = (SELECT id FROM role WHERE name = 'SUPPORT_ADMIN');
"
sudo systemctl restart the-stand
```

Then trigger a new bootstrap by visiting the login page. The app will
detect that no SUPPORT_ADMIN exists and generate a new password. Capture
it from the logs immediately:

```
sudo journalctl -u the-stand -n 50 --no-pager | grep "bootstrap credentials"
```

---

## SECTION 10 — CREATE SYSTEMD SERVICE

```
sudo nano /etc/systemd/system/the-stand.service
```

```
[Unit]
Description=The Stand (Web)
After=network.target postgresql@16-main.service
Requires=postgresql@16-main.service

[Service]
Type=simple
User=the-stand
Group=the-stand
WorkingDirectory=/opt/the-stand/app/apps/web
EnvironmentFile=/opt/the-stand/app/.env
ExecStart=/usr/bin/npm run start
Restart=always
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=true

[Install]
WantedBy=multi-user.target
```

The web service must start only the already-built application. Do not add an `ExecStartPre` hook that runs `deploy.sh`, `npm ci`, or a production build: deployment is a separate operation. Run migrations and build before restarting the service, then verify `/health`.

Enable:

```
sudo systemctl daemon-reload
sudo systemctl enable the-stand
sudo systemctl start the-stand
sudo systemctl status the-stand --no-pager
```

10.2 Optional: Background Worker Service (requires Redis)

If using BullMQ for background jobs, create a worker service:

```
sudo nano /etc/systemd/system/the-stand-worker.service
```

```
[Unit]
Description=The Stand (Worker)
After=network.target redis-server.service postgresql.service
Requires=redis-server.service

[Service]
Type=simple
User=the-stand
Group=the-stand
WorkingDirectory=/opt/the-stand/app/apps/web
EnvironmentFile=/opt/the-stand/app/.env
ExecStart=/usr/bin/npm run worker
Restart=always
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=true

[Install]
WantedBy=multi-user.target
```

Enable:

```
sudo systemctl daemon-reload
sudo systemctl enable the-stand-worker
sudo systemctl start the-stand-worker
sudo systemctl status the-stand-worker --no-pager
```

---

## SECTION 10.3 — Operational Retention Purge

The application includes deployable retention purge command: `npm --workspace @the-stand/web run purge:retention`. It performs two bounded, idempotent operations:

- Raw import text: default 30 days; expired `import_run.raw_text` replaced with `[purged]`, preserving import metadata.
- Audit events: default 2,555 days (7 years); expired `audit_log` rows deleted. Keep audit data separate from official Church records; this is local application retention, not Church record retention.

Override only with whole-day values: `RAW_PASTE_RETENTION_DAYS` from 1 through 3650 and `AUDIT_LOG_RETENTION_DAYS` from 365 through 3650. Set `RETENTION_DRY_RUN=1` for safe counts without changes. Invalid values fail before database connection.

Create units from repository files:

```bash
sudo install -o root -g root -m 0644 infra/systemd/the-stand-retention-purge.service /etc/systemd/system/the-stand-retention-purge.service
sudo install -o root -g root -m 0644 infra/systemd/the-stand-retention-purge.timer /etc/systemd/system/the-stand-retention-purge.timer
```

`the-stand-retention-purge.service` contains:

```ini
[Unit]
Description=The Stand operational retention purge
After=network.target postgresql@16-main.service

[Service]
Type=oneshot
User=the-stand
Group=the-stand
WorkingDirectory=/opt/the-stand/app
EnvironmentFile=/opt/the-stand/app/.env
ExecStart=/usr/bin/npm --workspace @the-stand/web run purge:retention
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=true
```

Create `/etc/systemd/system/the-stand-retention-purge.timer`:

```
[Unit]
Description=Run The Stand operational retention purge daily

[Timer]
OnCalendar=*-*-* 03:15:00
Persistent=true
RandomizedDelaySec=15m
Unit=the-stand-retention-purge.service

[Install]
WantedBy=timers.target
```

Enable and verify:

```
sudo systemctl daemon-reload
sudo systemctl enable --now the-stand-retention-purge.timer
sudo systemctl start the-stand-retention-purge.service
sudo systemctl status the-stand-retention-purge.timer --no-pager
sudo journalctl -u the-stand-retention-purge.service -n 20 --no-pager
```

Logs contain counts and sanitized errors only. Keep `DATABASE_URL` in protected environment file, never service unit or repository. Timer status proves scheduling only; successful command logs prove one run. Health dashboard must not imply worker liveness or restore verification.

---

## SECTION 10.4 — Scheduled Interview and Technology Reminders

Reminder runners are separate from web requests and require notification worker plus Redis. They create idempotent outbox events; worker delivers private in-app notifications to authorized managers. Configure each runner as its own oneshot service so one failure does not hide other. Repository units are at `infra/systemd/the-stand-interview-reminders.{service,timer}` and `infra/systemd/the-stand-technology-reminders.{service,timer}`. Install them with:

```
sudo install -m 0644 /opt/the-stand/app/infra/systemd/the-stand-interview-reminders.service /etc/systemd/system/
sudo install -m 0644 /opt/the-stand/app/infra/systemd/the-stand-interview-reminders.timer /etc/systemd/system/
sudo install -m 0644 /opt/the-stand/app/infra/systemd/the-stand-technology-reminders.service /etc/systemd/system/
sudo install -m 0644 /opt/the-stand/app/infra/systemd/the-stand-technology-reminders.timer /etc/systemd/system/
```

Create `/etc/systemd/system/the-stand-interview-reminders.service`:

```
[Unit]
Description=The Stand scheduled interview reminders
After=network.target postgresql.service the-stand-worker.service

[Service]
Type=oneshot
User=the-stand
Group=the-stand
WorkingDirectory=/opt/the-stand/app
EnvironmentFile=/opt/the-stand/app/.env
ExecStart=/usr/bin/env npm --workspace @the-stand/web run remind:interviews
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=true
```

Create `/etc/systemd/system/the-stand-interview-reminders.timer`:

```
[Unit]
Description=Run The Stand interview reminders hourly

[Timer]
OnCalendar=hourly
Persistent=true
RandomizedDelaySec=10m
Unit=the-stand-interview-reminders.service

[Install]
WantedBy=timers.target
```

Create `/etc/systemd/system/the-stand-technology-reminders.service` with the same hardening settings, changing `Description` and `ExecStart`:

```
Description=The Stand technology checklist reminders
ExecStart=/usr/bin/env npm --workspace @the-stand/web run remind:technology
```

Create matching `the-stand-technology-reminders.timer`, changing only the description and service unit:

```
[Unit]
Description=Run The Stand technology reminders daily

[Timer]
OnCalendar=*-*-* 07:00:00
Persistent=true
RandomizedDelaySec=15m
Unit=the-stand-technology-reminders.service

[Install]
WantedBy=timers.target
```

Enable and verify execution:

```
sudo systemctl daemon-reload
sudo systemctl enable --now the-stand-interview-reminders.timer the-stand-technology-reminders.timer
sudo systemctl start the-stand-interview-reminders.service
sudo systemctl start the-stand-technology-reminders.service
sudo systemctl status the-stand-interview-reminders.timer the-stand-technology-reminders.timer --no-pager
sudo journalctl -u the-stand-interview-reminders.service -n 20 --no-pager
sudo journalctl -u the-stand-technology-reminders.service -n 20 --no-pager
```

Timer status proves scheduling only. Successful runner logs prove the query and outbox transaction completed. Verify notification delivery separately through `/notifications` or the notification diagnostics surface. Keep `DATABASE_URL` and `REDIS_URL` in protected environment files, never service units or repository.

---

## SECTION 10.6 — Scheduled Church Action Follow-Up Reminders

The Actions to Do reminder runner uses normal PostgreSQL RLS. Set `MAINTENANCE_USER_ID` in `/opt/the-stand/app/.env` to a dedicated active user that has an active ward role in every ward this job should process. Do not use an unrestricted database role or disable RLS. The runner enumerates only that user's active ward assignments and creates idempotent outbox events for overdue follow-ups.

Install and enable the repository units:

```
sudo install -m 0644 /opt/the-stand/app/infra/systemd/the-stand-church-action-reminders.service /etc/systemd/system/
sudo install -m 0644 /opt/the-stand/app/infra/systemd/the-stand-church-action-reminders.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now the-stand-church-action-reminders.timer
sudo systemctl start the-stand-church-action-reminders.service
sudo systemctl status the-stand-church-action-reminders.timer --no-pager
sudo systemctl show the-stand-church-action-reminders.service -p Result -p ExecMainStatus --no-pager
sudo journalctl -u the-stand-church-action-reminders.service -n 20 --no-pager
```

The service environment must provide `DATABASE_URL` and `MAINTENANCE_USER_ID`; keep both in the protected environment file, never in the unit or repository. Timer status proves scheduling only. A successful oneshot log with `wards`, `examined`, and `created` counts proves one execution; verify notification delivery separately through `/notifications` or notification diagnostics.

---

## SECTION 10.5 — Legacy Raw Import Retention Purge

Existing `the-stand-raw-import-purge.*` units remain supported for raw-only deployments. New deployments should use combined operational retention purge above. Do not run both timers, or raw purge runs twice unnecessarily.

## SECTION 11 — NGINX REVERSE PROXY

```
sudo apt install -y nginx
sudo systemctl enable nginx
sudo systemctl start nginx
```

Create config:

```
sudo nano /etc/nginx/sites-available/the-stand
```

```
server {
    listen 80;
    server_name stand.yourdomain.com;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
    }
}
```

Enable site:

```
sudo ln -s /etc/nginx/sites-available/the-stand /etc/nginx/sites-enabled/
sudo nginx -t
sudo systemctl reload nginx
```

---

## SECTION 12 — ENABLE HTTPS (CERTBOT)

```
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d stand.yourdomain.com
sudo certbot renew --dry-run
```

---

## SECTION 13 — BACKUPS

Create backup directory:

```
sudo mkdir -p /opt/the-stand/backups
sudo chown postgres:postgres /opt/the-stand/backups
sudo chmod 700 /opt/the-stand/backups
```

Create script:

```
sudo nano /usr/local/bin/the-stand-backup.sh
```

```
#!/usr/bin/env bash
set -euo pipefail
/opt/the-stand/app/infra/scripts/backup.sh
```

Enable:

```
sudo chmod +x /usr/local/bin/the-stand-backup.sh
sudo crontab -e
```

Add:

```
15 2 * * * /usr/local/bin/the-stand-backup.sh
```

13.1 Backup health monitoring

Run backup health check after backup creation and from a separate periodic monitor. It verifies newest backup age and checksum sidecar without reading backup contents:

```bash
sudo -u the-stand -H env BACKUP_DIR=/opt/the-stand/backups BACKUP_MAX_AGE_HOURS=26 \
  /opt/the-stand/app/infra/scripts/backup-health.sh
```

Install probe with root ownership and PostgreSQL group access so systemd can execute it without exposing the application tree:

```bash
sudo install -o root -g postgres -m 0750 /opt/the-stand/app/infra/scripts/backup-health.sh /usr/local/bin/the-stand-backup-health.sh
sudo chmod 0751 /opt/the-stand
```

Use non-zero exit as monitoring failure. Keep `BACKUP_DIR` private and do not place database credentials in the monitor command. This check proves recent local artifact integrity only; it does not prove off-host replication or restore readiness.

For systemd deployments, install the repository units and keep path/age settings in a root-readable protected environment file:

```bash
sudo install -m 0644 /opt/the-stand/app/infra/systemd/the-stand-backup-health.service /etc/systemd/system/
sudo install -m 0644 /opt/the-stand/app/infra/systemd/the-stand-backup-health.timer /etc/systemd/system/
sudo install -d -m 0750 -o root -g postgres /etc/the-stand
sudo sh -c 'printf "%s\\n" "BACKUP_DIR=/opt/the-stand/backups" "BACKUP_MAX_AGE_HOURS=26" > /etc/the-stand/backup-health.env'
sudo chown root:postgres /etc/the-stand/backup-health.env
sudo chmod 0640 /etc/the-stand/backup-health.env
sudo systemctl daemon-reload
sudo systemctl enable --now the-stand-backup-health.timer
sudo systemctl start the-stand-backup-health.service
sudo systemctl status the-stand-backup-health.service --no-pager
```

Verify oneshot result and logs separately from timer activation:

```bash
sudo journalctl -u the-stand-backup-health.service -n 20 --no-pager
```

13.2 Encrypted Proxmox off-host replication

The production host replicates local PostgreSQL backup artifacts to the encrypted restic repository at `/mnt/pve/ProxBackup/the-stand-restic` on the Proxmox host. The repository password stays only in `/etc/the-stand/offsite-restic-password` on production. The dedicated SSH key is SFTP-only and must not be reused for administration.

Install the runner and units from the deployed repository:

```bash
sudo install -o root -g root -m 0750 /opt/the-stand/app/infra/scripts/offsite-backup.sh /usr/local/bin/the-stand-offsite-backup.sh
sudo install -o root -g root -m 0644 /opt/the-stand/app/infra/systemd/the-stand-offsite-backup.service /etc/systemd/system/
sudo install -o root -g root -m 0644 /opt/the-stand/app/infra/systemd/the-stand-offsite-backup.timer /etc/systemd/system/
sudo install -d -o root -g root -m 0700 /var/cache/the-stand-restic
sudo install -d -o root -g root -m 0700 /root/.ssh
sudo install -o root -g root -m 0600 /root/.ssh/the-stand-backup-replication /root/.ssh/the-stand-backup-replication
sudo install -o root -g root -m 0600 /root/.ssh/config /root/.ssh/config
sudo install -d -o root -g root -m 0700 /etc/the-stand
sudo sh -c 'printf "%s\\n" "BACKUP_DIR=/opt/the-stand/backups" "RESTIC_REPOSITORY=sftp:proxmox-backup:/mnt/pve/ProxBackup/the-stand-restic" "RESTIC_PASSWORD_FILE=/etc/the-stand/offsite-restic-password" "RESTIC_CACHE_DIR=/var/cache/the-stand-restic" > /etc/the-stand/offsite-backup.env'
sudo chown root:root /etc/the-stand/offsite-backup.env
sudo chmod 0600 /etc/the-stand/offsite-backup.env
sudo systemctl daemon-reload
sudo systemctl enable --now the-stand-offsite-backup.timer
sudo systemctl start the-stand-offsite-backup.service
sudo systemctl status the-stand-offsite-backup.service --no-pager
```

Verify the oneshot result and timer separately:

```bash
sudo systemctl show the-stand-offsite-backup.service -p Result -p ExecMainStatus
sudo journalctl -u the-stand-offsite-backup.service -n 20 --no-pager
sudo restic -r sftp:proxmox-backup:/mnt/pve/ProxBackup/the-stand-restic snapshots
```

The current operating targets are a daily off-host copy, 14 days of daily snapshots, 8 weekly snapshots, and 12 monthly snapshots. The working RPO is one day plus the backup/replication schedule. The initial restore target is four hours, subject to quarterly drill measurement. The IT manager owns scheduler and alert review; the bishopric administrator owns application-data recovery decisions. A quarterly restore drill must use `infra/scripts/restore-smoke-test.sh` against an isolated database, never the production database.

13.3 Restore from Backup

Use the restore script included in the repository (`infra/scripts/restore.sh`) only when restoring into a deliberately selected database. It is destructive to the target database.

```
sudo -u the-stand -H bash -lc "/opt/the-stand/app/infra/scripts/restore.sh /opt/the-stand/backups/the_stand_YYYYMMDD_HHMMSS.sql.gz"
```

13.3 Restore smoke test

Run quarterly, or after changing backup/restore configuration. This creates a temporary database, verifies the checksum sidecar when present, restores the dump with `ON_ERROR_STOP`, checks core tables, and drops the temporary database on exit:

```
sudo -u the-stand -H bash -lc "/opt/the-stand/app/infra/scripts/restore-smoke-test.sh /opt/the-stand/backups/the_stand_YYYYMMDD_HHMMSS.sql.gz"
```

Record the date, backup filename, restore duration, result, and operator in the operations log. Do not run the smoke test against production database name.

---

## SECTION 14 — UPDATES

For a manual update, use the tested commit/ref and follow the backup, migration, build, restart, and health-check steps below. Do not use an unqualified `git pull` for a production release.

### GitHub Actions deployment

Successful `main` push CI deploys to dev. On production, a systemd timer checks GitHub for the latest published stable release every five minutes. A tag push alone, draft, or prerelease does not deploy. The gate requires successful CI for the exact version tag and commit, even if publication happens before CI completes. The helper validates the tag/SHA and ancestry, requires a production backup helper, migrates and builds, restarts the web/worker services, and checks `/health`.

The health check retries startup connection refusals and transient HTTP errors without accepting an unhealthy app. The deployment is not recorded as successful until `/health` responds successfully.

Before enabling deployment, an administrator must install the reviewed helper on the target server. After the helper change is merged to `main`, run on the server, replacing the placeholder with the reviewed merge commit SHA:

```bash
(
  set -euo pipefail
  commit='REPLACE_WITH_REVIEWED_MERGE_COMMIT_SHA'
  sudo -u the-stand -H git -C /opt/the-stand/app fetch origin main
  staging=$(sudo mktemp /usr/local/sbin/.the-stand-deploy.XXXXXX)
  trap 'sudo rm -f -- "$staging"' EXIT
  sudo -u the-stand -H git -C /opt/the-stand/app show "${commit}:infra/scripts/deploy.sh" \
    | sudo tee "$staging" >/dev/null
  sudo bash -n "$staging"
  sudo grep -Fqx 'DEPLOY_SCRIPT_API=2' "$staging"
  sudo chmod 0755 "$staging"
  sudo mv -T -- "$staging" /usr/local/sbin/the-stand-deploy
)
```

The dev workflow checks the helper API marker and fails closed if the new helper is missing or outdated. If a run fails at the helper check, rerun its failed job after the helper is upgraded. Configure the dev runner with label `the-stand-dev` using a dedicated unprivileged service account. On an existing runner, stop the runner service before replacing the old sudo rule. Edit `/etc/sudoers.d/the-stand-deploy` using `sudo visudo -f /etc/sudoers.d/the-stand-deploy`. For a runner account named `gha-runner`, the rule is:

```sudoers
gha-runner ALL=(root) NOPASSWD: /usr/local/sbin/the-stand-deploy
```

Remove any grant for `/opt/the-stand/deploy.sh`; `/opt/the-stand` may be writable by the app account even if the script itself is root-owned. Before starting the runner, use `sudo -u gha-runner -H sudo -n -l` to verify only the new helper is granted. Never run the runner itself as root or give it unrestricted sudo.

Protect release tags in GitHub so only authorized maintainers can create them. Keep production secrets out of runner configuration and logs. The application `.env` remains owned by `the-stand` and is not read by the runner account.

**Production (no GitHub runner):** Stop and disable any legacy `the-stand-deploy-release.timer`. From a reviewed snapshot outside the application checkout, install `infra/scripts/deploy-published-release.py` as `/usr/local/sbin/the-stand-deploy-published-release` (root-owned, mode `0755`), and the two `infra/systemd/the-stand-production-release.*` units under `/etc/systemd/system` (root-owned, mode `0644`). Verify installed files against the reviewed snapshot. Before enabling the units, initialize the publication cutoff once so existing releases do not deploy:

```bash
sudo install -d -o root -g root -m 0700 /var/lib/the-stand-production-release
date -u +%Y-%m-%dT%H:%M:%SZ | sudo tee /var/lib/the-stand-production-release/published-after >/dev/null
sudo chmod 0600 /var/lib/the-stand-production-release/published-after
sudo python3 /usr/local/sbin/the-stand-deploy-published-release --dry-run
sudo systemctl daemon-reload
sudo systemctl enable --now the-stand-production-release.timer
```

Do not reinitialize the cutoff during upgrades. Publish a stable `v*` GitHub Release as the latest release when ready to deploy. If deployment fails, inspect `sudo journalctl -u the-stand-production-release.service` and the app's health and backup before clearing `/var/lib/the-stand-production-release/pending`. That latch prevents automatic retries after a potentially partial deployment. Stop the timer before performing manual deployment or recovery.

### Manual update (fallback)

Deploy only the exact commit that passed CI. For dev, use the successful `main` push's commit SHA:

```bash
sudo /usr/local/sbin/the-stand-deploy main <40-character-tested-commit-sha>
```

For production, use the release tag and the same commit SHA reported by its successful CI run:

```bash
sudo /usr/local/sbin/the-stand-deploy release <version-tag> <40-character-tested-commit-sha>
```

The helper rejects invalid refs, a tag/SHA mismatch, a commit no longer reachable from `main`, and unexpected local changes. It performs backup (when configured), migration, build, service restart, and local health verification.

---

## SECTION 15 — HEALTH CHECK

Verify:

```
curl https://stand.yourdomain.com/health
```

Expected:

```
{
  "status": "ok",
  "db": "connected"
}
```

---

## SECTION 16 — DISASTER RECOVERY TEST

Quarterly:

1. Restore latest backup to test database.
2. Start application.
3. Confirm login works.
4. Confirm meeting history intact.

---

## SECTION 17 — PRODUCTION HARDENING SUMMARY

Required:

- SSH hardened (no root login)
- Fail2ban enabled
- Firewall minimal ports
- TLS 1.2+ only
- PostgreSQL local-only
- Rate limiting enabled
- Audit logging verified
- Bootstrap password rotated

---

## FINAL VALIDATION CHECKLIST

[ ] Application starts via systemd
[ ] HTTPS active
[ ] RLS confirmed enabled
[ ] Support Admin created and rotated password
[ ] Ward created and meeting published
[ ] Public QR portal accessible
[ ] Backups running nightly

---

## END OF INSTALL.md
