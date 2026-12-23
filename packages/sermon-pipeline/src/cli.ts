import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { createTranscriptionProviderFromEnv } from "./asr/provider.js";
import { attributeSpeakersAndContributors } from "./attribution/speaker-attributor.js";
import { syncConfirmedSpeakerMemory } from "./attribution/speaker-memory.js";
import {
  averageNormalizedEmbeddings,
  computeLocalVoiceEmbeddings,
  rankVoiceMatches,
} from "./attribution/voice-matcher.js";
import { extractGroundedSermonContent } from "./extraction/grounded-extractor.js";
import { createLlmProvidersFromEnv } from "./llm/provider.js";
import { formatMarkdownSummary, notifyReviewers } from "./notify/reviewer-notifier.js";
import {
  createPipelineSanityClient,
  fetchPeopleDirectory,
  fetchSermonSeriesCatalog,
  inspectExistingSermon,
  savePersonVoiceEmbedding,
  writeSermonDraft,
} from "./sanity/client.js";
import { segmentChurchLivestream } from "./segmentation/sermon-slicer.js";
import type {
  DirectoryPerson,
  DirectorySeries,
  PipelineDraftSummary,
  TimedCue,
  TranscriptSource,
  VoiceMatchScore,
} from "./types.js";
import { DEFAULT_CHANNEL_ID, extractYoutubeId } from "./utils/format.js";
import {
  downloadAudioTrack,
  extractVoiceWavSlice,
  prepareCookiesFile,
  sliceAudioIntoChunks,
} from "./youtube/audio-source.js";
import { fetchYouTubeAutoCaptions } from "./youtube/captions.js";
import {
  fetchChannelBackfillEntries,
  fetchChannelRssEntries,
  fetchVideoMetadata,
  isEligibleServiceVideo,
} from "./youtube/discovery.js";
import {
  segmentYouTubeVideoWithGemini,
  transcribeYouTubeRangeWithGemini,
  verifyPreacherVisuallyWithGemini,
} from "./youtube/gemini-youtube.js";

interface CliArgs {
  command: string;
  url?: string;
  audioUrl?: string;
  channelId?: string;
  limit: number;
  personFilter?: string;
  backfill: boolean;
  force: boolean;
  dryRun: boolean;
  noNotify: boolean;
}

function parseCliArgs(argv: string[]): CliArgs {
  const [command = "ingest", ...rest] = argv;
  const parsed: CliArgs = {
    command,
    limit: 5,
    backfill: false,
    force: false,
    dryRun: false,
    noNotify: false,
  };

  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "--url" || arg === "--video") {
      parsed.url = rest[++i];
    } else if (arg === "--audio-url") {
      parsed.audioUrl = rest[++i];
    } else if (arg === "--channel-id") {
      parsed.channelId = rest[++i];
    } else if (arg === "--limit") {
      parsed.limit = Math.max(1, Number(rest[++i] ?? "5") || 5);
    } else if (arg === "--person") {
      parsed.personFilter = rest[++i];
    } else if (arg === "--backfill") {
      parsed.backfill = true;
    } else if (arg === "--force") {
      parsed.force = true;
    } else if (arg === "--dry-run") {
      parsed.dryRun = true;
    } else if (arg === "--no-notify") {
      parsed.noNotify = true;
    }
  }

  return parsed;
}

function pickSermonSampleOffsets(startSeconds: number, endSeconds: number): number[] {
  const duration = Math.max(60, endSeconds - startSeconds);
  if (duration <= 180) {
    return [startSeconds + 15];
  }
  return [
    Math.floor(startSeconds + duration * 0.18),
    Math.floor(startSeconds + duration * 0.5),
    Math.floor(startSeconds + duration * 0.78),
  ];
}

