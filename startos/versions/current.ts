import { IMPOSSIBLE, VersionInfo } from '@start9labs/start-sdk'

export const current = VersionInfo.of({
  version: '4.0.20.3014:18',
  releaseNotes: {
    en_US:
      'Updated the instructions: NZBGet can download to a shared volume that Sonarr imports from.',
    es_ES:
      'Instrucciones actualizadas: NZBGet puede descargar en un volumen compartido desde el que importa Sonarr.',
    de_DE:
      'Anleitung aktualisiert: NZBGet kann auf ein freigegebenes Volume herunterladen, aus dem Sonarr importiert.',
    pl_PL:
      'Zaktualizowano instrukcje: NZBGet może pobierać na wolumin współdzielony, z którego importuje Sonarr.',
    fr_FR:
      'Instructions mises à jour : NZBGet peut télécharger vers un volume partagé depuis lequel Sonarr importe.',
  },
  migrations: { up: async () => {}, down: IMPOSSIBLE },
})
