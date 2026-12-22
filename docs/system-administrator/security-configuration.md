# Security configuration

This page lists the `config.sh` settings that protect a Tangerine® server. Defaults come from `config.defaults.sh`. Copy it to `config.sh`, change what you need, then run `./start.sh <version>`. Restarting the container does not apply a changed setting.

!!! warning "Change the default passwords"
    Always change `T_USER1_PASSWORD`, `T_COUCHDB_USER_ADMIN_PASS`, `T_MYSQL_PASSWORD` and `T_UPLOAD_TOKEN` before the server is reachable from the internet. Defaults are known to bots.

!!! note "Changing a setting later"
    Some settings, such as the signing secrets, log users out or force devices to register again when they change. Read the row before you change a live site.

## Secrets and sessions

| Setting | Default | What it does |
|---|---|---|
| `T_USER1` / `T_USER1_PASSWORD` | `user1` / `password` | The site administrator. Change the password. Do not change the user name. |
| `T_COUCHDB_USER_ADMIN_NAME` / `T_COUCHDB_USER_ADMIN_PASS` | `admin` / `password` | The CouchDB administrator. To change the password after first start, follow [CouchDB](./couchdb.md). |
| `T_UPLOAD_TOKEN` | `password` | Shared site secret. Devices send it with uploads and with account and registration requests (sign-in, password change, code claim, registration settings, lock state, username check). It is copied into each group's app config. Change it. |
| `T_JWT_ISSUER` | `Tangerine` | Issuer written into signed login tokens. |
| `T_JWT_EXPIRES_IN` | `1h` | How long an editor or admin login session lasts. |
| `T_SESSION_JWT_SECRET` | empty | Secret that signs editor and admin sessions. Empty: the server creates one in `T_SESSION_JWT_SECRET_FILE` and keeps it. Changing it logs every operator out once. Generate one with `openssl rand -base64 64`. |
| `T_SESSION_JWT_SECRET_FILE` | `/tangerine/groups/.session-jwt-secret` | Where the generated session secret is kept. This is `data/groups` on the host. |
| `T_SECRETS_KEY` | empty | Master key (base64 of 32 bytes) that encrypts the outbound API keys the server stores. Empty: the server creates a key in `T_SECRETS_KEY_FILE`. Losing the key makes every stored outbound API key unreadable. Generate one with `openssl rand -base64 32`. |
| `T_SECRETS_KEY_FILE` | `/tangerine/groups/.secrets-key` | Where the generated master key is kept. |
| `T_CORS_ALLOWED_ORIGINS` | empty | Origins that may call the server from a browser app on another address. Leave empty unless you need it. |

Back up `data/groups` including its hidden files. See [Installation](./installation.md).

## Devices and trust

| Setting | Default | What it does |
|---|---|---|
| `T_DEVICE_JWT_SECRET` | empty | Secret that signs device credentials. Keep it stable. Changing or losing it invalidates every device credential and every device must register again. Empty: the server creates one in `T_DEVICE_JWT_SECRET_FILE`. Kept separate from the session secret on purpose. |
| `T_DEVICE_JWT_SECRET_FILE` | `/tangerine/groups/.device-jwt-secret` | Where the generated device secret is kept. |
| `T_DEVICE_ACCESS_TOKEN_EXPIRES_IN` | `24h` | Life of a device access token. It is renewed at each sync. |
| `T_DEVICE_REFRESH_TOKEN_EXPIRES_IN` | `90d` | Life of a device refresh token. This is how long a lost or locked device stays usable offline before it stops. Lower it to lower the risk. |
| `T_DEVICE_GROUPLESS_TOKEN_CUTOFF` | `2027-02-08T00:00:00Z` | Device tokens issued before tokens carried a group are accepted until this date. After it, such a device must register again. |
| `T_LOCK_POLICY` | `drainThenLock` | What happens when you lock a device. `drainThenLock` lets the device upload its unsynced records once, then cuts it off. `immediate` cuts it off at once. Use `immediate` for a stolen or compromised device. |
| `T_RECOVERY_ESCROW` | `true` | When `true`, each user's vault key is also wrapped with a server-held recovery key. This lets an administrator approve a password reset without losing the user's data. Set `false` if you do not want the server to hold recoverable key material. |
| `T_CLAIM_ATTEMPT_MAX` | `3` | Wrong registration-code attempts a device may make before it must wait. |
| `T_CLAIM_ATTEMPT_WINDOW_MS` | `300000` | How long those wrong attempts are counted (5 minutes). |

## Rate limits

