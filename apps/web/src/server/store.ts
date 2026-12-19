import { randomUUID } from "node:crypto";

import { db, TRACKS_BUCKET } from "@uploadhere/db";
import { env } from "@uploadhere/env/server";

import {
  AUDIO_CONTENT_TYPES,
  MAX_TRACK_BYTES,
  audioExtension,
  formatFileSize,
} from "@/lib/audio-file";
import type { GigListItem, HostGig, PerformerPage, PreparedUpload, TrackView } from "@/lib/gig-types";
import { expiresAt, isContentExpired } from "@/lib/retention";
import { sameName } from "@/lib/validation";

import { hashLinkToken, newLinkToken } from "./link-token";
import { checkYoutubeVideo } from "./youtube";

const TRACK_COLUMNS = "id, name, filename, size_bytes, updated_at, source, youtube_video_id";

const UNIQUE_VIOLATION = "23505";
const RUNNING_ORDER_MISMATCH = "22023";
const SIGNED_URL_SECONDS = 60 * 60;

const HOST_LINK_UNKNOWN = "This Host link doesn't open a Gig.";
const PERFORMER_LINK_UNKNOWN =
  "This Performer link doesn't work. It may be mistyped, or the Host removed this Performer.";
const PERFORMER_GONE = "That Performer is no longer on this Gig.";
const TRACK_GONE = "That Track is no longer there.";
const PERFORMER_EXPIRED =
  "This page has expired. Contact the Host to receive another link.";
const KEEP_FOR_PAST = "That Keep for would already have ended. Choose a longer time.";

type DbError = { message: string; code?: unknown };

/** Unique violations become the message for the constraint named in the error. Anything else
 *  is logged and replaced, so database details never reach a browser. */
function failed(error: DbError, uniqueMessages: Record<string, string> = {}): never {
  if (error.code === UNIQUE_VIOLATION) {
    for (const [constraint, message] of Object.entries(uniqueMessages)) {
      if (error.message.includes(constraint)) {
        throw new Error(message);
      }
    }
  }
  console.error("[uploadhere] Supabase error", error);
  throw new Error("Something went wrong on our side. Try again.");
}

const performerNameTaken = (name: string) => `There is already a Performer called "${name}" on this Gig.`;
const trackNameTaken = (name: string) => `You already have a Track called "${name}".`;

type TrackRow = {
  id: string;
  name: string;
  filename: string | null;
  size_bytes: number | null;
  updated_at: string;
  source: string;
  youtube_video_id: string | null;
};

function toTrackView(row: TrackRow): TrackView | null {
  if (row.source === "youtube") {
    if (!row.youtube_video_id) return null;
    return {
      id: row.id,
      name: row.name,
      updatedAt: row.updated_at,
      source: "youtube",
      filename: null,
      sizeBytes: null,
      youtubeVideoId: row.youtube_video_id,
    };
  }

  if (!row.filename || row.size_bytes == null) return null;
  return {
    id: row.id,
    name: row.name,
    updatedAt: row.updated_at,
    source: "file",
    filename: row.filename,
    sizeBytes: row.size_bytes,
    youtubeVideoId: null,
  };
}

