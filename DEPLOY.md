# Deploying lancer-vtt

This describes how to run lancer-vtt on a server — any server. It carries no
hostnames and no credentials; substitute your own everywhere you see
`vtt.example.com` or `deploy@example.com`.

## The shape

lancer-vtt deploys as **two artifacts and a state directory**:

```
<app dir>/                 e.g. /srv/lancer-vtt
  server.js       ← the whole backend, one bundled file    (replaced every deploy)
  dist/           ← the built SPA, static                  (replaced every deploy)
  RELEASE         ← what version is deployed               (replaced every deploy)
  world/          ← DURABLE GAME STATE                     (never touched by a deploy)
```

**The backend is one Bun process and nothing else.** `bun build --target=bun`
bundles it into a self-contained `server.js`, so the server has **no <!-- ptrcheck:ignore server.js is a build artifact that exists only on a deployed server (frontend/dist precedent) -->
`node_modules` and never runs `bun install`**. There is no database to host —
`FsWorldStore` writes plain JSON plus an append-only log into `world/`, so there
is no Postgres or Redis daemon in this picture.

**Both artifacts are built on your machine, never on the server.** The Vite
build peaks over 1 GB RSS, which is more than a small VPS should be asked to
find; the deploy script builds locally and ships the results.

**A reverse proxy terminates TLS**, serves `dist/` directly, and proxies only
`/api/*` and `/ws*` to the Bun process on loopback. The frontend builds its
WebSocket URL from `location.host` and calls REST at a relative `/api`, so
same-origin means there is **no build-time environment configuration at all** —
the same `dist/` works on any hostname.

Resource envelope, for sizing: the backend idles around **110 MB RSS**, and
runtime CPU is near zero because the expensive work (Three.js/pixi hex
rendering, cannon-es physics) happens in players' browsers. The server relays
intents and broadcasts state to a handful of sockets. The bundle is ~2.2 MB raw
/ ~650 KB gzip plus a lazy dice chunk, cached after first load.

## Standing up a server

Once, per server. Assumes Debian/Ubuntu + systemd + Caddy; adapt freely.

**1. Install Bun somewhere outside a user home.**

```sh
curl -fsSL https://bun.sh/install | bash          # lands in ~/.bun
sudo mkdir -p /opt/bun && sudo cp -r ~/.bun/* /opt/bun/
```

Copying to `/opt` is not fussiness — see the `ProtectHome` gotcha below.

**2. Create the app directory**, owned by the user the service will run as:

```sh
sudo mkdir -p /srv/lancer-vtt/world
sudo chown -R youruser:youruser /srv/lancer-vtt
```

**3. Write the environment file.** Root-owned, group-readable by the service
user, because it holds the GM host key:

```sh
sudo mkdir -p /etc/lancer-vtt
sudo install -m 0640 -o root -g youruser /dev/null /etc/lancer-vtt/env
```

```ini
PORT=3001
LVTT_WORLD=/srv/lancer-vtt/world
LVTT_HOST_KEY=<32 hex chars from `openssl rand -hex 16`>
LVTT_ALLOWED_ORIGINS=https://vtt.example.com
```

| Var | Why it matters |
|---|---|
| `PORT` | Where the Bun process listens on loopback. Pick something free. |
| `LVTT_WORLD` | The durable world folder. Absolute path. |
| `LVTT_HOST_KEY` | The GM credential — it is what boots the GM slot. **Must not be the dev default `gm`.** A present-but-blank value is a hard fail-to-boot. |
| `LVTT_ALLOWED_ORIGINS` | The websocket Origin guard (anti-CSWSH). Set it to your public origin; left unset it falls back to loopback-only, which breaks every browser client. |
| `LVTT_AUTO_HOLD` | **Not set on the box.** Each encounter's starting auto-hold: every board pauses before a structure or overheat check until someone presses Roll it. Unset, it is on; `off` starts every encounter with it off (the e2e harness does this). The GM toggles it per encounter on the board rail either way. |
| `LVTT_ALLOW_SIDECARLESS` | **Not set on the box.** The sidecarless-boot backstop: a server that loads zero accepted sidecar overlay entries refuses to boot with a descriptive error (naming the world dir + both fixes), rather than silently running content-less. Setting this to any non-blank value opts a deliberately content-less boot out of that check — a real production box should never need it. |

