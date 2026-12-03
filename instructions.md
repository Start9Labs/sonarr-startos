# Sonarr

## Documentation

- [Sonarr Quick Start Guide](https://github.com/Servarr/Wiki/blob/master/sonarr/quick-start-guide.md) — the upstream walkthrough of first setup
- [Sonarr Settings](https://github.com/Servarr/Wiki/blob/master/sonarr/settings.md) — every settings page explained
- [Sonarr FAQ](https://github.com/Servarr/Wiki/blob/master/sonarr/faq.md) — common questions about searching, importing and quality
- [Sonarr Troubleshooting](https://github.com/Servarr/Wiki/blob/master/sonarr/troubleshooting.md) — diagnosing failed downloads and imports

## What you get on StartOS

- The Sonarr web interface, behind a login that is set up for you.
- Optional managed qBittorrent and NZBGet download clients on this server, with connection details kept up to date for you.
- Indexers from Prowlarr on this server, once you run **Connect Prowlarr**.
- Your TV library kept on a StartOS shared volume, or in FileBrowser Quantum or NextExplorer, where you can browse the files and where Jellyfin can read them.
- Sonarr's settings, history and library database in StartOS backups. The episode files are backed up with the shared volume, FileBrowser Quantum or NextExplorer that holds them.

## Getting set up

1. Install FileBrowser Quantum or NextExplorer, if you have neither. To use a StartOS shared volume instead, follow [Keeping your library on a shared volume](#keeping-your-library-on-a-shared-volume) in place of steps 1, 3 and 4.
2. Run **Set Admin Password** and save the username and password it shows.
3. Run **Media Storage** and choose FileBrowser Quantum, NextExplorer, or both.
4. In qBittorrent or NZBGet, run **Set Download Location** and choose the same file manager. Sonarr can only import downloads it can see, and moves them fastest when they are on the same file manager as your library. Configure your news server in NZBGet if using Usenet.
5. Run **Connect qBittorrent**, **Connect NZBGet**, or both.
6. If you use Prowlarr, run **Connect Prowlarr**. Indexers you add in Prowlarr then appear in Sonarr on their own.
7. Start Sonarr, open the Web UI, and sign in.
8. In your file manager, create a folder for your TV shows, such as `tv`.
9. In Sonarr, go to **Settings → Media Management → Root Folders → Add Root Folder** and pick that folder:
   - FileBrowser Quantum: `/mnt/filebrowser/tv`
   - NextExplorer: `/mnt/nextexplorer/<location>/tv`, where `<location>` is one of NextExplorer's locations, such as `Files`
10. Point a Jellyfin library at the same folder, then add shows in Sonarr with **Series → Add New**.

## Keeping your library on a shared volume

A shared volume is a folder StartOS manages outside any one service — on your server's drive, an external drive, or a network share — so several services, and other devices, can use the same files. You can use one in place of a file manager:

1. In StartOS, open **System → Shared Volumes** and create a volume, or pick one you already have.
2. Give Sonarr **Read/write** access to it, either there or on this service's **Shared Volumes** tab, and give qBittorrent the same. There is nothing to choose in **Media Storage**.
3. In qBittorrent, run **Set Download Location**, choose **Shared volume** and pick the same volume.
4. In Sonarr, add the root folder `/mnt/volumes/<volume name>/tv`.

Things to know:

- **Each service needs its own access.** Sonarr only imports downloads from a volume it has been given itself.
- **Renaming a volume in StartOS renames its folder.** Sonarr updates its root folders and series when it restarts, without moving media files. The affected volumes must be online, and Sonarr needs **Read/write** access to add a root folder at the new path. If a rename is interrupted, leave access in place and restart Sonarr to finish it. A path swap can show temporary series paths until then.
- **Giving, changing, renaming or removing access restarts Sonarr**, which takes a few seconds.
- **If a volume is offline** — an unplugged drive, a network share that is down — Sonarr keeps running, and the **Shared Volumes** health check names what is missing.
- **Sonarr can show a "mounted read-only" warning** under **System → Status** even with **Read/write** access. The warning does not prevent imports on a writable volume.
- **Back the volume up separately.** A backup of Sonarr does not include the files on a shared volume; select the volume itself when you create a StartOS backup.

## Using Sonarr

- **Reset Admin Password** generates a new password and restarts Sonarr. The old password stops working.
- **Media Storage** changes which file managers Sonarr can use, and restarts Sonarr. Shared volumes are not chosen there.
- **Connect qBittorrent** / **Disconnect qBittorrent** adds qBittorrent as a download client, or removes Sonarr's `qBittorrent (StartOS)` download client. The connection follows qBittorrent automatically; there is nothing to redo when qBittorrent's password changes.
- **Connect NZBGet** / **Disconnect NZBGet** manages only `NZBGet (StartOS)`, without removing qBittorrent or manually named clients. The initial category is `sonarr`; keep it in NZBGet, or select another category consistently in both applications. Authentication follows NZBGet automatically, including after an admin-password reset. Changing the connection restarts Sonarr.
- **Connect Prowlarr** / **Disconnect Prowlarr** adds Sonarr to Prowlarr's **Settings → Apps** as `Sonarr (StartOS)`, so Prowlarr syncs its indexers here, or removes it. Disconnecting leaves the indexers already synced; delete the ones ending in **(Prowlarr)** under **Settings → Indexers**. Changing the connection restarts Sonarr.
- Sonarr's login is managed by StartOS: changing the username or authentication method in Sonarr's settings is undone on the next restart. Use **Reset Admin Password** instead.