function toTrackViews(rows: TrackRow[]): TrackView[] {
  return rows
    .flatMap((row) => {
      const view = toTrackView(row);
      return view ? [view] : [];
    })
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

async function removeObjects(paths: Array<string | null>) {
  const existing = paths.filter((path): path is string => !!path);
  if (existing.length === 0) return;
  const { error } = await db().storage.from(TRACKS_BUCKET).remove(existing);
  if (error) {
    // The rows are already gone, so the Track is gone for every link. Log the leftover files.
    console.error("[uploadhere] Could not remove Track files", existing, error);
  }
}

async function signedTrackUrl(path: string, downloadAs: string | null) {
  const { data, error } = await db()
    .storage.from(TRACKS_BUCKET)
    .createSignedUrl(path, SIGNED_URL_SECONDS, downloadAs ? { download: downloadAs } : undefined);
  if (error) failed(error);
  return { url: data.signedUrl };
}

// Host link

/** Matches the Host link itself, or the hash kept for links created before the token was stored. */
function gigTokenMatch(hostToken: string) {
  return `host_token.eq.${hostToken},host_token_hash.eq.${hashLinkToken(hostToken)}`;
}

async function findGig(hostToken: string) {
  const { data, error } = await db()
    .from("gigs")
    .select("id, name, gig_date")
    .or(gigTokenMatch(hostToken))
    .maybeSingle();
  if (error) failed(error);
  return data;
}

async function requireGig(hostToken: string) {
  const gig = await findGig(hostToken);
  if (!gig) throw new Error(HOST_LINK_UNKNOWN);
  return gig;
}

export async function createGig(name: string, gigDate: string) {
  const hostToken = newLinkToken();
  const { error } = await db()
    .from("gigs")
    .insert({
      name,
      gig_date: gigDate,
      host_token: hostToken,
      host_token_hash: hashLinkToken(hostToken),
    });
  if (error) failed(error);
  return { hostToken };
}

/** Every Gig, newest first. Public for this version: there is no account, so the home page is the way back. */
export async function listGigs(): Promise<GigListItem[]> {
  const { data, error } = await db()
    .from("gigs")
    .select("id, name, gig_date, created_at, host_token, performers(id)")
    .order("created_at", { ascending: false });
  if (error) failed(error);

  return data.map((gig) => ({
    id: gig.id,
    name: gig.name,
    hostToken: gig.host_token,
    gigDate: gig.gig_date,
    createdAt: gig.created_at,
    performerCount: gig.performers.length,
  }));
}

/** Drop Tracks whose Keep for has ended. The Performer row stays. */
async function purgeExpiredContent(gigId: string, gigDate: string) {
  const { data: performers, error } = await db()
    .from("performers")
    .select("id, keep_days, keep_hours, content_expired_at")
    .eq("gig_id", gigId)
    .is("content_expired_at", null);
  if (error) failed(error);

  const now = new Date();
  for (const performer of performers) {
    if (
      !isContentExpired(
        gigDate,
        performer.keep_days,
        performer.keep_hours,
        performer.content_expired_at,
        now,
      )
    ) {
      continue;
    }

    const { data: tracks, error: tracksError } = await db()
      .from("tracks")
      .select("storage_path")
      .eq("performer_id", performer.id);
    if (tracksError) failed(tracksError);

    const { error: deleteError } = await db().from("tracks").delete().eq("performer_id", performer.id);
    if (deleteError) failed(deleteError);
    await removeObjects(tracks.map((track) => track.storage_path));

    const { error: markError } = await db()
      .from("performers")
      .update({ content_expired_at: now.toISOString() })
      .eq("id", performer.id)
      .is("content_expired_at", null);
    if (markError) failed(markError);
  }
}

export async function getHostGig(hostToken: string): Promise<HostGig | null> {
  const gig = await findGig(hostToken);
  if (!gig) return null;
  await purgeExpiredContent(gig.id, gig.gig_date);

  const { data, error } = await db()
    .from("gigs")
    .select(
      `id, name, gig_date, performers(id, name, position, link_token, keep_days, keep_hours, content_expired_at, tracks(${TRACK_COLUMNS}))`,
    )
    .eq("id", gig.id)
    .maybeSingle();
  if (error) failed(error);
  if (!data) return null;

  const now = new Date();
  return {
    id: data.id,
    name: data.name,
    gigDate: data.gig_date,
    performers: [...data.performers]
      .sort((a, b) => a.position - b.position)
      .map((performer) => {
        const expired = isContentExpired(
          data.gig_date,
          performer.keep_days,
          performer.keep_hours,
          performer.content_expired_at,
          now,
        );
        return {
          id: performer.id,
          name: performer.name,
          linkToken: performer.link_token,
          keepDays: performer.keep_days,
          keepHours: performer.keep_hours,
          contentExpiredAt: performer.content_expired_at,
          expired,
          tracks: expired ? [] : toTrackViews(performer.tracks),
        };
      }),
  };
}

export async function renameGig(hostToken: string, name: string) {
  const gig = await requireGig(hostToken);
  const { error } = await db().from("gigs").update({ name }).eq("id", gig.id);
  if (error) failed(error);
}

export async function setGigDate(hostToken: string, gigDate: string) {
  const gig = await requireGig(hostToken);
  const { error } = await db().from("gigs").update({ gig_date: gigDate }).eq("id", gig.id);
  if (error) failed(error);
}

export async function addPerformer(hostToken: string, name: string) {
  const gig = await requireGig(hostToken);
  const { data: last, error: lastError } = await db()
    .from("performers")
    .select("position")
    .eq("gig_id", gig.id)
    .order("position", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (lastError) failed(lastError);

  const { error } = await db()
    .from("performers")
    .insert({
      gig_id: gig.id,
      name,
      position: (last?.position ?? -1) + 1,
      link_token: newLinkToken(),
    });
  if (error) {
    failed(error, {
      performers_name_unique: performerNameTaken(name),
      performers_position_unique: "Someone else changed the Running order. Try again.",
    });
  }
}

export async function renamePerformer(hostToken: string, performerId: string, name: string) {
  const gig = await requireGig(hostToken);
  const { data, error } = await db()
    .from("performers")
    .update({ name })
    .eq("id", performerId)
    .eq("gig_id", gig.id)
    .select("id");
  if (error) failed(error, { performers_name_unique: performerNameTaken(name) });
  if (data.length === 0) throw new Error(PERFORMER_GONE);
}

/** Deleting the row stops the Performer link and removes their Tracks. Files go after. */
export async function removePerformer(hostToken: string, performerId: string) {
  const gig = await requireGig(hostToken);
  const { data: tracks, error: tracksError } = await db()
    .from("tracks")
    .select("storage_path, performers!inner(gig_id)")
    .eq("performer_id", performerId)
    .eq("performers.gig_id", gig.id);
  if (tracksError) failed(tracksError);

  const { data, error } = await db()
    .from("performers")
    .delete()
    .eq("id", performerId)
    .eq("gig_id", gig.id)
    .select("id");
  if (error) failed(error);
  if (data.length === 0) throw new Error(PERFORMER_GONE);

  await removeObjects(tracks.map((track) => track.storage_path));
}

export async function setRunningOrder(hostToken: string, performerIds: string[]) {
  const gig = await requireGig(hostToken);
  const { error } = await db().rpc("set_running_order", {
    p_gig_id: gig.id,
    p_performer_ids: performerIds,
  });
  if (error) {
    if (error.code === RUNNING_ORDER_MISMATCH) {
      throw new Error("The Performers changed while you were moving them. Refresh and try again.");
    }
    failed(error);
  }
}

export async function hostTrackUrl(hostToken: string, trackId: string, download: boolean) {
  const gig = await requireGig(hostToken);
  await purgeExpiredContent(gig.id, gig.gig_date);
  const { data, error } = await db()
    .from("tracks")
    .select("storage_path, filename, source, performers!inner(gig_id)")
    .eq("id", trackId)
    .eq("performers.gig_id", gig.id)
    .maybeSingle();
  if (error) failed(error);
  if (!data) throw new Error(TRACK_GONE);
  return fileTrackUrl(data, download);
}

// Performer link

async function requirePerformer(linkToken: string) {
  const { data, error } = await db()
    .from("performers")
    .select("id, name, gig_id, keep_days, keep_hours, content_expired_at, gigs(name, gig_date)")
    .eq("link_token", linkToken)
    .maybeSingle();
  if (error) failed(error);
  if (!data) throw new Error(PERFORMER_LINK_UNKNOWN);

  await purgeExpiredContent(data.gig_id, data.gigs.gig_date);

  const { data: fresh, error: freshError } = await db()
    .from("performers")
    .select("id, name, gig_id, keep_days, keep_hours, content_expired_at, gigs(name, gig_date)")
    .eq("id", data.id)
    .maybeSingle();
  if (freshError) failed(freshError);
  if (!fresh) throw new Error(PERFORMER_LINK_UNKNOWN);
  if (
    isContentExpired(
      fresh.gigs.gig_date,
      fresh.keep_days,
      fresh.keep_hours,
      fresh.content_expired_at,
    )
  ) {
    throw new Error(PERFORMER_EXPIRED);
  }
  return fresh;
}

type Performer = Awaited<ReturnType<typeof requirePerformer>>;

export async function getPerformerPage(linkToken: string): Promise<PerformerPage | null> {
  const { data: found, error: foundError } = await db()
    .from("performers")
    .select("id, gig_id, gigs(gig_date)")
    .eq("link_token", linkToken)
    .maybeSingle();
  if (foundError) failed(foundError);
  if (!found) return null;

  await purgeExpiredContent(found.gig_id, found.gigs.gig_date);

  const { data, error } = await db()
    .from("performers")
    .select(
      `name, keep_days, keep_hours, content_expired_at, gigs(name, gig_date), tracks(${TRACK_COLUMNS})`,
    )
    .eq("link_token", linkToken)
    .maybeSingle();
  if (error) failed(error);
  if (!data) return null;

  const expired = isContentExpired(
    data.gigs.gig_date,
    data.keep_days,
    data.keep_hours,
    data.content_expired_at,
  );

  return {
    gigName: data.gigs.name,
    gigDate: data.gigs.gig_date,
    performerName: data.name,
    keepDays: data.keep_days,
    keepHours: data.keep_hours,
    expired,
    tracks: expired ? [] : toTrackViews(data.tracks),
  };
}

export async function setKeepFor(
  linkToken: string,
  keepDays: number | null,
  keepHours: number | null,
) {
  const performer = await requirePerformer(linkToken);
  if ((keepDays == null) !== (keepHours == null)) {
    throw new Error("Set both days and hours, or leave both empty for Infinite.");
  }
  if (keepDays != null && keepHours != null) {
    if (keepDays === 0 && keepHours === 0) {
      throw new Error("Keep for needs at least 1 hour, or leave it empty for Infinite.");
    }
    if (expiresAt(performer.gigs.gig_date, keepDays, keepHours).getTime() <= Date.now()) {
      throw new Error(KEEP_FOR_PAST);
    }
  }

  const { error } = await db()
    .from("performers")
    .update({ keep_days: keepDays, keep_hours: keepHours })
    .eq("id", performer.id);
  if (error) failed(error);
}

async function ensureTrackNameFree(performerId: string, name: string, exceptTrackId?: string) {
  const { data, error } = await db()
    .from("tracks")
    .select("id, name")
    .eq("performer_id", performerId);
  if (error) failed(error);
  if (data.some((track) => track.id !== exceptTrackId && sameName(track.name, name))) {
    throw new Error(trackNameTaken(name));
  }
}

async function requireTrack(performer: Performer, trackId: string) {
  const { data, error } = await db()
    .from("tracks")
    .select("id, storage_path, filename, source")
    .eq("id", trackId)
    .eq("performer_id", performer.id)
    .maybeSingle();
  if (error) failed(error);
  if (!data) throw new Error(TRACK_GONE);
  return data;
}

async function signedUploadFor(
  performer: Performer,
  filename: string,
  sizeBytes: number,
): Promise<PreparedUpload> {
  const extension = audioExtension(filename);
  if (!extension) throw new Error("Tracks must be WAV, MP3, or M4A files.");
  if (sizeBytes > MAX_TRACK_BYTES) {
    throw new Error(`That file is ${formatFileSize(sizeBytes)}. The limit is 50 MB.`);
  }

  const path = `${performer.gig_id}/${performer.id}/${randomUUID()}.${extension}`;
  const { data, error } = await db().storage.from(TRACKS_BUCKET).createSignedUploadUrl(path);
  if (error) failed(error);

  return {
    path,
    signedUrl: data.signedUrl,
    contentType: AUDIO_CONTENT_TYPES[extension],
    apiKey: env.SUPABASE_PUBLISHABLE_KEY,
  };
}

/** The browser chose neither the path nor the size. Both come from the server: the path from
 *  signedUploadFor, the size from Storage after the upload landed. */
async function uploadedFile(performer: Performer, path: string, filename: string) {
  const extension = audioExtension(filename);
  const expected = new RegExp(
    `^${performer.gig_id}/${performer.id}/[0-9a-f-]{36}\\.${extension ?? "-"}$`,
  );
  if (!extension || !expected.test(path)) {
    throw new Error("That upload doesn't belong to this Performer.");
  }

  const { data, error } = await db().storage.from(TRACKS_BUCKET).info(path);
  if (error || !data.size) {
    throw new Error("The file didn't finish uploading. Try again.");
  }
  return { sizeBytes: data.size, contentType: AUDIO_CONTENT_TYPES[extension] };
}

export async function prepareNewTrack(
  linkToken: string,
  input: { name: string; filename: string; sizeBytes: number },
) {
  const performer = await requirePerformer(linkToken);
  await ensureTrackNameFree(performer.id, input.name);
  return signedUploadFor(performer, input.filename, input.sizeBytes);
}

export async function saveNewTrack(
  linkToken: string,
  input: { path: string; name: string; filename: string },
) {
  const performer = await requirePerformer(linkToken);
  const file = await uploadedFile(performer, input.path, input.filename);
  const { error } = await db()
    .from("tracks")
    .insert({
      performer_id: performer.id,
      name: input.name,
      source: "file",
      filename: input.filename,
      content_type: file.contentType,
      size_bytes: file.sizeBytes,
      storage_path: input.path,
      youtube_video_id: null,
    });
  if (error) {
    await removeObjects([input.path]);
    failed(error, {
      tracks_name_unique: trackNameTaken(input.name),
      tracks_storage_path_key: "That upload was already saved.",
    });
  }
}

export async function prepareReplacement(
  linkToken: string,
  input: { trackId: string; filename: string; sizeBytes: number },
) {
  const performer = await requirePerformer(linkToken);
  await requireTrack(performer, input.trackId);
  return signedUploadFor(performer, input.filename, input.sizeBytes);
}

/** Same Track, new file. The Track name stays; the Filename follows the new file. */
export async function saveReplacement(
  linkToken: string,
  input: { trackId: string; path: string; filename: string },
) {
  const performer = await requirePerformer(linkToken);
  const track = await requireTrack(performer, input.trackId);
  const file = await uploadedFile(performer, input.path, input.filename);

  const { error } = await db()
    .from("tracks")
    .update({
      source: "file",
      filename: input.filename,
      content_type: file.contentType,
      size_bytes: file.sizeBytes,
      storage_path: input.path,
      youtube_video_id: null,
    })
    .eq("id", track.id)
    .eq("performer_id", performer.id);
  if (error) {
    await removeObjects([input.path]);
    failed(error, { tracks_storage_path_key: "That upload was already saved." });
  }

  await removeObjects([track.storage_path]);
}

export async function renameTrack(linkToken: string, trackId: string, name: string) {
  const performer = await requirePerformer(linkToken);
  const { data, error } = await db()
    .from("tracks")
    .update({ name })
    .eq("id", trackId)
    .eq("performer_id", performer.id)
    .select("id");
  if (error) failed(error, { tracks_name_unique: trackNameTaken(name) });
  if (data.length === 0) throw new Error(TRACK_GONE);
}

export async function removeTrack(linkToken: string, trackId: string) {
  const performer = await requirePerformer(linkToken);
  const { data, error } = await db()
    .from("tracks")
    .delete()
    .eq("id", trackId)
    .eq("performer_id", performer.id)
    .select("storage_path");
  if (error) failed(error);
  if (data.length === 0) throw new Error(TRACK_GONE);
  await removeObjects(data.map((track) => track.storage_path));
}

export async function performerTrackUrl(linkToken: string, trackId: string, download: boolean) {
  const performer = await requirePerformer(linkToken);
  const track = await requireTrack(performer, trackId);
  return fileTrackUrl(track, download);
}

function fileTrackUrl(
  track: { source: string; storage_path: string | null; filename: string | null },
  download: boolean,
) {
  if (track.source === "youtube" || !track.storage_path) {
    throw new Error(
      download
        ? "YouTube Tracks can't be downloaded."
        : "That Track plays from YouTube, not a file.",
    );
  }
  return signedTrackUrl(track.storage_path, download ? track.filename : null);
}

export async function previewYoutubeTrack(linkToken: string, url: string) {
  await requirePerformer(linkToken);
  return checkYoutubeVideo(url);
}

export async function saveYoutubeTrack(linkToken: string, input: { name: string; url: string }) {
  const performer = await requirePerformer(linkToken);
  const video = await checkYoutubeVideo(input.url);
  if (!video.ok) {
    throw new Error(
      video.reason === "invalid" ? "That isn't a YouTube link." : "That video can't be loaded.",
    );
  }

  await ensureTrackNameFree(performer.id, input.name);
  const { error } = await db().from("tracks").insert({
    performer_id: performer.id,
    name: input.name,
    source: "youtube",
    youtube_video_id: video.videoId,
    filename: null,
    content_type: null,
    size_bytes: null,
    storage_path: null,
  });
  if (error) failed(error, { tracks_name_unique: trackNameTaken(input.name) });
}