**A fresh box's first start stays down until content lands.** The sidecarless-boot backstop above is strict everywhere, prod included: a brand-new `/srv/lancer-vtt/world` has no `sidecars/` dir yet, so the very first `systemctl start lancer-vtt` on a fresh box **exits non-zero and stays down** — loud, not a silent no-content boot. Run the first `scripts/deploy.sh` (which ships the shipped sidecar packs alongside the code — see "`world/sidecars/` + `world/packs/` — shipped artifacts, everything else is GM content" below) *before* expecting the service to come up, or place a sidecar pack under `/srv/lancer-vtt/world/sidecars/<name>/` by hand first. This is deliberate: standing up a box now has an explicit ordering (content before working service) instead of an easy-to-miss silent gap.

**4. Install the systemd unit** at `/etc/systemd/system/lancer-vtt.service`:

```ini
[Unit]
Description=lancer-vtt backend (Bun/Hono, REST + websockets)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=youruser
WorkingDirectory=/srv/lancer-vtt
EnvironmentFile=/etc/lancer-vtt/env
ExecStart=/opt/bun/bin/bun run /srv/lancer-vtt/server.js
Restart=on-failure
RestartSec=10
StandardOutput=journal
StandardError=journal

# Hardening — the service only ever needs to write its own world dir.
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/srv/lancer-vtt

[Install]
WantedBy=multi-user.target
```

```sh
sudo systemctl daemon-reload && sudo systemctl enable --now lancer-vtt
```

**5. Configure the reverse proxy.** A Caddy vhost, which also gets you automatic
TLS:

```caddyfile
vtt.example.com {
  # REST + websocket upgrade -> the Bun backend
  handle /api/* {
    reverse_proxy 127.0.0.1:3001
  }
  handle /ws* {
    reverse_proxy 127.0.0.1:3001
  }

  # Vite content-hashes everything under /assets, so those URLs are immutable.
  # Note the deliberate absence of try_files — see "Cache-Control" below.
  handle /assets/* {
    root * /srv/lancer-vtt/dist
    header Cache-Control "public, max-age=31536000, immutable"
    file_server
  }

  # everything else: the built SPA, with client-router fallback
  handle {
    root * /srv/lancer-vtt/dist
    @unhashed path /frames/* /tokens/* /forge/* /fonts/*
    header @unhashed Cache-Control "public, max-age=86400"
    @entrypoint not path /frames/* /tokens/* /forge/* /fonts/*
    header @entrypoint Cache-Control "no-cache"
    try_files {path} /index.html
    file_server
  }
  encode gzip zstd
}
```

`try_files {path} /index.html` is what gives the TanStack router its deep-link
fallback; without it every route but `/` 404s on reload.

### Cache-Control, and why `/assets/*` must not fall through

Three classes of static file, three rules — and the split is what makes a
redeploy safe to serve from a cache:

| Path | Header | Why |
|---|---|---|
| `/assets/*` | `max-age=31536000, immutable` | Vite content-hashes these. A new build publishes **new names**, so the old URL is never wrong — it's just unreferenced. |
| `/frames/*`, `/tokens/*`, `/forge/*`, `/fonts/*` | `max-age=86400` | Not hashed. A redeploy can change one in place, so it needs a bounded life — but a day, not an hour: the client pre-caches this art in the background after boot, and an hour expires *inside* a four-hour session. Deliberately not `immutable`, since nothing here is content-hashed. |
| everything else | `no-cache` | `index.html` and every SPA deep-link. This is the document that **names** the hashed bundles, so it must revalidate — that one rule is what makes a redeploy visible to every client. |

**`/fonts/*` joined the `@unhashed` bucket in boot-warmup Phase 3, and it was previously wrong.**
The two vendored `woff2` faces live in `frontend/public/`, so Vite copies them to the dist root
verbatim — they are **not** under `/assets/` and they are **not** content-hashed. That dropped
them into the catch-all `@entrypoint` matcher, i.e. `no-cache`, so every returning player paid a
revalidation round-trip on **both** faces on **every** page load. That got more expensive, not
less, when Phase 3 added `<link rel="preload">` for them: they are now in the first request batch
alongside the JS and CSS, and `font-display: block` means real text does not paint until they
resolve. The `@unhashed` bucket is the right home for the same reason `/frames/*` is in it — unhashed,
so a redeploy can change one in place and it needs a bounded life, but an hour of staleness on a
font is harmless.

