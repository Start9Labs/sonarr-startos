import { FileHelper, z } from '@start9labs/start-sdk'
import { sdk } from '../sdk'

const nullableString = z.string().nullable().catch(null)
const sharedVolumeLocation = z.looseObject({
  volumeId: z.string(),
  suffix: z.string(),
})

const shape = z.looseObject({
  apiKey: z.string(),
  adminPassword: nullableString,
  mediaSources: z.array(z.enum(['filebrowser', 'nextexplorer'])).catch([]),
  // Untracked paths use the last observed names; pending entries use volume IDs.
  sharedVolumeNames: z.record(z.string(), z.string()).catch({}),
  sharedVolumeRename: z
    .looseObject({
      volumeIds: z.array(z.string()),
      // Reused names stay unmounted until Sonarr's stale references are gone.
      unreconciledNames: z
        .array(z.looseObject({ id: z.string(), name: z.string() }))
        .default([]),
      stagingRoot: z.string(),
      roots: z.array(
        sharedVolumeLocation.extend({
          rootIds: z.array(z.number()).default([]),
        }),
      ),
      series: z.array(
        sharedVolumeLocation.extend({
          id: z.number(),
          paths: z.array(z.string()),
        }),
      ),
    })
    .nullable()
    .catch(null),
  qbittorrentConnected: z.boolean().catch(false),
  qbittorrentClientId: z.number().nullable().catch(null),
  nzbgetConnected: z.boolean().catch(false),
  nzbgetClientId: z.number().nullable().catch(null),
  // Reconciliation may resolve null; explicit choices belong to the action.
  prowlarrConnected: z.boolean().nullable().catch(null),
  prowlarrAppId: z.number().nullable().catch(null),
  // Legacy ownership transfers once, independently of explicit connection choices.
  prowlarrLegacyPending: z.boolean().catch(true),
  // A disconnect stays pending until reconciled, even without a stored id.
  prowlarrRemovalPending: z.boolean().catch(false),
})

export const storeJson = FileHelper.json(
  { base: sdk.volumes.startos, subpath: '/store.json' },
  shape,
)

export type StoreType = z.infer<typeof shape>
