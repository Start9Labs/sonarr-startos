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
  const known = Object.fromEntries(
    volumes.flatMap(({ id }) => {
      const name = state?.names[id]
      return name === undefined ? [] : [[id, name] as const]
    }),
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
    const seriesIds = new Set(previous.series.map((s) => s.id))
    const plannedRootPaths = new Set(previous.roots.flatMap((r) => r.paths))
    const pending = {
      volumeIds: [...volumeIds, ...renamed.map((v) => v.id)],
      stagingRoot:
        previous.stagingRoot ?? `/mnt/.startos-volume-rename-${randomUUID()}`,
      roots: [
        ...previous.roots.filter((r) => granted.has(r.volumeId)),
        ...roots.flatMap((root) => {
          if (plannedRootPaths.has(root.path)) return []
          const location = locate(root.path)
          return location ? [{ ...location, paths: [root.path] }] : []
        }),
      ].map((root) => ({
        ...root,
        paths: [
          ...new Set([...root.paths, targetPath(root.volumeId, root.suffix)]),
        ],
      })),
      series: [
        ...previous.series.filter((s) => granted.has(s.volumeId)),
        ...library.flatMap((item) => {
          if (seriesIds.has(item.id)) return []
          const location = locate(trim(item.path))
          return location ? [{ ...location, id: item.id }] : []
        }),
      ],
    }
    await storeJson.update(effects, (store) =>
      store
        ? { ...store, sharedVolumeNames: known, sharedVolumeRename: pending }
        : null,
    )

    const unavailable = volumes.filter(
      (v) => pending.volumeIds.includes(v.id) && !v.mounted,
    )
    if (unavailable.length) {
      console.warn(
        `Shared-volume rename waits for: ${unavailable.map((v) => v.name).join(', ')}`,
      )
      return
    }

    const targets = new Set(
      pending.roots.map((root) => targetPath(root.volumeId, root.suffix)),
    )
    for (const path of targets)
      if (!roots.some((root) => root.path === path))
        await request('/rootfolder', 'POST', { path })

    const seriesTargets = new Map(
      pending.series.map((s) => [s.id, targetPath(s.volumeId, s.suffix)]),
    )
    const updatePath = (item: SeriesResource, path: string) =>
      request(`/series/${item.id}?moveFiles=false`, 'PUT', {
        ...item,
        path,
        rootFolderPath: undefined,
      })
    const moves = library.flatMap((item) => {
      const target = seriesTargets.get(item.id)
      const current = trim(item.path)
      return target === undefined || target === current
        ? []
        : [{ item, current, target }]
    })
    const targetsByPath = new Set(moves.map((move) => move.target))
    const blocksTarget = (path: string) => {
      for (let end = path.length; end > 0; end = path.lastIndexOf('/', end - 1))
        if (targetsByPath.has(path.slice(0, end))) return true
      return false
    }
    // Sonarr rejects targets at or above another series path.
    for (const { item, current } of moves)
      if (blocksTarget(current))
        await updatePath(item, `${pending.stagingRoot}/${item.id}`)

    for (const { item, target } of moves.sort(
      (a, b) => a.target.length - b.target.length,
    ))
      await updatePath(item, target)

    const oldPaths = new Set(pending.roots.flatMap((root) => root.paths))
    for (const root of roots)
      if (oldPaths.has(root.path) && !targets.has(root.path))
        await request(`/rootfolder/${root.id}`, 'DELETE')
  }

  const names = Object.fromEntries(volumes.map(({ id, name }) => [id, name]))
  if (
    state?.pending ||
    volumeIds.length ||
    renamed.length ||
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
