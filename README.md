<p align="center">
  <img src="icon.svg" alt="Sonarr Logo" width="21%">
</p>

# Sonarr on StartOS

> Everything not listed in this document should behave the same as upstream Sonarr.
> If a feature, setting, or behavior is not mentioned here, the upstream
> documentation is accurate and fully applicable — see the Documentation section of
> `instructions.md` for links.

[Sonarr](https://github.com/Sonarr/Sonarr) is a PVR for TV shows: it watches for new episodes of the series you follow, sends releases to a download client, and imports the finished files into a library. This package owns Sonarr's API key and admin login, closes the first-run "create a login" screen, manages optional qBittorrent and NZBGet download clients, registers itself with Prowlarr for indexer sync, publishes its API key for dependents, and keeps the library on StartOS shared volumes or in FileBrowser Quantum or NextExplorer.

- **Upstream repo:** <https://github.com/Sonarr/Sonarr>
- **Wrapper repo:** <https://github.com/Start9Labs/sonarr-startos>

---

## Table of Contents

- [Image and Container Runtime](#image-and-container-runtime)
- [Volume and Data Layout](#volume-and-data-layout)
- [File Models](#file-models)
- [Dependencies](#dependencies)
- [Network Access and Interfaces](#network-access-and-interfaces)
- [Installation and First-Run Flow](#installation-and-first-run-flow)
- [Actions](#actions)
- [Tasks](#tasks)
- [Health Checks](#health-checks)
- [Backups and Restore](#backups-and-restore)
- [Limitations and Differences](#limitations-and-differences)
- [Quick Reference for AI Consumers](#quick-reference-for-ai-consumers)

---

## Image and Container Runtime

The LinuxServer image, run unmodified through its own s6-overlay entrypoint.

| Property      | Value                                       |
| ------------- | ------------------------------------------- |
| Image         | `lscr.io/linuxserver/sonarr`                |
| Architectures | x86_64, aarch64                             |
| Command       | The image's `/init`, as PID 1 (`runAsInit`) |
| Environment   | `PUID=1000`, `PGID=1000`, `TZ=Etc/UTC`      |

| Subcontainer | Purpose                                       |
| ------------ | --------------------------------------------- |
| `sonarr-sub` | The `primary` daemon — the one to `attach` to |

Sonarr runs as uid 1000 (`abc`). The image's init re-owns `/config` to that uid on every boot, so files the package writes there as root are fine. In-app updates are disabled by the image (`UpdateMechanism=Docker`); Sonarr is updated by updating the package.

The `reconcile` oneshot runs in the package's JavaScript context once `primary` is ready, on every start, against Sonarr's API on `127.0.0.1:8989` with the stored API key:

- **Login.** If the stored password no longer logs in, it reads `GET /api/v3/config/host` and `PUT`s it back with Forms authentication, authentication required, username `admin` and the stored password, so a credential changed in Sonarr's settings is reverted at the next start.
- **qBittorrent download client.** While qBittorrent is connected, it creates or updates a QBittorrent download client named `qBittorrent (StartOS)` (the name is unique, so it cannot collide with a client you named `qBittorrent`) at qBittorrent's bridge address, authenticating with qBittorrent's Web API key and no username or password, and records its id in `store.json` as `qbittorrentClientId`. It finds that client by the recorded id, or by its name when no id was recorded, so a start interrupted after the create never leaves a second client behind. Disconnected, it deletes that one client. Clients you add yourself are never touched, unless you name one `qBittorrent (StartOS)` in any letter case. A new client is created disabled and then enabled with `forceSave`, because Sonarr tests an enabled client on create even with `forceSave`.
- **NZBGet download client.** While NZBGet is connected, it reconciles an Nzbget download client named `NZBGet (StartOS)` the same way, independently of the qBittorrent one, and records its id as `nzbgetClientId`. It authenticates with the restricted username and password NZBGet publishes in `credentials.json`, never NZBGet's admin password. A new client gets category `sonarr`, which NZBGet defines out of the box; after that the category and every other setting outside the connection are yours. Disconnected, it deletes that one client. Both clients go through `reconcileArrDownloadClient`, imported from `nzbget-startos`.

## Volume and Data Layout

Three volumes of its own, plus a read-write mount of each file manager the user selects, every shared volume granted to it, and a read-only mount of each connected and installed download client's `public` volume.

| Volume                 | Mount Point           | Purpose                                                                                                   |
| ---------------------- | --------------------- | --------------------------------------------------------------------------------------------------------- |
| `main`                 | `/config`             | `config.xml`, `sonarr.db`, `logs.db`, `MediaCover/`, `logs/`, and Sonarr's own scheduled database copies  |
| `startos`              | not mounted           | `store.json`                                                                                              |
| `public`               | not mounted           | `api-key`, for dependents to mount read-only                                                              |
| `filebrowser` `data`   | `/mnt/filebrowser`    | TV library and downloads, when FileBrowser Quantum is selected                                            |
| `nextexplorer` `data`  | `/mnt/nextexplorer`   | TV library and downloads, when NextExplorer is selected; one directory per NextExplorer location          |
| shared volumes         | `/mnt/volumes/<name>` | TV library and downloads; every shared volume granted to Sonarr, read-write or read-only as granted       |
| `qbittorrent` `public` | `/mnt/qbittorrent`    | Read-only, while connected; qBittorrent's Web API key, `api-key`                                          |
| `nzbget` `public`      | `/mnt/nzbget`         | Read-only, while connected; NZBGet's restricted username and password, `credentials.json`                 |
| `prowlarr` `public`    | `/mnt/prowlarr`       | Read-only while Prowlarr is installed and connected, undecided, or awaiting removal; Prowlarr's `api-key` |

**The mount points are a contract with qBittorrent, NZBGet and Jellyfin.** qBittorrent and NZBGet mount the same volumes at the same paths, so a path either reports for a finished download is the path Sonarr sees: no remote path mapping is needed, and a root folder on the same volume as the download lets Sonarr hardlink instead of copy. Changing either mount point breaks that.

**Shared volumes follow the same contract by name.** Every shared volume granted to Sonarr is mounted at `/mnt/volumes/<volume name>`, with nothing to select in Media Storage, and qBittorrent mounts each of its own grants at the same path. Grants do not pass through a dependency, so Sonarr and qBittorrent each need their own access to a volume; a download Sonarr cannot see is not imported. A volume that is offline at start (an unplugged drive, an unreachable share) leaves an empty read-only folder in its place and fails the Shared Volumes check; Sonarr runs, and root folders on it show as missing until it is back. NZBGet has no shared-volume support, so its downloads still arrive through a file manager.

**A rename is followed.** Before writing to Sonarr's API, `reconcile-shared-volume-names` saves each affected root folder and series' volume ID and relative path. A retry leaves series that have been manually moved outside the tracked paths in place. The oneshot removes obsolete roots by Sonarr ID and updates series paths without moving files before adding new roots. Reusing an old path does not make a root eligible for cleanup. If a creation response is lost, an unconfirmed root may need manual removal. The oneshot records the current volume names alongside the plan, so roots and series added while it waits can follow another rename. It clears the plan only after the updates succeed.

When a grant reuses the name of a still-granted volume being renamed, Sonarr initially runs without the reused mount. Once stale references are gone, StartOS restarts Sonarr with that mount, even if some new root folders still need to be added. An interrupted update leaves the reused mount unavailable until the next attempt removes the stale references.

Series on an offline volume follow its new path and cannot import until the volume is back. A new root needs a writable directory on a read/write mount. A rejected root creation leaves that root pending without blocking the other roots. When series paths conflict during a rename, their database references may temporarily point outside the shared volumes at `/mnt/.startos-volume-rename-<id>`. Revoking a volume drops its pending updates; any temporary series paths left behind need manual correction. A rename while Sonarr has no access is not followed. Import lists, the recycling bin and remote path mappings are not rewritten.

## File Models

Three models.

| File                 | Format | Modelled                  | Written by                                        |
| -------------------- | ------ | ------------------------- | ------------------------------------------------- |
| `store.json`         | JSON   | Yes — `FileHelper.json`   | Install init (`apiKey`), actions, oneshots        |
| `config.xml`         | XML    | Yes — `FileHelper.xml`    | Install init, then `setupMain` on every start     |
| `api-key` (`public`) | text   | Yes — `FileHelper.string` | Every init, from `store.json` `apiKey`            |

| `store.json` key         | Set by                                   | Notes                                                                            |
| ------------------------ | ---------------------------------------- | -------------------------------------------------------------------------------- |
| `apiKey`                 | Install                                  | 32 hex characters; also published as `api-key` on `public`                       |
| `adminPassword`          | Set Admin Password                       | Plaintext, because Sonarr's API takes the password itself                        |
| `mediaSources`           | Media Storage                            | `filebrowser`, `nextexplorer`, or both                                           |
| `sharedVolumeNames`      | `reconcile-shared-volume-names`          | Last observed name by granted volume ID                                          |
| `sharedVolumeRename`     | `reconcile-shared-volume-names`          | Pending volume IDs, unreconciled names, root IDs, series paths and suffixes       |
| `qbittorrentConnected`   | Connect qBittorrent                      | Whether qBittorrent is connected                                                 |
| `qbittorrentClientId`    | `reconcile`                              | Sonarr's id for `qBittorrent (StartOS)`                                          |
| `nzbgetConnected`        | Connect NZBGet                           | Whether NZBGet is connected                                                      |
| `nzbgetClientId`         | `reconcile`                              | Sonarr's id for `NZBGet (StartOS)`                                               |
| `prowlarrConnected`      | Connect Prowlarr, the `prowlarr` oneshot | Whether Prowlarr syncs to Sonarr; `null` until decided                           |
| `prowlarrAppId`          | the `prowlarr` oneshot                   | Prowlarr's id for `Sonarr (StartOS)`                                             |
| `prowlarrLegacyPending`  | Install, the `prowlarr` oneshot          | Legacy ownership awaiting handoff; false on fresh installs                       |
| `prowlarrRemovalPending` | Connect Prowlarr, the `prowlarr` oneshot | Disconnect awaiting reconciliation, even without an id                           |

`config.xml` is Sonarr's own file and Sonarr rewrites it whenever settings are saved. The package writes only these keys:

| Key                      | When         | Value                               |
| ------------------------ | ------------ | ----------------------------------- |
| `ApiKey`                 | Every start  | `store.json` `apiKey`               |
| `AuthenticationMethod`   | Every start  | `Forms`                             |
| `AuthenticationRequired` | Every start  | `Enabled`                           |
| `BindAddress`            | Every start  | `*`                                 |
| `Port`                   | Every start  | `8989`                              |
| `UrlBase`                | Every start  | empty                               |
| `TrustedNetworks`        | Every start  | The OS's bridge address (`getOsIp`) |
| `AnalyticsEnabled`       | Install only | `False`                             |

**Writing these before Sonarr's first boot is what closes the first-run screen.** Out of the box Sonarr starts with no authentication and offers whoever loads the UI first the chance to create the login. With Forms authentication and no user yet, it redirects everyone to a login page nobody can pass until `reconcile` creates the user.

**`AuthenticationRequired=Enabled` is forced because every proxied request comes from a local address.** Sonarr's "disabled for local addresses" option would otherwise open the UI to anyone who can reach the interface.

**`TrustedNetworks` is the StartOS reverse proxy.** Without it Sonarr ignores `X-Forwarded-Proto`, and its login redirect sends an HTTPS browser to an `http://` URL on the HTTPS port.

Everything else in `config.xml`, and every setting in the UI, is yours. Regenerating the API key in the UI does not stick: the next start restores the stored one.

## Dependencies

Five, all optional.

| Dependency     | Kind                              | Declared while            |
| -------------- | --------------------------------- | ------------------------- |
| `filebrowser`  | `exists`                          | Selected in Media Storage |
| `nextexplorer` | `exists`                          | Selected in Media Storage |
| `qbittorrent`  | `running`, health check `primary` | qBittorrent is connected  |
| `nzbget`       | `running`, health check `primary` | NZBGet is connected       |
| `prowlarr`     | `running`, health check `primary` | Prowlarr is connected     |

Sonarr reads and writes a file manager's `data` volume whether or not that service is running, so it only has to be installed. While a selected file manager is uninstalled, Sonarr mounts nothing of it and starts anyway: its root folders show as missing, the disk scan skips them, and imports into them are refused. Installing it again restarts Sonarr, which mounts it. Both serve their volume as uid 1000, the uid Sonarr runs as, so imported episodes are immediately manageable there.

qBittorrent's bridge address is resolved with `getBridgeAddress` from qBittorrent's `ui-multi` host and its internal port, imported from `qbittorrent-startos`; a change to it restarts Sonarr, which re-points the download client. The key is read from `/mnt/qbittorrent/api-key` and watched the same way, so when qBittorrent's key changes Sonarr restarts and `reconcile` updates the client: the connection follows qBittorrent automatically. While qBittorrent is uninstalled its address resolves to nothing, so Sonarr mounts nothing of it, starts normally and leaves the client as it is; installing qBittorrent again restarts Sonarr, which reconnects it.

NZBGet's bridge address is resolved the same way, from NZBGet's `ui-multi` host and internal port, imported from `nzbget-startos`. Only the `username` and `password` in `/mnt/nzbget/credentials.json` are watched: a change to either restarts Sonarr and `reconcile` updates the client, while NZBGet's other published fields, such as its download path, do not restart Sonarr. They are never copied into `store.json`; Sonarr keeps them in the client's settings. While NZBGet is uninstalled, Sonarr mounts nothing of it, starts normally and leaves the client as it is.

Prowlarr's bridge address is resolved from its `ui-multi` host and internal port, imported from `prowlarr-startos`, and its API key read from `/mnt/prowlarr/api-key`; a change to either restarts Sonarr. The `prowlarr` oneshot then calls `reconcileProwlarrApplication`, imported from `prowlarr-startos`, against Prowlarr's API: connected, it creates or updates the application `Sonarr (StartOS)` in Prowlarr with Sonarr's own bridge address and API key and sync level **Full Sync**, adopting a record by its stored id, that name, or the owned id Prowlarr's migration hands off; a record named plainly `Sonarr` is never adopted by name; disconnected, it deletes that record. It does not require `primary`, and retries until Prowlarr answers. While Prowlarr is uninstalled, Sonarr mounts nothing of it and starts normally, and a pending removal is dropped since nothing is left to remove. Prowlarr deletes the record itself when Sonarr is uninstalled.

An upgrade from a release without **Connect Prowlarr** starts with `prowlarrConnected` set to `null` and `prowlarrLegacyPending` set to `true`. Until the handoff completes, Sonarr reads `/mnt/prowlarr/legacy-applications.json` (shape `legacyApplicationsShape`, imported from `prowlarr-startos`) and waits until Prowlarr publishes it. Its entry carries the old Connect Apps selection and owned record id. That id identifies the legacy record even after an explicit Connect or Disconnect. The legacy selection resolves only an undecided connection; an action's explicit choice takes precedence. Without an entry, an undecided connection adopts an existing `Sonarr (StartOS)` record and otherwise records `false`. Successful reconciliation clears `prowlarrLegacyPending`. Fresh installs seed both fields as `false` and never import a legacy selection or id.

A completed reconciliation never overwrites a later action's choice. Disconnecting records `prowlarrRemovalPending` until deletion succeeds or Prowlarr is absent; absence also clears the legacy handoff. A missing stored id does not prove that no record exists.

## Network Access and Interfaces

One HTTP interface, serving both the web UI and the API.

| Interface | Id   | Type | Port | Masked | Description                      |
| --------- | ---- | ---- | ---- | ------ | -------------------------------- |
| Web UI    | `ui` | ui   | 8989 | No     | The Sonarr web interface and API |

The host id is `ui-multi` and the internal port 8989; dependents resolve Sonarr's bridge address from both (exported from `startos/utils.ts` as `uiHostId` and `uiPort`), so neither may change. **`api-key` at the root of the `public` volume is the interface dependents read:** the bare API key, no newline, alone on that volume. Sonarr hands Prowlarr its address and key itself. The API takes the `X-Api-Key` header; the web UI uses a session cookie.

## Installation and First-Run Flow

Install generates the API key, seeds `config.xml`, and raises two critical tasks: Set Admin Password and Media Storage. Sonarr does not start until both are done; granting Sonarr a shared volume clears the Media Storage task without running it.

After that: connect qBittorrent or NZBGet, create a root folder, and add indexers, by hand or by running Connect Prowlarr. `instructions.md` walks through it.

## Actions

Five actions, all available whether or not Sonarr is running. Each writes `store.json`, and the restart that triggers applies it.

### Set Admin Password / Reset Admin Password

- **When:** once at setup; again to rotate the password.
- **What it changes:** `adminPassword` in `store.json`; `reconcile` applies it to Sonarr on the restart.
- **Cost:** seconds, then a restart.
- **Repeat safety:** safe; each run replaces the password, the old one stops working, and StartOS asks for confirmation once a password exists.
- **Outputs:** username `admin` and the password, masked and copyable.

### Media Storage

- **When:** at setup, and whenever you add or drop a file manager.
- **What it changes:** `mediaSources` in `store.json`, which decides the mounts and which dependencies are declared.
- **Cost:** a restart.
- **Repeat safety:** safe. Dropping a file manager unmounts it; root folders on it go missing in Sonarr until it is selected again, and nothing on disk is touched.
- **Shared volumes** are not chosen here. The selection may be left empty once Sonarr has access to a shared volume.

### Connect qBittorrent / Disconnect qBittorrent

- **When:** once, to connect; again to disconnect. Nothing to redo when qBittorrent's password or key changes.
- **What it changes:** toggles `qbittorrentConnected` in `store.json`, which declares the dependency, mounts qBittorrent's `public` volume while qBittorrent is installed, and has `reconcile` create or delete the managed client. StartOS asks for confirmation before disconnecting.
- **Cost:** a restart.
- **Repeat safety:** safe; connecting again reuses the one package-managed client.

### Connect NZBGet / Disconnect NZBGet

- **When:** once, to connect; again to disconnect. Nothing to redo when NZBGet's admin password changes. Completed downloads are importable only from a file manager also selected in Media Storage.
- **What it changes:** toggles `nzbgetConnected` in `store.json`, which declares the dependency, mounts NZBGet's `public` volume while NZBGet is installed, and has `reconcile` create, update or delete `NZBGet (StartOS)`. The package reapplies its name, enabled state, host, port, SSL flag, username and password using NZBGet's restricted login, not its admin password. Creation seeds the `sonarr` category defined by NZBGet; later category changes remain user-owned.
- **Cost:** a restart.
- **Repeat safety:** repeating the action reverses selection; repeated reconciliation reuses the one package-managed client. Disconnecting leaves the qBittorrent client and manually added clients with other names untouched.

### Connect Prowlarr / Disconnect Prowlarr

- **When:** once Prowlarr is installed, to sync its indexers into Sonarr; again to disconnect.
- **What it changes:** toggles `prowlarrConnected` in `store.json`, which declares the dependency and has the `prowlarr` oneshot create or delete `Sonarr (StartOS)` in Prowlarr's **Settings → Apps**. Name, URLs, API key and sync level are reapplied on every start; sync categories and tags are yours. StartOS asks for confirmation before disconnecting.
- **Cost:** a restart.
- **Repeat safety:** connecting again reuses the one record. Disconnecting stops the sync, but indexers Prowlarr already added (named `<indexer> (Prowlarr)`) stay in Sonarr until deleted there.

## Tasks

| Task               | Raised when                                           | Severity | Cleared by                                      |
| ------------------ | ----------------------------------------------------- | -------- | ----------------------------------------------- |
| Set Admin Password | No password in `store.json`                           | critical | Running the action                              |
| Media Storage      | No file manager selected and no shared volume granted | critical | Running the action, or granting a shared volume |

## Health Checks

| Check          | Probes                                                                                 | Failure means                                              |
| -------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Web Interface  | `GET /ping` on port 8989                                                               | Sonarr is starting, migrating its database, or has crashed |
| Shared Volumes | Whether each granted shared volume mounted at start; present only while one is granted | A granted volume is offline or its name is awaiting reconciliation |

`/ping` answers without authentication. The oneshots report errors in the service log.

## Backups and Restore

The `startos` and `main` volumes, excluding `MediaCover/` (poster and fanart cache, re-downloaded), `logs/`, `logs.db`, and `Backups/` (Sonarr's own scheduled database copies, which the StartOS backup already covers). Sonarr is stopped during the backup, so `sonarr.db` is copied quiescent. The `public` volume is not backed up; init rewrites `api-key` from `store.json`.

The episode files themselves live in a shared volume, FileBrowser Quantum or NextExplorer and are backed up with it, not with this service: a shared volume is its own item in a StartOS backup, and a restored one is a new volume that has to be granted again. A restore brings back the library database, settings, download clients, the API key and the admin password; restore the file manager too, or Sonarr's root folders point at episodes that are not there. The next start reconciles each managed download client with its downloader's live address and credentials.

## Limitations and Differences

1. **Authentication cannot be turned off.** The package always applies Forms login with user `admin` on start; a different username or method set in the UI is reverted.
2. **The API key is fixed by the package.** Regenerating it in the UI lasts only until the next start.
3. **No local media storage.** Episodes go to a shared volume, FileBrowser Quantum or NextExplorer; Sonarr's own volume holds only its configuration.
4. **The `qBittorrent (StartOS)` and `NZBGet (StartOS)` clients' name, enabled state, host, port, SSL, username and password, and qBittorrent's API key, are reset on every start.** Their other settings, such as the category, are yours.
5. **Sonarr can report a read/write shared volume as read-only.** **System → Status** reads the read-only placeholder mounted beneath the volume, not the grant. This warning does not prevent imports or renames on a writable volume.
6. **Shared volumes need StartOS 0.4.3 or later**, which this package requires.

---

## Quick Reference for AI Consumers

```yaml
package_id: 'sonarr'
image: 'lscr.io/linuxserver/sonarr'
architectures: [x86_64, aarch64]
subcontainers: [sonarr-sub]
volumes:
  main: '/config'
  startos: 'store.json (not mounted)'
  public: 'api-key (not mounted); dependents mount it read-only'
dependency_mounts:
  prowlarr: '/mnt/prowlarr (public, read-only)'
  filebrowser: '/mnt/filebrowser (read-write)'
  nextexplorer: '/mnt/nextexplorer (read-write)'
  qbittorrent: '/mnt/qbittorrent (public, read-only)'
  nzbget: '/mnt/nzbget (public, read-only)'
shared_volumes: '/mnt/volumes/<name>, every granted one, read-write or read-only as granted'
file_models: [store.json, config.xml, public/api-key]
startos_managed_env_vars: [PUID, PGID, TZ]
dependencies:
  - { id: filebrowser, kind: exists, optional: true }
  - { id: nextexplorer, kind: exists, optional: true }
  - { id: qbittorrent, kind: running, optional: true }
  - { id: nzbget, kind: running, optional: true }
  - { id: prowlarr, kind: running, optional: true }
interfaces:
  ui: { host_id: ui-multi, port: 8989, type: ui, protocol: http }
actions:
  [
    set-admin-password,
    media-storage,
    connect-qbittorrent,
    connect-nzbget,
    connect-prowlarr,
  ]
tasks:
  - { action: set-admin-password, severity: critical }
  - { action: media-storage, severity: critical }
health_checks: [primary, shared-volumes]
oneshots: [reconcile, reconcile-shared-volume-names, prowlarr]
api_key: 'store.json apiKey (startos volume); published as public api-key on every init; enforced into config.xml ApiKey on every start'
```
