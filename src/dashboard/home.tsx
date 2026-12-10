import type { VNode } from "preact";
import { localizedMessage as t } from "../shared/localized-message";
import { Music, Play, Radio } from "lucide";
import { Icon } from "../shared/icons";
import { useEffect, useMemo, useState } from "preact/hooks";
import { sanitizeArtwork } from "../core/protocol";
import { writeLocal, type LocalData } from "../shared/storage";
import { countNewHomeTracks } from "./home-visit";
import type { Consent } from "../shared/consent";
import { homeShelves } from "./home-shelves";
import type { HomeCard } from "./home-shelves";
import type { PlaylistSend } from "./playlist-picker";
import { QueueTrackActions } from "./queue-track-actions";

/** "Radio for you": `available` is false when too few candidate tracks are known. */
export interface HomeRadio {
  available: boolean;
  following: boolean;
  start: () => void;
}

export function Home({ library, mixes, mixTracks, playlists, smartPlaylistsV1, aiSongs, recommendations, previousVisit, friendLibraries, pending, play, send, addForm, openLibraryAdd, openPrivacy, showFirstSong, consent, enableAutoImport, radio }: {
  library: LocalData["library"];
  mixes: LocalData["mixes"];
  mixTracks: LocalData["mixTracks"];
  playlists: LocalData["playlists"];
  smartPlaylistsV1?: LocalData["smartPlaylistsV1"];
  aiSongs?: LocalData["aiSongs"];
  recommendations: LocalData["recommendations"];
  previousVisit?: LocalData["homeVisit"];
  friendLibraries: LocalData["friendState"]["libraries"];
  pending: boolean;
  play: (request: HomeCard["play"]) => void;
  send: PlaylistSend;
  addForm?: VNode;
  openLibraryAdd: () => void;
  openPrivacy: () => void;
  showFirstSong?: boolean;
  consent?: Consent;
  enableAutoImport?: () => void;
  radio?: HomeRadio;
}) {
  const [newCount, setNewCount] = useState<number>();
  useEffect(() => {
    if (!consent || newCount !== undefined) return;
    setNewCount(countNewHomeTracks(previousVisit, recommendations, friendLibraries));
    void writeLocal({ homeVisit: {
      lastSeenAt: Date.now(),
      seenRecommendationIds: [...new Set([
        ...(previousVisit?.seenRecommendationIds ?? []),
        ...recommendations.map(({ track }) => track.id),
      ])],
      friendTrackIds: [...new Set(Object.values(friendLibraries).flatMap(({ tracks }) => tracks.map(({ track }) => track.id)))],
    } }).catch(() => {});
  }, [consent, newCount, previousVisit, recommendations, friendLibraries]);
  const visitLabel = !!newCount && <p class="description">{t("homeNewSinceLastVisit", newCount)}</p>;
  const shelves = useMemo(() => homeShelves({ library, mixes, mixTracks, playlists, smartPlaylistsV1, aiSongs, recommendations }),
    [library, mixes, mixTracks, playlists, smartPlaylistsV1, aiSongs, recommendations]);
  const offerAutoImport = !!enableAutoImport && consent?.autoImport === false;
  if (!shelves.length) return <>{visitLabel}<div class="empty panel home-empty">
    {showFirstSong && <h2>{t("onboardingFirstSongHeading")}</h2>}
    <p>{t(showFirstSong ? "onboardingFirstSongInstructions" : "homeLibraryEmpty")}</p>
    {addForm}
    {offerAutoImport && <p id="home-auto-import-description" class="description">{t("homeAutoImportDescription")}</p>}
    <div class="actions">
      {!addForm && <button type="button" class="tonal" onClick={openLibraryAdd}>{t("homeAddUrl")}</button>}
      {offerAutoImport
        ? <button type="button" disabled={pending} aria-describedby="home-auto-import-description" onClick={enableAutoImport}>{t("homeTurnOnAutoImport")}</button>
        : <button type="button" onClick={openPrivacy}>{t("homeEnableAutoImport")}</button>}
    </div>
  </div></>;
  return <>{visitLabel}{radio && library.length > 0 && <HomeRadioCard radio={radio} pending={pending} />}<div class="home-shelves">{shelves.map(shelf => <section class="home-shelf" key={shelf.id} aria-labelledby={`home-${shelf.id}`}>
    <h2 id={`home-${shelf.id}`}>{shelf.title}</h2>
    <div class="home-shelf-list" role="group" aria-labelledby={`home-${shelf.id}`}>
      {shelf.cards.map(card => <article class="panel home-card" key={card.id}>
        <button class="text home-play state-layer" type="button" disabled={pending || !card.tracks.length} onClick={() => play(card.play)} aria-label={t("homePlayCard").replace("$1", () => card.title)}>
          <HomeArtwork artwork={card.artwork} />
          <strong>{card.title}</strong><small>{card.subtitle}</small>
        </button>
        {card.tracks.length > 0 && <QueueTrackActions tracks={card.tracks} title={card.title} pending={pending} send={send} />}
      </article>)}
    </div>
  </section>)}</div></>;
}

function HomeRadioCard({ radio, pending }: { radio: HomeRadio; pending: boolean }) {
  const reason = radio.following ? t("radioFollowingUnavailable") : !radio.available ? t("radioNotEnoughTracks") : undefined;
  return <section class="panel home-radio" aria-labelledby="home-radio-heading">
    <h2 id="home-radio-heading">{t("radioHeading")}</h2>
    <p class="description">{t("radioForYouDescription")}</p>
    <button type="button" class="tonal icon-label motion-press" disabled={pending || !!reason}
      aria-describedby={reason ? "home-radio-reason" : undefined} onClick={radio.start}><Icon icon={Radio} />{t("radioForYou")}</button>
    {reason && <p id="home-radio-reason" class="description">{reason}</p>}
  </section>;
}

function HomeArtwork({ artwork }: { artwork?: string }) {
  const url = sanitizeArtwork(artwork);
  return <span class="artwork" aria-hidden="true">{url
    ? <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={event => { event.currentTarget.hidden = true; }} />
    : <Icon icon={Music} className="artwork-icon" />}<span class="home-play-icon"><Icon icon={Play} /></span></span>;
}
