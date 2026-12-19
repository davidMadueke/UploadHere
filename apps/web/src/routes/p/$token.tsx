import { Button } from "@uploadhere/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@uploadhere/ui/components/card";
import { Checkbox } from "@uploadhere/ui/components/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@uploadhere/ui/components/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@uploadhere/ui/components/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@uploadhere/ui/components/empty";
import { Input } from "@uploadhere/ui/components/input";
import { Label } from "@uploadhere/ui/components/label";
import { Spinner } from "@uploadhere/ui/components/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@uploadhere/ui/components/tabs";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@uploadhere/ui/components/tooltip";
import { cn } from "@uploadhere/ui/lib/utils";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, notFound } from "@tanstack/react-router";
import {
  ChevronDownIcon,
  DownloadIcon,
  FileAudioIcon,
  InfinityIcon,
  PencilIcon,
  PlayIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";

import { AudioUploadField } from "@/components/audio-upload-field";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { LinkNotFound } from "@/components/link-not-found";
import { NameDialog } from "@/components/name-dialog";
import { NowPlayingPlayer, nowPlayingOffset } from "@/components/now-playing-player";
import { TrackRow } from "@/components/track-row";
import { UploadProgress } from "@/components/upload-progress";
import { YoutubeLinkField } from "@/components/youtube-link-field";
import {
  getPerformerTrackUrl,
  prepareNewTrack,
  prepareReplacement,
  removeTrack,
  renameTrack,
  saveNewTrack,
  saveReplacement,
  saveYoutubeTrack,
  setKeepFor,
} from "@/functions/performer";
import { useLinkMutation } from "@/hooks/use-link-mutation";
import { errorMessage, useTrackAudio } from "@/hooks/use-track-audio";
import type { PerformerPage as PerformerPageData, TrackView } from "@/lib/gig-types";
import { performerPageQuery } from "@/lib/queries";
import {
  KEEP_DAYS_MAX,
  KEEP_HOURS_MAX,
  formatExpiryMoment,
  formatGigDate,
  hasKeepFor,
} from "@/lib/retention";
import { putFile } from "@/lib/upload";
import { NAME_MAX_LENGTH, isLinkToken, sameName } from "@/lib/validation";

export const Route = createFileRoute("/p/$token")({
  loader: async ({ context, params }) => {
    if (!isLinkToken(params.token)) throw notFound();
    const page = await context.queryClient.ensureQueryData(performerPageQuery(params.token));
    if (!page) throw notFound();
  },
  component: PerformerPage,
  notFoundComponent: () => <LinkNotFound kind="Performer" />,
});

function PerformerPage() {
  const { token } = Route.useParams();
  const { data: page } = useSuspenseQuery(performerPageQuery(token));
  const audio = useTrackAudio((trackId, download) =>
    getPerformerTrackUrl({ data: { token, trackId, download } }),
  );
  const [renaming, setRenaming] = useState<TrackView | null>(null);
  const [replacing, setReplacing] = useState<TrackView | null>(null);
  const [removing, setRemoving] = useState<TrackView | null>(null);
  const [keepForOpen, setKeepForOpen] = useState(false);

  const queryKey = performerPageQuery(token).queryKey;
  const rename = useLinkMutation(
    queryKey,
    (input: { trackId: string; name: string }) => renameTrack({ data: { token, ...input } }),
    () => setRenaming(null),
  );
  const remove = useLinkMutation(
    queryKey,
    (trackId: string) => removeTrack({ data: { token, trackId } }),
    (trackId) => {
      if (audio.nowPlaying?.trackId === trackId) audio.stop();
      setRemoving(null);
    },
  );

  if (!page) return <LinkNotFound kind="Performer" />;

  return (
    <>
    
    <main
      className={cn(
        "mx-auto w-full min-w-0 max-w-2xl space-y-6 px-4 py-8",
        nowPlayingOffset(page.expired ? null : audio.nowPlaying),
        page.expired && "opacity-50",
      )}
    >
      <section className="space-y-1 ">
        <div className="flex w-full">
          <p className="flex w-full justify-start text-xs tracking-wide text-muted-foreground uppercase">{page.gigName}</p>
          <p className="flex w-full justify-end text-sm text-muted-foreground">{formatGigDate(page.gigDate)}</p>
        </div>
        <h1 className="pt-2 pb-8 flex w-full justify-center font-heading text-4xl font-semibold break-words">{page.performerName}</h1>
        <p className="text-sm text-muted-foreground ">
          Add the Tracks you want played. Anyone with this link can change them, so only share
          it with people in your group.
        </p>
      </section>

      {page.expired ? null : <AddTrackCard token={token} tracks={page.tracks} />}

      <section className={cn("space-y-3", /* "px-4 py-2 border-2 border-border" */)}>
        <div className="flex flex-wrap items-center justify-between gap-3 px-3">
          <h2 className="shrink-0 font-heading text-lg font-medium">Your Tracks</h2>
          {page.expired ? null : (
            <KeepForButton page={page} onClick={() => setKeepForOpen(true)} />
          )}
        </div>
        {page.expired ? (
          <Empty className="border">
            <EmptyHeader>
              <EmptyTitle className="text-2xl">This page has expired</EmptyTitle>
              <EmptyDescription>Contact the Host to receive another link.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : page.tracks.length === 0 ? (
          <Empty className="border px-2">
            <EmptyHeader>
              <EmptyTitle>No Tracks yet</EmptyTitle>
              <EmptyDescription>Tracks you add show up here and on the Host's screen.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ul className="space-y-1 border">
            {page.tracks.map((track) => (
              <TrackRow
                key={track.id}
                track={track}
                active={audio.nowPlaying?.trackId === track.id}
                actions={
                  <>
                    <IconAction
                      label={`Preview ${track.name}`}
                      loading={audio.loadingTrackId === track.id}
                      onClick={() => audio.play(track, page.performerName)}
                    >
                      <PlayIcon />
                    </IconAction>
                    <IconAction
                      label={
                        track.source === "youtube"
                          ? "YouTube Tracks can't be downloaded"
                          : `Download ${track.name}`
                      }
                      disabled={track.source === "youtube"}
                      onClick={() => audio.download(track.id)}
                    >
                      <DownloadIcon />
                    </IconAction>
                    <IconAction label={`Rename ${track.name}`} onClick={() => setRenaming(track)}>
                      <PencilIcon />
                    </IconAction>
                    <IconAction
                      label={
                        track.source === "youtube"
                          ? `Replace the YouTube video for ${track.name}`
                          : `Replace the file for ${track.name}`
                      }
                      onClick={() => setReplacing(track)}
                    >
                      <FileAudioIcon />
                    </IconAction>
                    <IconAction label={`Remove ${track.name}`} onClick={() => setRemoving(track)}>
                      <Trash2Icon />
                    </IconAction>
                  </>
                }
              />
            ))}
          </ul>
        )}
      </section>

      <KeepForDialog
        token={token}
        page={page}
        open={keepForOpen}
        onOpenChange={setKeepForOpen}
      />
      <NameDialog
        open={renaming !== null}
        onOpenChange={(open) => !open && setRenaming(null)}
        title="Rename Track"
        description="The file stays the same. Only the name the Host sees changes."
        label="Track name"
        initialName={renaming?.name ?? ""}
        pending={rename.isPending}
        onSave={(name) => renaming && rename.mutate({ trackId: renaming.id, name })}
      />
      <ReplaceFileDialog token={token} track={replacing} onClose={() => setReplacing(null)} />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={`Remove ${removing?.name ?? "Track"}?`}
        description={
          removing?.source === "youtube"
            ? "This deletes the Track. It can't be undone."
            : "This deletes the Track and its file. It can't be undone."
        }
        confirmLabel="Remove Track"
        pending={remove.isPending}
        onConfirm={() => removing && remove.mutate(removing.id)}
      />

      <NowPlayingPlayer
        nowPlaying={page.expired ? null : audio.nowPlaying}
        tracks={page.expired ? [] : page.tracks}
        onPlay={(track) => audio.play(track, page.performerName)}
        onClose={audio.stop}
        switching={audio.loadingTrackId !== null}
      />
    </main>
    </>
  );
}


function KeepForButton({ page, onClick }: { page: PerformerPageData; onClick: () => void }) {
  const keepDays = page.keepDays;
  const keepHours = page.keepHours;
  const finite = hasKeepFor(keepDays, keepHours) && keepDays != null && keepHours != null;

  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger render={<Button type="button" size="sm" onClick={onClick} />}>
          Expiry Date:{" "}
          {finite ? (
            formatExpiryMoment(page.gigDate, keepDays, keepHours)
          ) : (
            <>
              <InfinityIcon />
              <span className="sr-only">Infinite</span>
            </>
          )}
        </TooltipTrigger>
        <TooltipContent>
          How long this page, its uploaded files, and its YouTube links stay after the Gig date.
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

function KeepForDialog({
  token,
  page,
  open,
  onOpenChange,
}: {
  token: string;
  page: PerformerPageData;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const infinite = !hasKeepFor(page.keepDays, page.keepHours);
  const [noExpiration, setNoExpiration] = useState(infinite);
  const [days, setDays] = useState(page.keepDays == null ? "" : String(page.keepDays));
  const [hours, setHours] = useState(page.keepHours == null ? "" : String(page.keepHours));

  useEffect(() => {
    if (!open) return;
    const nextInfinite = !hasKeepFor(page.keepDays, page.keepHours);
    setNoExpiration(nextInfinite);
    setDays(page.keepDays == null ? "" : String(page.keepDays));
    setHours(page.keepHours == null ? "" : String(page.keepHours));
  }, [open, page.keepDays, page.keepHours]);

  const save = useLinkMutation(
    performerPageQuery(token).queryKey,
    (input: { keepDays: number | null; keepHours: number | null }) =>
      setKeepFor({ data: { token, ...input } }),
    () => onOpenChange(false),
  );

  const daysBlank = days.trim() === "";
  const hoursBlank = hours.trim() === "";
  const bothEmpty = daysBlank && hoursBlank;
  const parsedDays = daysBlank ? 0 : Number(days);
  const parsedHours = hoursBlank ? 0 : Number(hours);
  const bothSet =
    !bothEmpty && Number.isInteger(parsedDays) && Number.isInteger(parsedHours);
  const canSave = noExpiration
    ? true
    : bothSet && (parsedDays > 0 || parsedHours > 0) && parsedHours <= KEEP_HOURS_MAX;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!canSave) return;
            save.mutate({
              keepDays: noExpiration ? null : parsedDays,
              keepHours: noExpiration ? null : parsedHours,
            });
          }}
        >
          <DialogHeader>
            <DialogTitle>Data Retention</DialogTitle>
            <DialogDescription>
              How long this page, its uploaded files, and its YouTube links stay after the Gig
              date. Leave both empty to keep them with no end.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 px-6 pt-4">
            <div className="flex items-center gap-2">
              <Checkbox
                id="no-expiration"
                checked={noExpiration}
                onCheckedChange={(checked) => {
                  const next = checked === true;
                  setNoExpiration(next);
                  if (next) {
                    setDays("");
                    setHours("");
                  } else {
                    setDays(page.keepDays == null ? "" : String(page.keepDays));
                    setHours(page.keepHours == null ? "" : String(page.keepHours));
                  }
                }}
              />
              <Label htmlFor="no-expiration">No Expiration Date</Label>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label htmlFor="keep-days">Days</Label>
                <Input
                  id="keep-days"
                  type="number"
                  min={0}
                  max={KEEP_DAYS_MAX}
                  inputMode="numeric"
                  value={days}
                  disabled={noExpiration}
                  onChange={(event) => {
                    setNoExpiration(false);
                    setDays(event.target.value);
                  }}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="keep-hours">Hours</Label>
                <Input
                  id="keep-hours"
                  type="number"
                  min={0}
                  max={KEEP_HOURS_MAX}
                  inputMode="numeric"
                  value={hours}
                  disabled={noExpiration}
                  onChange={(event) => {
                    setNoExpiration(false);
                    setHours(event.target.value);
                  }}
                />
              </div>
            </div>
            {bothSet && parsedDays != null && parsedHours != null ? (
              <p className="text-xs text-muted-foreground">
                Ends {formatExpiryMoment(page.gigDate, parsedDays, parsedHours)}.
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">Infinite next time for use.</p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!canSave || save.isPending}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function IconAction({
  label,
  loading,
  disabled,
  onClick,
  children,
}: {
  label: string;
  loading?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      title={label}
      disabled={disabled || loading}
      onClick={onClick}
    >
      {loading ? <Spinner /> : children}
    </Button>
  );
}

function AddTrackCard({ token, tracks }: { token: string; tracks: TrackView[] }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [mode, setMode] = useState<"file" | "youtube">("file");
  const [file, setFile] = useState<File | null>(null);
  const [youtubeUrl, setYoutubeUrl] = useState("");
  const [youtubeVideoId, setYoutubeVideoId] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [savingYoutube, setSavingYoutube] = useState(false);

  const trimmed = name.trim();
  const taken = tracks.some((track) => sameName(track.name, trimmed));
  const uploading = progress !== null;
  const busy = uploading || savingYoutube;
  const canSubmit =
    !!trimmed &&
    !taken &&
    !busy &&
    (mode === "file" ? !!file : !!youtubeVideoId);

  async function uploadFile() {
    if (!file || !trimmed || taken) return;
    setProgress(0);
    try {
      const prepared = await prepareNewTrack({
        data: { token, name: trimmed, filename: file.name, sizeBytes: file.size },
      });
      await putFile(prepared, file, setProgress);
      await saveNewTrack({ data: { token, path: prepared.path, name: trimmed, filename: file.name } });
      toast.success(`Added "${trimmed}"`);
      setName("");
      setFile(null);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setProgress(null);
      await queryClient.invalidateQueries({ queryKey: performerPageQuery(token).queryKey });
    }
  }

  async function addYoutube() {
    if (!youtubeVideoId || !trimmed || taken) return;
    setSavingYoutube(true);
    try {
      await saveYoutubeTrack({ data: { token, name: trimmed, url: youtubeUrl.trim() } });
      toast.success(`Added "${trimmed}"`);
      setName("");
      setYoutubeUrl("");
      setYoutubeVideoId(null);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setSavingYoutube(false);
      await queryClient.invalidateQueries({ queryKey: performerPageQuery(token).queryKey });
    }
  }

  return (
    <CollapsibleCard
      title="Add a Track"
      description="Give it a name the Host will recognise, then upload a file or paste a YouTube link."
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (mode === "file") void uploadFile();
          else void addYoutube();
        }}
      >
        <div className="space-y-2">
          <Label htmlFor="track-name">Track name</Label>
          <Input
            id="track-name"
            value={name}
            maxLength={NAME_MAX_LENGTH}
            placeholder="Opening song backing"
            disabled={busy}
            aria-invalid={taken || undefined}
            onChange={(event) => setName(event.target.value)}
          />
          {taken ? (
            <p className="text-xs text-destructive">You already have a Track with that name.</p>
          ) : null}
        </div>
        <Tabs
          value={mode}
          onValueChange={(value) => {
            if (value === "file" || value === "youtube") setMode(value);
          }}
        >
          <TabsList className="w-full">
            <TabsTrigger value="file" disabled={busy} className="flex-1">
              Upload a file
            </TabsTrigger>
            <TabsTrigger value="youtube" disabled={busy} className="flex-1">
              YouTube link
            </TabsTrigger>
          </TabsList>
          <TabsContent value="file" className="pt-4">
            <AudioUploadField
              inputId="track-file"
              file={file}
              onFileChange={setFile}
              disabled={busy}
            />
          </TabsContent>
          <TabsContent value="youtube" className="pt-4">
            <YoutubeLinkField
              token={token}
              value={youtubeUrl}
              onChange={setYoutubeUrl}
              onVideoId={setYoutubeVideoId}
              disabled={busy}
            />
          </TabsContent>
        </Tabs>
        {uploading ? <UploadProgress fraction={progress} /> : null}
        <Button type="submit" className="w-full" disabled={!canSubmit}>
          {mode === "file"
            ? uploading
              ? "Uploading…"
              : "Upload Track"
            : savingYoutube
              ? "Adding…"
              : "Add Track"}
        </Button>
      </form>
    </CollapsibleCard>
  );
}

