import type { VNode } from "preact";
import { localizedMessage as t } from "../shared/localized-message";
import { isSpotifyEnabled } from "../shared/spotify-config";
import { Music, Pencil, Play, Radio, Trash2 } from "lucide";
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
import { radioName } from "../shared/radio";
import { startableRadioSeed, RADIO_STATION_NAME_MAX } from "../shared/radio-stations";
import type { RadioStation } from "../shared/radio-stations";

/** "Radio for you": `available` is false when too few candidate tracks are known. */
export interface HomeRadio {
  available: boolean;
  following: boolean;
  start: () => void;
  /** Saved radio stations, newest first. The list is shown only when there is at least one. */
  stations?: readonly RadioStation[];
  startStation?: (id: string) => void;
  renameStation?: (id: string, name: string) => Promise<boolean>;
  deleteStation?: (station: RadioStation) => void;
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
      {!addForm && <button type="button" class="tonal" onClick={openLibraryAdd}>{t(isSpotifyEnabled() ? "homeAddUrl" : "homeAddUrlNoSpotify")}</button>}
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
    {!!radio.stations?.length && <RadioStationList radio={radio} stations={radio.stations} pending={pending} blocked={radio.following} />}
  </section>;
}

function RadioStationList({ radio, stations, pending, blocked }: { radio: HomeRadio; stations: readonly RadioStation[]; pending: boolean; blocked: boolean }) {
  return <div class="home-radio-stations">
    <h3 id="home-radio-stations-heading">{t("radioStationsHeading")}</h3>
    <ul aria-labelledby="home-radio-stations-heading">
      {stations.map(station => <RadioStationItem key={station.id} radio={radio} station={station} pending={pending} blocked={blocked} />)}
    </ul>
  </div>;
}

function RadioStationItem({ radio, station, pending, blocked }: { radio: HomeRadio; station: RadioStation; pending: boolean; blocked: boolean }) {
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(station.name);
  const seed = startableRadioSeed(station.seed);
  const origin = seed && radioName(seed);
  const note = seed ? undefined : `home-radio-station-note-${station.id}`;
  return <li class="home-radio-station">
    {renaming
      ? <form class="home-radio-station-rename" onSubmit={async event => {
        event.preventDefault();
        if (name.trim() && await radio.renameStation?.(station.id, name)) setRenaming(false);
      }}>
        <label>{t("radioStationNameLabel")}<input required maxLength={RADIO_STATION_NAME_MAX} value={name} disabled={pending}
          onInput={event => setName(event.currentTarget.value)} /></label>
        <button type="submit" class="tonal" disabled={pending || !name.trim()}>{t("radioStationRenameSave")}</button>
        <button type="button" class="text" disabled={pending} onClick={() => { setRenaming(false); setName(station.name); }}>{t("commonCancel")}</button>
      </form>
      : <span class="home-radio-station-name"><strong>{station.name}</strong>{origin && origin !== station.name && <small>{origin}</small>}</span>}
    {note && <p id={note} class="description">{t("radioStationUnsupportedNote")}</p>}
    {!renaming && <span class="home-radio-station-actions">
      <button type="button" class="tonal icon-label motion-press" disabled={pending || blocked || !seed}
        aria-label={t("radioStationStartLabel", station.name)} aria-describedby={note ?? (blocked ? "home-radio-reason" : undefined)}
        onClick={() => radio.startStation?.(station.id)}><Icon icon={Play} />{t("radioStationStart")}</button>
      <button type="button" class="text icon-label" disabled={pending} aria-label={t("radioStationRenameLabel", station.name)}
        onClick={() => { setName(station.name); setRenaming(true); }}><Icon icon={Pencil} />{t("radioStationRename")}</button>
      <button type="button" class="danger text icon-label" disabled={pending} aria-label={t("radioStationDeleteLabel", station.name)}
        onClick={() => radio.deleteStation?.(station)}><Icon icon={Trash2} />{t("dashboardDelete")}</button>
    </span>}
  </li>;
}

function HomeArtwork({ artwork }: { artwork?: string }) {
  const url = sanitizeArtwork(artwork);
  return <span class="artwork" aria-hidden="true">{url
    ? <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={event => { event.currentTarget.hidden = true; }} />
    : <Icon icon={Music} className="artwork-icon" />}<span class="home-play-icon"><Icon icon={Play} /></span></span>;
}
