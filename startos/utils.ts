import { T } from '@start9labs/start-sdk'
import {
  ArrApi,
  downloadClientAddressFields,
  reconcileArrDownloadClient,
} from 'nzbget-startos/startos/utils'
import { storeJson } from './fileModels/store.json'

export const uiPort = 8989
export const uiHostId = 'ui-multi'
export const adminUsername = 'admin'
// Shared media paths must match qBittorrent, NZBGet and Jellyfin.
export const filebrowserMountpoint = '/mnt/filebrowser'
export const nextexplorerMountpoint = '/mnt/nextexplorer'
export const qbittorrentMountpoint = '/mnt/qbittorrent'
export const nzbgetMountpoint = '/mnt/nzbget'
export const prowlarrMountpoint = '/mnt/prowlarr'
// Every granted shared volume is mounted here under its name. qBittorrent and
// the other *arr packages use the same path, which is what lets one of them
// open a file by the path another recorded.
export const sharedVolumePath = (name: string) => `/mnt/volumes/${name}`

const local = `http://127.0.0.1:${uiPort}`

async function api<A>(
  apiKey: string,
  path: string,
  method = 'GET',
  body?: unknown,
): Promise<A> {
  const res = await fetch(`${local}/api/v3${path}`, {
    method,
    headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text}`)
  return JSON.parse(text || 'null')
}

async function canLogIn(password: string) {
  const res = await fetch(`${local}/login`, {
    method: 'POST',
    body: new URLSearchParams({ username: adminUsername, password }),
    redirect: 'manual',
  })
  return (
    res.status === 302 && !res.headers.get('location')?.includes('loginFailed')
  )
}

export type SharedVolume = { id: string; name: string; mounted: boolean }

type Located = { id: number; path: string }

/**
 * A shared volume renamed in StartOS is mounted under its new name, so every
 * path recorded under the old one is moved to match. Nothing on disk moves.
 * `store.json` remembers each volume's name only once that has succeeded, and
 * an offline volume keeps its old name there until it is back.
 */
async function followRenamedVolumes(
  effects: T.Effects,
  request: ArrApi,
  volumes: SharedVolume[],
) {
  const known = (await storeJson.read((s) => s.sharedVolumeNames).once()) ?? {}
  const renames = volumes
    .filter((v) => v.mounted && known[v.id] && known[v.id] !== v.name)
    .map((v) => [sharedVolumePath(known[v.id]), sharedVolumePath(v.name)])
  const moved = (path: string) => {
    for (const [from, to] of renames)
      if (path === from || path.startsWith(`${from}/`))
        return to + path.slice(from.length)
    return null
  }
  const trim = (path: string) => path.replace(/\/+$/, '')

  if (renames.length) {
    const roots = (
      await request<(Located & Record<string, unknown>)[]>('/rootfolder')
    ).map((root) => ({ ...root, path: trim(root.path) }))
    const library =
      await request<(Located & Record<string, unknown>)[]>('/series')

    const targets = new Set<string>()
    for (const { id, ...root } of roots) {
      const path = moved(root.path)
      if (!path) continue
      targets.add(path)
      if (!roots.some((r) => r.path === path))
        await request('/rootfolder', 'POST', { ...root, path })
    }

    // Sonarr keeps each folder relative to its root folder, so everything under
    // one root folder moves in a single bulk edit. The bulk edit only accepts a
    // root folder, so what sits outside them all is moved one at a time.
    const byRoot = new Map<string, number[]>()
    for (const item of library) {
      const path = moved(trim(item.path))
      if (!path) continue
      const root = roots
        .map((r) => r.path)
        .filter((r) => item.path.startsWith(`${r}/`))
        .sort((a, b) => b.length - a.length)[0]
      if (root) byRoot.set(root, [...(byRoot.get(root) ?? []), item.id])
      else
        await request(`/series/${item.id}?moveFiles=false`, 'PUT', {
          ...item,
          path,
          rootFolderPath: undefined,
        })
    }
    for (const [root, ids] of byRoot)
      await request('/series/editor', 'PUT', {
        seriesIds: ids,
        rootFolderPath: moved(root),
        moveFiles: false,
      })

    for (const root of roots)
      if (moved(root.path) && !targets.has(root.path))
        await request(`/rootfolder/${root.id}`, 'DELETE')

    for (const [from, to] of renames)
      console.info(`Shared volume renamed: ${from} -> ${to}`)
  }

  const names = Object.fromEntries(
    volumes.map((v) => [v.id, (!v.mounted && known[v.id]) || v.name]),
  )
  if (JSON.stringify(names) !== JSON.stringify(known))
    await storeJson.update(effects, (store) =>
      store ? { ...store, sharedVolumeNames: names } : null,
    )
}

export async function reconcile(
  effects: T.Effects,
  apiKey: string,
  adminPassword: string | null,
  qbittorrent: {
    connected: boolean
    apiKey: string | null
    address: string | null
  },
  nzbget: {
    connected: boolean
    credentials: { username: string; password: string } | null
    address: string | null
  },
  sharedVolumes: SharedVolume[],
) {
  if (adminPassword && !(await canLogIn(adminPassword))) {
    const host = await api<object>(apiKey, '/config/host')
    await api(apiKey, '/config/host', 'PUT', {
      ...host,
      authenticationMethod: 'forms',
      authenticationRequired: 'enabled',
      username: adminUsername,
      password: adminPassword,
      passwordConfirmation: adminPassword,
    })
  }
  const request: ArrApi = (path, method, body) =>
    api(apiKey, path, method, body)
  const store = await storeJson.read().once()
  const qbittorrentClientId = await reconcileArrDownloadClient(request, {
    storedId: store?.qbittorrentClientId ?? null,
    name: 'qBittorrent (StartOS)',
    implementation: 'QBittorrent',
    connected: qbittorrent.connected,
    values:
      qbittorrent.address && qbittorrent.apiKey
        ? {
            ...downloadClientAddressFields(qbittorrent.address),
            apiKey: qbittorrent.apiKey,
            username: '',
            password: '',
          }
        : null,
  })
  const nzbgetClientId = await reconcileArrDownloadClient(request, {
    storedId: store?.nzbgetClientId ?? null,
    name: 'NZBGet (StartOS)',
    implementation: 'Nzbget',
    connected: nzbget.connected,
    values:
      nzbget.address && nzbget.credentials
        ? {
            ...downloadClientAddressFields(nzbget.address),
            username: nzbget.credentials.username,
            password: nzbget.credentials.password,
          }
        : null,
    // Must name a category seeded by NZBGet.
    defaults: { tvCategory: 'sonarr' },
  })
  if (
    qbittorrentClientId !== (store?.qbittorrentClientId ?? null) ||
    nzbgetClientId !== (store?.nzbgetClientId ?? null)
  )
    await storeJson.merge(effects, { qbittorrentClientId, nzbgetClientId })
  await followRenamedVolumes(effects, request, sharedVolumes)
}