Limits are counted per client address, except those marked per user. A request that goes over the limit is refused with a "try again later" answer. Leave a value empty to use the default.

| Setting | Default | What it does |
|---|---|---|
| `T_RATE_LIMIT_WINDOW_MS` | `900000` (15 minutes) | The window for the login, reset, roster, form sharing and XLSForm limits. |
| `T_RATE_LIMIT_MAX` | `20` | Login attempts per window. |
| `T_RATE_LIMIT_RESET_MAX` | `10` | Password reset attempts per window. |
| `T_RATE_LIMIT_REGISTRATION_MAX` | `5000` | Registration requests per registration window. A room of teachers enrolling shares one address, so this is high. |
| `T_RATE_LIMIT_REGISTRATION_WINDOW_MS` | `300000` (5 minutes) | The registration window. |
| `T_RATE_LIMIT_ROSTER_WRITE_MAX` | `90` | Roster import requests per user per window. |
| `T_RATE_LIMIT_ROSTER_READ_MAX` | `900` | Roster review and read requests per user per window. |
| `T_RATE_LIMIT_FORM_SHARING_READ_MAX` | `300` | Form library browse and preview requests per user per window. |
| `T_RATE_LIMIT_FORM_SHARING_WRITE_MAX` | `10` | Form library copies and key entries per user per window. |
| `T_RATE_LIMIT_XLSFORM_READ_MAX` | `300` | XLSForm exports per user per 15 minutes. |
| `T_RATE_LIMIT_XLSFORM_CHECK_MAX` | `120` | XLSForm import checks per user per 15 minutes. |
| `T_RATE_LIMIT_XLSFORM_WRITE_MAX` | `10` | XLSForm imports per user per 15 minutes. |
| `T_RATE_LIMIT_DISABLED` | `false` | `true` turns every limit off. For a load test only. Never use it in production. |

Requests from the server itself (loopback) are not limited.

## Body and upload limits

| Setting | Default | What it does |
|---|---|---|
| `T_BODY_LIMIT` | `1mb` | Largest JSON or text request body on ordinary routes. |
| `T_BODY_LIMIT_LARGE` | `1gb` | Largest request body on routes that take big payloads: device upload, sync pushes and `/db`. Editor file save uses `T_BODY_LIMIT`. |
| `T_UPLOAD_INFLATED_LIMIT_BYTES` | `1073741824` | Largest size of a device upload after it is unzipped. Protects against zip bombs. |
| `T_UPLOAD_MAX_BYTES` | empty (1 GiB) | Largest single media file a tablet or the editor Media screen may upload. A file of this size or larger is refused with 413. |
| `T_FORM_SHARING_MAX_COPY_BYTES` | `367001600` (350 MB) | Largest form, with its media, that one library copy may download. Also the memory one copy may take. |

## Password policy

| Setting | Default | What it does |
|---|---|---|
| `T_PASSWORD_POLICY` | See below | A regular expression every new password must match. |
| `T_PASSWORD_RECIPE` | See below | The message shown when a password does not match. Keep it in step with the policy. |

The default policy needs at least one lowercase letter, one uppercase letter, one number, one special character from `~ ! @ # $ % ^ & * ( ) - _ = + < > , . ; : | [ ] { }`, and eight characters or more:

```
T_PASSWORD_POLICY="^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])(?=.*[~!@#$%^&\*()\-_=+<>,.;:|[\]{}])(?=.{8,})"
```

## Proxy

| Setting | Default | What it does |
|---|---|---|
| `T_PROTOCOL` | `http` | Set to `https` in production. Requests are redirected to HTTPS. A reverse proxy with a certificate must sit in front. See [Configuring Nginx as SSL proxy server](./tangerine-nginx-ssl.md). |
| `T_TRUST_PROXY` | `1` | How many reverse proxies sit in front of Tangerine. Use `1` for a single nginx or Traefik. Use `false` or `0` with no proxy. Do not set `true`: the `X-Forwarded-For` header can be faked, so trust a number of hops, not any header. A wrong value makes every rate limit see the wrong client address. |

## Other settings that matter

| Setting | Default | What it does |
|---|---|---|
| `T_FORM_SHARING_LIBRARY_SIGNING_KEY` | Tangerine Central library key | Public key every shared form is checked against. A form signed with another key is refused. |
| `T_COUCHDB_PORT_MAPPING` | ` -p 5984:5984` | Opens CouchDB to the network. Leave empty if nothing outside the server needs it, and never leave CouchDB open with a default password. |
| `T_MYSQL_PHPMYADMIN` | `FALSE` | Keep `FALSE` unless you need the phpMyAdmin tool. |
