import { Music, Play } from "lucide";
import { Icon } from "../shared/icons";
import { useMemo } from "preact/hooks";
import { sanitizeArtwork } from "../core/protocol";
import type { LocalData } from "../shared/storage";
import { homeShelves } from "./home-shelves";
import type { HomeCard } from "./home-shelves";
import type { PlaylistSend } from "./playlist-picker";
import { QueueTrackActions } from "./queue-track-actions";

export function Home({ library, mixes, mixTracks, playlists, smartPlaylistsV1, aiSongs, pending, play, send, openLibrary }: {
  library: LocalData["library"];
  mixes: LocalData["mixes"];
  mixTracks: LocalData["mixTracks"];
  playlists: LocalData["playlists"];
  smartPlaylistsV1?: LocalData["smartPlaylistsV1"];
  aiSongs?: LocalData["aiSongs"];
  pending: boolean;
  play: (request: HomeCard["play"]) => void;
  send: PlaylistSend;
  openLibrary: () => void;
}) {
  const shelves = useMemo(() => homeShelves({ library, mixes, mixTracks, playlists, smartPlaylistsV1, aiSongs }),
    [library, mixes, mixTracks, playlists, smartPlaylistsV1, aiSongs]);
  if (!shelves.length) return <div class="empty panel">
    <p>曲を追加すると、ここから再生できます。</p>
    <button type="button" class="tonal" onClick={openLibrary}>ライブラリを開く</button>
  </div>;
  return <div class="home-shelves">{shelves.map(shelf => <section class="home-shelf" key={shelf.id} aria-labelledby={`home-${shelf.id}`}>
    <h2 id={`home-${shelf.id}`}>{shelf.title}</h2>
    <div class="home-shelf-list" role="group" aria-labelledby={`home-${shelf.id}`}>
      {shelf.cards.map(card => <article class="panel home-card" key={card.id}>
        <button class="text home-play state-layer" type="button" disabled={pending || !card.tracks.length} onClick={() => play(card.play)} aria-label={`${card.title} を再生`}>
          <HomeArtwork artwork={card.artwork} />
          <strong>{card.title}</strong><small>{card.subtitle}</small>
        </button>
        {card.tracks.length > 0 && <QueueTrackActions tracks={card.tracks} title={card.title} pending={pending} send={send} />}
      </article>)}
    </div>
  </section>)}</div>;
}

function HomeArtwork({ artwork }: { artwork?: string }) {
  const url = sanitizeArtwork(artwork);
  return <span class="artwork" aria-hidden="true">{url
    ? <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={event => { event.currentTarget.hidden = true; }} />
    : <Icon icon={Music} className="artwork-icon" />}<span class="home-play-icon"><Icon icon={Play} /></span></span>;
}