**`/assets/*` gets its own `handle` block with no `try_files` on purpose.** A
client holding a stale `index.html` will ask for a hash that the last
`rsync --delete` removed. With the SPA fallback in play that request answers
**`200` with `index.html`'s HTML** — and the `immutable` header would then pin
that HTML under a `.js` URL in the browser (and in any CDN) for a year, which is
not self-healing. Without the fallback it answers `404`, the dynamic import
fails loudly, and a reload fixes it. Keep the two blocks separate.

## Putting a CDN in front (optional)

The app is CDN-friendly by construction — same-origin, no build-time config, and
the Cache-Control split above — but it is **not required**, and nothing about a
deploy depends on one existing.

Two things are worth knowing before you try:

**The public name can no longer be the origin's name.** Once `vtt.example.com`
resolves to the CDN, the box can't answer an ACME challenge for it, so the
reverse proxy can't renew that certificate. Give the box a **second** name that
resolves straight to it (`vtt-origin.example.com`), point the CDN's origin at
that, and let the proxy hold a cert for it. Keeping the public name as a vhost
too costs nothing and keeps a stale resolver working.

**The websocket needs the viewer's `Origin` header to survive the trip.** The
`/ws*` CSWSH guard (`LVTT_ALLOWED_ORIGINS`) reads it, and it must still say the
**public** origin. On CloudFront the managed `AllViewerExceptHostHeader` origin
request policy is the one that does this: it forwards `Origin`, cookies, query
strings and the upgrade headers, but leaves `Host` as the origin's own name — so
the proxy needs a vhost only for the origin name. Set
`LVTT_ALLOWED_ORIGINS=https://vtt.example.com` regardless of what the CDN is
called.

Then: cache `/assets/*` and the image dirs, and leave `/api/*`, `/ws*`, **and
the default behaviour** uncached, so `index.html` and every SPA route are always
fetched live. Ordinary deploys deliberately preserve CDN entries for the stable,
unhashed image directories; use `scripts/deploy.sh --invalidate` only after
intentionally replacing an image at an existing path.

The service won't answer until a deploy puts `server.js` there — that's next. <!-- ptrcheck:ignore server.js is a build artifact that exists only on a deployed server (frontend/dist precedent) -->

## Pointing the script at a server

`scripts/deploy.sh` reads its target from the environment. Keep it in a config
file the script sources; the first of these that exists wins:

1. `$LVTT_DEPLOY_CONFIG` — an explicit path
2. `.deploy.env` at the repo root (gitignored)
3. `${XDG_CONFIG_HOME:-~/.config}/lancer-vtt/deploy.env`

```sh
# .deploy.env
LVTT_DEPLOY_HOST=deploy@example.com          # required — ssh target
LVTT_DEPLOY_URL=https://vtt.example.com      # required — for the smoke check
LVTT_DEPLOY_DIR=/srv/lancer-vtt              # default
LVTT_DEPLOY_SERVICE=lancer-vtt               # default — systemd unit name
```

| Var | Default | Notes |
|---|---|---|
| `LVTT_DEPLOY_HOST` | *(required)* | Anything `ssh` and `rsync` accept, including a `~/.ssh/config` alias. |
| `LVTT_DEPLOY_URL` | *(required)* | Public base URL. The smoke check polls `$URL/api/game/slots` for a 200. |
| `LVTT_DEPLOY_DIR` | `/srv/lancer-vtt` | Remote app directory. |
| `LVTT_DEPLOY_SERVICE` | `lancer-vtt` | systemd unit name. |
| `LVTT_DEPLOY_RESTART_CMD` | `sudo systemctl restart $SERVICE` | Override if you don't use systemd. |
| `LVTT_DEPLOY_STATUS_CMD` | `systemctl is-active $SERVICE` | Same. |
| `LVTT_DEPLOY_BACKUP_DIR` | `~/.local/state/lancer-vtt/world-backups` | Where pre-deploy world snapshots land. |
| `LVTT_DEPLOY_CF_DISTRIBUTION` | *(unset)* | CloudFront distribution available to the explicit `--invalidate` command. Ordinary deploys preserve edge-cached assets. Needs `aws` on `PATH`; an invalidation failure warns rather than failing the command. |

The script needs passwordless `ssh` to the host, and a `sudo` there that won't
prompt for the restart.

## Deploying

