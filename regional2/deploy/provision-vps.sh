#!/usr/bin/env bash
set -Eeuo pipefail

if [[ "${EUID}" -ne 0 ]]; then
  echo "Provisioning Regional 02 membutuhkan hak admin penuh."
  exit 1
fi

DEPLOY_USER="${SUDO_USER:-}"
ENV_FILE=/etc/regional2-jabar.env
BASE=/opt/regional2-jabar
UNIT_FILE=/etc/systemd/system/regional2-jabar.service

if [[ -z "$DEPLOY_USER" ]] || ! id "$DEPLOY_USER" >/dev/null 2>&1; then
  echo "Pengguna SSH deploy tidak dapat ditentukan."
  exit 1
fi
if [[ ! "${REGIONAL2_INTERNAL_PIN:-}" =~ ^[0-9]{6,32}$ ]]; then
  echo "Secret REGIONAL2_INTERNAL_PIN belum tersedia atau formatnya tidak valid."
  exit 1
fi
for command_name in python3 nginx systemctl psql createdb openssl; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    printf 'Perintah wajib tidak tersedia: %s\n' "$command_name"
    exit 1
  fi
done

if [[ ! -f "$R2_PROVISION_DIR/nginx_route.py" ]]; then
  echo "Helper konfigurasi Nginx tidak tersedia."
  exit 1
fi
trap 'rm -f "$R2_PROVISION_DIR/nginx_route.py"; rmdir "$R2_PROVISION_DIR"' EXIT

python3 - <<'PY'
import os
from pathlib import Path

path = Path("/etc/regional1-jabar.env")
if not path.is_file():
    raise SystemExit("Konfigurasi PIN Regional 01 tidak ditemukan; PIN Regional 02 tidak dapat dibandingkan.")

pin = None
for line in path.read_text().splitlines():
    key, separator, value = line.partition("=")
    normalized_key = key.strip()
    if normalized_key.startswith("export "):
        normalized_key = normalized_key[len("export "):].strip()
    if separator and normalized_key == "INTERNAL_PIN":
        pin = value.strip().strip("'\"")
        break

if not pin:
    raise SystemExit("PIN Regional 01 tidak dapat diverifikasi.")
if pin == os.environ["REGIONAL2_INTERNAL_PIN"]:
    raise SystemExit("PIN Regional 02 harus berbeda dari PIN Regional 01.")
PY

if [[ -f "$ENV_FILE" ]]; then
  python3 - <<'PY'
import os
import tempfile
from pathlib import Path

path = Path("/etc/regional2-jabar.env")
lines = path.read_text().splitlines()
values = {}
for line in lines:
    stripped = line.strip()
    if not stripped or stripped.startswith("#"):
        continue
    key, separator, value = line.partition("=")
    if separator:
        key = key.strip()
        if key.startswith("export "):
            key = key[len("export "):].strip()
        if key in values:
            raise SystemExit(f"Environment file memiliki key duplikat: {key}")
        values[key] = value.strip().strip("'\"")

for key in ("DATABASE_URL", "COOKIE_SECRET"):
    if not values.get(key):
        raise SystemExit(f"{key} belum diatur di {path}.")
if len(values["COOKIE_SECRET"]) < 32:
    raise SystemExit("COOKIE_SECRET harus memiliki minimal 32 karakter.")
if values["COOKIE_SECRET"].startswith("replace-"):
    raise SystemExit("COOKIE_SECRET contoh harus diganti sebelum deploy.")

required = {
    "REGIONAL2_INTERNAL_PIN": os.environ["REGIONAL2_INTERNAL_PIN"],
    "NODE_ENV": "production",
    "PORT": "3011",
    "HOST": "127.0.0.1",
    "APP_BASE_PATH": "/regional2",
}
updated = []
seen = set()
for line in lines:
    key, separator, _ = line.partition("=")
    normalized_key = key.strip()
    if normalized_key.startswith("export "):
        normalized_key = normalized_key[len("export "):].strip()
    if separator and normalized_key in required:
        updated.append(f"{normalized_key}={required[normalized_key]}")
        seen.add(normalized_key)
    else:
        updated.append(line)
for key, value in required.items():
    if key not in seen:
        updated.append(f"{key}={value}")

with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as temporary:
    temporary.write("\n".join(updated) + "\n")
    temporary_path = Path(temporary.name)
