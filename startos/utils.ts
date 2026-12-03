import { randomUUID } from 'node:crypto'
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

export function hasConfiguredMediaStorage(
  fileManagers: readonly string[],
  grants: readonly T.GrantedSharedVolume[],
) {
  return fileManagers.length > 0 || grants.length > 0
}

export type SharedVolume = { id: string; name: string; mounted: boolean }

type Located = { id: number; path: string }
type SeriesResource = Located & Record<string, unknown>

// Retries preserve recorded volume ownership, even when names are reused.
async function followRenamedVolumes(
  effects: T.Effects,
  request: ArrApi,
  volumes: SharedVolume[],
) {
  const state = await storeJson
    .read((s) => ({
      names: s.sharedVolumeNames,
      pending: s.sharedVolumeRename,
    }))
    .once()
  const granted = new Map(volumes.map((v) => [v.id, v]))
  const names = Object.fromEntries(volumes.map(({ id, name }) => [id, name]))
  const known = Object.fromEntries(
    volumes.map(({ id, name }) => [id, state?.names[id] ?? name]),
  )
  const previous = state?.pending ?? {
    volumeIds: [],
    stagingRoot: null,
    roots: [],
    series: [],
  }
  const volumeIds = previous.volumeIds.filter((id) => granted.has(id))
  const renamed = volumes.flatMap(({ id, name }) => {
    const previousName = known[id]
    if (
      previousName === undefined ||
      previousName === name ||
      volumeIds.includes(id)
    )
      return []
    return [{ id, from: sharedVolumePath(previousName) }]
  })
  const trim = (path: string) => path.replace(/\/+$/, '')

  if (volumeIds.length || renamed.length) {
    const roots = (await request<Located[]>('/rootfolder')).map((root) => ({
      ...root,
      path: trim(root.path),
    }))
    const library = await request<SeriesResource[]>('/series')
    const locate = (path: string) => {
      for (const { id, from } of renamed)
        if (path === from || path.startsWith(`${from}/`))
          return { volumeId: id, suffix: path.slice(from.length) }
      return null
    }
    const targetPath = (volumeId: string, suffix: string) =>
      sharedVolumePath(granted.get(volumeId)!.name) + suffix
    const stagingRoot =
      previous.stagingRoot ?? `/mnt/.startos-volume-rename-${randomUUID()}`
    const stagedPath = (id: number) => `${stagingRoot}/${id}`
    const previousSeries = new Map(previous.series.map((s) => [s.id, s]))
    const series = library.flatMap((item) => {
      const current = trim(item.path)
      const saved = previousSeries.get(item.id)
      // Paths outside the plan's history can reflect a manual move.
      if (
        saved &&
        (saved.paths.includes(current) || current === stagedPath(item.id))
      )
        return granted.has(saved.volumeId)
          ? [{ item, current, entry: saved }]
          : []
      const location = locate(current)
      if (!location) return []
      return [
        { item, current, entry: { ...location, id: item.id, paths: [current] } },
      ]
    })
    const plannedRootIds = new Set(previous.roots.flatMap((r) => r.rootIds))
    const pending = {
      volumeIds: [...volumeIds, ...renamed.map((v) => v.id)],
      stagingRoot,
      roots: [
        ...previous.roots.filter((r) => granted.has(r.volumeId)),
        ...roots.flatMap((root) => {
          if (plannedRootIds.has(root.id)) return []
          const location = locate(root.path)
          return location ? [{ ...location, rootIds: [root.id] }] : []
        }),
      ],
      series: series.map(({ entry }) => entry),
    }
    const savePending = () =>
      storeJson.update(effects, (store) =>
        store
          ? { ...store, sharedVolumeNames: known, sharedVolumeRename: pending }
          : null,
      )
    await savePending()

    const unavailable = volumes.filter(
      (v) => pending.volumeIds.includes(v.id) && !v.mounted,
    )
    if (unavailable.length) {
      console.warn(
        `Shared-volume rename waits for: ${unavailable.map((v) => v.name).join(', ')}`,
      )
      return
    }

    const rootIdsByPath = new Map(roots.map(({ path, id }) => [path, id]))
    const ownedRootIds = new Set(pending.roots.flatMap((root) => root.rootIds))
    const targets = new Set<string>()
    for (const root of pending.roots) {
      const path = targetPath(root.volumeId, root.suffix)
      targets.add(path)
      const existingId = rootIdsByPath.get(path)
      // A matching path does not transfer root ownership.
      if (existingId !== undefined && !ownedRootIds.has(existingId)) continue
      const id =
        existingId ??
        (await request<Located>('/rootfolder', 'POST', { path })).id
      rootIdsByPath.set(path, id)
      ownedRootIds.add(id)
      if (root.rootIds.includes(id)) continue
      root.rootIds.push(id)
      await savePending()
    }

    // Sonarr rejects series targets registered as roots.
    for (const root of roots)
      if (ownedRootIds.has(root.id) && !targets.has(root.path))
        await request(`/rootfolder/${root.id}`, 'DELETE')

    const updatePath = (item: SeriesResource, path: string) =>
      request(`/series/${item.id}?moveFiles=false`, 'PUT', {
        ...item,
        path,
        rootFolderPath: undefined,
      })
    const moves = series.flatMap(({ item, current, entry }) => {
      const target = targetPath(entry.volumeId, entry.suffix)
      return target === current ? [] : [{ item, current, target, entry }]
    })
    let newPaths = false
    for (const { entry, target } of moves) {
      if (!entry.paths.includes(target)) {
        entry.paths.push(target)
        newPaths = true
      }
    }
    if (newPaths) await savePending()

    const targetsByPath = new Set(moves.map((move) => move.target))
    const blocksTarget = (path: string) => {
      for (let end = path.length; end > 0; end = path.lastIndexOf('/', end - 1))
        if (targetsByPath.has(path.slice(0, end))) return true
      return false
    }
    // Sonarr rejects targets at or above another series path.
    for (const { item, current } of moves)
      if (blocksTarget(current)) await updatePath(item, stagedPath(item.id))

    for (const { item, target } of moves.sort(
      (a, b) => a.target.length - b.target.length,
    ))
      await updatePath(item, target)
  }

  if (
    state?.pending ||
    JSON.stringify(names) !== JSON.stringify(state?.names ?? {})
  )
    await storeJson.update(effects, (store) =>
      store
        ? { ...store, sharedVolumeNames: names, sharedVolumeRename: null }
        : null,
    )
  for (const { id, name } of volumes) {
    const previousName = known[id]
    if (previousName !== undefined && previousName !== name)
      console.info(
        `Shared volume renamed: ${sharedVolumePath(previousName)} -> ${sharedVolumePath(name)}`,
      )
  }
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