```sh
scripts/deploy.sh              # snapshot world, build, ship, restart, smoke-check
scripts/deploy.sh --dry-run    # build + itemize what would ship; change nothing
scripts/deploy.sh --status     # what's live right now; build nothing
scripts/deploy.sh --backup     # snapshot the server's world/ locally; ship nothing
scripts/deploy.sh --invalidate # purge the CDN only; build nothing, ship nothing
scripts/deploy.sh --no-backup  # deploy without the pre-deploy snapshot
```

That is the whole loop. It fails loudly — a preflight ssh check *before* the
build, and on a failed smoke check it dumps the last 40 journal lines and tells
you where the snapshot went.

**Every deploy stamps a `RELEASE` file** on the server with the commit sha,
branch, dirty flag, build time and builder. `--status` reads it back and, when
that commit is an ancestor of your checkout, reports how many commits behind the
live server is. Without this there is no way to answer "what is running?" short
of comparing file mtimes.

`RELEASE` is deliberately **not** written into `dist/` — `dist/` is served
publicly and the file names a private repo's commits.

## The world folder is the only irreplaceable thing

Everything else on the server is rebuildable from this repo in two minutes.
`world/` is not: it holds the roster, encounters, forward logs, session state,
and the GM's content packs.

`scripts/deploy.sh` protects it two ways. It **never writes there** — both rsync
invocations are scoped to `dist/`, `server.js`, and `RELEASE`, so no `--delete` <!-- ptrcheck:ignore server.js is a build artifact that exists only on a deployed server (frontend/dist precedent) -->
can reach it. And it **snapshots it locally before every deploy**, aborting
rather than deploying if that snapshot fails.

That is a safety net for deploys, **not a backup strategy**. Snapshots only
exist for deploys you actually ran, on whichever machine ran them. For anything
you'd be upset to lose, schedule a real off-server copy — `scripts/deploy.sh
--backup` from a cron job on a workstation is the cheapest version.

This matters more than it looks: the project deliberately keeps **no
backward-compatibility scaffolding** for its own persisted formats (see
`CLAUDE.md`), so a state shape can change between any two commits. That's a fine
trade for a project with no users — it just means a big version jump is exactly
when you want the snapshot.

## Ops

```sh
ssh deploy@example.com
systemctl status lancer-vtt
sudo journalctl -u lancer-vtt -f
sudo systemctl restart lancer-vtt
cat /srv/lancer-vtt/RELEASE          # what's deployed
```

## GM admin from your workstation

The `lvtt` CLI is a websocket client, so administering a server needs nothing
installed on it:

```sh
export LVTT_SERVER=wss://vtt.example.com
export LVTT_HOST_KEY=<the key from /etc/lancer-vtt/env>

bun run cli/src/index.ts game ls
bun run cli/src/index.ts game define-slot --name "Alice" --slot-id alice
```

`LVTT_SERVER` may be a bare `host[:port]` — the CLI supplies the scheme (`ws://`
for a loopback host, `wss://` for anything else) and prints what it assumed to
stderr, e.g. ``lvtt: `vtt.example.com` has no scheme — assuming
wss://vtt.example.com``. Read that line: if the guess is wrong, the fix is to
export the full URL. The note goes to stderr, so `--json` output is unaffected.

The CLI sends no `Origin` header, so the websocket Origin guard admits it —
non-browser clients carry no ambient credentials, so they aren't a CSWSH vector.

**A fresh world has only the bootstrapped `gm` slot, and players cannot join
until you `define-slot` them** — the player login dropdown is empty until then.
The server boots fine with zero player slots but logs a warning until one
exists.

## GM content packs

`world/packs/` holds `.lcp` content packs. They are **validated once at boot**,
so adding or replacing one needs a restart:

```sh
scp path/to/pack.lcp deploy@example.com:/srv/lancer-vtt/world/packs/
ssh deploy@example.com 'sudo systemctl restart lancer-vtt'
```

Deploys never touch `world/`, so packs survive `scripts/deploy.sh`.