temporary_path.chmod(0o600)
os.replace(temporary_path, path)
PY
else
  DB_PASSWORD="$(openssl rand -hex 32)"
  PSQL_BIN="$(command -v psql)"
  CREATEDB_BIN="$(command -v createdb)"

  sudo -u postgres "$PSQL_BIN" -d postgres -Atqc 'SELECT 1' >/dev/null || {
    echo "PostgreSQL lokal belum siap atau akun postgres tidak dapat diakses."
    exit 1
  }

  if sudo -u postgres "$PSQL_BIN" -d postgres -Atqc \
    "SELECT 1 FROM pg_roles WHERE rolname = 'regional2_jabar_app'" | grep -qx 1; then
    printf "ALTER ROLE regional2_jabar_app WITH LOGIN PASSWORD '%s';\n" "$DB_PASSWORD" |
      sudo -u postgres "$PSQL_BIN" -d postgres -v ON_ERROR_STOP=1 >/dev/null
  else
    printf "CREATE ROLE regional2_jabar_app LOGIN PASSWORD '%s';\n" "$DB_PASSWORD" |
      sudo -u postgres "$PSQL_BIN" -d postgres -v ON_ERROR_STOP=1 >/dev/null
  fi

  if ! sudo -u postgres "$PSQL_BIN" -d postgres -Atqc \
    "SELECT 1 FROM pg_database WHERE datname = 'regional2_jabar'" | grep -qx 1; then
    sudo -u postgres "$CREATEDB_BIN" --owner=regional2_jabar_app regional2_jabar
  fi
  sudo -u postgres "$PSQL_BIN" -d postgres -v ON_ERROR_STOP=1 \
    -c 'ALTER DATABASE regional2_jabar OWNER TO regional2_jabar_app' >/dev/null

  COOKIE_SECRET="$(openssl rand -hex 32)"
  install -o root -g root -m 0600 /dev/null "$ENV_FILE"
  {
    printf 'DATABASE_URL=postgresql://regional2_jabar_app:%s@127.0.0.1:5432/regional2_jabar\n' "$DB_PASSWORD"
    printf 'REGIONAL2_INTERNAL_PIN=%s\n' "$REGIONAL2_INTERNAL_PIN"
    printf 'COOKIE_SECRET=%s\n' "$COOKIE_SECRET"
    printf 'NODE_ENV=production\n'
    printf 'PORT=3011\n'
    printf 'HOST=127.0.0.1\n'
    printf 'APP_BASE_PATH=/regional2\n'
  } > "$ENV_FILE"
  chmod 0600 "$ENV_FILE"
fi

mapfile -t DB_CONFIG < <(python3 - "$ENV_FILE" <<'PY'
import sys
from pathlib import Path
from urllib.parse import unquote, urlsplit

values = {}
for line in Path(sys.argv[1]).read_text().splitlines():
    key, separator, value = line.partition("=")
    if separator:
        values[key.strip()] = value.strip().strip("'\"")

url = urlsplit(values.get("DATABASE_URL", ""))
if url.scheme not in ("postgres", "postgresql") or not url.hostname or not url.username or not url.password:
    raise SystemExit("DATABASE_URL harus menggunakan koneksi PostgreSQL lokal dengan kredensial.")
if url.hostname not in ("127.0.0.1", "localhost"):
    raise SystemExit("DATABASE_URL Regional 02 harus menggunakan PostgreSQL lokal pada VPS.")
for value in (url.hostname, str(url.port or 5432), unquote(url.path.lstrip("/")),
              unquote(url.username), unquote(url.password)):
    print(value)
PY
)

if [[ "${#DB_CONFIG[@]}" -ne 5 ]]; then
  echo "DATABASE_URL tidak valid."
  exit 1
fi
PGPASSWORD="${DB_CONFIG[4]}" psql \
  -h "${DB_CONFIG[0]}" -p "${DB_CONFIG[1]}" -U "${DB_CONFIG[3]}" \
  -d "${DB_CONFIG[2]}" -Atqc 'SELECT 1' >/dev/null || {
  echo "Koneksi ke database Regional 02 gagal."
  exit 1
}

DEPLOY_GROUP="$(id -gn "$DEPLOY_USER")"
NODE_BIN="$(sudo -u "$DEPLOY_USER" -H /bin/bash -lc 'command -v node' 2>/dev/null | tail -n 1)"
if [[ -z "$NODE_BIN" || ! -x "$NODE_BIN" ]]; then
  echo "Node.js tidak dapat ditemukan untuk pengguna deploy."
  exit 1
fi

install -d -o "$DEPLOY_USER" -g "$DEPLOY_GROUP" -m 0755 \
  "$BASE" "$BASE/releases" "$BASE/backups"

UNIT_TEMP="$(mktemp /etc/systemd/system/regional2-jabar.service.XXXXXX)"
cat > "$UNIT_TEMP" <<EOF
[Unit]
Description=Regional 02 Jabar asset and auction application
After=network.target postgresql.service

[Service]
Type=simple
User=$DEPLOY_USER
Group=$DEPLOY_GROUP
WorkingDirectory=$BASE/app
EnvironmentFile=$ENV_FILE
ExecStart=$NODE_BIN server/index.js
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full

[Install]
WantedBy=multi-user.target
EOF
chmod 0644 "$UNIT_TEMP"
mv "$UNIT_TEMP" "$UNIT_FILE"
systemctl daemon-reload
systemctl enable regional2-jabar.service >/dev/null

SUDOERS_FILE=/etc/sudoers.d/regional2-jabar-deploy
SUDOERS_TEMP="$(mktemp /etc/sudoers.d/regional2-jabar-deploy.XXXXXX)"
printf '%s ALL=(root) NOPASSWD: /usr/bin/systemctl restart regional2-jabar.service, /usr/bin/systemctl status regional2-jabar.service\n' \
  "$DEPLOY_USER" > "$SUDOERS_TEMP"
chmod 0440 "$SUDOERS_TEMP"
visudo -cf "$SUDOERS_TEMP"
mv "$SUDOERS_TEMP" "$SUDOERS_FILE"

python3 "$R2_PROVISION_DIR/nginx_route.py"

printf 'regional2-jabar provisioning complete\n' > /etc/regional2-jabar.provisioned
chmod 0644 /etc/regional2-jabar.provisioned
printf 'temporary provisioning sudo pending cleanup\n' > /etc/regional2-jabar.provisioning-sudo-pending
chmod 0644 /etc/regional2-jabar.provisioning-sudo-pending

echo "Database, environment, service, dan route Nginx Regional 02 siap."