async function processSingleVideo(options: {
  youtubeUrlOrId: string;
  audioUrlOverride?: string;
  force: boolean;
  dryRun: boolean;
  people: DirectoryPerson[];
  seriesCatalog: DirectorySeries[];
  sanityClient: ReturnType<typeof createPipelineSanityClient>;
}): Promise<PipelineDraftSummary | null> {
  const { youtubeUrlOrId, audioUrlOverride, force, dryRun, people, seriesCatalog, sanityClient } =
    options;

  const youtubeId = extractYoutubeId(youtubeUrlOrId);
  const existing = await inspectExistingSermon(sanityClient, youtubeId);
  if (existing.locked) {
    console.log(`Skipping ${youtubeId}: locked from automation in Sanity.`);
    return null;
  }
  if ((existing.publishedExists || existing.draftExists) && !force) {
    console.log(`Skipping ${youtubeId}: sermon document already exists in Sanity.`);
    return null;
  }

  const workDir = await mkdtemp(path.join(os.tmpdir(), `cornerstone-sermon-${youtubeId}-`));

  try {
    const cookiesFilePath = await prepareCookiesFile(workDir);
    const video = await fetchVideoMetadata(youtubeId, cookiesFilePath);
    const eligibility = isEligibleServiceVideo(video);
    if (!eligibility.eligible && !force) {
      console.log(`Skipping ${youtubeId} (${video.title}): ${eligibility.reason}`);
      return null;
    }

    const llms = createLlmProvidersFromEnv();
    const asr = createTranscriptionProviderFromEnv();
    const geminiApiKey = process.env.GEMINI_API_KEY;

    console.log(
      `Processing ${youtubeId}: "${video.title}" (${video.publishedAt}) [asr=${asr?.name ?? "captions"}, fast=${llms.fast.name}, editorial=${llms.editorial.name}]`,
    );

    // Step 1: Fetch free YouTube auto-captions first (when yt-dlp isn't rate-limited).
    const captionCues = await fetchYouTubeAutoCaptions(youtubeId, workDir, cookiesFilePath);
    console.log(`  YouTube captions fetched: ${captionCues.length} cues`);

    // Step 2: Try downloading audio track for local ONNX voiceprint matching; if YouTube
    // challenges CI datacenter IPs, fall back seamlessly to Gemini's native YouTube URL API!
    let audioPath: string | undefined;
    const pipelineWarnings: string[] = [];
    try {
      audioPath = await downloadAudioTrack({
        youtubeUrlOrId: youtubeId,
        workDir,
        audioUrlOverride,
        cookiesFilePath,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message.split("\n")[0] : String(error);
      console.warn(
        `  yt-dlp audio download unavailable (${reason}); switching to Gemini native YouTube URL mode.`,
      );
      if (!geminiApiKey) {
        pipelineWarnings.push(
          "Audio download unavailable during this run; used YouTube captions fallback and skipped audio voiceprint matching.",
        );
      }
    }

    // Step 3: Slice full service into sermon + intro + contributor windows.
    let segmentation;
    let nativeVisualPreacherCue: string | undefined;

    if (!audioPath && captionCues.length === 0 && geminiApiKey) {
      console.log("  Analyzing full YouTube livestream directly via Gemini native YouTube URL...");
      const nativeSeg = await segmentYouTubeVideoWithGemini({
        video,
        people,
        apiKey: geminiApiKey,
      });
      segmentation = nativeSeg.segmentation;
      if (nativeSeg.detectedDurationSeconds && !video.durationSeconds) {
        video.durationSeconds = nativeSeg.detectedDurationSeconds;
      }
      if (nativeSeg.detectedPreacherName) {
        nativeVisualPreacherCue = `${nativeSeg.detectedPreacherName}${
          nativeSeg.preacherEvidence ? ` (${nativeSeg.preacherEvidence})` : ""
        }`;
      }
    } else {
      let timelineForSlicing: TimedCue[] = captionCues;
      if (timelineForSlicing.length === 0 && audioPath && asr) {
        console.log("  No YouTube captions available; transcribing full audio in chunks via ASR...");
        const fullChunks = await sliceAudioIntoChunks(
          audioPath,
          workDir,
          0,
          video.durationSeconds || 7200,
        );
        const fullAsr = await asr.transcribeChunks(fullChunks, {
          speakerNames: people.map((p) => p.displayName),
        });
        timelineForSlicing = fullAsr.cues;
      }

      segmentation = await segmentChurchLivestream({
        video,
        cues: timelineForSlicing,
        llm: llms.fast,
      });
    }

    console.log(
      `  Sermon segment: ${segmentation.sermonStartSeconds}s -> ${segmentation.sermonEndSeconds}s (${segmentation.serviceType})`,
    );

    // Step 4: High-quality transcription of ONLY the intro + sermon window.
    let sermonAndIntroCues: TimedCue[] = [];
    let transcriptSource: TranscriptSource = "youtube_captions_fallback";
    const sliceStart = Math.min(segmentation.introStartSeconds, segmentation.sermonStartSeconds);

    if (audioPath && asr) {
      try {
        const chunks = await sliceAudioIntoChunks(
          audioPath,
          workDir,
          sliceStart,
          segmentation.sermonEndSeconds,
        );
        const transcription = await asr.transcribeChunks(chunks, {
          speakerNames: people.flatMap((p) => [p.displayName, ...p.aliases]),
        });
        sermonAndIntroCues = transcription.cues;
        transcriptSource = transcription.source;
        console.log(`  Transcribed sermon via ${transcriptSource}: ${sermonAndIntroCues.length} cues`);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        console.warn(`  ASR transcription failed (${reason}); trying Gemini YouTube or captions fallback.`);
        pipelineWarnings.push(`ASR transcription failed (${reason}); used fallback.`);
      }
    }

    if (sermonAndIntroCues.length === 0 && geminiApiKey) {
      console.log(
        `  Transcribing sermon range (${sliceStart}s -> ${segmentation.sermonEndSeconds}s) directly from YouTube via Gemini...`,
      );
      sermonAndIntroCues = await transcribeYouTubeRangeWithGemini({
        youtubeUrl: video.url,
        rangeStartSeconds: sliceStart,
        rangeEndSeconds: segmentation.sermonEndSeconds,
        speakerNames: people.flatMap((p) => [p.displayName, ...p.aliases, ...p.learnedAliases]),
        apiKey: geminiApiKey,
      });
      transcriptSource = "gemini_youtube";
      console.log(`  Transcribed sermon via gemini_youtube: ${sermonAndIntroCues.length} cues`);
    }

    if (sermonAndIntroCues.length === 0 && captionCues.length > 0) {
      sermonAndIntroCues = captionCues.filter(
        (cue) =>
          cue.endSeconds >= sliceStart &&
          cue.startSeconds <= segmentation.sermonEndSeconds,
      );
      transcriptSource = "youtube_captions_fallback";
    }

    const introCues = [
      ...sermonAndIntroCues.filter(
        (cue) =>
          cue.endSeconds >= segmentation.introStartSeconds &&
          cue.startSeconds <= segmentation.introEndSeconds,
      ),
      ...(nativeVisualPreacherCue && !people.some((p) => Boolean(p.photoUrl))
        ? [
            {
              startSeconds: segmentation.introStartSeconds,
              endSeconds: segmentation.sermonStartSeconds,
              text: `Visual & spoken preacher introduction detected on livestream: ${nativeVisualPreacherCue}`,
            },
          ]
        : []),
    ];
    const sermonCues = sermonAndIntroCues.filter(
      (cue) =>
        cue.endSeconds >= segmentation.sermonStartSeconds &&
        cue.startSeconds <= segmentation.sermonEndSeconds,
    );
    const sermonOpeningCues = sermonCues.filter(
      (cue) => cue.startSeconds <= segmentation.sermonStartSeconds + 120,
    );

    // Step 5: Local CPU ONNX voiceprint matching against Sanity People directory ($0).
    let primaryVoiceMatches: VoiceMatchScore[] = [];
    let detectedVoiceEmbedding: number[] | undefined;
    let detectedVoiceModel: string | undefined;
    const contributorVoiceMatches = new Map<number, VoiceMatchScore[]>();

    if (audioPath) {
      const sampleFiles: string[] = [];
      const sermonOffsets = pickSermonSampleOffsets(
        segmentation.sermonStartSeconds,
        segmentation.sermonEndSeconds,
      );

      for (let i = 0; i < sermonOffsets.length; i += 1) {
        const wavPath = path.join(workDir, "voice", `sermon-sample-${i}.wav`);
        await extractVoiceWavSlice(audioPath, wavPath, sermonOffsets[i], 30);
        sampleFiles.push(wavPath);
      }

      const contributorWavMap = new Map<number, string>();
      if (people.some((p) => p.voiceEmbedding?.length)) {
        for (let i = 0; i < segmentation.contributorWindows.length; i += 1) {
          const win = segmentation.contributorWindows[i];
          const wavPath = path.join(workDir, "voice", `contributor-${i}.wav`);
          await extractVoiceWavSlice(audioPath, wavPath, win.startSeconds, 25);
          contributorWavMap.set(i, wavPath);
          sampleFiles.push(wavPath);
        }
      }

      const embedResult = await computeLocalVoiceEmbeddings(sampleFiles);
      if (embedResult) {
        const sermonVectors = sermonOffsets
          .map((_, i) => embedResult.embeddings.get(path.join(workDir, "voice", `sermon-sample-${i}.wav`)))
          .filter((vec): vec is number[] => Array.isArray(vec) && vec.length > 0);
        const avgSermonVec = averageNormalizedEmbeddings(sermonVectors);
        if (avgSermonVec.length > 0) {
          detectedVoiceEmbedding = avgSermonVec;
          detectedVoiceModel = embedResult.model;
          primaryVoiceMatches = rankVoiceMatches(avgSermonVec, people);
        }

        for (const [idx, wavPath] of contributorWavMap.entries()) {
          const vec = embedResult.embeddings.get(wavPath);
          if (vec) {
            contributorVoiceMatches.set(idx, rankVoiceMatches(vec, people));
          }
        }
      }
    }

    // Step 5.5: Visual reference portrait check via Gemini when audio voiceprint isn't already definitive.
    const bestVoiceSim = primaryVoiceMatches[0]?.similarity ?? 0;
    let visualMatch;
    if (geminiApiKey && bestVoiceSim < 0.8 && people.some((p) => Boolean(p.photoUrl))) {
      console.log("  Verifying pulpit speaker visually against Sanity People reference portraits...");
      visualMatch = await verifyPreacherVisuallyWithGemini({
        youtubeUrl: video.url,
        sermonStartSeconds: segmentation.sermonStartSeconds,
        sermonEndSeconds: segmentation.sermonEndSeconds,
        people,
        apiKey: geminiApiKey,
      });
      if (visualMatch) {
        console.log(
          `  Visual speaker verdict: ${visualMatch.verdict}${
            visualMatch.matchedDisplayName ? ` -> ${visualMatch.matchedDisplayName}` : ""
          } (${Math.round(visualMatch.confidence * 100)}%)`,
        );
      }
    }

    // Step 6: Multi-signal speaker & contributor attribution ("who is who").
    const attribution = await attributeSpeakersAndContributors({
      video,
      people,
      introCues,
      sermonOpeningCues,
      primaryVoiceMatches,
      visualMatch,
      contributorWindows: segmentation.contributorWindows,
      contributorVoiceMatches,
      llm: llms.fast,
    });
    attribution.warnings.push(...pipelineWarnings);

    // Step 7: Strictly transcript-grounded sermon extraction using the editorial model.
    const extracted = await extractGroundedSermonContent({
      video,
      sermonCues: sermonCues.length > 0 ? sermonCues : sermonAndIntroCues,
      sermonStartSeconds: segmentation.sermonStartSeconds,
      seriesCatalog,
      llm: llms.editorial,
    });

    // Step 8: Write Sanity Draft (never auto-publishes; respects lockFromAutomation).
    const summary = await writeSermonDraft({
      client: sanityClient,
      video,
      segmentation,
      attribution,
      extracted,
      transcriptSource,
      detectedVoiceEmbedding,
      detectedVoiceModel,
      force,
      dryRun,
    });

    console.log(`  Result: ${summary.action} (${summary.documentId}) -> ${summary.speakerDisplayName}`);
    return summary;
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

async function runEnrollVoices(args: CliArgs): Promise<void> {
  const sanityClient = createPipelineSanityClient();
  const people = await fetchPeopleDirectory(sanityClient);
  const targets = people.filter((person) => {
    if (person.voiceReferenceClips.length === 0) return false;
    if (!args.personFilter) return true;
    return (
      person._id === args.personFilter ||
      person.name.toLowerCase().includes(args.personFilter.toLowerCase()) ||
      person.displayName.toLowerCase().includes(args.personFilter.toLowerCase())
    );
  });

  if (targets.length === 0) {
    console.log("No People records with voiceReferenceClips matched.");
    return;
  }

  const workDir = await mkdtemp(path.join(os.tmpdir(), "cornerstone-voice-enroll-"));
  try {
    const cookiesFilePath = await prepareCookiesFile(workDir);
    const downloadedByVideo = new Map<string, string>();

    for (const person of targets) {
      const clipWavPaths: string[] = [];
      for (let i = 0; i < person.voiceReferenceClips.length; i += 1) {
        const clip = person.voiceReferenceClips[i];
        let audioPath = downloadedByVideo.get(clip.youtubeId);
        if (!audioPath) {
          audioPath = await downloadAudioTrack({
            youtubeUrlOrId: clip.youtubeId,
            workDir,
            cookiesFilePath,
          });
          downloadedByVideo.set(clip.youtubeId, audioPath);
        }

        const wavPath = path.join(workDir, "enroll", `${person._id}-${i}.wav`);
        await extractVoiceWavSlice(
          audioPath,
          wavPath,
          clip.startSeconds,
          Math.max(10, clip.endSeconds - clip.startSeconds),
        );
        clipWavPaths.push(wavPath);
      }

      const result = await computeLocalVoiceEmbeddings(clipWavPaths);
      if (!result) {
        throw new Error(
          "Voice enrollment requires sherpa-onnx and VOICE_EMBED_MODEL_PATH to be configured.",
        );
      }

      const vectors = clipWavPaths
        .map((wavPath) => result.embeddings.get(wavPath))
        .filter((vec): vec is number[] => Array.isArray(vec) && vec.length > 0);
      const averaged = averageNormalizedEmbeddings(vectors);
      if (averaged.length === 0) {
        console.warn(`Could not compute voice embedding for ${person.displayName}.`);
        continue;
      }

      if (args.dryRun) {
        console.log(
          `[dry-run] Would save ${averaged.length}-dim voice embedding for ${person.displayName} (${result.model}).`,
        );
      } else {
        await savePersonVoiceEmbedding(
          sanityClient,
          person._id,
          averaged,
          result.model,
          vectors.length,
        );
        console.log(
          `Enrolled voice profile for ${person.displayName} (${averaged.length} dims, ${vectors.length} clips).`,
        );
      }
    }
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));

  if (args.command === "enroll-voices") {
    await runEnrollVoices(args);
    return;
  }

  const sanityClient = createPipelineSanityClient();
  const [people, seriesCatalog] = await Promise.all([
    fetchPeopleDirectory(sanityClient),
    fetchSermonSeriesCatalog(sanityClient),
  ]);

  if (args.command === "sync-memory") {
    const llms = createLlmProvidersFromEnv();
    const res = await syncConfirmedSpeakerMemory({
      client: sanityClient,
      people,
      llm: llms.fast,
      dryRun: args.dryRun,
    });
    console.log(
      `Speaker memory sync complete: learned from ${res.learnedSermons} confirmed sermon(s).`,
    );
    return;
  }

  // Self-learning step: fold any newly published/confirmed sermons into speaker memory before attributing new videos.
  try {
    const llms = createLlmProvidersFromEnv();
    await syncConfirmedSpeakerMemory({
      client: sanityClient,
      people,
      llm: llms.fast,
      dryRun: args.dryRun,
    });
  } catch (error) {
    console.warn(
      `Speaker memory pre-sync skipped: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const summaries: PipelineDraftSummary[] = [];

  if (args.command === "ingest-video") {
    if (!args.url) {
      throw new Error("ingest-video requires --url <youtube-url-or-id>.");
    }
    const targets = args.url
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    const failures: Array<{ youtubeId: string; message: string }> = [];
    for (const target of targets) {
      try {
        const summary = await processSingleVideo({
          youtubeUrlOrId: target,
          audioUrlOverride: targets.length === 1 ? args.audioUrl : undefined,
          force: args.force,
          dryRun: args.dryRun,
          people,
          seriesCatalog,
          sanityClient,
        });
        if (summary) summaries.push(summary);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`Failed to process ${target}: ${message}`);
        failures.push({ youtubeId: target, message });
      }
    }
    if (failures.length > 0) {
      console.warn(
        `Completed targeted batch with ${failures.length} failed video(s): ${failures.map((f) => f.youtubeId).join(", ")}`,
      );
      if (summaries.length === 0) {
        process.exitCode = 1;
      }
    }
  } else {
    const channelId = args.channelId || process.env.YOUTUBE_CHANNEL_ID || DEFAULT_CHANNEL_ID;
    const entries = args.backfill
      ? await fetchChannelBackfillEntries({ channelId, maxResults: args.limit })
      : await fetchChannelRssEntries({ channelId, maxResults: args.limit });
    console.log(
      `Checked YouTube ${args.backfill ? "channel backfill (/streams + /videos)" : "RSS"} for ${channelId}: ${entries.length} video(s).`,
    );

    const failures: Array<{ youtubeId: string; message: string }> = [];
    for (const entry of entries) {
      try {
        const summary = await processSingleVideo({
          youtubeUrlOrId: entry.youtubeId,
          force: args.force,
          dryRun: args.dryRun,
          people,
          seriesCatalog,
          sanityClient,
        });
        if (summary) summaries.push(summary);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`Failed to process ${entry.youtubeId}: ${message}`);
        failures.push({ youtubeId: entry.youtubeId, message });
      }
    }

    if (failures.length > 0) {
      console.warn(
        `Completed batch with ${failures.length} failed video(s): ${failures.map((f) => f.youtubeId).join(", ")}`,
      );
      if (summaries.length === 0) {
        process.exitCode = 1;
      }
    }
  }

  console.log(`\n${formatMarkdownSummary(summaries)}`);
  if (!args.dryRun && !args.noNotify) {
    await notifyReviewers(summaries);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