> ⚠️ **`GET /api/world/packs` is unauthenticated.** The only `/api/*` middleware
> is an open `cors()`, so that endpoint returns every pack base64-encoded to any
> caller — no host key, no login, no cookie — and any origin can fetch it
> cross-site. If you have staged commercial content packs, they are downloadable
> by anyone who knows the hostname; such an instance is "private" only in the
> sense that the URL is unpublished.
>
> Two fixes, in increasing order of correctness:
>
> 1. *Config only* — a `basic_auth` block on the whole vhost. Makes the instance
>    genuinely private in one edit. Costs: players get a browser auth prompt, and
>    the `lvtt` CLI must send the credential on its ws handshake.
> 2. *The real fix* — gate `WORLD_PACKS_PATH` in `backend/src/index.ts` behind
>    the game-login token, the way the roster and encounter ws rooms already are,
>    and tighten the blanket `app.use("/api/*", cors())`. Requires deciding how
>    the browser client presents its token on that fetch.

## `world/sidecars/` + `world/packs/` — shipped artifacts, everything else is GM content

`world/sidecars/` holds one or more **sidecar overlay packs** — mechanical enrichments (weapon effects, trait DSL clauses, etc.) layered onto the loaded compendium. Some subdirectories are special, and the split is deliberate and permanent, not a migration in progress:

- **`world/sidecars/core-rulebook/`** and **`world/sidecars/session-one/`** are **release-tracking artifacts**, not GM content. `scripts/deploy.sh` ships each: one rsync apiece, scoped to exactly that one subdirectory, with `--delete` so a removed authored entry disappears on deploy — the same replace-wholesale semantics dev already gets from `swapInSidecarDir`. Because the dev Mac's rsync predates `--mkpath`, the script also runs an explicit `ssh "$HOST" "mkdir -p .../world/sidecars/<name>"` immediately before each rsync — needed for a fresh box as much as an established one. Their versions travel with the release: `RELEASE` stamps `sidecar_tree=<git tree hash of packs/core-rulebook/sidecar>` and `session_one_tree=<git tree hash of packs/session-one>`, and `scripts/deploy.sh --status` reports for each whether the box's copy is content-current, content-behind, or "unknown".
- **`world/packs/session-one.lcp`** is likewise a release-tracking artifact — our own campaign content, built from the tracked `packs/session-one/content/*.json` during the deploy's build phase (the `.lcp` itself is gitignored; see `decisions/0150`). It ships as a **single-file rsync with NO `--delete`**, and that asymmetry is load-bearing: every *other* file in `world/packs/` is the GM's purchased third-party content, which exists nowhere in this repo and which a `--delete` would destroy. Naming one file bounds the blast radius to that file.
- **Every other `world/sidecars/<name>/` and every other `world/packs/*.lcp`** is GM-owned content — hand-placed, never touched by a deploy, and survives every `scripts/deploy.sh` run.

**The deliberate exceptions to "a deploy never writes `world/`."** Every other byte under `world/` — the roster, encounters, forward logs, session state, every GM `.lcp`, and every sidecar directory except the two above — is untouched by `scripts/deploy.sh`, full stop. Those three paths are the only places a deploy writes into `world/` at all, and each is scoped tightly enough (destination path, and `--delete` only where the whole subdir is ours) that none can reach a sibling GM sidecar, a purchased pack, or anything else under `world/`. See `scripts/deploy.sh`'s ship block for the exact rsyncs and the comments proving the scoping.

**Standing up a server, in order.** Because the sidecarless-boot backstop (above) refuses to boot on zero accepted overlay entries, and the authored sidecar content only ever reaches a box via a deploy, provisioning a fresh box has an explicit order: provision → run the first `scripts/deploy.sh` (ships the code AND the shipped sidecar packs, creating the remote directories itself) → *then* `systemctl start lancer-vtt` comes up green. Starting the unit before that first deploy has run is exactly the "fresh box's first start stays down" case above — loud and deliberate, not a bug to route around.

## Gotchas

- **Don't point `ExecStart` at a Bun inside a user home.** The installer's
  `/usr/local/bin/bun` is typically a symlink into `~/.bun`, which
  `ProtectHome=true` masks — the unit fails `203/EXEC`, and a
  `BindReadOnlyPaths` for the home dir does *not* rescue it. Copy Bun to
  `/opt/bun` and point at it there.
- **`ProtectSystem=strict` needs `ReadWritePaths=<app dir>`**, or the world
  folder is read-only to the service and every write fails.
- **Pick a port nothing else on the box wants.** The frontend never sees it —
  only the reverse proxy does.
- **Worth verifying after a first deploy:** a websocket upgrade through the proxy
  returns `HTTP/1.1 101`; a foreign `Origin` is rejected `403`; and the dev
  default host key `gm` is rejected `401`.
