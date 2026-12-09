import { randomUUID } from 'node:crypto'
import { T } from '@start9labs/start-sdk'
import {
  ArrApi,
  downloadClientAddressFields,
  reconcileArrDownloadClient,
} from 'nzbget-startos/startos/utils'
import { storeJson, type StoreType } from './fileModels/store.json'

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
  signal?: AbortSignal,
): Promise<A> {
  const res = await fetch(`${local}/api/v3${path}`, {
    method,
    headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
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

type NamedVolume = Pick<T.GrantedSharedVolume, 'id' | 'name'>
export type SharedVolume = NamedVolume &
  Pick<T.GrantedSharedVolume, 'readonly'> & {
    mount: 'mounted' | 'unavailable' | 'held'
  }
type RenameState = Pick<StoreType, 'sharedVolumeNames' | 'sharedVolumeRename'>

type Located = { id: number; path: string }
type SeriesResource = Located & Record<string, unknown>

function renameSources(
  state: RenameState | null,
  volumes: readonly NamedVolume[],
) {
  const renamed = volumes.flatMap(({ id, name }) => {
    const oldName = state?.sharedVolumeNames[id]
    return oldName !== undefined && oldName !== name
      ? [{ id, name: oldName }]
      : []
  })
  const granted = new Set(volumes.map((v) => v.id))
  const saved = (state?.sharedVolumeRename?.unreconciledNames ?? []).filter(
    ({ id }) => granted.has(id),
  )
  const unreconciledNames = [
    ...saved,
    ...renamed.filter(
      ({ id, name }) => !saved.some((v) => v.id === id && v.name === name),
    ),
  ]
  return { renamed, unreconciledNames }
}

export function heldSharedVolumeIds(
  state: RenameState,
  volumes: readonly NamedVolume[],
) {
  const { unreconciledNames } = renameSources(state, volumes)
  return new Set(
    volumes
      .filter(({ id, name }) =>
        unreconciledNames.some((v) => v.name === name && v.id !== id),
      )
      .map((v) => v.id),
  )
}

// Retries preserve recorded volume ownership, even when names are reused.
export async function reconcileSharedVolumeNames(
  effects: T.Effects,
  apiKey: string,
  volumes: SharedVolume[],
  signal: AbortSignal,
) {
  const request: ArrApi = (path, method, body) =>
    api(apiKey, path, method, body, signal)
  const state = await storeJson.read().once()
  const { renamed, unreconciledNames } = renameSources(state, volumes)
  const granted = new Map(volumes.map((v) => [v.id, v]))
  const names = Object.fromEntries(volumes.map(({ id, name }) => [id, name]))
  const saveRenameState = (pending: StoreType['sharedVolumeRename']) =>
    storeJson.update(effects, (store) => {
      signal.throwIfAborted()
      return store
        ? { ...store, sharedVolumeNames: names, sharedVolumeRename: pending }
        : null
    })
  const previous = state?.sharedVolumeRename ?? {
    volumeIds: [],
    stagingRoot: null,
    roots: [],
    series: [],
  }
  const affectedIds = new Set([
    ...previous.volumeIds.filter((id) => granted.has(id)),
    ...renamed.map(({ id }) => id),
  ])
  const trim = (path: string) => path.replace(/\/+$/, '')

  if (affectedIds.size) {
    const roots = (await request<Located[]>('/rootfolder')).map((root) => ({
      ...root,
      path: trim(root.path),
    }))
    const library = await request<SeriesResource[]>('/series')
    const locate = (path: string) => {
      for (const { id, name } of renamed) {
        const from = sharedVolumePath(name)
        if (path === from || path.startsWith(`${from}/`))
          return { volumeId: id, suffix: path.slice(from.length) }
      }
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
        {
          item,
          current,
          entry: { ...location, id: item.id, paths: [current] },
        },
      ]
    })
    const plannedRootIds = new Set(previous.roots.flatMap((r) => r.rootIds))
    const pending = {
      volumeIds: [...affectedIds],
      unreconciledNames,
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
    await saveRenameState(pending)
    for (const { id, name } of renamed)
      console.info(
        `Shared volume mount path changed: ${sharedVolumePath(name)} -> ${targetPath(id, '')}`,
      )

    const rootTargets = pending.roots.map((root) => ({
      root,
      path: targetPath(root.volumeId, root.suffix),
    }))
    const targets = new Set(rootTargets.map(({ path }) => path))
    const ownedRootIds = new Set(pending.roots.flatMap((root) => root.rootIds))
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
    if (newPaths) await saveRenameState(pending)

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

    if (pending.unreconciledNames.length) {
      pending.unreconciledNames = []
      await saveRenameState(pending)
    }
    // In-flight imports must not inherit newly released mounts.
    if (volumes.some((v) => v.mount === 'held')) {
      signal.throwIfAborted()
      await effects.restart()
      return
    }

    const rootIdsByPath = new Map(roots.map(({ path, id }) => [path, id]))
    const waitingForRoots = new Set<string>()
    const failedRoots = new Map<string, unknown>()
    for (const { root, path } of rootTargets) {
      let id = rootIdsByPath.get(path)
      // A matching path does not transfer root ownership.
      if (id !== undefined && !ownedRootIds.has(id)) continue
      if (id === undefined) {
        const volume = granted.get(root.volumeId)!
        if (volume.mount !== 'mounted' || volume.readonly) {
          waitingForRoots.add(volume.name)
          continue
        }
        if (failedRoots.has(path)) continue
        try {
          id = (await request<Located>('/rootfolder', 'POST', { path })).id
        } catch (error) {
          signal.throwIfAborted()
          failedRoots.set(path, error)
          continue
        }
        rootIdsByPath.set(path, id)
        ownedRootIds.add(id)
      }
      if (root.rootIds.includes(id)) continue
      root.rootIds.push(id)
      await saveRenameState(pending)
    }
    if (waitingForRoots.size)
      console.warn(
        `Shared-volume roots need writable mounts: ${[...waitingForRoots].join(', ')}`,
      )
    if (failedRoots.size)
      throw new Error(
        `Could not register shared-volume roots:\n${[...failedRoots]
          .map(([path, error]) => `${path}: ${String(error)}`)
          .join('\n')}`,
      )
    if (waitingForRoots.size) return
  }

  if (
    state?.sharedVolumeRename ||
    JSON.stringify(names) !== JSON.stringify(state?.sharedVolumeNames ?? {})
  )
    await saveRenameState(null)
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
}