function CollapsibleCard({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <Collapsible>
      <Card className="gap-0 py-0">
        <CollapsibleTrigger className="group/drawer w-full cursor-pointer rounded-4xl text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/30">
          <CardHeader className="py-(--card-spacing)">
            <CardTitle>{title}</CardTitle>
            <CardDescription>{description}</CardDescription>
            <CardAction>
              <span className="mt-1 inline-flex text-muted-foreground transition-transform duration-150 group-data-panel-open/drawer:rotate-180">
                <ChevronDownIcon className="size-4" />
              </span>
            </CardAction>
          </CardHeader>
        </CollapsibleTrigger>
        <CollapsibleContent keepMounted>
          <CardContent className="pb-(--card-spacing)">{children}</CardContent>
        </CollapsibleContent>
      </Card>
    </Collapsible>
  );
}

function ReplaceFileDialog({
  token,
  track,
  onClose,
}: {
  token: string;
  track: TrackView | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const uploading = progress !== null;

  function close() {
    if (uploading) return;
    setFile(null);
    onClose();
  }

  async function replace() {
    if (!track || !file) return;
    setProgress(0);
    try {
      const prepared = await prepareReplacement({
        data: { token, trackId: track.id, filename: file.name, sizeBytes: file.size },
      });
      await putFile(prepared, file, setProgress);
      await saveReplacement({
        data: { token, trackId: track.id, path: prepared.path, filename: file.name },
      });
      toast.success(`Replaced the file for "${track.name}"`);
      setProgress(null);
      setFile(null);
      onClose();
    } catch (error) {
      toast.error(errorMessage(error));
      setProgress(null);
    } finally {
      await queryClient.invalidateQueries({ queryKey: performerPageQuery(token).queryKey });
    }
  }

  return (
    <Dialog open={track !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Replace the file</DialogTitle>
          <DialogDescription>
            {track
              ? track.source === "youtube"
                ? `"${track.name}" keeps its name. The new file takes the place of the YouTube video.`
                : `"${track.name}" keeps its name. The new file takes the place of ${track.filename}.`
              : null}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 px-6 pt-4">
          <AudioUploadField inputId="replace-file" file={file} onFileChange={setFile} disabled={uploading} />
          {uploading ? <UploadProgress fraction={progress} /> : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" disabled={uploading} onClick={close}>
            Cancel
          </Button>
          <Button disabled={!file || uploading} onClick={() => void replace()}>
            {uploading ? "Uploading…" : "Replace file"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
