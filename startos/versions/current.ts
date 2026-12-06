import { IMPOSSIBLE, VersionInfo } from '@start9labs/start-sdk'

export const current = VersionInfo.of({
  version: '4.0.20.3014:13',
  releaseNotes: {
    en_US:
      "Sonarr can now keep your TV library on StartOS shared volumes. Every volume you give Sonarr access to is mounted at /mnt/volumes under its name, the same path qBittorrent uses, so finished downloads on that volume are imported without copying. If you rename a volume in StartOS, Sonarr's root folders and series follow it. Requires StartOS 0.4.3 or later.",
    es_ES:
      'Sonarr ahora puede guardar su biblioteca de series en volúmenes compartidos de StartOS. Cada volumen al que dé acceso a Sonarr se monta en /mnt/volumes con su nombre, la misma ruta que usa qBittorrent, de modo que las descargas terminadas en ese volumen se importan sin copiarse. Si cambia el nombre de un volumen en StartOS, las carpetas raíz y las series de Sonarr lo siguen. Requiere StartOS 0.4.3 o posterior.',
    de_DE:
      'Sonarr kann Ihre Serienbibliothek jetzt auf geteilten StartOS-Volumes ablegen. Jedes Volume, auf das Sie Sonarr Zugriff geben, wird unter /mnt/volumes mit seinem Namen eingebunden, demselben Pfad, den qBittorrent verwendet, sodass fertige Downloads auf diesem Volume ohne Kopieren importiert werden. Wenn Sie ein Volume in StartOS umbenennen, folgen ihm die Stammordner und Serien von Sonarr. Erfordert StartOS 0.4.3 oder neuer.',
    pl_PL:
      'Sonarr może teraz przechowywać bibliotekę seriali na woluminach współdzielonych StartOS. Każdy wolumin, do którego przyznasz Sonarr dostęp, jest montowany w /mnt/volumes pod swoją nazwą, tą samą ścieżką, której używa qBittorrent, więc ukończone pobrania na tym woluminie są importowane bez kopiowania. Jeśli zmienisz nazwę woluminu w StartOS, foldery główne i seriale w Sonarr podążą za nią. Wymaga StartOS 0.4.3 lub nowszego.',
    fr_FR:
      'Sonarr peut désormais conserver votre bibliothèque de séries sur des volumes partagés StartOS. Chaque volume auquel vous donnez accès à Sonarr est monté sous /mnt/volumes avec son nom, le même chemin que celui utilisé par qBittorrent, de sorte que les téléchargements terminés sur ce volume sont importés sans copie. Si vous renommez un volume dans StartOS, les dossiers racine et les séries de Sonarr le suivent. Nécessite StartOS 0.4.3 ou ultérieur.',
  },
  migrations: { up: async () => {}, down: IMPOSSIBLE },
})
